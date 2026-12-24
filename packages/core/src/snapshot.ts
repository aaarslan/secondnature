import fs from 'node:fs';
import path from 'node:path';
import {
  IGNORED_SCAN_DIRS,
  MAX_ARTIFACT_DIR_DEPTH,
  MAX_SYMLINK_DEPTH,
  getGitRepoContext,
  parsePorcelainZ,
  posixExecModeSuffix,
  realpathNativeSafe,
  runGitDetailed,
  runGitPorcelainStatusDetailed,
  sha256Hex
} from './git-workspace.js';
import { ArtifactIssue, DeliverySnapshot, SecondnatureError } from './types.js';

export function hashWorkspacePathForDigest(targetPath: string): string {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(targetPath);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return 'missing';
    }
    throw new SecondnatureError(
      'SNAPSHOT_FAILED',
      `Failed to inspect workspace path for digest: ${targetPath} (${err.code ?? err.message})`,
      { targetPath, errno: err.code ?? null }
    );
  }

  if (lstat.isSymbolicLink()) {
    try {
      const linkTarget = fs.readlinkSync(targetPath);
      const targetOutcome = hashReadableArtifactTarget(targetPath, new Set());
      return targetOutcome.ok
        ? `symlink:${linkTarget}->${targetOutcome.hash}`
        : `symlink:${linkTarget}->invalid:${targetOutcome.code}`;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to read symbolic link during snapshot: ${targetPath} (${err.code ?? err.message})`,
        { targetPath, errno: err.code ?? null }
      );
    }
  }

  if (lstat.isFile()) {
    try {
      return `file:${sha256Hex(fs.readFileSync(targetPath))}${posixExecModeSuffix(lstat.mode)}`;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to read file during workspace snapshot: ${targetPath} (${err.code ?? err.message})`,
        { targetPath, errno: err.code ?? null }
      );
    }
  }

  if (lstat.isDirectory()) {
    const entries: string[] = [];
    const walk = (dir: string): void => {
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        throw new SecondnatureError(
          'SNAPSHOT_FAILED',
          `Failed to list directory during workspace snapshot: ${dir} (${err.code ?? err.message})`,
          { targetPath: dir, errno: err.code ?? null }
        );
      }
      for (const child of children) {
        if (child.name === '.git' || child.name === '.DS_Store') {
          continue;
        }
        const full = path.join(dir, child.name);
        const rel = path.relative(targetPath, full).replace(/\\/g, '/');
        if (child.isSymbolicLink()) {
          try {
            const linkTarget = fs.readlinkSync(full);
            const targetOutcome = hashReadableArtifactTarget(full, new Set());
            const suffix = targetOutcome.ok ? targetOutcome.hash : `invalid:${targetOutcome.code}`;
            entries.push(`${rel}:symlink:${linkTarget}->${suffix}`);
          } catch (error) {
            const err = error as NodeJS.ErrnoException;
            throw new SecondnatureError(
              'SNAPSHOT_FAILED',
              `Failed to read symbolic link during snapshot: ${full} (${err.code ?? err.message})`,
              { targetPath: full, errno: err.code ?? null }
            );
          }
        } else if (child.isDirectory()) {
          entries.push(`${rel}:dir`);
          walk(full);
        } else if (child.isFile()) {
          try {
            const childStat = fs.lstatSync(full);
            entries.push(`${rel}:file:${sha256Hex(fs.readFileSync(full))}${posixExecModeSuffix(childStat.mode)}`);
          } catch (error) {
            const err = error as NodeJS.ErrnoException;
            throw new SecondnatureError(
              'SNAPSHOT_FAILED',
              `Failed to read file during snapshot: ${full} (${err.code ?? err.message})`,
              { targetPath: full, errno: err.code ?? null }
            );
          }
        }
      }
    };
    walk(targetPath);
    return `dir:${sha256Hex(entries.join('\n'))}`;
  }

  return 'other';
}

type ArtifactHashOutcome =
  | { ok: true; hash: string }
  | { ok: false; code: ArtifactIssue['code']; reason: string };

