import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CommentPolicy, CommentViolation, DeliverySnapshot, GitBaseline, HygieneReport } from './types.js';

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

const WHITESPACE_HASH_EXTENSIONS = new Set([
  '.sh',
  '.bash',
  '.zsh',
  '.yaml',
  '.yml'
]);

const TRIPLE_QUOTE_HASH_EXTENSIONS = new Set(['.py', '.toml']);

const SHELL_EXTENSIONS = new Set(['.sh', '.bash', '.zsh']);

const YAML_EXTENSIONS = new Set(['.yaml', '.yml']);

const HTML_STYLE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xml',
  '.svg',
  '.vue',
  '.svelte'
]);

interface InternalCommentViolation extends CommentViolation {
  endLine: number;
}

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

function isProtocolSlash(content: string, slashIdx: number, ext: string): boolean {
  const lookback = content.slice(Math.max(0, slashIdx - 7), slashIdx);
  if (/(?:^|[^A-Za-z0-9_$])https?:$/i.test(lookback)) {
    return true;
  }
  if ((ext === '.scss' || ext === '.less') && /(?:^|[^A-Za-z0-9_$-])url\($/i.test(lookback)) {
    return true;
  }
  return false;
}

function scanCStyleComments(
  content: string,
  relativePath: string,
  ext: string,
  startLineOffset = 1
): InternalCommentViolation[] {
  const violations: InternalCommentViolation[] = [];
  const length = content.length;
  const allowLineComments = ext !== '.css';
  const allowRegex = isJsFamilyExt(ext);
  const isJsx = ext === '.tsx' || ext === '.jsx';
  const allowProtocolSlashes = allowRegex || ext === '.scss' || ext === '.less';
  let line = startLineOffset;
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
      if (!allowLineComments || (allowProtocolSlashes && isProtocolSlash(content, i, ext))) {
        i += 2;
        prevNonSpace = '/';
        prevWord = '';
        continue;
      }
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
          endLine: startLine,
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
          endLine: line,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }

    if (
      allowRegex &&
      ch === '/' &&
      !(isJsx && i > 0 && content[i - 1] === '<') &&
      canPrecedingCharStartRegex(prevNonSpace, prevWord)
    ) {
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

function scanHashStyleComments(
  content: string,
  relativePath: string,
  ext: string
): InternalCommentViolation[] {
  const violations: InternalCommentViolation[] = [];
  const length = content.length;
  const requireWhitespaceBeforeHash = WHITESPACE_HASH_EXTENSIONS.has(ext);
  const allowTripleQuotes = TRIPLE_QUOTE_HASH_EXTENSIONS.has(ext);
  const isShell = SHELL_EXTENSIONS.has(ext);
  const isYaml = YAML_EXTENSIONS.has(ext);
  let line = 1;
  let i = 0;

  while (i < length) {
    const ch = content[i];

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    if (isShell && ch === '\\') {
      if (i + 1 < length && content[i + 1] === '\n') {
        line += 1;
      }
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const isTriple = allowTripleQuotes && content.slice(i, i + 3) === quote.repeat(3);
      const allowBackslashEscape = !(quote === "'" && (isShell || isYaml));
      i += isTriple ? 3 : 1;
      while (i < length) {
        if (allowBackslashEscape && content[i] === '\\') {
          if (i + 1 < length && content[i + 1] === '\n') {
            line += 1;
          }
          i += 2;
          continue;
        }
        if (isYaml && quote === "'" && content[i] === "'" && content[i + 1] === "'") {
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
      if (requireWhitespaceBeforeHash) {
        const prevCh = i > 0 ? content[i - 1] : '\n';
        if (prevCh !== '\n' && prevCh !== '\r' && prevCh !== ' ' && prevCh !== '\t') {
          i += 1;
          continue;
        }
      }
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
          endLine: startLine,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }

    i += 1;
  }

  return violations;
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      count += 1;
    }
  }
  return count;
}

function extractHtmlAttr(openTag: string, attrName: string): string {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = openTag.match(regex);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim().toLowerCase();
}

function scanHtmlStyleComments(content: string, relativePath: string): InternalCommentViolation[] {
  const violations: InternalCommentViolation[] = [];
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
          endLine: line,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }
    if (content[i] === '<') {
      const tagMatch = content.slice(i, i + 10).match(/^<(script|style)(?=[\s>/]|$)/i);
      if (tagMatch && tagMatch[1]) {
        const tagName = tagMatch[1].toLowerCase();
        const openStart = i;
        let j = i + tagMatch[0].length;
        let quote = '';
        let openTagLines = 0;
        while (j < length) {
          const ch = content[j] ?? '';
          if (ch === '\n') {
            openTagLines += 1;
          }
          if (quote) {
            if (ch === quote) {
              quote = '';
            }
            j += 1;
            continue;
          }
          if (ch === '"' || ch === "'") {
            quote = ch;
            j += 1;
            continue;
          }
          if (ch === '>') {
            break;
          }
          j += 1;
        }
        if (j >= length) {
          line += openTagLines;
          i = length;
          break;
        }
        const openTag = content.slice(openStart, j + 1);
        line += openTagLines;
        const innerStart = j + 1;
        if (openTag.trimEnd().endsWith('/>')) {
          i = innerStart;
          continue;
        }
        const closeRegex = new RegExp(`</${tagName}\\s*>`, 'i');
        const tail = content.slice(innerStart);
        const closeMatch = closeRegex.exec(tail);
        const innerEnd = closeMatch ? innerStart + closeMatch.index : length;
        const afterClose = closeMatch ? innerEnd + closeMatch[0].length : length;
        const innerContent = content.slice(innerStart, innerEnd);

        if (tagName === 'script') {
          const scriptType = extractHtmlAttr(openTag, 'type');
          const scriptLang = extractHtmlAttr(openTag, 'lang');
          const isJsScript =
            !scriptType ||
            scriptType === 'module' ||
            scriptType.includes('javascript') ||
            scriptType.includes('typescript') ||
            scriptType === 'text/jsx' ||
            scriptType === 'text/tsx' ||
            scriptType === 'ts' ||
            scriptType === 'js';
          if (isJsScript) {
            const scriptExt =
              scriptLang === 'tsx'
                ? '.tsx'
                : scriptLang === 'jsx'
                  ? '.jsx'
                  : scriptLang === 'ts'
                    ? '.ts'
                    : '.js';
            violations.push(...scanCStyleComments(innerContent, relativePath, scriptExt, line));
          }
        } else {
          const styleLang = extractHtmlAttr(openTag, 'lang');
          const styleExt =
            styleLang === 'scss' ? '.scss' : styleLang === 'less' ? '.less' : '.css';
          violations.push(...scanCStyleComments(innerContent, relativePath, styleExt, line));
        }

        line += countNewlines(content.slice(innerStart, afterClose));
        i = afterClose;
        continue;
      }
    }
    i += 1;
  }

  return violations;
}

