import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ArtifactIssue,
  CommentPolicy,
  CommentViolation,
  DeliverySnapshot,
  GitBaseline,
  HygieneReport,
  SecondnatureError
} from './types.js';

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
  const templateBraceStack: number[] = [];

  const scanTemplateChunk = (): void => {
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
        continue;
      }
      if (inner === '`') {
        i += 1;
        prevNonSpace = '`';
        prevWord = '';
        return;
      }
      if (inner === '$' && i + 1 < length && content[i + 1] === '{') {
        i += 2;
        templateBraceStack.push(0);
        prevNonSpace = '{';
        prevWord = '';
        return;
      }
      i += 1;
    }
    prevNonSpace = '`';
    prevWord = '';
  };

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

    if (allowRegex && templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] =
          (templateBraceStack[templateBraceStack.length - 1] ?? 0) + 1;
        prevNonSpace = '{';
        prevWord = '';
        i += 1;
        continue;
      }
      if (ch === '}') {
        const currentDepth = templateBraceStack[templateBraceStack.length - 1] ?? 0;
        if (currentDepth > 0) {
          templateBraceStack[templateBraceStack.length - 1] = currentDepth - 1;
          prevNonSpace = '}';
          prevWord = '';
          i += 1;
          continue;
        }
        templateBraceStack.pop();
        i += 1;
        scanTemplateChunk();
        continue;
      }
    }

    if (ch === '`' && allowRegex) {
      i += 1;
      scanTemplateChunk();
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

interface GitExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: string;
  status?: number | null;
}

interface GitRepoContext {
  isGitRepo: boolean;
  topLevel?: string;
  relPrefix: string;
  gitDir?: string;
  gitCommonDir?: string;
}

const MAX_SYMLINK_DEPTH = 40;
const MAX_ARTIFACT_DIR_DEPTH = 256;

function posixExecModeSuffix(mode: number): string {
  if (process.platform === 'win32') {
    return '';
  }
  return `:exec=${(mode & 0o111).toString(8)}`;
}

function realpathNativeSafe(targetPath: string): string {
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

function runGitDetailed(cwd: string, args: string[]): GitExecResult {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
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

function runGitRaw(workspacePath: string, args: string[]): string | undefined {
  const res = runGitDetailed(workspacePath, args);
  return res.ok ? res.stdout : undefined;
}

function runGitReadOnly(workspacePath: string, args: string[]): string | undefined {
  const raw = runGitRaw(workspacePath, args);
  return raw === undefined ? undefined : raw.trim();
}

function getGitRepoContext(workspacePath: string, strict: boolean): GitRepoContext {
  const realWorkspace = resolveRealOrNormalized(workspacePath);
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
      return {
        isGitRepo: false,
        topLevel: realAncestor,
        relPrefix: path.relative(realAncestor, realWorkspace).replace(/\\/g, '/')
      };
    }
    return { isGitRepo: false, relPrefix: '' };
  }

  if (insideRes.stdout.trim() !== 'true') {
    return { isGitRepo: false, relPrefix: '' };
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
    return { isGitRepo: false, relPrefix: '' };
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

  return {
    isGitRepo: true,
    topLevel,
    relPrefix: relPrefix === '.' ? '' : relPrefix,
    gitDir,
    gitCommonDir
  };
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

function toWorkspaceRelativePath(gitRelPath: string, relPrefix: string): string | undefined {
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

function toGitRelativePath(workspaceRelPath: string, relPrefix: string): string {
  const normalized = workspaceRelPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!relPrefix) {
    return normalized;
  }
  if (normalized === '.' || normalized === '') {
    return relPrefix;
  }
  return `${relPrefix}/${normalized}`;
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
  const statusOutput =
    runGitRaw(gitCtx.topLevel, ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '-uall']) ?? '';
  const dirtyFiles: Record<string, string> = {};
  const dirtyFileContents: Record<string, string> = {};

  for (const gitRel of parsePorcelainZ(statusOutput)) {
    const full = path.join(gitCtx.topLevel, gitRel);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        const buf = fs.readFileSync(full);
        dirtyFiles[gitRel] = sha256Hex(buf);
        if (!headCommit && stat.size <= 512 * 1024 && isScannableExtension(path.extname(full).toLowerCase())) {
          dirtyFileContents[gitRel] = buf.toString('utf8');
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
    ...(Object.keys(dirtyFileContents).length > 0 ? { dirtyFileContents } : {}),
    diskUsageMb: footprint.diskUsageMb,
    capturedAt: new Date().toISOString()
  };
}

function getModifiedWorkspaceFiles(workspacePath: string, baseline: GitBaseline): Set<string> | undefined {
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
  const statusOutput =
    runGitRaw(gitCtx.topLevel, ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '-uall']) ?? '';
  for (const gitRel of parsePorcelainZ(statusOutput)) {
    const full = path.join(gitCtx.topLevel, gitRel);
    try {
      if (!fs.statSync(full).isFile()) {
        continue;
      }
      const currentHash = sha256Hex(fs.readFileSync(full));
      if (baseline.dirtyFiles[gitRel] !== currentHash) {
        addIfInWorkspace(gitRel);
      }
    } catch {
      continue;
    }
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
      const full = path.join(gitCtx.topLevel, gitRel);
      try {
        if (!fs.statSync(full).isFile()) {
          continue;
        }
        const currentHash = sha256Hex(fs.readFileSync(full));
        if (baseline.dirtyFiles[gitRel] !== currentHash) {
          addIfInWorkspace(gitRel);
        }
      } catch {
        continue;
      }
    }
  }
  return changed;
}