function hashReadableArtifactTarget(
  targetPath: string,
  visitedRealDirs: Set<string>,
  dirDepth = 0,
  symlinkDepth = 0
): ArtifactHashOutcome {
  if (symlinkDepth > MAX_SYMLINK_DEPTH) {
    return {
      ok: false,
      code: 'ARTIFACT_BROKEN_SYMLINK',
      reason: `symbolic link loop or depth limit exceeded (${MAX_SYMLINK_DEPTH})`
    };
  }
  if (dirDepth > MAX_ARTIFACT_DIR_DEPTH) {
    return {
      ok: false,
      code: 'ARTIFACT_DEPTH_LIMIT_EXCEEDED',
      reason: `directory nesting depth exceeds maximum traversal limit (${MAX_ARTIFACT_DIR_DEPTH})`
    };
  }
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(targetPath);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return { ok: false, code: 'ARTIFACT_MISSING', reason: 'artifact does not exist' };
    }
    return {
      ok: false,
      code: 'ARTIFACT_UNREADABLE',
      reason: `unable to stat artifact (${err.code ?? err.message})`
    };
  }

  if (lstat.isSymbolicLink()) {
    let linkTarget: string;
    try {
      linkTarget = fs.readlinkSync(targetPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      return {
        ok: false,
        code: 'ARTIFACT_UNREADABLE',
        reason: `unable to read symlink (${err.code ?? err.message})`
      };
    }
    let resolvedReal: string;
    try {
      fs.statSync(targetPath);
      resolvedReal = realpathNativeSafe(targetPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT' || err.code === 'ELOOP' || err.code === 'ENOTDIR') {
        return {
          ok: false,
          code: 'ARTIFACT_BROKEN_SYMLINK',
          reason: `broken symbolic link (${linkTarget})`
        };
      }
      return {
        ok: false,
        code: 'ARTIFACT_UNREADABLE',
        reason: `unreadable symbolic link target (${err.code ?? err.message})`
      };
    }
    if (visitedRealDirs.has(resolvedReal)) {
      return { ok: false, code: 'ARTIFACT_BROKEN_SYMLINK', reason: `cyclic symbolic link (${linkTarget})` };
    }
    const nextVisited = new Set(visitedRealDirs);
    const targetOutcome = hashReadableArtifactTarget(resolvedReal, nextVisited, dirDepth, symlinkDepth + 1);
    if (!targetOutcome.ok) {
      return targetOutcome;
    }
    return { ok: true, hash: `symlink(${linkTarget})->${targetOutcome.hash}` };
  }

  if (lstat.isFile()) {
    try {
      return {
        ok: true,
        hash: `file:${sha256Hex(fs.readFileSync(targetPath))}${posixExecModeSuffix(lstat.mode)}`
      };
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      return {
        ok: false,
        code: 'ARTIFACT_UNREADABLE',
        reason: `unable to read file (${err.code ?? err.message})`
      };
    }
  }

  if (lstat.isDirectory()) {
    let realDir: string;
    try {
      realDir = realpathNativeSafe(targetPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      return {
        ok: false,
        code: 'ARTIFACT_UNREADABLE',
        reason: `unable to resolve directory (${err.code ?? err.message})`
      };
    }
    if (visitedRealDirs.has(realDir)) {
      return { ok: false, code: 'ARTIFACT_BROKEN_SYMLINK', reason: 'cyclic directory reference' };
    }
    const nextVisited = new Set(visitedRealDirs);
    nextVisited.add(realDir);

    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(targetPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      return {
        ok: false,
        code: 'ARTIFACT_UNREADABLE',
        reason: `unable to read directory (${err.code ?? err.message})`
      };
    }

    const entries: string[] = [];
    for (const child of children) {
      const childPath = path.join(targetPath, child.name);
      const outcome = hashReadableArtifactTarget(childPath, nextVisited, dirDepth + 1, symlinkDepth);
      if (!outcome.ok) {
        return {
          ok: false,
          code: outcome.code,
          reason: `${child.name}: ${outcome.reason}`
        };
      }
      entries.push(`${child.name}:${outcome.hash}`);
    }
    return { ok: true, hash: `dir:${sha256Hex(entries.join('\n'))}` };
  }

  return { ok: false, code: 'ARTIFACT_UNSUPPORTED_TYPE', reason: 'artifact is not a regular file or directory' };
}

function hashDeclaredArtifacts(
  workspacePath: string,
  rawPaths: string[]
): { artifactHashes: Record<string, string>; artifactIssues: ArtifactIssue[] } {
  const entries = new Map<string, string>();
  const issues: ArtifactIssue[] = [];

  for (const raw of rawPaths) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
    const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
    const key = rel === '' ? '.' : rel.startsWith('..') || path.isAbsolute(rel) ? resolved : rel;
    const outcome = hashReadableArtifactTarget(resolved, new Set());
    if (outcome.ok) {
      entries.set(key, outcome.hash);
    } else {
      issues.push({
        path: trimmed,
        resolvedPath: resolved,
        code: outcome.code,
        reason: outcome.reason
      });
      entries.set(key, `invalid:${outcome.code}:${outcome.reason}`);
    }
  }

  const sorted: Record<string, string> = {};
  for (const key of [...entries.keys()].sort()) {
    sorted[key] = entries.get(key) as string;
  }
  return { artifactHashes: sorted, artifactIssues: issues };
}