function scanDashStyleComments(content: string, relativePath: string): InternalCommentViolation[] {
  const violations: InternalCommentViolation[] = [];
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
          endLine: startLine,
          snippet: snippet.slice(0, 120)
        });
      }
      continue;
    }

    i += 1;
  }

  return violations;
}

function filterViolationsByAddedLines(
  violations: InternalCommentViolation[],
  addedLines?: ReadonlySet<number>
): CommentViolation[] {
  const result: CommentViolation[] = [];
  for (const v of violations) {
    if (!addedLines) {
      result.push({ file: v.file, line: v.line, snippet: v.snippet });
      continue;
    }
    let matched = false;
    for (let l = v.line; l <= v.endLine; l += 1) {
      if (addedLines.has(l)) {
        matched = true;
        break;
      }
    }
    if (matched) {
      result.push({ file: v.file, line: v.line, snippet: v.snippet });
    }
  }
  return result;
}

function isScannableExtension(ext: string): boolean {
  return (
    C_STYLE_EXTENSIONS.has(ext) ||
    HASH_STYLE_EXTENSIONS.has(ext) ||
    HTML_STYLE_EXTENSIONS.has(ext) ||
    DASH_STYLE_EXTENSIONS.has(ext)
  );
}

export function scanFileForComments(
  filePath: string,
  relativePath: string,
  addedLines?: ReadonlySet<number>
): CommentViolation[] {
  const ext = path.extname(filePath).toLowerCase();
  if (!isScannableExtension(ext)) {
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
  let found: InternalCommentViolation[];
  if (C_STYLE_EXTENSIONS.has(ext)) {
    found = scanCStyleComments(content, relativePath, ext);
  } else if (HASH_STYLE_EXTENSIONS.has(ext)) {
    found = scanHashStyleComments(content, relativePath, ext);
  } else if (HTML_STYLE_EXTENSIONS.has(ext)) {
    found = scanHtmlStyleComments(content, relativePath);
  } else {
    found = scanDashStyleComments(content, relativePath);
  }
  return filterViolationsByAddedLines(found, addedLines);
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
        if (isScannableExtension(ext)) {
          sourceFiles.push(relPath);
        }
      }
    }
  }

  walk(workspacePath, 0);
  const diskUsageMb = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
  return { diskUsageMb, duplicateRepoDirs, sourceFiles };
}