function resolveDiffBaseRef(gitTopLevel: string, baseline: GitBaseline): string | undefined {
  if (
    baseline.headCommit &&
    runGitReadOnly(gitTopLevel, ['rev-parse', '--verify', '--quiet', `${baseline.headCommit}^{commit}`]) !==
      undefined
  ) {
    return baseline.headCommit;
  }
  return undefined;
}

function computeAddedLineNumbersFromContent(baselineText: string, currentText: string): Set<number> | undefined {
  const oldLines = baselineText.split(/\r?\n/);
  const newLines = currentText.split(/\r?\n/);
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
  const gitCtx = getGitRepoContext(workspacePath, false);
  if (!gitCtx.isGitRepo || !gitCtx.topLevel) {
    return undefined;
  }
  const gitRel = toGitRelativePath(relPath, gitCtx.relPrefix);
  if (!baseline.headCommit) {
    if (!(gitRel in baseline.dirtyFiles)) {
      return undefined;
    }
    const baselineContent = baseline.dirtyFileContents?.[gitRel];
    if (baselineContent === undefined) {
      return undefined;
    }
    try {
      const currentContent = fs.readFileSync(path.join(gitCtx.topLevel, gitRel), 'utf8');
      return computeAddedLineNumbersFromContent(baselineContent, currentContent);
    } catch {
      return undefined;
    }
  }
  const baseRef = resolveDiffBaseRef(gitCtx.topLevel, baseline);
  if (!baseRef) {
    return undefined;
  }
  const inBaseCommit = runGitReadOnly(gitCtx.topLevel, ['cat-file', '-e', `${baseRef}:${gitRel}`]) !== undefined;
  const isTracked = runGitReadOnly(gitCtx.topLevel, ['ls-files', '--error-unmatch', '--', gitRel]) !== undefined;
  if (!inBaseCommit || !isTracked) {
    return undefined;
  }
  const diffOutput = runGitRaw(gitCtx.topLevel, ['diff', '--unified=0', baseRef, '--', gitRel]);
  if (diffOutput === undefined) {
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
      const rel = path.relative(workspacePath, fullPath).replace(/\\/g, '/');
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
  walk(workspacePath);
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

    const statusRes = runGitDetailed(gitCtx.topLevel, [
      '-c',
      'core.quotepath=false',
      'status',
      '--porcelain=v1',
      '-z',
      '-uall'
    ]);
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

function normalizeOverlapKey(inputPath: string): string {
  const cleaned = inputPath.replace(/\\/g, '/').replace(/\/+$/, '') || '.';
  return process.platform === 'darwin' || process.platform === 'win32'
    ? cleaned.toLowerCase()
    : cleaned;
}

function rawPathsOverlap(a: string, b: string): boolean {
  const normA = normalizeOverlapKey(a);
  const normB = normalizeOverlapKey(b);
  if (normA === '.' || normB === '.') {
    return true;
  }
  if (normA === normB) {
    return true;
  }
  return normA.startsWith(`${normB}/`) || normB.startsWith(`${normA}/`);
}

export function pathsOverlap(a: string, b: string, workspacePath?: string): boolean {
  if (rawPathsOverlap(a, b)) {
    return true;
  }
  if (!workspacePath) {
    return false;
  }
  try {
    const realWorkspace = resolveRealOrNormalized(workspacePath);
    const realA = resolveRealOrNormalized(path.resolve(realWorkspace, a));
    const realB = resolveRealOrNormalized(path.resolve(realWorkspace, b));
    const relA = path.relative(realWorkspace, realA).replace(/\\/g, '/') || '.';
    const relB = path.relative(realWorkspace, realB).replace(/\\/g, '/') || '.';
    return rawPathsOverlap(relA, relB);
  } catch {
    return false;
  }
}
