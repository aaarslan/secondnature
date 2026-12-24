import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isScannableExtension } from './comment-scanner.js';
import { GitBaseline, SecondnatureError } from './types.js';

export const IGNORED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  'target',
  '.turbo',
  '.cache',
  'coverage',
  'vendor'
]);


export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export interface WorkspaceFootprint {
  diskUsageMb: number;
  duplicateRepoDirs: string[];
  sourceFiles: string[];
}

export function measureWorkspaceFootprint(workspacePath: string): WorkspaceFootprint {
  let totalBytes = 0;
  const duplicateRepoDirs: string[] = [];
  const sourceFiles: string[] = [];

  function walk(dir: string, depth: number): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const parent = path.relative(workspacePath, dir);
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = parent ? parent + path.sep + entry.name : entry.name;

      if (entry.isSymbolicLink()) {
        continue;
      }

      if (entry.isDirectory()) {
        if (entry.name === '.git' && depth > 0) {
          duplicateRepoDirs.push(relPath);
          continue;
        }
        if (IGNORED_SCAN_DIRS.has(entry.name)) {
          continue;
        }
        walk(fullPath, depth + 1);
        continue;
      }

      if (entry.isFile()) {
        try {
          totalBytes += fs.statSync(fullPath).size;
        } catch {
          continue;
        }
        if (isScannableExtension(path.extname(entry.name).toLowerCase())) {
          sourceFiles.push(relPath);
        }
      }
    }
  }

  walk(workspacePath, 0);
  const diskUsageMb = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
  return { diskUsageMb, duplicateRepoDirs, sourceFiles };
}

export interface GitExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: string;
  status?: number | null;
}

export interface GitRepoContext {
  isGitRepo: boolean;
  topLevel?: string;
  relPrefix: string;
  gitDir?: string;
  gitCommonDir?: string;
}

export const MAX_SYMLINK_DEPTH = 40;
export const MAX_ARTIFACT_DIR_DEPTH = 256;

export function posixExecModeSuffix(mode: number): string {
  if (process.platform === 'win32') {
    return '';
  }
  return `:exec=${(mode & 0o111).toString(8)}`;
}

export function realpathNativeSafe(targetPath: string): string {
  if (typeof fs.realpathSync.native === 'function') {
    return fs.realpathSync.native(targetPath);
  }
  return fs.realpathSync(targetPath);
}

export function resolveRealOrNormalized(targetPath: string, depth = 0): string {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new SecondnatureError('SYMLINK_LOOP', 'Too many symbolic links encountered while resolving path.', {
      targetPath
    });
  }
  const resolved = path.resolve(targetPath);
  if (depth === 0) {
    try {
      return realpathNativeSafe(resolved);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ELOOP') {
        throw new SecondnatureError('SYMLINK_LOOP', 'Too many symbolic links encountered while resolving path.', {
          targetPath
        });
      }
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        throw error;
      }
    }
  }
  const parsed = path.parse(resolved);
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter((segment) => segment.length > 0);
  let current = parsed.root;

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i] as string;
    const candidate = path.join(current, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(candidate);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        const remaining = segments.slice(i);
        const base = fs.existsSync(current) ? realpathNativeSafe(current) : current;
        return path.join(base, ...remaining);
      }
      throw error;
    }

    if (stat.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(candidate);
      const expanded = path.resolve(current, linkTarget);
      const remaining = segments.slice(i + 1);
      const combined = remaining.length > 0 ? path.join(expanded, ...remaining) : expanded;
      return resolveRealOrNormalized(combined, depth + 1);
    }

    current = candidate;
  }

  try {
    return realpathNativeSafe(current);
  } catch {
    return current;
  }
}

function normalizeForContainment(inputPath: string): string {
  const normalized = path.resolve(inputPath);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return normalized.toLowerCase();
  }
  return normalized;
}

export function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(normalizeForContainment(parentDir), normalizeForContainment(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function findAncestorGitMarker(startDir: string): string | undefined {
  let cursor = path.resolve(startDir);
  while (true) {
    const marker = path.join(cursor, '.git');
    try {
      fs.lstatSync(marker);
      return cursor;
    } catch {}
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return undefined;
    }
    cursor = parent;
  }
}

function isolatedGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0'
  };
}

export function runGitDetailed(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024): GitExecResult {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer,
      env: isolatedGitEnv(),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { ok: true, stdout, stderr: '' };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      status?: number | null;
    };
    const stdout =
      typeof err.stdout === 'string'
        ? err.stdout
        : Buffer.isBuffer(err.stdout)
          ? err.stdout.toString('utf8')
          : '';
    const stderr =
      typeof err.stderr === 'string'
        ? err.stderr
        : Buffer.isBuffer(err.stderr)
          ? err.stderr.toString('utf8')
          : err.message ?? '';
    return {
      ok: false,
      stdout,
      stderr,
      code: err.code,
      status: err.status ?? null
    };
  }
}

export function runGitRaw(workspacePath: string, args: string[], maxBuffer?: number): string | undefined {
  const res = runGitDetailed(workspacePath, args, maxBuffer);
  return res.ok ? res.stdout : undefined;
}

export function runGitReadOnly(workspacePath: string, args: string[]): string | undefined {
  const raw = runGitRaw(workspacePath, args);
  return raw === undefined ? undefined : raw.trim();
}

interface GitRequestCache {
  repoContexts: Map<string, GitRepoContext>;
  porcelainStatus: Map<string, string>;
}

let activeGitContextCache: GitRequestCache | undefined;