function runGitRaw(workspacePath: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd: workspacePath,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return undefined;
  }
}

function runGitReadOnly(workspacePath: string, args: string[]): string | undefined {
  const raw = runGitRaw(workspacePath, args);
  return raw === undefined ? undefined : raw.trim();
}

function parsePorcelainPath(line: string): string | undefined {
  if (line.length < 4) {
    return undefined;
  }
  let raw = line.slice(3).trim();
  if (!raw) {
    return undefined;
  }
  if (raw.includes(' -> ')) {
    raw = raw.split(' -> ').pop() ?? raw;
  }
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    raw = raw.slice(1, -1);
  }
  return raw.replace(/\\/g, '/');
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

  const headCommit = runGitReadOnly(workspacePath, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const statusOutput =
    runGitRaw(workspacePath, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall']) ?? '';
  const dirtyFiles: Record<string, string> = {};

  for (const line of statusOutput.split(/\r?\n/)) {
    const rel = parsePorcelainPath(line);
    if (!rel) {
      continue;
    }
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
  if (!baseline.isGitRepo) {
    return undefined;
  }
  const changed = new Set<string>();
  const statusOutput =
    runGitRaw(workspacePath, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall']) ?? '';
  for (const line of statusOutput.split(/\r?\n/)) {
    const rel = parsePorcelainPath(line);
    if (!rel) {
      continue;
    }
    const full = path.join(workspacePath, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      continue;
    }
    const currentHash = sha256Hex(fs.readFileSync(full));
    if (baseline.dirtyFiles[rel] !== currentHash) {
      changed.add(rel);
    }
  }
  if (baseline.headCommit) {
    const diffFromBaselineHead =
      runGitRaw(workspacePath, ['-c', 'core.quotepath=false', 'diff', '--name-only', baseline.headCommit, 'HEAD']) ??
      '';
    for (const line of diffFromBaselineHead.split(/\r?\n/)) {
      const rel = line.trim().replace(/\\/g, '/');
      if (rel) {
        changed.add(rel);
      }
    }
  } else if (runGitReadOnly(workspacePath, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) !== undefined) {
    const trackedFiles = runGitRaw(workspacePath, ['-c', 'core.quotepath=false', 'ls-files']) ?? '';
    for (const line of trackedFiles.split(/\r?\n/)) {
      const rel = line.trim().replace(/\\/g, '/');
      if (!rel) {
        continue;
      }
      const full = path.join(workspacePath, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        continue;
      }
      const currentHash = sha256Hex(fs.readFileSync(full));
      if (baseline.dirtyFiles[rel] !== currentHash) {
        changed.add(rel);
      }
    }
  }
  return changed;
}

function resolveDiffBaseRef(workspacePath: string, baseline: GitBaseline): string | undefined {
  if (
    baseline.headCommit &&
    runGitReadOnly(workspacePath, ['rev-parse', '--verify', '--quiet', `${baseline.headCommit}^{commit}`]) !==
      undefined
  ) {
    return baseline.headCommit;
  }
  if (runGitReadOnly(workspacePath, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) !== undefined) {
    return 'HEAD';
  }
  return undefined;
}

function parseUnifiedZeroAddedLines(diffOutput: string): Set<number> {
  const added = new Set<number>();
  for (const line of diffOutput.split(/\r?\n/)) {
    const match = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!match || !match[1]) {
      continue;
    }
    const start = Number.parseInt(match[1], 10);
    const count = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
    if (count > 0) {
      for (let n = start; n < start + count; n += 1) {
        added.add(n);
      }
    }
  }
  return added;
}

function getAddedLineNumbersForFile(
  workspacePath: string,
  baseline: GitBaseline,
  relPath: string
): Set<number> | undefined {
  if (!baseline.isGitRepo) {
    return undefined;
  }
  const baseRef = resolveDiffBaseRef(workspacePath, baseline);
  if (!baseRef) {
    return undefined;
  }
  const inBaseCommit = runGitReadOnly(workspacePath, ['cat-file', '-e', `${baseRef}:${relPath}`]) !== undefined;
  const isTracked = runGitReadOnly(workspacePath, ['ls-files', '--error-unmatch', '--', relPath]) !== undefined;
  if (!inBaseCommit || !isTracked) {
    return undefined;
  }
  const diffOutput = runGitRaw(workspacePath, ['diff', '--unified=0', baseRef, '--', relPath]);
  if (diffOutput === undefined) {
    return undefined;
  }
  if (!baseline.headCommit && !(relPath in baseline.dirtyFiles) && diffOutput.trim().length === 0) {
    return undefined;
  }
  return parseUnifiedZeroAddedLines(diffOutput);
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
      const addedLines = respectBaselineUntouched
        ? getAddedLineNumbersForFile(workspacePath, baseline, relFromWorkspace.replace(/\\/g, '/'))
        : undefined;
      const found = scanFileForComments(fullPath, relFromWorkspace, addedLines);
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

function hashPathForDigest(targetPath: string): string {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(targetPath);
  } catch {
    return 'missing';
  }

  if (lstat.isSymbolicLink()) {
    try {
      return `symlink:${fs.readlinkSync(targetPath)}`;
    } catch {
      return 'symlink:unreadable';
    }
  }

  if (lstat.isFile()) {
    return `file:${sha256Hex(fs.readFileSync(targetPath))}`;
  }

  if (lstat.isDirectory()) {
    const entries: string[] = [];
    const walk = (dir: string): void => {
      const children = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const child of children) {
        if (child.name === '.git' || child.name === '.DS_Store') {
          continue;
        }
        const full = path.join(dir, child.name);
        const rel = path.relative(targetPath, full).replace(/\\/g, '/');
        if (child.isSymbolicLink()) {
          try {
            entries.push(`${rel}:symlink:${fs.readlinkSync(full)}`);
          } catch {
            entries.push(`${rel}:symlink:unreadable`);
          }
        } else if (child.isDirectory()) {
          walk(full);
        } else if (child.isFile()) {
          entries.push(`${rel}:file:${sha256Hex(fs.readFileSync(full))}`);
        }
      }
    };
    walk(targetPath);
    return `dir:${sha256Hex(entries.join('\n'))}`;
  }

  return 'other';
}

function parsePorcelainZ(raw: string): string[] {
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

function collectNonGitWorkspaceFileHashes(workspacePath: string): Record<string, string> {
  const hashes: Record<string, string> = {};
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.DS_Store') {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      const rel = path.relative(workspacePath, fullPath).replace(/\\/g, '/');
      if (entry.isSymbolicLink()) {
        hashes[rel] = hashPathForDigest(fullPath);
        continue;
      }
      if (entry.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(entry.name)) {
          continue;
        }
        walk(fullPath);
        continue;
      }
      if (entry.isFile()) {
        hashes[rel] = hashPathForDigest(fullPath);
      }
    }
  };
  walk(workspacePath);
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(hashes).sort()) {
    sorted[key] = hashes[key] as string;
  }
  return sorted;
}

