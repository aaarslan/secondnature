import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BundleValidationResult,
  CodexCompatPluginManifest,
  DoctorCheck,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_LONG_DESCRIPTION_LENGTH,
  MAX_SHORT_DESCRIPTION_LENGTH,
  MAX_URL_LENGTH,
  McpConfigFile,
  MCP_SCHEMA_URL,
  MIN_NODE_MAJOR,
  PLUGIN_LICENSE,
  PLUGIN_NAME,
  PLUGIN_SCHEMA_URL,
  PluginInterfaceMetadata,
  PluginManifest,
  ResolvedMcpServerCommand
} from './types.js';

const HARDCODED_PATH_PATTERNS: RegExp[] = [
  /\/Users\/[A-Za-z0-9._-]+\//g,
  /\/home\/[A-Za-z0-9._-]+\//g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g
];

const EXTERNAL_SCHEME_PATTERN = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const MARKETPLACE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROMOTIONAL_PRICING_PATTERN =
  /(?:^\s*free\b|\bfree,|\bfree\s+to\s+use\b|\bsubscription\b|\bpricing\b|\bpaid\s+tier\b|\bdiscount\b|\bpromo(?:tion|tional)?\b)/i;
const REQUIRED_SERVER_DIST_MODULES = [
  'audit.js',
  'mcp-apps.js',
  'mcp-apps-assets.js',
  'cli.js',
  'server.js',
  'engine.js',
  'engine-inputs.js',
  'engine-state.js',
  'lifecycle.js',
  'planning.js',
  'execution.js',
  'verification.js',
  'evidence.js',
  'carryover.js',
  'privacy.js',
  'receipt.js',
  'hygiene.js',
  'storage.js',
  'config.js',
  'types.js',
  'index.js'
] as const;
const REQUIRED_SERVER_DEP_PACKAGES = [
  '@modelcontextprotocol/sdk',
  'zod',
  'zod-to-json-schema',
  'ajv',
  'ajv-formats'
] as const;
const REQUIRED_CLI_MODULES = [
  'cli.js',
  'installer.js',
  'validation.js',
  'types.js',
  'bundle.js',
  'index.js',
  'package.json'
] as const;

function validateHttpsListingUrl(value: unknown, fieldLabel: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    return `${fieldLabel} must be a non-empty HTTPS URL`;
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_URL_LENGTH) {
    return `${fieldLabel} exceeds ${MAX_URL_LENGTH} characters`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return `${fieldLabel} must use https://`;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return `${fieldLabel} must include a valid host without embedded credentials`;
    }
  } catch {
    return `${fieldLabel} is not a valid URL`;
  }
  return undefined;
}

function validateInterfaceListingFields(
  meta: Partial<PluginInterfaceMetadata> | undefined,
  prefix: string
): string[] {
  const errors: string[] = [];
  if (!meta) {
    return [`${prefix} is required`];
  }
  const displayName = typeof meta.displayName === 'string' ? meta.displayName.trim() : '';
  if (!displayName) {
    errors.push(`${prefix}.displayName must be non-empty`);
  } else if (/[\r\n]/.test(displayName) || displayName.length > MAX_DISPLAY_NAME_LENGTH) {
    errors.push(`${prefix}.displayName must be single-line and at most ${MAX_DISPLAY_NAME_LENGTH} characters`);
  }
  const shortDesc = typeof meta.shortDescription === 'string' ? meta.shortDescription.trim() : '';
  if (!shortDesc) {
    errors.push(`${prefix}.shortDescription must be non-empty`);
  } else if (/[\r\n]/.test(shortDesc) || shortDesc.length > MAX_SHORT_DESCRIPTION_LENGTH) {
    errors.push(
      `${prefix}.shortDescription must be single-line and at most ${MAX_SHORT_DESCRIPTION_LENGTH} characters`
    );
  } else if (PROMOTIONAL_PRICING_PATTERN.test(shortDesc)) {
    errors.push(`${prefix}.shortDescription must not contain promotional pricing or subscription language`);
  }
  const longDesc = typeof meta.longDescription === 'string' ? meta.longDescription.trim() : '';
  if (!longDesc) {
    errors.push(`${prefix}.longDescription must be non-empty`);
  } else if (longDesc.length > MAX_LONG_DESCRIPTION_LENGTH) {
    errors.push(`${prefix}.longDescription must be at most ${MAX_LONG_DESCRIPTION_LENGTH} characters`);
  } else if (PROMOTIONAL_PRICING_PATTERN.test(longDesc)) {
    errors.push(`${prefix}.longDescription must not contain promotional pricing or subscription language`);
  }
  if (typeof meta.developerName !== 'string' || !meta.developerName.trim()) {
    errors.push(`${prefix}.developerName must be non-empty`);
  }
  if (typeof meta.category !== 'string' || !meta.category.trim()) {
    errors.push(`${prefix}.category must be non-empty`);
  }
  if (!Array.isArray(meta.capabilities) || meta.capabilities.length === 0 || meta.capabilities.some((c) => typeof c !== 'string' || !c.trim())) {
    errors.push(`${prefix}.capabilities must be a non-empty string array`);
  }
  if (!Array.isArray(meta.defaultPrompt) || meta.defaultPrompt.length === 0 || meta.defaultPrompt.some((p) => typeof p !== 'string' || !p.trim())) {
    errors.push(`${prefix}.defaultPrompt must be a non-empty string array`);
  }
  for (const field of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL'] as const) {
    const err = validateHttpsListingUrl(meta[field], `${prefix}.${field}`);
    if (err) {
      errors.push(err);
    }
  }
  return errors;
}