export function runWithGitContextCache<T>(fn: () => T): T {
  if (activeGitContextCache) {
    return fn();
  }
  activeGitContextCache = {
    repoContexts: new Map<string, GitRepoContext>(),
    porcelainStatus: new Map<string, string>()
  };
  try {
    return fn();
  } finally {
    activeGitContextCache = undefined;
  }
}

export function parsePorcelainZ(raw: string): string[] {
  const paths = new Set<string>();
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) {
      continue;
    }
    const xy = entry.slice(0, 2);
    const currentPath = entry.slice(3).replace(/\\/g, '/');
    if (currentPath) {
      paths.add(currentPath);
    }
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      const previousPath = (tokens[i + 1] ?? '').replace(/\\/g, '/');
      if (previousPath) {
        paths.add(previousPath);
      }
      i += 1;
    }
  }
  return [...paths].sort();
}

export function runGitPorcelainStatusDetailed(gitTopLevel: string): GitExecResult {
  const cached = activeGitContextCache?.porcelainStatus.get(gitTopLevel);
  if (cached !== undefined) {
    return { ok: true, stdout: cached, stderr: '' };
  }
  const res = runGitDetailed(gitTopLevel, [
    '-c',
    'core.quotepath=false',
    'status',
    '--porcelain=v1',
    '-z',
    '-uall'
  ]);
  if (res.ok) {
    activeGitContextCache?.porcelainStatus.set(gitTopLevel, res.stdout);
  }
  return res;
}

export function runGitPorcelainStatus(gitTopLevel: string): string {
  const res = runGitPorcelainStatusDetailed(gitTopLevel);
  return res.ok ? res.stdout : '';
}

function getGitRepoContextFallback(
  realWorkspace: string,
  strict: boolean,
  store: (ctx: GitRepoContext) => GitRepoContext
): GitRepoContext {
  const ancestorGitRoot = findAncestorGitMarker(realWorkspace);
  const insideRes = runGitDetailed(realWorkspace, ['rev-parse', '--is-inside-work-tree']);

  if (!insideRes.ok) {
    const notRepo = /not a git repository/i.test(insideRes.stderr);
    if (strict && (ancestorGitRoot !== undefined || (!notRepo && insideRes.code !== 'ENOENT'))) {
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to inspect Git repository state for workspace: ${insideRes.stderr.trim() || insideRes.code || 'git command failed'}`,
        { workspacePath: realWorkspace, ancestorGitRoot: ancestorGitRoot ?? null }
      );
    }
    if (ancestorGitRoot !== undefined) {
      const realAncestor = resolveRealOrNormalized(ancestorGitRoot);
      return store({
        isGitRepo: false,
        topLevel: realAncestor,
        relPrefix: path.relative(realAncestor, realWorkspace).replace(/\\/g, '/')
      });
    }
    return store({ isGitRepo: false, relPrefix: '' });
  }

  if (insideRes.stdout.trim() !== 'true') {
    return store({ isGitRepo: false, relPrefix: '' });
  }

  const topRes = runGitDetailed(realWorkspace, ['rev-parse', '--show-toplevel']);
  if (!topRes.ok || !topRes.stdout.trim()) {
    if (strict) {
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to resolve Git worktree root: ${topRes.stderr.trim() || 'empty --show-toplevel'}`,
        { workspacePath: realWorkspace }
      );
    }
    return store({ isGitRepo: false, relPrefix: '' });
  }

  const topLevel = resolveRealOrNormalized(topRes.stdout.trim());
  const relPrefix = path.relative(topLevel, realWorkspace).replace(/\\/g, '/');
  const gitDirRes = runGitDetailed(realWorkspace, ['rev-parse', '--git-dir']);
  const gitCommonRes = runGitDetailed(realWorkspace, ['rev-parse', '--git-common-dir']);
  const gitDir =
    gitDirRes.ok && gitDirRes.stdout.trim()
      ? resolveRealOrNormalized(path.resolve(realWorkspace, gitDirRes.stdout.trim()))
      : undefined;
  const gitCommonDir =
    gitCommonRes.ok && gitCommonRes.stdout.trim()
      ? resolveRealOrNormalized(path.resolve(realWorkspace, gitCommonRes.stdout.trim()))
      : undefined;

  return store({
    isGitRepo: true,
    topLevel,
    relPrefix: relPrefix === '.' ? '' : relPrefix,
    gitDir,
    gitCommonDir
  });
}

