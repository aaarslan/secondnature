const EXTERNAL_SCHEME_PATTERN = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

export function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed;
}

export function splitFrontmatter(content: string): { block?: string; body: string } {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { body: normalized };
  }
  const endIndex = normalized.indexOf('\n---\n', 4);
  if (endIndex >= 0) {
    return {
      block: normalized.slice(4, endIndex),
      body: normalized.slice(endIndex + 5)
    };
  }
  if (normalized.endsWith('\n---')) {
    return {
      block: normalized.slice(4, normalized.length - 4),
      body: ''
    };
  }
  return { body: normalized };
}

export function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const { block } = splitFrontmatter(content);
  if (!block) {
    return {};
  }
  const lines = block.split('\n');
  const result: { name?: string; description?: string } = {};

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    if (!rawLine || rawLine.startsWith(' ') || rawLine.startsWith('\t')) {
      continue;
    }
    const colonIdx = rawLine.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const key = rawLine.slice(0, colonIdx).trim();
    const rawVal = rawLine.slice(colonIdx + 1).trim();
    let value: string;
    if (rawVal === '>' || rawVal === '>-' || rawVal === '|' || rawVal === '|-') {
      const collected: string[] = [];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1] ?? '';
        if (nextLine.startsWith(' ') || nextLine.startsWith('\t') || nextLine.trim() === '') {
          collected.push(nextLine.trim());
          i += 1;
        } else {
          break;
        }
      }
      value = collected.join(rawVal.startsWith('>') ? ' ' : '\n').trim();
    } else {
      value = unquoteYamlScalar(rawVal);
    }

    if (key === 'name' && value) {
      result.name = value;
    } else if (key === 'description' && value) {
      result.description = value;
    }
  }
  return result;
}

function stripMarkdownCodeBlocks(content: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const output: string[] = [];
  let inFence = false;
  let fenceMarker = '';
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inFence) {
      const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (openMatch && openMatch[1]) {
        inFence = true;
        fenceMarker = openMatch[1][0] ?? '`';
        continue;
      }
      output.push(line.replace(/`[^`\n]+`/g, ''));
    } else {
      const closePattern = fenceMarker === '~' ? /^~{3,}\s*$/ : /^`{3,}\s*$/;
      if (closePattern.test(trimmed)) {
        inFence = false;
        fenceMarker = '';
      }
    }
  }
  return output.join('\n');
}

export function extractLocalMarkdownLinks(content: string): string[] {
  const stripped = stripMarkdownCodeBlocks(content);
  const links: string[] = [];
  for (const match of stripped.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawInside = (match[1] ?? '').trim();
    if (!rawInside) {
      continue;
    }
    let target = rawInside;
    if (target.startsWith('<') && target.includes('>')) {
      target = target.slice(1, target.indexOf('>')).trim();
    } else {
      const spaceIdx = target.search(/\s/);
      if (spaceIdx > 0) {
        target = target.slice(0, spaceIdx).trim();
      }
    }
    const cleanTarget = target.split('#')[0]?.split('?')[0]?.trim() ?? '';
    if (cleanTarget && !EXTERNAL_SCHEME_PATTERN.test(cleanTarget)) {
      links.push(cleanTarget);
    }
  }
  return links;
}