export function normalizeMarketplaceName(value?: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || !MARKETPLACE_NAME_PATTERN.test(trimmed)) {
    throw new Error(
      `Invalid --marketplace-name "${value}". Use letters, digits, ".", "_", or "-" starting with an alphanumeric character.`
    );
  }
  return trimmed;
}

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function atomicWriteFile(filePath: string, content: string | Buffer, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempName = `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const tempPath = path.join(dir, tempName);
  try {
    fs.writeFileSync(tempPath, content);
    if (mode !== undefined) {
      fs.chmodSync(tempPath, mode);
    }
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {}
    throw error;
  }
}

export function readJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${filePath}: ${detail}`);
  }
}

export function isPathInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function findHardcodedMachinePaths(content: string): string[] {
  const found = new Set<string>();
  for (const pattern of HARDCODED_PATH_PATTERNS) {
    for (const match of content.matchAll(pattern)) {
      found.add(match[0]);
    }
  }
  return [...found];
}

export function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return {};
  }
  const endIndex = normalized.indexOf('\n---\n', 4);
  const altEndIndex = endIndex >= 0 ? endIndex : normalized.endsWith('\n---') ? normalized.length - 4 : -1;
  if (altEndIndex < 0) {
    return {};
  }
  const block = normalized.slice(4, altEndIndex);
  const result: { name?: string; description?: string } = {};
  for (const rawLine of block.split('\n')) {
    const colonIdx = rawLine.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const key = rawLine.slice(0, colonIdx).trim();
    let value = rawLine.slice(colonIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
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

export function validateTomlAgentTemplate(content: string, filename: string): string[] {
  const errors: string[] = [];
  const expectedName = path.basename(filename, '.toml');

  const nameMatch = content.match(/^name\s*=\s*"([^"]+)"\s*$/m);
  if (!nameMatch || !nameMatch[1]) {
    errors.push(`${filename}: missing required string field "name"`);
  } else if (nameMatch[1] !== expectedName) {
    errors.push(`${filename}: name "${nameMatch[1]}" does not match filename stem "${expectedName}"`);
  } else if (!nameMatch[1].startsWith(`${PLUGIN_NAME}-`)) {
    errors.push(`${filename}: agent name "${nameMatch[1]}" must start with "${PLUGIN_NAME}-"`);
  }

  const descMatch = content.match(/^description\s*=\s*"((?:[^"\\]|\\.)+)"\s*$/m);
  if (!descMatch || !descMatch[1] || !descMatch[1].trim()) {
    errors.push(`${filename}: missing required non-empty string field "description"`);
  }

  const sandboxMatch = content.match(/^sandbox_mode\s*=\s*"([^"]+)"\s*$/m);
  if (sandboxMatch && sandboxMatch[1]) {
    const allowed = new Set(['read-only', 'workspace-write', 'danger-full-access']);
    if (!allowed.has(sandboxMatch[1])) {
      errors.push(`${filename}: invalid sandbox_mode "${sandboxMatch[1]}"`);
    }
  }

  const effortMatch = content.match(/^model_reasoning_effort\s*=\s*"([^"]+)"\s*$/m);
  if (effortMatch && effortMatch[1]) {
    const allowedEfforts = new Set(['low', 'medium', 'high', 'max']);
    if (!allowedEfforts.has(effortMatch[1])) {
      errors.push(`${filename}: invalid model_reasoning_effort "${effortMatch[1]}"`);
    }
  }

  const instrStart = content.indexOf('developer_instructions = """');
  if (instrStart < 0) {
    errors.push(`${filename}: missing multiline "developer_instructions"`);
  } else {
    const bodyStart = instrStart + 'developer_instructions = """'.length;
    let i = bodyStart;
    let closed = false;
    while (i < content.length) {
      if (content[i] === '\\') {
        i += 2;
        continue;
      }
      if (content.startsWith('"""', i)) {
        const body = content.slice(bodyStart, i).trim();
        if (!body) {
          errors.push(`${filename}: developer_instructions body is empty`);
        }
        closed = true;
        break;
      }
      i += 1;
    }
    if (!closed) {
      errors.push(`${filename}: unterminated triple-quoted developer_instructions`);
    }
  }

  let idx = 0;
  let line = 1;
  while (idx < content.length) {
    const ch = content[idx];
    if (ch === '\n') {
      line += 1;
      idx += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const isTriple = content.slice(idx, idx + 3) === quote.repeat(3);
      idx += isTriple ? 3 : 1;
      while (idx < content.length) {
        if (content[idx] === '\\') {
          if (content[idx + 1] === '\n') {
            line += 1;
          }
          idx += 2;
          continue;
        }
        if (content[idx] === '\n') {
          line += 1;
          idx += 1;
          if (!isTriple) {
            break;
          }
          continue;
        }
        if (isTriple && content.slice(idx, idx + 3) === quote.repeat(3)) {
          idx += 3;
          break;
        }
        if (!isTriple && content[idx] === quote) {
          idx += 1;
          break;
        }
        idx += 1;
      }
      continue;
    }
    if (ch === '#') {
      errors.push(`${filename}:${line}: stray TOML comment detected`);
      while (idx < content.length && content[idx] !== '\n') {
        idx += 1;
      }
      continue;
    }
    idx += 1;
  }

  return errors;
}