export function getGitRepoContext(workspacePath: string, strict: boolean): GitRepoContext {
  const realWorkspace = resolveRealOrNormalized(workspacePath);
  const cacheKey = `${realWorkspace}\x00${strict ? '1' : '0'}`;
  const cached = activeGitContextCache?.repoContexts.get(cacheKey);
  if (cached) {
    return cached;
  }
  const store = (ctx: GitRepoContext): GitRepoContext => {
    if (activeGitContextCache) {
      activeGitContextCache.repoContexts.set(cacheKey, ctx);
      if (ctx.isGitRepo || strict) {
        activeGitContextCache.repoContexts.set(`${realWorkspace}\x000`, ctx);
        activeGitContextCache.repoContexts.set(`${realWorkspace}\x001`, ctx);
      }
    }
    return ctx;
  };
  const ancestorGitRoot = findAncestorGitMarker(realWorkspace);
  const combinedRes = runGitDetailed(realWorkspace, [
    'rev-parse',
    '--is-inside-work-tree',
    '--show-toplevel',
    '--git-dir',
    '--git-common-dir'
  ]);

  if (!combinedRes.ok) {
    if (combinedRes.stdout.trim() === 'false' && /must be run in a work tree/i.test(combinedRes.stderr)) {
      return store({ isGitRepo: false, relPrefix: '' });
    }
    const notRepo = /not a git repository/i.test(combinedRes.stderr);
    if (strict && (ancestorGitRoot !== undefined || (!notRepo && combinedRes.code !== 'ENOENT'))) {
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to inspect Git repository state for workspace: ${combinedRes.stderr.trim() || combinedRes.code || 'git command failed'}`,
        { workspacePath: realWorkspace, ancestorGitRoot: ancestorGitRoot ?? null }
      );
    }
    if (ancestorGitRoot !== undefined) {
      const realAncestor = resolveRealOrNormalized(ancestorGitRoot);
      return store({
        isGitRepo: false,
        topLevel: realAncestor,
        relPrefix: path.relative(realAncestor, realWorkspace).replace(/\\/g, '/')
      });
    }
    return store({ isGitRepo: false, relPrefix: '' });
  }

  const lines = combinedRes.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length !== 4) {
    return getGitRepoContextFallback(realWorkspace, strict, store);
  }
  if (lines[0]?.trim() !== 'true') {
    return store({ isGitRepo: false, relPrefix: '' });
  }
  const topRaw = lines[1]?.trim();
  if (!topRaw) {
    if (strict) {
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        'Failed to resolve Git worktree root: empty --show-toplevel',
        { workspacePath: realWorkspace }
      );
    }
    return store({ isGitRepo: false, relPrefix: '' });
  }

  const topLevel = resolveRealOrNormalized(topRaw);
  const relPrefix = path.relative(topLevel, realWorkspace).replace(/\\/g, '/');
  const gitDirRaw = lines[2]?.trim();
  const gitCommonRaw = lines[3]?.trim();
  const gitDir = gitDirRaw
    ? resolveRealOrNormalized(path.resolve(realWorkspace, gitDirRaw))
    : undefined;
  const gitCommonDir = gitCommonRaw
    ? resolveRealOrNormalized(path.resolve(realWorkspace, gitCommonRaw))
    : undefined;

  return store({
    isGitRepo: true,
    topLevel,
    relPrefix: relPrefix === '.' ? '' : relPrefix,
    gitDir,
    gitCommonDir
  });
}

export function findContainingGitRoots(workspacePath: string): {
  isGitRepo: boolean;
  worktreeRoot?: string;
  gitDir?: string;
  gitCommonDir?: string;
  protectedRoots: string[];
} {
  const realWorkspace = resolveRealOrNormalized(workspacePath);
  const ctx = getGitRepoContext(realWorkspace, false);
  const protectedSet = new Set<string>([realWorkspace]);
  if (ctx.topLevel) {
    protectedSet.add(ctx.topLevel);
  }
  if (ctx.gitDir) {
    protectedSet.add(ctx.gitDir);
  }
  if (ctx.gitCommonDir) {
    protectedSet.add(ctx.gitCommonDir);
  }
  const ancestorGitRoot = findAncestorGitMarker(realWorkspace);
  if (ancestorGitRoot) {
    const realAncestor = resolveRealOrNormalized(ancestorGitRoot);
    protectedSet.add(realAncestor);
    const dotGitPath = path.join(realAncestor, '.git');
    try {
      const st = fs.lstatSync(dotGitPath);
      if (st.isDirectory()) {
        protectedSet.add(resolveRealOrNormalized(dotGitPath));
      } else if (st.isFile()) {
        const raw = fs.readFileSync(dotGitPath, 'utf8');
        const match = raw.match(/^gitdir:\s*(.+)$/im);
        if (match && match[1]) {
          protectedSet.add(resolveRealOrNormalized(path.resolve(realAncestor, match[1].trim())));
        }
      }
    } catch {}
  }
  return {
    isGitRepo: ctx.isGitRepo,
    worktreeRoot: ctx.topLevel,
    gitDir: ctx.gitDir,
    gitCommonDir: ctx.gitCommonDir,
    protectedRoots: [...protectedSet]
  };
}

export function toWorkspaceRelativePath(gitRelPath: string, relPrefix: string): string | undefined {
  const normalized = gitRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!relPrefix) {
    return normalized;
  }
  if (normalized === relPrefix) {
    return '.';
  }
  if (normalized.startsWith(`${relPrefix}/`)) {
    return normalized.slice(relPrefix.length + 1);
  }
  return undefined;
}

export function toGitRelativePath(workspaceRelPath: string, relPrefix: string): string {
  const normalized = workspaceRelPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!relPrefix) {
    return normalized;
  }
  if (normalized === '.' || normalized === '') {
    return relPrefix;
  }
  return `${relPrefix}/${normalized}`;
}

export function hashFileLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => sha256Hex(line).slice(0, 16));
}

export function captureGitBaseline(workspacePath: string): GitBaseline {
  const footprint = measureWorkspaceFootprint(workspacePath);
  const gitCtx = getGitRepoContext(workspacePath, false);
  if (!gitCtx.isGitRepo || !gitCtx.topLevel) {
    return {
      isGitRepo: false,
      dirtyFiles: {},
      diskUsageMb: footprint.diskUsageMb,
      capturedAt: new Date().toISOString()
    };
  }

  const headCommit = runGitReadOnly(gitCtx.topLevel, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const statusOutput = runGitPorcelainStatus(gitCtx.topLevel);
  const dirtyFiles: Record<string, string> = {};
  const dirtyFileLineHashes: Record<string, string[]> = {};

  for (const gitRel of parsePorcelainZ(statusOutput)) {
    const full = path.join(gitCtx.topLevel, gitRel);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        const buf = fs.readFileSync(full);
        dirtyFiles[gitRel] = sha256Hex(buf);
        if (!headCommit && stat.size <= 512 * 1024 && isScannableExtension(path.extname(full).toLowerCase())) {
          dirtyFileLineHashes[gitRel] = hashFileLines(buf.toString('utf8'));
        }
      } else {
        dirtyFiles[gitRel] = 'deleted';
      }
    } catch {
      dirtyFiles[gitRel] = 'deleted';
    }
  }

  return {
    isGitRepo: true,
    headCommit,
    dirtyFiles,
    ...(Object.keys(dirtyFileLineHashes).length > 0 ? { dirtyFileLineHashes } : {}),
    diskUsageMb: footprint.diskUsageMb,
    capturedAt: new Date().toISOString()
  };
}

export function getModifiedWorkspaceFiles(workspacePath: string, baseline: GitBaseline): Set<string> | undefined {
  if (!baseline.isGitRepo) {
    return undefined;
  }
  const gitCtx = getGitRepoContext(workspacePath, false);
  if (!gitCtx.isGitRepo || !gitCtx.topLevel) {
    return undefined;
  }
  const changed = new Set<string>();
  const addIfInWorkspace = (gitRel: string): void => {
    const wsRel = toWorkspaceRelativePath(gitRel, gitCtx.relPrefix);
    if (wsRel && wsRel !== '.') {
      changed.add(wsRel);
    }
  };
  const root = gitCtx.topLevel;
  const checkFile = (gitRel: string): void => {
    const full = path.join(root, gitRel);
    try {
      if (!fs.statSync(full).isFile()) return;
      const previous = baseline.dirtyFiles[gitRel];
      if (previous === undefined || previous === 'deleted' || previous !== sha256Hex(fs.readFileSync(full))) {
        addIfInWorkspace(gitRel);
      }
    } catch {}
  };
  const statusOutput = runGitPorcelainStatus(gitCtx.topLevel);
  for (const gitRel of parsePorcelainZ(statusOutput)) {
    checkFile(gitRel);
  }
  if (baseline.headCommit) {
    const diffFromBaselineHead =
      runGitRaw(gitCtx.topLevel, [
        '-c',
        'core.quotepath=false',
        'diff',
        '--name-only',
        '-z',
        baseline.headCommit,
        'HEAD'
      ]) ?? '';
    for (const raw of diffFromBaselineHead.split('\0')) {
      const gitRel = raw.trim().replace(/\\/g, '/');
      if (gitRel) {
        addIfInWorkspace(gitRel);
      }
    }
  } else if (runGitReadOnly(gitCtx.topLevel, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) !== undefined) {
    const trackedFiles = runGitRaw(gitCtx.topLevel, ['-c', 'core.quotepath=false', 'ls-files', '-z']) ?? '';
    for (const raw of trackedFiles.split('\0')) {
      const gitRel = raw.trim().replace(/\\/g, '/');
      if (!gitRel) {
        continue;
      }
      checkFile(gitRel);
    }
  }
  return changed;
}

export function resolveDiffBaseRef(gitTopLevel: string, baseline: GitBaseline): string | undefined {
  if (
    baseline.headCommit &&
    runGitReadOnly(gitTopLevel, ['rev-parse', '--verify', '--quiet', `${baseline.headCommit}^{commit}`]) !==
      undefined
  ) {
    return baseline.headCommit;
  }
  return undefined;
}

export function computeAddedLineNumbersFromLines(oldLines: string[], newLines: string[]): Set<number> | undefined {
  if (oldLines.length * newLines.length > 2_000_000) {
    return undefined;
  }
  const m = oldLines.length;
  const n = newLines.length;
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i -= 1) {
    const oldLine = oldLines[i];
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLine === newLines[j]) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOffset + j] ?? 0;
        const right = dp[rowOffset + j + 1] ?? 0;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }
  const added = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + j + 1] ?? 0)) {
      i += 1;
    } else {
      added.add(j + 1);
      j += 1;
    }
  }
  while (j < n) {
    added.add(j + 1);
    j += 1;
  }
  return added;
}


export function getPreFirstCommitAddedLineNumbers(
  workspacePath: string,
  baseline: GitBaseline,
  relPath: string
): Set<number> | undefined {
  if (!baseline.isGitRepo || baseline.headCommit) {
    return undefined;
  }
  const gitCtx = getGitRepoContext(workspacePath, false);
  if (!gitCtx.isGitRepo || !gitCtx.topLevel) {
    return undefined;
  }
  const gitRel = toGitRelativePath(relPath, gitCtx.relPrefix);
  if (!(gitRel in baseline.dirtyFiles)) {
    return undefined;
  }
  const baselineLineHashes = baseline.dirtyFileLineHashes?.[gitRel];
  if (baselineLineHashes !== undefined) {
    try {
      const currentContent = fs.readFileSync(path.join(gitCtx.topLevel, gitRel), 'utf8');
      return computeAddedLineNumbersFromLines(baselineLineHashes, hashFileLines(currentContent));
    } catch {
      return undefined;
    }
  }
  const baselineContent = baseline.dirtyFileContents?.[gitRel];
  if (baselineContent === undefined) {
    return undefined;
  }
  try {
    const currentContent = fs.readFileSync(path.join(gitCtx.topLevel, gitRel), 'utf8');
    return computeAddedLineNumbersFromLines(baselineContent.split(/\r?\n/), currentContent.split(/\r?\n/));
  } catch {
    return undefined;
  }
}

const DIFF_BATCH_SIZE = 100;

export interface BatchedDiffEntry {
  addedLines: Array<{ line: number; text: string }>;
  removedLines: string[];
}

export interface BatchedDiffResult {
  ok: boolean;
  inBase: Set<string>;
  tracked: Set<string>;
  diffs: Map<string, BatchedDiffEntry>;
  failedPath?: string;
}

function unescapeGitQuotedToken(input: string, start: number): { value: string; nextIndex: number } | undefined {
  if (input[start] !== '"') {
    return undefined;
  }
  const bytes: number[] = [];
  let i = start + 1;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"') {
      return { value: Buffer.from(bytes).toString('utf8'), nextIndex: i + 1 };
    }
    if (ch === '\\') {
      const next = input[i + 1];
      if (next === undefined) {
        return undefined;
      }
      if (next === 'n') {
        bytes.push(0x0a);
        i += 2;
      } else if (next === 'r') {
        bytes.push(0x0d);
        i += 2;
      } else if (next === 't') {
        bytes.push(0x09);
        i += 2;
      } else if (next === 'a') {
        bytes.push(0x07);
        i += 2;
      } else if (next === 'b') {
        bytes.push(0x08);
        i += 2;
      } else if (next === 'f') {
        bytes.push(0x0c);
        i += 2;
      } else if (next === 'v') {
        bytes.push(0x0b);
        i += 2;
      } else if (next === '\\' || next === '"') {
        bytes.push(next.charCodeAt(0));
        i += 2;
      } else if (/^[0-7]{3}$/.test(input.slice(i + 1, i + 4))) {
        bytes.push(Number.parseInt(input.slice(i + 1, i + 4), 8));
        i += 4;
      } else {
        bytes.push(...Buffer.from(next, 'utf8'));
        i += 2;
      }
      continue;
    }
    bytes.push(...Buffer.from(ch ?? '', 'utf8'));
    i += 1;
  }
  return undefined;
}

function parseDiffGitHeaderPath(rest: string): string | undefined {
  if (!rest.startsWith('"')) {
    const k = (rest.length - 5) / 2;
    if (!Number.isInteger(k) || k <= 0) {
      return undefined;
    }
    if (!rest.startsWith('a/') || rest.slice(2 + k, 5 + k) !== ' b/') {
      return undefined;
    }
    const pA = rest.slice(2, 2 + k);
    const pB = rest.slice(5 + k);
    return pA === pB ? pA : undefined;
  }
  const first = unescapeGitQuotedToken(rest, 0);
  if (!first || rest[first.nextIndex] !== ' ') {
    return undefined;
  }
  const second = unescapeGitQuotedToken(rest, first.nextIndex + 1);
  if (!second || second.nextIndex !== rest.length) {
    return undefined;
  }
  if (!first.value.startsWith('a/') || !second.value.startsWith('b/')) {
    return undefined;
  }
  const pA = first.value.slice(2);
  const pB = second.value.slice(2);
  return pA === pB ? pA : undefined;
}

function runPerFileDiffFallback(
  gitTopLevel: string,
  baseRef: string,
  targets: string[],
  diffs: Map<string, BatchedDiffEntry>
): string | undefined {
  for (const gitRel of targets) {
    const single = runGitDetailed(gitTopLevel, [
      '-c',
      'core.quotepath=false',
      'diff',
      '--unified=0',
      '--no-renames',
      '--no-ext-diff',
      baseRef,
      '--',
      gitRel
    ]);
    if (!single.ok) {
      return gitRel;
    }
    diffs.set(gitRel, parseUnifiedZeroDiffLines(single.stdout));
  }
  return undefined;
}

export function batchUnifiedZeroDiffs(
  gitTopLevel: string,
  baseRef: string,
  rawGitRels: string[],
  options: { requireTracked: boolean }
): BatchedDiffResult {
  const uniquePaths = [...new Set(rawGitRels.map((p) => p.replace(/\\/g, '/')))].filter(Boolean);
  const inBase = new Set<string>();
  const tracked = new Set<string>();
  const diffs = new Map<string, BatchedDiffEntry>();

  if (uniquePaths.length === 0) {
    return { ok: true, inBase, tracked, diffs };
  }

  for (let offset = 0; offset < uniquePaths.length; offset += DIFF_BATCH_SIZE) {
    const batch = uniquePaths.slice(offset, offset + DIFF_BATCH_SIZE);
    const batchSet = new Set(batch);
    const lsTreeRes = runGitDetailed(gitTopLevel, [
      '-c',
      'core.quotepath=false',
      'ls-tree',
      '-r',
      '--name-only',
      '-z',
      baseRef,
      '--',
      ...batch
    ]);
    if (!lsTreeRes.ok) {
      return { ok: false, inBase, tracked, diffs, failedPath: batch[0] };
    }
    const batchInBase: string[] = [];
    for (const raw of lsTreeRes.stdout.split('\0')) {
      const entry = raw.replace(/\\/g, '/');
      if (entry && batchSet.has(entry)) {
        inBase.add(entry);
        batchInBase.push(entry);
      }
    }
    if (batchInBase.length === 0) {
      continue;
    }

    let batchTargets: string[];
    if (options.requireTracked) {
      const inBaseSet = new Set(batchInBase);
      const lsFilesRes = runGitDetailed(gitTopLevel, [
        '-c',
        'core.quotepath=false',
        'ls-files',
        '-z',
        '--',
        ...batchInBase
      ]);
      if (!lsFilesRes.ok) {
        return { ok: false, inBase, tracked, diffs, failedPath: batchInBase[0] };
      }
      batchTargets = [];
      for (const raw of lsFilesRes.stdout.split('\0')) {
        const entry = raw.replace(/\\/g, '/');
        if (entry && inBaseSet.has(entry)) {
          tracked.add(entry);
          batchTargets.push(entry);
        }
      }
    } else {
      batchTargets = batchInBase;
    }

    if (batchTargets.length === 0) {
      continue;
    }

    for (const gitRel of batchTargets) {
      diffs.set(gitRel, { addedLines: [], removedLines: [] });
    }

    const diffRes = runGitDetailed(
      gitTopLevel,
      [
        '-c',
        'core.quotepath=false',
        'diff',
        '--unified=0',
        '--no-renames',
        '--no-ext-diff',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        baseRef,
        '--',
        ...batchTargets
      ],
      64 * 1024 * 1024
    );

    if (!diffRes.ok) {
      if (diffRes.code === 'ENOBUFS') {
        const failedPath = runPerFileDiffFallback(gitTopLevel, baseRef, batchTargets, diffs);
        if (failedPath !== undefined) {
          return { ok: false, inBase, tracked, diffs, failedPath };
        }
        continue;
      }
      return { ok: false, inBase, tracked, diffs, failedPath: batchTargets[0] };
    }

    let currentEntry: BatchedDiffEntry | undefined;
    let inHunk = false;
    let nextNewLine = 1;
    let hadUnparsedHeader = false;
    for (const rawLine of diffRes.stdout.split(/\r?\n/)) {
      if (rawLine.startsWith('diff --git ')) {
        inHunk = false;
        const parsedPath = parseDiffGitHeaderPath(rawLine.slice('diff --git '.length));
        if (!parsedPath || !diffs.has(parsedPath)) {
          hadUnparsedHeader = true;
          break;
        }
        currentEntry = diffs.get(parsedPath);
        continue;
      }
      if (!currentEntry) {
        continue;
      }
      const hunkMatch = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      if (hunkMatch && hunkMatch[1]) {
        inHunk = true;
        nextNewLine = Number.parseInt(hunkMatch[1], 10);
        continue;
      }
      if (!inHunk) {
        continue;
      }
      if (rawLine.startsWith('+')) {
        currentEntry.addedLines.push({ line: nextNewLine, text: rawLine.slice(1) });
        nextNewLine += 1;
      } else if (rawLine.startsWith('-')) {
        currentEntry.removedLines.push(rawLine.slice(1));
      } else if (rawLine.startsWith(' ')) {
        nextNewLine += 1;
      }
    }

    if (hadUnparsedHeader) {
      for (const gitRel of batchTargets) {
        diffs.set(gitRel, { addedLines: [], removedLines: [] });
      }
      const failedPath = runPerFileDiffFallback(gitTopLevel, baseRef, batchTargets, diffs);
      if (failedPath !== undefined) {
        return { ok: false, inBase, tracked, diffs, failedPath };
      }
    }
  }

  return { ok: true, inBase, tracked, diffs };
}

export interface DiffFileDetails {
  relPath: string;
  addedLines: Array<{ line: number; text: string }>;
  removedLines: string[];
}

export interface ChangedDiffDetails {
  changedFiles: DiffFileDetails[];
  deletedFiles: string[];
}

function parseUnifiedZeroDiffLines(diffOutput: string): {
  addedLines: Array<{ line: number; text: string }>;
  removedLines: string[];
} {
  const addedLines: Array<{ line: number; text: string }> = [];
  const removedLines: string[] = [];
  let inHunk = false;
  let nextNewLine = 1;
  for (const rawLine of diffOutput.split(/\r?\n/)) {
    const hunkMatch = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch && hunkMatch[1]) {
      inHunk = true;
      nextNewLine = Number.parseInt(hunkMatch[1], 10);
      continue;
    }
    if (!inHunk) {
      continue;
    }
    if (rawLine.startsWith('+')) {
      addedLines.push({ line: nextNewLine, text: rawLine.slice(1) });
      nextNewLine += 1;
    } else if (rawLine.startsWith('-')) {
      removedLines.push(rawLine.slice(1));
    } else if (rawLine.startsWith(' ')) {
      nextNewLine += 1;
    }
  }
  return { addedLines, removedLines };
}

export function resolveStandaloneBaseCommit(
  workspacePath: string,
  gitCtx: GitRepoContext,
  manifest: { baseRef?: string; changedFiles?: string[] } | undefined
): { resolvedBaseRef?: string; unresolvedExplicitBaseRef?: string } {
  if (!gitCtx.isGitRepo || !gitCtx.topLevel) {
    return {};
  }
  const manifestChanged = (manifest?.changedFiles ?? [])
    .map((p) => normalizeRepoPath(workspacePath, p))
    .filter((p) => !p.startsWith('..') && p !== '.');
  if (manifest?.baseRef) {
    const verified = runGitReadOnly(gitCtx.topLevel, [
      'rev-parse',
      '--verify',
      '--quiet',
      `${manifest.baseRef}^{commit}`
    ]);
    if (!verified) {
      return { unresolvedExplicitBaseRef: manifest.baseRef };
    }
    return { resolvedBaseRef: verified };
  }
  const headCommit = runGitReadOnly(gitCtx.topLevel, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (!headCommit) {
    return {};
  }
  const statusOut = runGitPorcelainStatus(gitCtx.topLevel);
  const dirtyEntries = parsePorcelainZ(statusOut);
  if (dirtyEntries.length > 0) {
    return { resolvedBaseRef: headCommit };
  }
  if (manifestChanged.length > 0) {
    const parentCommit = runGitReadOnly(gitCtx.topLevel, [
      'rev-parse',
      '--verify',
      '--quiet',
      'HEAD~1^{commit}'
    ]);
    if (parentCommit) {
      const committedDiffRaw =
        runGitRaw(gitCtx.topLevel, ['-c', 'core.quotepath=false', 'diff', '--name-only', '-z', parentCommit, 'HEAD']) ??
        '';
      const committedFiles = new Set(
        committedDiffRaw
          .split('\0')
          .map((raw) => raw.trim().replace(/\\/g, '/'))
          .filter(Boolean)
          .map((gitRel) => toWorkspaceRelativePath(gitRel, gitCtx.relPrefix))
          .filter((rel): rel is string => Boolean(rel && rel !== '.'))
      );
      if (manifestChanged.some((rel) => committedFiles.has(rel))) {
        return { resolvedBaseRef: parentCommit };
      }
    }
  }
  return { resolvedBaseRef: headCommit };
}

export function collectChangedDiffDetails(
  workspacePath: string,
  baseline: GitBaseline,
  scope: 'build' | 'standalone',
  manifest: { baseRef?: string; changedFiles?: string[] } | undefined,
  targetFiles?: string[]
): ChangedDiffDetails {
  return runWithGitContextCache(() => {
    const gitCtx = getGitRepoContext(workspacePath, false);
    const changedFiles: DiffFileDetails[] = [];
    const deletedSet = new Set<string>();
    const allowedTargets =
      targetFiles && targetFiles.length > 0
        ? new Set(targetFiles.map((p) => normalizeRepoPath(workspacePath, p)).filter((p) => !p.startsWith('..') && p !== '.'))
        : undefined;
    const manifestChanged = (manifest?.changedFiles ?? [])
      .map((p) => normalizeRepoPath(workspacePath, p))
      .filter((p) => !p.startsWith('..') && p !== '.');

    const readAllAddedLines = (relPath: string): Array<{ line: number; text: string }> | undefined => {
      const fullPath = path.join(workspacePath, relPath);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
          return undefined;
        }
        return fs
          .readFileSync(fullPath, 'utf8')
          .split(/\r?\n/)
          .map((text, idx) => ({ line: idx + 1, text }));
      } catch {
        return undefined;
      }
    };

    if (!gitCtx.isGitRepo || !gitCtx.topLevel) {
      const candidates = allowedTargets ? [...allowedTargets] : manifestChanged;
      for (const relPath of [...new Set(candidates)].sort()) {
        const addedLines = readAllAddedLines(relPath);
        if (addedLines && addedLines.length > 0) {
          changedFiles.push({ relPath, addedLines, removedLines: [] });
        }
      }
      return { changedFiles, deletedFiles: [] };
    }

    const resolvedBaseRef =
      scope === 'standalone'
        ? resolveStandaloneBaseCommit(workspacePath, gitCtx, manifest).resolvedBaseRef
        : resolveDiffBaseRef(gitCtx.topLevel, baseline);

    const candidateSet = new Set<string>();
    if (allowedTargets) {
      for (const rel of allowedTargets) {
        candidateSet.add(rel);
      }
    } else {
      if (resolvedBaseRef) {
        const diffRaw =
          runGitRaw(gitCtx.topLevel, ['-c', 'core.quotepath=false', 'diff', '--name-only', '-z', resolvedBaseRef]) ?? '';
        for (const raw of diffRaw.split('\0')) {
          const gitRel = raw.trim().replace(/\\/g, '/');
          if (!gitRel) {
            continue;
          }
          const wsRel = toWorkspaceRelativePath(gitRel, gitCtx.relPrefix);
          if (wsRel && wsRel !== '.') {
            candidateSet.add(wsRel);
          }
        }
      }
      const statusRaw = runGitPorcelainStatus(gitCtx.topLevel);
      for (const gitRel of parsePorcelainZ(statusRaw)) {
        const wsRel = toWorkspaceRelativePath(gitRel, gitCtx.relPrefix);
        if (wsRel && wsRel !== '.') {
          candidateSet.add(wsRel);
        }
      }
      for (const rel of manifestChanged) {
        candidateSet.add(rel);
      }
    }

    if (resolvedBaseRef) {
      const deletedRaw =
        runGitRaw(gitCtx.topLevel, [
          '-c',
          'core.quotepath=false',
          'diff',
          '--name-only',
          '--diff-filter=D',
          '-z',
          resolvedBaseRef
        ]) ?? '';
      for (const raw of deletedRaw.split('\0')) {
        const gitRel = raw.trim().replace(/\\/g, '/');
        if (!gitRel) {
          continue;
        }
        if (scope === 'build' && baseline.isGitRepo && baseline.dirtyFiles[gitRel] === 'deleted') {
          continue;
        }
        const wsRel = toWorkspaceRelativePath(gitRel, gitCtx.relPrefix);
        if (wsRel && wsRel !== '.' && (!allowedTargets || allowedTargets.has(wsRel))) {
          deletedSet.add(wsRel);
        }
      }
    }

    const existingItems: Array<{ relPath: string; fullPath: string; gitRel: string }> = [];
    for (const relPath of [...candidateSet].sort()) {
      if (deletedSet.has(relPath)) {
        continue;
      }
      const fullPath = path.join(workspacePath, relPath);
      if (!fs.existsSync(fullPath)) {
        continue;
      }
      try {
        if (!fs.statSync(fullPath).isFile()) {
          continue;
        }
      } catch {
        continue;
      }
      const gitRel = toGitRelativePath(relPath, gitCtx.relPrefix);
      if (scope === 'build' && baseline.isGitRepo && gitRel in baseline.dirtyFiles) {
        try {
          const currentHash = sha256Hex(fs.readFileSync(fullPath));
          if (baseline.dirtyFiles[gitRel] === currentHash) {
            continue;
          }
        } catch {
          continue;
        }
      }
      existingItems.push({ relPath, fullPath, gitRel });
    }

    const batched =
      resolvedBaseRef && existingItems.length > 0
        ? batchUnifiedZeroDiffs(
            gitCtx.topLevel,
            resolvedBaseRef,
            existingItems.map((item) => item.gitRel),
            { requireTracked: false }
          )
        : undefined;

    for (const item of existingItems) {
      if (resolvedBaseRef) {
        if (batched?.ok && batched.inBase.has(item.gitRel)) {
          const parsed = batched.diffs.get(item.gitRel);
          if (parsed && (parsed.addedLines.length > 0 || parsed.removedLines.length > 0)) {
            changedFiles.push({
              relPath: item.relPath,
              addedLines: parsed.addedLines,
              removedLines: parsed.removedLines
            });
          }
          continue;
        }
      } else if (scope === 'build' && item.gitRel in baseline.dirtyFiles) {
        const baselineLineHashes = baseline.dirtyFileLineHashes?.[item.gitRel];
        if (baselineLineHashes !== undefined) {
          const allLines = readAllAddedLines(item.relPath);
          if (allLines) {
            const addedNums = computeAddedLineNumbersFromLines(
              baselineLineHashes,
              allLines.map((entry) => sha256Hex(entry.text).slice(0, 16))
            );
            const filtered = addedNums ? allLines.filter((entry) => addedNums.has(entry.line)) : allLines;
            if (filtered.length > 0) {
              changedFiles.push({ relPath: item.relPath, addedLines: filtered, removedLines: [] });
            }
            continue;
          }
        }
      }
      const allLines = readAllAddedLines(item.relPath);
      if (allLines && allLines.length > 0) {
        changedFiles.push({ relPath: item.relPath, addedLines: allLines, removedLines: [] });
      }
    }

    return {
      changedFiles,
      deletedFiles: [...deletedSet].sort()
    };
  });
}

export function normalizeRepoPath(workspacePath: string, inputPath: string): string {
  const resolved = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(workspacePath, inputPath);
  const relative = path.relative(workspacePath, resolved).replace(/\\/g, '/');
  if (relative === '' || relative === '.') {
    return '.';
  }
  return relative.replace(/\/+$/, '');
}

export function diffGitTrees(
  gitWorktreeRoot: string,
  priorHeadTree: string | undefined,
  currentHeadTree: string | undefined
): { ok: boolean; paths: string[]; reason?: string } {
  if (priorHeadTree === currentHeadTree) {
    return { ok: true, paths: [] };
  }
  if (priorHeadTree && currentHeadTree) {
    const res = runGitDetailed(gitWorktreeRoot, [
      '-c',
      'core.quotepath=false',
      'diff-tree',
      '-r',
      '--no-commit-id',
      '--name-only',
      '--no-renames',
      '-z',
      priorHeadTree,
      currentHeadTree
    ]);
    if (!res.ok) {
      return { ok: false, paths: [], reason: res.stderr.trim() || 'git diff-tree failed' };
    }
    return {
      ok: true,
      paths: res.stdout.split('\0').filter((entry) => entry.length > 0)
    };
  }
  const treeRef = currentHeadTree ?? priorHeadTree;
  if (!treeRef) {
    return { ok: true, paths: [] };
  }
  const res = runGitDetailed(gitWorktreeRoot, [
    '-c',
    'core.quotepath=false',
    'ls-tree',
    '-r',
    '--name-only',
    '-z',
    treeRef
  ]);
  if (!res.ok) {
    return { ok: false, paths: [], reason: res.stderr.trim() || 'git ls-tree failed' };
  }
  return {
    ok: true,
    paths: res.stdout.split('\0').filter((entry) => entry.length > 0)
  };
}

function normalizeOverlapKey(inputPath: string): string {
  const slashes = inputPath.replace(/\\/g, '/');
  const cleaned = slashes === '/' || /^[A-Za-z]:\/$/.test(slashes)
    ? slashes
    : slashes.replace(/\/+$/, '') || '.';
  return process.platform === 'darwin' || process.platform === 'win32'
    ? cleaned.toLowerCase()
    : cleaned;
}

function isInsideRelativeKey(key: string): boolean {
  return key !== '..' && !key.startsWith('../') && !key.startsWith('/') && !/^[a-z]:/i.test(key);
}

function overlapKeysMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a === '.') return isInsideRelativeKey(b);
  if (b === '.') return isInsideRelativeKey(a);
  const aPrefix = a.endsWith('/') ? a : `${a}/`;
  const bPrefix = b.endsWith('/') ? b : `${b}/`;
  return b.startsWith(aPrefix) || a.startsWith(bPrefix);
}

export function createPathOverlapCheck(workspacePath: string): (a: string, b: string) => boolean {
  const keys = new Map<string, { raw: string; real?: string }>();
  let realWorkspace: string | undefined;

  function keysFor(input: string) {
    let entry = keys.get(input);
    if (!entry) {
      entry = { raw: normalizeOverlapKey(input) };
      keys.set(input, entry);
    }
    return entry;
  }

  function resolveKey(input: string): string {
    realWorkspace ??= resolveRealOrNormalized(workspacePath);
    const resolved = resolveRealOrNormalized(path.resolve(realWorkspace, input));
    return normalizeOverlapKey(resolved);
  }

  return (a, b) => {
    const left = keysFor(a);
    const right = keysFor(b);
    if (overlapKeysMatch(left.raw, right.raw)) {
      return true;
    }
    try {
      left.real ??= resolveKey(a);
      right.real ??= resolveKey(b);
      return overlapKeysMatch(left.real, right.real);
    } catch {
      return false;
    }
  };
}

export function pathsOverlap(a: string, b: string, workspacePath?: string): boolean {
  if (!workspacePath) {
    return overlapKeysMatch(normalizeOverlapKey(a), normalizeOverlapKey(b));
  }
  return createPathOverlapCheck(workspacePath)(a, b);
}
