import fs from 'node:fs';
import path from 'node:path';
import { CommentViolation } from './types.js';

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

export function isScannableExtension(ext: string): boolean {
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
    if (!content.includes('//') && !content.includes('/*')) return [];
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
