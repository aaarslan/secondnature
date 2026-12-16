import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CommentPolicy, CommentViolation, GitBaseline, HygieneReport } from './types.js';

const C_STYLE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.swift',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.kts',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.dart',
  '.css',
  '.scss',
  '.less',
  '.php'
]);

const HASH_STYLE_EXTENSIONS = new Set([
  '.py',
  '.sh',
  '.bash',
  '.zsh',
  '.rb',
  '.yaml',
  '.yml',
  '.toml',
  '.r'
]);

const HTML_STYLE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xml',
  '.svg',
  '.vue',
  '.svelte'
]);

const DASH_STYLE_EXTENSIONS = new Set(['.sql', '.lua']);

const IGNORED_SCAN_DIRS = new Set([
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

const MANDATORY_DIRECTIVE_PATTERNS: RegExp[] = [
  /SPDX-License-Identifier:/i,
  /\bCopyright\b/i,
  /\bLicensed under\b/i,
  /\bMIT License\b/i,
  /\bApache License\b/i,
  /@ts-expect-error\b/,
  /@ts-ignore\b/,
  /@ts-nocheck\b/,
  /@ts-check\b/,
  /\beslint-(?:disable|enable)/,
  /\bbiome-ignore\b/,
  /\bprettier-ignore\b/,
  /\bvite-ignore\b/,
  /\bwebpack(?:ChunkName|Ignore)\b/,
  /\b(?:c8|v8|istanbul)\s+ignore\b/,
  /^\s*\/\/\/\s*<reference\b/,
  /#pragma\b/,
  /\bNOLINT\b/,
  /\btype:\s*ignore\b/,
  /\bnoqa\b/,
  /\bruff:/,
  /\bpylint:/,
  /\bfmt:\s*(?:off|on)\b/,
  /\bswiftlint:/,
  /\bnoinspection\b/,
  /\bgo:(?:generate|embed|build)\b/,
  /\+build\b/,
  /sourceMappingURL=/
];

function isMandatoryDirective(commentText: string, lineNumber: number): boolean {
  if (lineNumber === 1 && commentText.startsWith('#!')) {
    return true;
  }
  return MANDATORY_DIRECTIVE_PATTERNS.some((pattern) => pattern.test(commentText));
}

function canPrecedingCharStartRegex(prevChar: string, prevWord: string): boolean {
  if (prevChar === '' || '([=:,!&|?{};\n~+-*%^<>'.includes(prevChar)) {
    return true;
  }
  return (
    prevWord === 'return' ||
    prevWord === 'case' ||
    prevWord === 'throw' ||
    prevWord === 'in' ||
    prevWord === 'of' ||
    prevWord === 'typeof' ||
    prevWord === 'void' ||
    prevWord === 'delete' ||
    prevWord === 'new' ||
    prevWord === 'yield' ||
    prevWord === 'await'
  );
}

function isJsFamilyExt(ext: string): boolean {
  return (
    ext === '.ts' ||
    ext === '.tsx' ||
    ext === '.js' ||
    ext === '.jsx' ||
    ext === '.mjs' ||
    ext === '.cjs' ||
    ext === '.mts' ||
    ext === '.cts'
  );
}

function scanCStyleComments(content: string, relativePath: string, ext: string): CommentViolation[] {
  const violations: CommentViolation[] = [];
  const length = content.length;
  const allowRegex = isJsFamilyExt(ext);
  let line = 1;
  let i = 0;
  let prevNonSpace = '';
  let prevWord = '';

  while (i < length) {
    const ch = content[i] ?? '';
    const next = i + 1 < length ? content[i + 1] ?? '' : '';

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < length) {
        const inner = content[i];
        if (inner === '\\') {
          if (i + 1 < length && content[i + 1] === '\n') {
            line += 1;
          }
          i += 2;
          continue;
        }
        if (inner === '\n') {
          line += 1;
          i += 1;
          if (quote !== '`') {
            break;
          }
          continue;
        }
        if (inner === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      prevNonSpace = quote;
      prevWord = '';
      continue;
    }

    if (ch === '/' && next === '/') {
      const startLine = line;
      const startIdx = i;
      i += 2;
      while (i < length && content[i] !== '\n') {
        i += 1;
      }
      const snippet = content.slice(startIdx, i).trim();
      if (!isMandatoryDirective(snippet, startLine)) {
        violations.push({
          file: relativePath,
          line: startLine,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      const startLine = line;
      const startIdx = i;
      i += 2;
      while (i < length) {
        if (content[i] === '\n') {
          line += 1;
        }
        if (content[i] === '*' && i + 1 < length && content[i + 1] === '/') {
          i += 2;
          break;
        }
        i += 1;
      }
      const snippet = content.slice(startIdx, i).trim().replace(/\s+/g, ' ');
      if (!isMandatoryDirective(snippet, startLine)) {
        violations.push({
          file: relativePath,
          line: startLine,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }

    if (allowRegex && ch === '/' && next !== '/' && next !== '*' && canPrecedingCharStartRegex(prevNonSpace, prevWord)) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < length && content[j] !== '\n') {
        const rch = content[j];
        if (rch === '\\') {
          j += 2;
          continue;
        }
        if (rch === '[') {
          inClass = true;
          j += 1;
          continue;
        }
        if (rch === ']') {
          inClass = false;
          j += 1;
          continue;
        }
        if (rch === '/' && !inClass) {
          j += 1;
          while (j < length && /[a-z]/i.test(content[j] ?? '')) {
            j += 1;
          }
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        i = j;
        prevNonSpace = '/';
        prevWord = '';
        continue;
      }
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      let end = i + 1;
      while (end < length && /[A-Za-z0-9_$]/.test(content[end] ?? '')) {
        end += 1;
      }
      prevWord = content.slice(i, end);
      prevNonSpace = content[end - 1] ?? ch;
      i = end;
      continue;
    }

    prevNonSpace = ch;
    prevWord = '';
    i += 1;
  }

  return violations;
}

function scanHashStyleComments(content: string, relativePath: string): CommentViolation[] {
  const violations: CommentViolation[] = [];
  const length = content.length;
  let line = 1;
  let i = 0;

  while (i < length) {
    const ch = content[i];

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const isTriple = content.slice(i, i + 3) === quote.repeat(3);
      i += isTriple ? 3 : 1;
      while (i < length) {
        if (content[i] === '\\') {
          if (i + 1 < length && content[i + 1] === '\n') {
            line += 1;
          }
          i += 2;
          continue;
        }
        if (content[i] === '\n') {
          line += 1;
          i += 1;
          if (!isTriple) {
            break;
          }
          continue;
        }
        if (isTriple && content.slice(i, i + 3) === quote.repeat(3)) {
          i += 3;
          break;
        }
        if (!isTriple && content[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === '#') {
      const startLine = line;
      const startIdx = i;
      i += 1;
      while (i < length && content[i] !== '\n') {
        i += 1;
      }
      const snippet = content.slice(startIdx, i).trim();
      if (!isMandatoryDirective(snippet, startLine)) {
        violations.push({
          file: relativePath,
          line: startLine,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }

    i += 1;
  }

  return violations;
}

function scanHtmlStyleComments(content: string, relativePath: string): CommentViolation[] {
  const violations: CommentViolation[] = [];
  const length = content.length;
  let line = 1;
  let i = 0;

  while (i < length) {
    if (content[i] === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (content.startsWith('<!--', i)) {
      const startLine = line;
      const startIdx = i;
      i += 4;
      while (i < length && !content.startsWith('-->', i)) {
        if (content[i] === '\n') {
          line += 1;
        }
        i += 1;
      }
      if (content.startsWith('-->', i)) {
        i += 3;
      }
      const snippet = content.slice(startIdx, i).trim().replace(/\s+/g, ' ');
      if (!isMandatoryDirective(snippet, startLine)) {
        violations.push({
          file: relativePath,
          line: startLine,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }
    i += 1;
  }

  return violations;
}

function scanDashStyleComments(content: string, relativePath: string): CommentViolation[] {
  const violations: CommentViolation[] = [];
  const length = content.length;
  let line = 1;
  let i = 0;

  while (i < length) {
    const ch = content[i];
    const next = i + 1 < length ? content[i + 1] : '';

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === "'") {
      i += 1;
      while (i < length) {
        if (content[i] === "'" && content[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (content[i] === '\n') {
          line += 1;
        }
        if (content[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      const startLine = line;
      const startIdx = i;
      i += 2;
      while (i < length && content[i] !== '\n') {
        i += 1;
      }
      const snippet = content.slice(startIdx, i).trim();
      if (!isMandatoryDirective(snippet, startLine)) {
        violations.push({
          file: relativePath,
          line: startLine,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }

    i += 1;
  }

  return violations;
}

export function scanFileForComments(filePath: string, relativePath: string): CommentViolation[] {
  const ext = path.extname(filePath).toLowerCase();
  if (
    !C_STYLE_EXTENSIONS.has(ext) &&
    !HASH_STYLE_EXTENSIONS.has(ext) &&
    !HTML_STYLE_EXTENSIONS.has(ext) &&
    !DASH_STYLE_EXTENSIONS.has(ext)
  ) {
    return [];
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return [];
  }
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
    return [];
  }

  const content = fs.readFileSync(filePath, 'utf8');
  if (C_STYLE_EXTENSIONS.has(ext)) {
    return scanCStyleComments(content, relativePath, ext);
  }
  if (HASH_STYLE_EXTENSIONS.has(ext)) {
    return scanHashStyleComments(content, relativePath);
  }
  if (HTML_STYLE_EXTENSIONS.has(ext)) {
    return scanHtmlStyleComments(content, relativePath);
  }
  return scanDashStyleComments(content, relativePath);
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function measureWorkspaceFootprint(workspacePath: string): {
  diskUsageMb: number;
  duplicateRepoDirs: string[];
  sourceFiles: string[];
} {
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

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(workspacePath, fullPath);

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
          const stat = fs.statSync(fullPath);
          totalBytes += stat.size;
        } catch {
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        if (
          C_STYLE_EXTENSIONS.has(ext) ||
          HASH_STYLE_EXTENSIONS.has(ext) ||
          HTML_STYLE_EXTENSIONS.has(ext) ||
          DASH_STYLE_EXTENSIONS.has(ext)
        ) {
          sourceFiles.push(relPath);
        }
      }
    }
  }

  walk(workspacePath, 0);
  const diskUsageMb = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
  return { diskUsageMb, duplicateRepoDirs, sourceFiles };
}

function runGitReadOnly(workspacePath: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd: workspacePath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return undefined;
  }
}

export function captureGitBaseline(workspacePath: string): GitBaseline {
  const footprint = measureWorkspaceFootprint(workspacePath);
  const inside = runGitReadOnly(workspacePath, ['rev-parse', '--is-inside-work-tree']);
  if (inside !== 'true') {
    return {
      isGitRepo: false,
      dirtyFiles: {},
      diskUsageMb: footprint.diskUsageMb,
      capturedAt: new Date().toISOString()
    };
  }

  const headCommit = runGitReadOnly(workspacePath, ['rev-parse', 'HEAD']);
  const statusOutput = runGitReadOnly(workspacePath, ['status', '--porcelain']) ?? '';
  const dirtyFiles: Record<string, string> = {};

  for (const line of statusOutput.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const rawRel = line.slice(3).trim();
    const rel = rawRel.includes(' -> ') ? rawRel.split(' -> ').pop() ?? rawRel : rawRel;
    const full = path.join(workspacePath, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      dirtyFiles[rel] = sha256Hex(fs.readFileSync(full));
    } else {
      dirtyFiles[rel] = 'deleted';
    }
  }

  return {
    isGitRepo: true,
    headCommit,
    dirtyFiles,
    diskUsageMb: footprint.diskUsageMb,
    capturedAt: new Date().toISOString()
  };
}

function getModifiedWorkspaceFiles(workspacePath: string, baseline: GitBaseline): Set<string> | undefined {
  if (!baseline.isGitRepo || !baseline.headCommit) {
    return undefined;
  }
  const changed = new Set<string>();
  const statusOutput = runGitReadOnly(workspacePath, ['status', '--porcelain', '-uall']) ?? '';
  for (const line of statusOutput.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const rawRel = line.slice(3).trim();
    const rel = (rawRel.includes(' -> ') ? rawRel.split(' -> ').pop() ?? rawRel : rawRel).replace(/\\/g, '/');
    const full = path.join(workspacePath, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      continue;
    }
    const currentHash = sha256Hex(fs.readFileSync(full));
    if (baseline.dirtyFiles[rel] !== currentHash) {
      changed.add(rel);
    }
  }
  const diffFromBaselineHead = runGitReadOnly(workspacePath, ['diff', '--name-only', baseline.headCommit, 'HEAD']) ?? '';
  for (const line of diffFromBaselineHead.split(/\r?\n/)) {
    const rel = line.trim().replace(/\\/g, '/');
    if (rel) {
      changed.add(rel);
    }
  }
  return changed;
}

export function runHygieneScan(
  workspacePath: string,
  baseline: GitBaseline,
  commentPolicy: CommentPolicy,
  maxDiskGrowthMb: number,
  targetPaths?: string[],
  respectBaselineUntouched = false
): HygieneReport {
  const footprint = measureWorkspaceFootprint(workspacePath);
  const diskDeltaMb = Math.max(0, Math.round((footprint.diskUsageMb - baseline.diskUsageMb) * 100) / 100);
  let filesToScan: string[];

  if (targetPaths && targetPaths.length > 0) {
    const normalizedTargets = targetPaths
      .map((p) => normalizeRepoPath(workspacePath, p))
      .filter((p) => !p.startsWith('..'));
    const expanded = new Set<string>();
    for (const target of normalizedTargets) {
      const fullTarget = path.join(workspacePath, target);
      if (fs.existsSync(fullTarget) && fs.statSync(fullTarget).isFile()) {
        expanded.add(target);
      } else {
        for (const sourceFile of footprint.sourceFiles) {
          const normalizedSource = sourceFile.replace(/\\/g, '/');
          if (pathsOverlap(normalizedSource, target)) {
            expanded.add(normalizedSource);
          }
        }
      }
    }
    filesToScan = [...expanded].sort();
  } else {
    filesToScan = footprint.sourceFiles;
  }

  if (respectBaselineUntouched) {
    const modifiedFiles = getModifiedWorkspaceFiles(workspacePath, baseline);
    if (modifiedFiles) {
      filesToScan = filesToScan.filter((rel) => modifiedFiles.has(rel.replace(/\\/g, '/')));
    }
  }

  const commentViolations: CommentViolation[] = [];

  if (commentPolicy === 'none') {
    for (const rel of filesToScan) {
      const normalized = rel.replace(/\\/g, '/');
      const fullPath = path.isAbsolute(rel) ? rel : path.join(workspacePath, rel);
      const relFromWorkspace = path.isAbsolute(rel) ? path.relative(workspacePath, rel) : normalized;
      if (relFromWorkspace.startsWith('..')) {
        continue;
      }
      const found = scanFileForComments(fullPath, relFromWorkspace);
      commentViolations.push(...found);
    }
  }

  const passed =
    commentViolations.length === 0 &&
    footprint.duplicateRepoDirs.length === 0 &&
    diskDeltaMb <= maxDiskGrowthMb;

  return {
    scannedFiles: filesToScan.length,
    commentViolations,
    duplicateRepoDirs: footprint.duplicateRepoDirs,
    diskDeltaMb,
    passed,
    scannedAt: new Date().toISOString()
  };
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

export function pathsOverlap(a: string, b: string): boolean {
  if (a === '.' || b === '.') {
    return true;
  }
  if (a === b) {
    return true;
  }
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