export function resolveMcpServerCommand(pluginDir: string): ResolvedMcpServerCommand {
  const resolvedPluginDir = path.resolve(pluginDir);
  const mcpPath = path.join(resolvedPluginDir, 'mcp.json');
  if (!fs.existsSync(mcpPath)) {
    throw new Error(`Missing mcp.json at ${mcpPath}`);
  }
  const config = readJsonFile<McpConfigFile>(mcpPath);
  const entry = config.mcpServers?.[PLUGIN_NAME];
  if (!entry) {
    throw new Error(`mcp.json does not declare mcpServers.${PLUGIN_NAME}`);
  }
  if (entry.type !== 'stdio') {
    throw new Error(`mcpServers.${PLUGIN_NAME}.type must be "stdio", found "${String(entry.type)}"`);
  }
  if (typeof entry.command !== 'string' || !entry.command.trim()) {
    throw new Error(`mcpServers.${PLUGIN_NAME}.command must be a non-empty string`);
  }
  if (!Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== 'string')) {
    throw new Error(`mcpServers.${PLUGIN_NAME}.args must be a string array`);
  }
  const rawCwd = typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd : '${PLUGIN_ROOT}';
  const substitute = (value: string): string => value.replaceAll('${PLUGIN_ROOT}', resolvedPluginDir);

  return {
    serverName: PLUGIN_NAME,
    type: 'stdio',
    command: substitute(entry.command),
    args: entry.args.map(substitute),
    cwd: substitute(rawCwd),
    rawArgs: [...entry.args],
    rawCwd
  };
}

function scanBundleTreeForUntrustedEntries(rootDir: string): string[] {
  const errors: string[] = [];
  const resolvedRoot = path.resolve(rootDir);
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedRoot);
  } catch (error) {
    return [`Plugin bundle root is unreadable: ${error instanceof Error ? error.message : String(error)}`];
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return [`Plugin bundle root "${resolvedRoot}" is a symbolic link or not a directory`];
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(resolvedRoot, fullPath).split(path.sep).join('/');
      if (entry.isSymbolicLink()) {
        errors.push(`Untrusted symbolic link inside plugin bundle: ${relPath}`);
        continue;
      }
      if (entry.isDirectory()) {
        const realChild = fs.realpathSync(fullPath);
        if (!isPathInside(realRoot, realChild)) {
          errors.push(`Directory escapes plugin bundle root: ${relPath}`);
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile()) {
        const realChild = fs.realpathSync(fullPath);
        if (!isPathInside(realRoot, realChild)) {
          errors.push(`File escapes plugin bundle root: ${relPath}`);
        }
      } else {
        errors.push(`Untrusted non-regular entry inside plugin bundle: ${relPath}`);
      }
    }
  };
  walk(resolvedRoot);
  return errors;
}

function collectFilesRecursive(rootDir: string, predicate?: (fullPath: string) => boolean): string[] {
  const files: string[] = [];
  if (!fs.existsSync(rootDir)) {
    return files;
  }
  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        if (!predicate || predicate(fullPath)) {
          files.push(fullPath);
        }
      }
    }
  };
  walk(rootDir);
  return files;
}