function hashDeclaredPaths(workspacePath: string, rawPaths: string[]): Record<string, string> {
  const entries = new Map<string, string>();
  for (const raw of rawPaths) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
    const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
    const key = rel === '' ? '.' : rel.startsWith('..') || path.isAbsolute(rel) ? resolved : rel;
    entries.set(key, hashPathForDigest(resolved));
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
  const artifactHashes = hashDeclaredPaths(workspacePath, artifactPaths);
  const declaredChangedHashes = hashDeclaredPaths(workspacePath, changedFiles);
  const artifactDigest = sha256Hex(JSON.stringify(artifactHashes));
  const inside = runGitReadOnly(workspacePath, ['rev-parse', '--is-inside-work-tree']);

  if (inside === 'true') {
    const gitHead = runGitReadOnly(workspacePath, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    const headTree = runGitReadOnly(workspacePath, ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}']);
    const statusRaw =
      runGitRaw(workspacePath, ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '-uall']) ?? '';
    const indexRaw = gitHead
      ? runGitRaw(workspacePath, ['-c', 'core.quotepath=false', 'diff', '--cached', '--raw', '--no-renames', '-z']) ??
        ''
      : runGitRaw(workspacePath, ['-c', 'core.quotepath=false', 'ls-files', '--stage', '-z']) ?? '';
    const dirtyPaths = parsePorcelainZ(statusRaw);
    const dirtyFileHashes: Record<string, string> = {};
    for (const rel of dirtyPaths) {
      dirtyFileHashes[rel] = hashPathForDigest(path.join(workspacePath, rel));
    }
    const digest = sha256Hex(
      JSON.stringify({
        mode: 'git',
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
      gitHead,
      headTree,
      dirty: dirtyPaths.length > 0,
      dirtyPaths,
      artifactHashes,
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
    artifactHashes,
    capturedAt
  };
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