function collectNonGitWorkspaceFileHashes(workspacePath: string): Record<string, string> {
  const root = path.resolve(workspacePath);
  const hashes: Record<string, string> = {};
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to read workspace directory during snapshot: ${dir} (${err.code ?? err.message})`,
        { dir, errno: err.code ?? null }
      );
    }
    for (const entry of entries) {
      if (entry.name === '.DS_Store') {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      const rel = path.relative(root, fullPath).replace(/\\/g, '/');
      if (entry.isSymbolicLink()) {
        hashes[rel] = hashWorkspacePathForDigest(fullPath);
        continue;
      }
      if (entry.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(entry.name)) {
          continue;
        }
        hashes[`${rel}/`] = 'dir';
        walk(fullPath);
        continue;
      }
      if (entry.isFile()) {
        hashes[rel] = hashWorkspacePathForDigest(fullPath);
      }
    }
  };
  walk(root);
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(hashes).sort()) {
    sorted[key] = hashes[key] as string;
  }
  return sorted;
}

function hashDeclaredChangedPaths(workspacePath: string, rawPaths: string[]): Record<string, string> {
  const entries = new Map<string, string>();
  for (const raw of rawPaths) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
    const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
    const key = rel === '' ? '.' : rel.startsWith('..') || path.isAbsolute(rel) ? resolved : rel;
    entries.set(key, hashWorkspacePathForDigest(resolved));
  }
  const sorted: Record<string, string> = {};
  for (const key of [...entries.keys()].sort()) {
    sorted[key] = entries.get(key) as string;
  }
  return sorted;
}

export function captureDeliverySnapshot(
  workspacePath: string,
  changedFiles: string[] = [],
  artifactPaths: string[] = []
): DeliverySnapshot {
  const capturedAt = new Date().toISOString();
  const { artifactHashes, artifactIssues } = hashDeclaredArtifacts(workspacePath, artifactPaths);
  const declaredChangedHashes = hashDeclaredChangedPaths(workspacePath, changedFiles);
  const artifactDigest = sha256Hex(JSON.stringify(artifactHashes));
  const gitCtx = getGitRepoContext(workspacePath, true);

  if (gitCtx.isGitRepo && gitCtx.topLevel) {
    const headRes = runGitDetailed(gitCtx.topLevel, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    let gitHead: string | undefined;
    let headTree: string | undefined;
    if (headRes.ok && headRes.stdout.trim()) {
      gitHead = headRes.stdout.trim();
      const treeRes = runGitDetailed(gitCtx.topLevel, ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}']);
      if (!treeRes.ok || !treeRes.stdout.trim()) {
        throw new SecondnatureError(
          'SNAPSHOT_FAILED',
          `Failed to resolve Git HEAD tree: ${treeRes.stderr.trim() || 'missing tree'}`,
          { gitWorktreeRoot: gitCtx.topLevel }
        );
      }
      headTree = treeRes.stdout.trim();
    } else {
      const symbolicRes = runGitDetailed(gitCtx.topLevel, ['symbolic-ref', '--quiet', 'HEAD']);
      if (!symbolicRes.ok) {
        throw new SecondnatureError(
          'SNAPSHOT_FAILED',
          `Failed to inspect Git HEAD state: ${headRes.stderr.trim() || symbolicRes.stderr.trim() || 'corrupt HEAD'}`,
          { gitWorktreeRoot: gitCtx.topLevel }
        );
      }
    }

    const statusRes = runGitPorcelainStatusDetailed(gitCtx.topLevel);
    if (!statusRes.ok) {
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to capture Git working-tree status: ${statusRes.stderr.trim() || 'git status failed'}`,
        { gitWorktreeRoot: gitCtx.topLevel }
      );
    }

    const indexRes = gitHead
      ? runGitDetailed(gitCtx.topLevel, [
          '-c',
          'core.quotepath=false',
          'diff',
          '--cached',
          '--raw',
          '--no-renames',
          '-z'
        ])
      : runGitDetailed(gitCtx.topLevel, ['-c', 'core.quotepath=false', 'ls-files', '--stage', '-z']);
    if (!indexRes.ok) {
      throw new SecondnatureError(
        'SNAPSHOT_FAILED',
        `Failed to capture Git index state: ${indexRes.stderr.trim() || 'git index inspection failed'}`,
        { gitWorktreeRoot: gitCtx.topLevel }
      );
    }

    const statusRaw = statusRes.stdout;
    const indexRaw = indexRes.stdout;
    const dirtyPaths = parsePorcelainZ(statusRaw);
    const dirtyFileHashes: Record<string, string> = {};
    for (const gitRel of dirtyPaths) {
      dirtyFileHashes[gitRel] = hashWorkspacePathForDigest(path.join(gitCtx.topLevel, gitRel));
    }
    const stagedIndexEntries: Record<string, string> = {};
    if (indexRaw) {
      const tokens = indexRaw.split('\0');
      if (gitHead) {
        for (let i = 0; i + 1 < tokens.length; i += 2) {
          const meta = tokens[i];
          const gitRel = tokens[i + 1];
          if (meta && gitRel) {
            stagedIndexEntries[gitRel] = meta;
          }
        }
      } else {
        for (const entry of tokens) {
          const tabIdx = entry.indexOf('\t');
          if (tabIdx > 0) {
            const meta = entry.slice(0, tabIdx);
            const gitRel = entry.slice(tabIdx + 1);
            if (gitRel) {
              stagedIndexEntries[gitRel] = meta;
            }
          }
        }
      }
    }
    const digest = sha256Hex(
      JSON.stringify({
        mode: 'git',
        workspaceSubpath: gitCtx.relPrefix,
        gitHead: gitHead ?? null,
        headTree: headTree ?? null,
        statusHash: sha256Hex(statusRaw),
        indexHash: sha256Hex(indexRaw),
        dirtyFileHashes,
        declaredChangedHashes,
        artifactHashes
      })
    );
    return {
      digest,
      artifactDigest,
      isGitRepo: true,
      gitWorktreeRoot: gitCtx.topLevel,
      workspaceSubpath: gitCtx.relPrefix,
      gitHead,
      headTree,
      dirty: dirtyPaths.length > 0,
      dirtyPaths,
      dirtyFileHashes,
      stagedIndexEntries,
      declaredChangedHashes,
      artifactHashes,
      artifactIssues,
      capturedAt
    };
  }

  const workspaceFileHashes = collectNonGitWorkspaceFileHashes(workspacePath);
  const digest = sha256Hex(
    JSON.stringify({
      mode: 'filesystem',
      workspaceFileHashes,
      declaredChangedHashes,
      artifactHashes
    })
  );
  return {
    digest,
    artifactDigest,
    isGitRepo: false,
    dirty: false,
    dirtyPaths: [],
    workspaceFileHashes,
    declaredChangedHashes,
    artifactHashes,
    artifactIssues,
    capturedAt
  };
}