export function validatePluginBundle(pluginDir: string): BundleValidationResult {
  const resolvedPluginDir = path.resolve(pluginDir);
  const checks: DoctorCheck[] = [];
  const issues: string[] = [];
  const skills: string[] = [];
  const agentTemplates: string[] = [];
  let version: string | undefined;
  let mcpServerCommand: ResolvedMcpServerCommand | undefined;

  const recordCheck = (name: string, passed: boolean, detail: string): void => {
    checks.push({ name, passed, detail });
    if (!passed) {
      issues.push(detail);
    }
  };

  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (nodeMajor >= MIN_NODE_MAJOR) {
    recordCheck('node-runtime', true, `Node.js ${process.versions.node} meets >= ${MIN_NODE_MAJOR}.0.0`);
  } else {
    recordCheck('node-runtime', false, `Node.js ${process.versions.node} is below required >= ${MIN_NODE_MAJOR}.0.0`);
  }

  const treeIntegrityErrors = scanBundleTreeForUntrustedEntries(resolvedPluginDir);
  if (treeIntegrityErrors.length === 0) {
    recordCheck('bundle-integrity', true, 'All files and directories inside plugin bundle are regular non-symlink entries');
  } else {
    recordCheck('bundle-integrity', false, treeIntegrityErrors.join('; '));
  }

  const pluginJsonPath = path.join(resolvedPluginDir, 'plugin.json');
  let rootManifest: PluginManifest | undefined;
  if (!fs.existsSync(pluginJsonPath)) {
    recordCheck('plugin-manifest', false, `Missing plugin.json at ${pluginJsonPath}`);
  } else {
    try {
      rootManifest = readJsonFile<PluginManifest>(pluginJsonPath);
      const manifestErrors: string[] = [];
      if (rootManifest.$schema !== PLUGIN_SCHEMA_URL) {
        manifestErrors.push(`$schema must be "${PLUGIN_SCHEMA_URL}"`);
      }
      if (rootManifest.name !== PLUGIN_NAME) {
        manifestErrors.push(`name must be "${PLUGIN_NAME}"`);
      }
      if (typeof rootManifest.version !== 'string' || !rootManifest.version.trim()) {
        manifestErrors.push('version must be a non-empty string');
      } else {
        version = rootManifest.version;
      }
      if (typeof rootManifest.description !== 'string' || !rootManifest.description.trim()) {
        manifestErrors.push('description must be a non-empty string');
      }
      if (rootManifest.license !== PLUGIN_LICENSE) {
        manifestErrors.push(`license must be "${PLUGIN_LICENSE}"`);
      }
      if (rootManifest.skills !== './skills/') {
        manifestErrors.push('skills must be "./skills/"');
      }
      if (rootManifest.mcpServers !== './mcp.json') {
        manifestErrors.push('mcpServers must be "./mcp.json"');
      }
      const openAiInterface = rootManifest.extensions?.['com.openai']?.interface;
      manifestErrors.push(...validateInterfaceListingFields(openAiInterface, 'extensions["com.openai"].interface'));
      const onboardingSkill = rootManifest.extensions?.['com.openai']?.onboardingSkill;
      if (onboardingSkill !== undefined) {
        if (typeof onboardingSkill !== 'string' || !onboardingSkill.startsWith('./')) {
          manifestErrors.push('extensions["com.openai"].onboardingSkill must be a relative path starting with "./"');
        } else {
          const resolvedOnboarding = path.resolve(resolvedPluginDir, onboardingSkill);
          if (!isPathInside(resolvedPluginDir, resolvedOnboarding)) {
            manifestErrors.push('extensions["com.openai"].onboardingSkill escapes plugin bundle root');
          } else {
            let onboardingStat: fs.Stats | undefined;
            try {
              onboardingStat = fs.lstatSync(resolvedOnboarding);
            } catch {}
            if (!onboardingStat || onboardingStat.isSymbolicLink() || !onboardingStat.isFile()) {
              manifestErrors.push(`onboardingSkill file missing or non-regular at ${onboardingSkill}`);
            } else {
              const fm = parseSkillFrontmatter(fs.readFileSync(resolvedOnboarding, 'utf8'));
              if (!fm.name || !fm.description) {
                manifestErrors.push(`onboardingSkill at ${onboardingSkill} is missing required name/description frontmatter`);
              }
            }
          }
        }
      }
      const homepageErr = validateHttpsListingUrl(rootManifest.homepage, 'homepage');
      if (homepageErr) {
        manifestErrors.push(homepageErr);
      }
      const repositoryErr = validateHttpsListingUrl(rootManifest.repository, 'repository');
      if (repositoryErr) {
        manifestErrors.push(repositoryErr);
      }
      if (!rootManifest.author?.name?.trim()) {
        manifestErrors.push('author.name must be non-empty');
      }
      if (manifestErrors.length === 0) {
        recordCheck(
          'plugin-manifest',
          true,
          `plugin.json valid (name=${rootManifest.name}, version=${rootManifest.version}, license=${rootManifest.license})`
        );
      } else {
        recordCheck('plugin-manifest', false, `plugin.json validation failed: ${manifestErrors.join('; ')}`);
      }
    } catch (error) {
      recordCheck('plugin-manifest', false, error instanceof Error ? error.message : String(error));
    }
  }

  const compatPath = path.join(resolvedPluginDir, '.codex-plugin', 'plugin.json');
  let compatManifest: CodexCompatPluginManifest | undefined;
  if (!fs.existsSync(compatPath)) {
    recordCheck('codex-compat-manifest', false, `Missing compatibility manifest at ${compatPath}`);
  } else {
    try {
      compatManifest = readJsonFile<CodexCompatPluginManifest>(compatPath);
      const compatErrors: string[] = [];
      if (compatManifest.name !== PLUGIN_NAME) {
        compatErrors.push(`name must be "${PLUGIN_NAME}"`);
      }
      if (rootManifest && compatManifest.version !== rootManifest.version) {
        compatErrors.push(
          `version "${compatManifest.version}" does not match root plugin.json "${rootManifest.version}"`
        );
      }
      if (compatManifest.skills !== './skills/') {
        compatErrors.push('skills must be "./skills/"');
      }
      if (compatManifest.mcpServers !== './mcp.json') {
        compatErrors.push('mcpServers must be "./mcp.json"');
      }
      compatErrors.push(...validateInterfaceListingFields(compatManifest.interface, '.codex-plugin/plugin.json interface'));
      const rootIface = rootManifest?.extensions?.['com.openai']?.interface;
      if (rootIface && compatManifest.interface) {
        for (const field of [
          'displayName',
          'shortDescription',
          'longDescription',
          'developerName',
          'category',
          'websiteURL',
          'supportURL',
          'privacyPolicyURL',
          'termsOfServiceURL'
        ] as const) {
          if (compatManifest.interface[field] !== rootIface[field]) {
            compatErrors.push(`.codex-plugin/plugin.json interface.${field} does not match root plugin.json`);
          }
        }
      }
      if (compatErrors.length === 0) {
        recordCheck('codex-compat-manifest', true, '.codex-plugin/plugin.json matches root plugin.json');
      } else {
        recordCheck('codex-compat-manifest', false, `.codex-plugin/plugin.json mismatch: ${compatErrors.join('; ')}`);
      }
    } catch (error) {
      recordCheck('codex-compat-manifest', false, error instanceof Error ? error.message : String(error));
    }
  }

  const iconErrors: string[] = [];
  const rootInterface = rootManifest?.extensions?.['com.openai']?.interface;
  const compatInterface = compatManifest?.interface;
  if (!rootInterface || !compatInterface) {
    iconErrors.push('Cannot verify plugin icons without valid interface metadata in both plugin.json manifests');
  } else {
    const brandColor = typeof rootInterface.brandColor === 'string' ? rootInterface.brandColor.trim() : '';
    const compatBrandColor = typeof compatInterface.brandColor === 'string' ? compatInterface.brandColor.trim() : '';
    if (!brandColor || !/^#[0-9A-Fa-f]{6}$/.test(brandColor)) {
      iconErrors.push('plugin.json extensions["com.openai"].interface.brandColor must be a 6-digit hex color');
    }
    if (!compatBrandColor || !/^#[0-9A-Fa-f]{6}$/.test(compatBrandColor)) {
      iconErrors.push('.codex-plugin/plugin.json interface.brandColor must be a 6-digit hex color');
    } else if (brandColor && compatBrandColor !== brandColor) {
      iconErrors.push(
        `.codex-plugin/plugin.json interface.brandColor "${compatBrandColor}" does not match root plugin.json "${brandColor}"`
      );
    }

    const iconFields: Array<{ field: 'composerIcon' | 'logo'; rootVal: unknown; compatVal: unknown }> = [
      { field: 'composerIcon', rootVal: rootInterface.composerIcon, compatVal: compatInterface.composerIcon },
      { field: 'logo', rootVal: rootInterface.logo, compatVal: compatInterface.logo }
    ];

    for (const { field, rootVal, compatVal } of iconFields) {
      const rootRel = typeof rootVal === 'string' ? rootVal.trim() : '';
      const compatRel = typeof compatVal === 'string' ? compatVal.trim() : '';
      if (!rootRel) {
        iconErrors.push(`plugin.json extensions["com.openai"].interface.${field} must be a non-empty relative path`);
        continue;
      }
      if (!compatRel) {
        iconErrors.push(`.codex-plugin/plugin.json interface.${field} must be a non-empty relative path`);
        continue;
      }
      if (rootRel !== compatRel) {
        iconErrors.push(
          `.codex-plugin/plugin.json interface.${field} "${compatRel}" does not match root plugin.json "${rootRel}"`
        );
        continue;
      }
      if (path.isAbsolute(rootRel) || !rootRel.startsWith('./')) {
        iconErrors.push(`${field} "${rootRel}" must be a relative path starting with "./"`);
        continue;
      }
      const resolvedIcon = path.resolve(resolvedPluginDir, rootRel);
      if (!isPathInside(resolvedPluginDir, resolvedIcon)) {
        iconErrors.push(`${field} "${rootRel}" escapes plugin bundle root`);
        continue;
      }
      if (!fs.existsSync(resolvedIcon) || !fs.statSync(resolvedIcon).isFile()) {
        iconErrors.push(`${field} file missing at ${rootRel}`);
        continue;
      }
      if (fs.statSync(resolvedIcon).size === 0) {
        iconErrors.push(`${field} file is empty at ${rootRel}`);
      }
    }

    if (iconErrors.length === 0) {
      recordCheck(
        'plugin-icons',
        true,
        `Plugin icons verified (composerIcon=${rootInterface.composerIcon}, logo=${rootInterface.logo}, brandColor=${brandColor})`
      );
    }
  }
  if (iconErrors.length > 0) {
    recordCheck('plugin-icons', false, iconErrors.join('; '));
  }

  const mcpPath = path.join(resolvedPluginDir, 'mcp.json');
  if (!fs.existsSync(mcpPath)) {
    recordCheck('mcp-config', false, `Missing mcp.json at ${mcpPath}`);
  } else {
    try {
      const rawMcp = readJsonFile<McpConfigFile>(mcpPath);
      const resolved = resolveMcpServerCommand(resolvedPluginDir);
      mcpServerCommand = resolved;
      const mcpErrors: string[] = [];
      if (rawMcp.$schema !== MCP_SCHEMA_URL) {
        mcpErrors.push(`$schema must be "${MCP_SCHEMA_URL}"`);
      }
      if (resolved.command.trim() !== 'node') {
        mcpErrors.push(`command must be "node", found "${resolved.command}"`);
      }
      if (
        resolved.rawArgs.length !== 1 ||
        resolved.rawArgs[0] !== '${PLUGIN_ROOT}/server/dist/cli.js'
      ) {
        mcpErrors.push('args must be strictly ["${PLUGIN_ROOT}/server/dist/cli.js"]');
      }
      if (resolved.rawCwd !== '${PLUGIN_ROOT}') {
        mcpErrors.push('cwd must be "${PLUGIN_ROOT}"');
      }
      if (mcpErrors.length === 0) {
        recordCheck('mcp-config', true, `mcp.json valid (${resolved.command} ${resolved.rawArgs.join(' ')})`);
      } else {
        recordCheck('mcp-config', false, `mcp.json validation failed: ${mcpErrors.join('; ')}`);
      }
    } catch (error) {
      recordCheck('mcp-config', false, error instanceof Error ? error.message : String(error));
    }
  }

  if (mcpServerCommand) {
    const scriptArg = mcpServerCommand.args[0];
    const runtimeErrors: string[] = [];
    const realPluginDir = fs.realpathSync(resolvedPluginDir);
    const checkTrustedRegularFile = (filePath: string, label: string, requireNonEmpty = true): void => {
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(filePath);
      } catch {
        runtimeErrors.push(`Missing ${label}`);
        return;
      }
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        runtimeErrors.push(`Untrusted or non-regular ${label} (symbolic links are not permitted)`);
        return;
      }
      if (requireNonEmpty && lstat.size === 0) {
        runtimeErrors.push(`Empty ${label}`);
        return;
      }
      const realFile = fs.realpathSync(filePath);
      if (!isPathInside(realPluginDir, realFile)) {
        runtimeErrors.push(`${label} escapes plugin root`);
      }
    };
    if (!scriptArg) {
      runtimeErrors.push('MCP server entrypoint missing: (none)');
    } else if (!isPathInside(resolvedPluginDir, scriptArg)) {
      runtimeErrors.push(`MCP server entrypoint escapes plugin root: ${scriptArg}`);
    } else {
      checkTrustedRegularFile(scriptArg, `MCP server entrypoint ${path.relative(resolvedPluginDir, scriptArg)}`);
    }
    const serverDistDir = path.join(resolvedPluginDir, 'server', 'dist');
    const legacyBundle = /^0\.1\.[4-6]$/.test(version ?? '');
    const serverModules = legacyBundle && !fs.lstatSync(path.join(serverDistDir, 'evidence.js'), { throwIfNoEntry: false })
      ? REQUIRED_SERVER_DIST_MODULES.filter((name) => name !== 'evidence.js' && name !== 'mcp-apps.js' && name !== 'mcp-apps-assets.js')
      : REQUIRED_SERVER_DIST_MODULES;
    for (const modName of serverModules) {
      checkTrustedRegularFile(path.join(serverDistDir, modName), `compiled MCP server module server/dist/${modName}`);
    }
    checkTrustedRegularFile(path.join(resolvedPluginDir, 'server', 'package.json'), 'bundled server/package.json');
    for (const depName of REQUIRED_SERVER_DEP_PACKAGES) {
      const depPkgPath = path.join(resolvedPluginDir, 'server', 'node_modules', ...depName.split('/'), 'package.json');
      checkTrustedRegularFile(depPkgPath, `bundled runtime dependency ${depName}`);
    }
    if (runtimeErrors.length === 0) {
      recordCheck(
        'mcp-server-runtime',
        true,
        `Bundled stdio MCP runtime verified (${serverModules.length} compiled modules and ${REQUIRED_SERVER_DEP_PACKAGES.length} dependency roots at ${path.relative(resolvedPluginDir, scriptArg!)})`
      );
    } else {
      recordCheck('mcp-server-runtime', false, runtimeErrors.join('; '));
    }
  } else {
    recordCheck('mcp-server-runtime', false, 'Cannot verify MCP server runtime without valid mcp.json');
  }

  const skillsDir = path.join(resolvedPluginDir, 'skills');
  if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) {
    recordCheck('skills', false, `Missing skills directory at ${skillsDir}`);
  } else {
    const skillErrors: string[] = [];
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) {
        skillErrors.push(`skills/${entry.name} is missing SKILL.md`);
        continue;
      }
      const skillContent = fs.readFileSync(skillFile, 'utf8');
      const fm = parseSkillFrontmatter(skillContent);
      if (!fm.name) {
        skillErrors.push(`skills/${entry.name}/SKILL.md missing frontmatter name`);
      } else if (fm.name !== entry.name) {
        skillErrors.push(`skills/${entry.name}/SKILL.md frontmatter name "${fm.name}" does not match folder "${entry.name}"`);
      }
      if (!fm.description) {
        skillErrors.push(`skills/${entry.name}/SKILL.md missing frontmatter description`);
      }
      skills.push(entry.name);
    }
    if (!skills.includes(PLUGIN_NAME)) {
      skillErrors.push(`Missing primary entry skill "${PLUGIN_NAME}"`);
    }
    if (skillErrors.length === 0) {
      recordCheck('skills', true, `${skills.length} skills verified (${skills.join(', ')})`);
    } else {
      recordCheck('skills', false, skillErrors.join('; '));
    }
  }

  const referencesDir = path.join(skillsDir, PLUGIN_NAME, 'references');
  const refErrors: string[] = [];
  for (const sub of ['roles', 'rubrics', 'templates']) {
    const subDir = path.join(referencesDir, sub);
    if (!fs.existsSync(subDir) || !fs.statSync(subDir).isDirectory()) {
      refErrors.push(`Missing references/${sub} directory`);
    } else {
      const files = fs.readdirSync(subDir).filter((name) => !name.startsWith('.'));
      if (files.length === 0) {
        refErrors.push(`references/${sub} directory is empty`);
      }
    }
  }
  if (!fs.existsSync(path.join(referencesDir, 'templates', 'SECONDNATURE.md'))) {
    refErrors.push('Missing references/templates/SECONDNATURE.md');
  }
  if (!fs.existsSync(path.join(referencesDir, 'templates', 'preview-shell.html'))) {
    refErrors.push('Missing references/templates/preview-shell.html');
  }
  if (refErrors.length === 0) {
    recordCheck('references', true, 'Staged roles, rubrics, and templates verified inside skills/secondnature/references/');
  } else {
    recordCheck('references', false, refErrors.join('; '));
  }

  const markdownFiles = collectFilesRecursive(skillsDir, (fullPath) => fullPath.endsWith('.md'));
  const linkErrors: string[] = [];
  let checkedLinks = 0;
  for (const mdFile of markdownFiles) {
    const content = fs.readFileSync(mdFile, 'utf8');
    const relMd = path.relative(resolvedPluginDir, mdFile);
    const localLinks = extractLocalMarkdownLinks(content);
    for (const target of localLinks) {
      checkedLinks += 1;
      if (path.isAbsolute(target)) {
        linkErrors.push(`${relMd}: absolute link "${target}" is not portable`);
        continue;
      }
      const resolvedTarget = path.resolve(path.dirname(mdFile), target);
      if (!isPathInside(resolvedPluginDir, resolvedTarget)) {
        linkErrors.push(`${relMd}: link "${target}" escapes plugin bundle root`);
        continue;
      }
      if (!fs.existsSync(resolvedTarget)) {
        linkErrors.push(`${relMd}: broken relative link "${target}"`);
      }
    }
  }
  if (linkErrors.length === 0) {
    recordCheck(
      'relative-links',
      true,
      `All ${checkedLinks} relative markdown links across ${markdownFiles.length} files resolved inside plugin root`
    );
  } else {
    recordCheck('relative-links', false, linkErrors.join('; '));
  }

  const agentTemplatesDir = path.join(resolvedPluginDir, 'agent-templates');
  if (!fs.existsSync(agentTemplatesDir) || !fs.statSync(agentTemplatesDir).isDirectory()) {
    recordCheck('agent-templates', false, `Missing agent-templates directory at ${agentTemplatesDir}`);
  } else {
    const tomlFiles = fs
      .readdirSync(agentTemplatesDir)
      .filter((name) => name.endsWith('.toml'))
      .sort();
    const tomlErrors: string[] = [];
    if (tomlFiles.length === 0) {
      tomlErrors.push('agent-templates directory contains no .toml templates');
    }
    for (const filename of tomlFiles) {
      agentTemplates.push(filename);
      const rawToml = fs.readFileSync(path.join(agentTemplatesDir, filename), 'utf8');
      tomlErrors.push(...validateTomlAgentTemplate(rawToml, filename));
    }
    if (tomlErrors.length === 0) {
      recordCheck('agent-templates', true, `${agentTemplates.length} optional .codex/agents TOML templates valid`);
    } else {
      recordCheck('agent-templates', false, tomlErrors.join('; '));
    }
  }

  const cliDir = path.join(resolvedPluginDir, 'cli');
  const requiresBundledCli = version !== undefined && version !== '0.1.0' && version !== '0.1.1';
  let cliDirStat: fs.Stats | undefined;
  try {
    cliDirStat = fs.lstatSync(cliDir);
  } catch {}
  if (cliDirStat) {
    const cliErrors: string[] = [];
    const realPluginDirForCli = fs.realpathSync(resolvedPluginDir);
    if (cliDirStat.isSymbolicLink() || !cliDirStat.isDirectory()) {
      cliErrors.push('cli/ must be a regular directory (symbolic links are not permitted)');
    } else {
      for (const cliMod of REQUIRED_CLI_MODULES) {
        const modPath = path.join(cliDir, cliMod);
        let modStat: fs.Stats;
        try {
          modStat = fs.lstatSync(modPath);
        } catch {
          cliErrors.push(`Missing bundled CLI file at cli/${cliMod}`);
          continue;
        }
        if (modStat.isSymbolicLink() || !modStat.isFile()) {
          cliErrors.push(`Untrusted or non-regular bundled CLI file at cli/${cliMod}`);
          continue;
        }
        if (modStat.size === 0) {
          cliErrors.push(`Empty bundled CLI file at cli/${cliMod}`);
          continue;
        }
        if (!isPathInside(realPluginDirForCli, fs.realpathSync(modPath))) {
          cliErrors.push(`Bundled CLI file cli/${cliMod} escapes plugin root`);
        }
      }
    }
    if (cliErrors.length === 0) {
      recordCheck('bundle-cli', true, 'Standalone installer/doctor CLI verified at cli/cli.js');
    } else {
      recordCheck('bundle-cli', false, cliErrors.join('; '));
    }
  } else if (requiresBundledCli) {
    recordCheck('bundle-cli', false, 'Missing standalone installer/doctor CLI directory at cli/');
  }

  const portableScanFiles = [
    pluginJsonPath,
    compatPath,
    mcpPath,
    ...collectFilesRecursive(path.join(resolvedPluginDir, 'assets'), (p) => p.endsWith('.svg')),
    ...collectFilesRecursive(skillsDir, (p) => p.endsWith('.md') || p.endsWith('.html') || p.endsWith('.json')),
    ...collectFilesRecursive(agentTemplatesDir, (p) => p.endsWith('.toml')),
    ...collectFilesRecursive(cliDir, (p) => p.endsWith('.js') || p.endsWith('.json'))
  ].filter((p) => fs.existsSync(p));

  const hardcodedPathFindings: string[] = [];
  for (const filePath of portableScanFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const matches = findHardcodedMachinePaths(content);
    if (matches.length > 0) {
      hardcodedPathFindings.push(`${path.relative(resolvedPluginDir, filePath)}: ${matches.join(', ')}`);
    }
  }
  if (hardcodedPathFindings.length === 0) {
    recordCheck('portable-paths', true, `Zero hardcoded developer paths across ${portableScanFiles.length} bundle files`);
  } else {
    recordCheck('portable-paths', false, `Hardcoded developer paths found: ${hardcodedPathFindings.join('; ')}`);
  }

  return {
    valid: issues.length === 0,
    version,
    skills,
    agentTemplates,
    mcpServerCommand,
    checks,
    issues
  };
}

export function runMcpServerStartupCheck(
  pluginDir: string,
  mcpServerCommand: ResolvedMcpServerCommand
): DoctorCheck {
  return probeMcpServer(pluginDir, mcpServerCommand).check;
}

export function probeMcpServer(
  pluginDir: string,
  mcpServerCommand: ResolvedMcpServerCommand
): { check: DoctorCheck; destructiveTools?: string[] } {
  const failure = (detail: string) => ({ check: { name: 'mcp-server-startup', passed: false, detail } });
  const resolvedPluginDir = path.resolve(pluginDir);
  const expectedScriptArg = path.join(resolvedPluginDir, 'server', 'dist', 'cli.js');
  if (
    mcpServerCommand.command.trim() !== 'node' ||
    mcpServerCommand.rawArgs.length !== 1 ||
    mcpServerCommand.rawArgs[0] !== '${PLUGIN_ROOT}/server/dist/cli.js' ||
    mcpServerCommand.rawCwd !== '${PLUGIN_ROOT}'
  ) {
    return failure('Refused to execute MCP startup probe: mcp.json command/args/cwd do not match strict bundled server contract');
  }
  const scriptArg = mcpServerCommand.args[0];
  if (!scriptArg || path.resolve(scriptArg) !== expectedScriptArg || !isPathInside(resolvedPluginDir, scriptArg)) {
    return failure('Refused to execute MCP startup probe outside verified plugin directory');
  }
  const treeErrors = scanBundleTreeForUntrustedEntries(resolvedPluginDir);
  if (treeErrors.length > 0) {
    return failure(`Refused to execute MCP startup probe: ${treeErrors[0]}`);
  }
  try {
    const scriptLstat = fs.lstatSync(scriptArg);
    if (scriptLstat.isSymbolicLink() || !scriptLstat.isFile()) {
      return failure('Refused to execute MCP startup probe: server entrypoint is a symbolic link or not a regular file');
    }
    const realPluginDir = fs.realpathSync(resolvedPluginDir);
    const realScript = fs.realpathSync(scriptArg);
    if (!isPathInside(realPluginDir, realScript)) {
      return failure('Refused to execute MCP startup probe: resolved server entrypoint escapes verified plugin directory');
    }
  } catch (error) {
    return failure(`Refused to execute MCP startup probe: ${error instanceof Error ? error.message : String(error)}`);
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-doctor-probe-'));
  const tempData = path.join(tempRoot, 'data');
  fs.mkdirSync(tempData, { recursive: true });
  const rpcInput = [
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'secondnature-codex-doctor', version: '1.0.0-rc.1' }
      }
    }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} })
  ].join('\n') + '\n';

  try {
    const res = spawnSync(process.execPath, [scriptArg, '--data-dir', tempData], {
      cwd: resolvedPluginDir,
      input: rpcInput,
      encoding: 'utf8',
      timeout: 8000,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: tempRoot,
        USERPROFILE: tempRoot,
        PLUGIN_ROOT: resolvedPluginDir,
        PLUGIN_DATA: tempData,
        SECONDNATURE_DATA_DIR: tempData
      }
    });
    if (res.error) {
      return failure(`Isolated stdio MCP startup probe failed to launch: ${res.error.message}`);
    }
    const lines = (res.stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const byId = new Map<number, Record<string, unknown>>();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { id?: number; result?: Record<string, unknown> };
        if (typeof parsed.id === 'number' && parsed.result) {
          byId.set(parsed.id, parsed.result);
        }
      } catch {}
    }
    const initRes = byId.get(1) as { protocolVersion?: string; serverInfo?: { name?: string; version?: string } } | undefined;
    const toolsRes = byId.get(2) as {
      tools?: {
        name: string;
        inputSchema?: Record<string, unknown>;
        annotations?: { destructiveHint?: boolean };
        _meta?: { ui?: { resourceUri?: string } };
      }[];
    } | undefined;
    const resourcesRes = byId.get(3) as {
      resources?: { uri?: string; mimeType?: string }[];
    } | undefined;
    const resources = Array.isArray(resourcesRes?.resources) ? resourcesRes.resources : [];
    const resourceCount = resources.length;
    const oversizedTools = Array.isArray(toolsRes?.tools)
      ? toolsRes.tools.filter((tool) => Buffer.byteLength(JSON.stringify(tool.inputSchema ?? {}), 'utf8') >= 4096)
      : [];
    const hasUiUri = (toolName: string, expectedUri: string): boolean =>
      Boolean(
        toolsRes?.tools?.some(
          (tool) => tool.name === toolName && tool._meta?.ui?.resourceUri === expectedUri
        )
      );
    const hasAppResource = (expectedUri: string): boolean =>
      resources.some(
        (res) => res.uri === expectedUri && res.mimeType === 'text/html;profile=mcp-app'
      );
    const uiContractOk =
      hasUiUri('sn_proposal_create', 'ui://secondnature/proposal-review') &&
      hasUiUri('sn_delivery_receipt', 'ui://secondnature/delivery-receipt') &&
      hasAppResource('ui://secondnature/proposal-review') &&
      hasAppResource('ui://secondnature/delivery-receipt');
    if (
      res.status !== 0 ||
      initRes?.protocolVersion !== '2025-11-25' ||
      initRes?.serverInfo?.name !== 'secondnature-core' ||
      !Array.isArray(toolsRes?.tools) ||
      toolsRes.tools.length !== 18 ||
      oversizedTools.length > 0 ||
      resourceCount !== 5 ||
      !uiContractOk
    ) {
      const stderrSummary = (res.stderr ?? '').trim().split(/\r?\n/).slice(0, 3).join(' | ');
      return failure(
        `Isolated stdio MCP startup probe failed (exit=${String(res.status)}, proto=${initRes?.protocolVersion ?? 'unknown'}, tools=${toolsRes?.tools?.length ?? 0}, oversized=${oversizedTools.length}, resources=${resourceCount}, uiOk=${String(uiContractOk)}${stderrSummary ? `, stderr=${stderrSummary}` : ''})`
      );
    }
    const destructiveTools = toolsRes.tools.every((tool) => typeof tool?.name === 'string' && tool.name)
      ? toolsRes.tools.filter((tool) => tool.annotations?.destructiveHint !== false).map((tool) => tool.name)
      : undefined;
    return {
      destructiveTools,
      check: {
        name: 'mcp-server-startup',
        passed: true,
        detail: `Isolated stdio MCP startup and tool discovery verified (${initRes.serverInfo.name}@${initRes.serverInfo.version ?? 'unknown'}, proto=${initRes.protocolVersion}, ${toolsRes.tools.length} tools, ${resourceCount} resources; local probe only — does not verify Codex runtime MCP approval policy)`
      }
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
