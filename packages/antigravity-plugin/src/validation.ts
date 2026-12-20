import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ALLOWED_MCP_SERVER_KEYS,
  ALLOWED_PLUGIN_MANIFEST_KEYS,
  AgyValidateOutput,
  AntigravityMcpConfigFile,
  AntigravityPluginManifest,
  BundleValidationResult,
  DoctorCheck,
  EXPECTED_SKILL_NAMES,
  EXPECTED_SUBAGENT_ROLE_IDS,
  FLASH_MODEL_ROLES,
  MAX_RULES_BYTES,
  MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER,
  MCP_DYNAMIC_TOOLS_FORBIDDEN_SET,
  MCP_SERVER_NAME,
  MIN_NODE_MAJOR,
  NO_NESTED_SUBAGENT_ROLES,
  NO_WRITE_ROLES,
  PLANNER_FORBIDDEN_TOOLS,
  PLUGIN_LOGO,
  PLUGIN_NAME,
  ParsedAgentFrontmatter,
  READ_ONLY_SHELL_ROLES,
  ResolvedMcpServerCommand,
  SHELL_FREE_ROLES,
  VALID_AGENT_MODELS,
  VALID_COMMAND_EXECUTION_POLICIES,
  VERBATIM_EDGE_CASES_REVIEW_PROMPT,
  VERBATIM_MAINTAINER_REVIEW_PROMPT,
  VERIFIED_ANTIGRAVITY_TOOL_SET,
  ValidateBundleOptions
} from './types.js';

const HARDCODED_PATH_PATTERNS: RegExp[] = [
  /\/Users\/[A-Za-z0-9._-]+\//g,
  /\/home\/[A-Za-z0-9._-]+\//g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g
];

const EXTERNAL_SCHEME_PATTERN = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const KEBAB_CASE_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ALLOWED_LOGO_EXTENSIONS = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp']);
const KNOWN_AGENT_FRONTMATTER_KEYS = new Set([
  'name',
  'description',
  'model',
  'mainAgent',
  'subagent',
  'commandExecutionPolicy',
  'inheritMcp',
  'inheritCustomizations',
  'excludeDefaultComponents',
  'tools',
  'skills'
]);

const NO_WRITE_ROLE_SET = new Set<string>(NO_WRITE_ROLES);
const SHELL_FREE_ROLE_SET = new Set<string>(SHELL_FREE_ROLES);
const READ_ONLY_SHELL_ROLE_SET = new Set<string>(READ_ONLY_SHELL_ROLES);
const FLASH_MODEL_ROLE_SET = new Set<string>(FLASH_MODEL_ROLES);
const NO_NESTED_SUBAGENT_ROLE_SET = new Set<string>(NO_NESTED_SUBAGENT_ROLES);
const EXPECTED_SUBAGENT_ROLE_SET = new Set<string>(EXPECTED_SUBAGENT_ROLE_IDS);
const CODEX_ISM_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'codex', pattern: /\bcodex\b/i },
  { label: '.codex/agents', pattern: /\.codex\/agents/i },
  { label: 'collaboration.list_agents', pattern: /collaboration\.list_agents/i }
];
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

function unquoteYamlScalar(raw: string): string {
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

function splitFrontmatter(content: string): { block?: string; body: string } {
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

export function parseAgentFrontmatter(content: string): ParsedAgentFrontmatter {
  const { block, body } = splitFrontmatter(content);
  const parsed: ParsedAgentFrontmatter = {
    tools: [],
    unknownKeys: [],
    body: body.trim()
  };
  if (!block) {
    return parsed;
  }

  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    if (!rawLine.trim() || rawLine.startsWith(' ') || rawLine.startsWith('\t')) {
      continue;
    }
    const colonIdx = rawLine.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const key = rawLine.slice(0, colonIdx).trim();
    const rawVal = rawLine.slice(colonIdx + 1).trim();

    if (!KNOWN_AGENT_FRONTMATTER_KEYS.has(key)) {
      parsed.unknownKeys.push(key);
      continue;
    }

    if (key === 'tools') {
      if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        const inner = rawVal.slice(1, -1).trim();
        if (inner) {
          for (const item of inner.split(',')) {
            const toolName = unquoteYamlScalar(item);
            if (toolName) {
              parsed.tools.push(toolName);
            }
          }
        }
      } else if (!rawVal) {
        while (i + 1 < lines.length) {
          const nextLine = lines[i + 1] ?? '';
          const match = nextLine.match(/^\s*-\s+(.+?)\s*$/);
          if (match && match[1]) {
            const toolName = unquoteYamlScalar(match[1]);
            if (toolName) {
              parsed.tools.push(toolName);
            }
            i += 1;
          } else if (nextLine.trim() === '') {
            i += 1;
          } else {
            break;
          }
        }
      }
      continue;
    }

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

    if (key === 'name') {
      parsed.name = value;
    } else if (key === 'description') {
      parsed.description = value;
    } else if (key === 'model') {
      parsed.model = value;
    } else if (key === 'commandExecutionPolicy') {
      parsed.commandExecutionPolicy = value;
    } else if (key === 'mainAgent') {
      if (value === 'true') {
        parsed.mainAgent = true;
      } else if (value === 'false') {
        parsed.mainAgent = false;
      }
    } else if (key === 'subagent') {
      if (value === 'true') {
        parsed.subagent = true;
      } else if (value === 'false') {
        parsed.subagent = false;
      }
    } else if (key === 'inheritMcp') {
      if (value === 'true') {
        parsed.inheritMcp = true;
      } else if (value === 'false') {
        parsed.inheritMcp = false;
      }
    }
  }

  return parsed;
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

export function resolveMcpServerCommand(pluginDir: string): ResolvedMcpServerCommand {
  const resolvedPluginDir = path.resolve(pluginDir);
  const mcpPath = path.join(resolvedPluginDir, 'mcp_config.json');
  if (!fs.existsSync(mcpPath)) {
    throw new Error(`Missing mcp_config.json at ${mcpPath}`);
  }
  const rawConfig = readJsonFile<Record<string, unknown>>(mcpPath);
  const extraTopKeys = Object.keys(rawConfig).filter((key) => key !== 'mcpServers');
  if (extraTopKeys.length > 0) {
    throw new Error(`mcp_config.json contains unsupported top-level keys: ${extraTopKeys.join(', ')}`);
  }
  const config = rawConfig as unknown as AntigravityMcpConfigFile;
  const entry = config.mcpServers?.[MCP_SERVER_NAME];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`mcp_config.json does not declare mcpServers["${MCP_SERVER_NAME}"]`);
  }
  const entryRecord = entry as unknown as Record<string, unknown>;
  const unknownEntryKeys = Object.keys(entryRecord).filter((key) => !ALLOWED_MCP_SERVER_KEYS.has(key));
  if (unknownEntryKeys.length > 0) {
    throw new Error(
      `mcpServers["${MCP_SERVER_NAME}"] contains unsupported keys for Antigravity --strict: ${unknownEntryKeys.join(', ')}`
    );
  }
  if (typeof entry.command !== 'string' || !entry.command.trim()) {
    throw new Error(`mcpServers["${MCP_SERVER_NAME}"].command must be a non-empty string`);
  }
  if (!Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== 'string')) {
    throw new Error(`mcpServers["${MCP_SERVER_NAME}"].args must be a string array`);
  }
  if (entry.env !== undefined) {
    if (typeof entry.env !== 'object' || entry.env === null || Array.isArray(entry.env)) {
      throw new Error(`mcpServers["${MCP_SERVER_NAME}"].env must be an object`);
    }
    if ('PLUGIN_ROOT' in entry.env || 'PLUGIN_DATA' in entry.env) {
      throw new Error(`mcpServers["${MCP_SERVER_NAME}"].env must not duplicate PLUGIN_ROOT or PLUGIN_DATA`);
    }
  }
  const rawCwd = typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd : '${PLUGIN_ROOT}';
  const substitute = (value: string): string => value.replaceAll('${PLUGIN_ROOT}', resolvedPluginDir);

  return {
    serverName: MCP_SERVER_NAME,
    command: substitute(entry.command),
    args: entry.args.map(substitute),
    cwd: substitute(rawCwd),
    rawArgs: [...entry.args],
    rawCwd
  };
}

function isExecutableFile(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function findAgyBinary(override?: string): string | undefined {
  if (override) {
    const resolved = path.resolve(override);
    return isExecutableFile(resolved) ? resolved : undefined;
  }
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, binName);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  const fallback = path.join(os.homedir(), '.local', 'bin', binName);
  if (isExecutableFile(fallback)) {
    return fallback;
  }
  return undefined;
}

export function runAgyPluginValidate(
  pluginDir: string,
  agyBinary?: string
): { executed: boolean; passed: boolean; detail: string; output?: AgyValidateOutput } {
  const bin = findAgyBinary(agyBinary);
  if (!bin) {
    return {
      executed: false,
      passed: false,
      detail: agyBinary
        ? `Specified agy binary is not executable: ${agyBinary}`
        : 'agy CLI not found on PATH or ~/.local/bin/agy'
    };
  }

  const resolvedPluginDir = path.resolve(pluginDir);
  try {
    const stdout = execFileSync(bin, ['plugin', 'validate', '--strict', '--json', resolvedPluginDir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const parsed = JSON.parse(stdout) as AgyValidateOutput;
    const findings = parsed.findings ?? [];
    const strictProblems = findings.filter(
      (item) => item.severity === 'error' || item.severity === 'warning'
    );
    if (strictProblems.length > 0) {
      return {
        executed: true,
        passed: false,
        detail: `agy plugin validate --strict reported ${strictProblems.length} error/warning finding(s): ${strictProblems
          .map((item) => `${item.file ?? 'plugin'}: ${item.message}`)
          .join('; ')}`,
        output: parsed
      };
    }
    const components = parsed.components ?? {};
    return {
      executed: true,
      passed: true,
      detail: `agy plugin validate --strict passed with 0 errors, 0 warnings (skills=${components.skills ?? 0}, agents=${components.agents ?? 0}, rules=${components.rules ?? 0}, mcpServers=${components.mcpServers ?? 0})`,
      output: parsed
    };
  } catch (error) {
    const execErr = error as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const stdoutText =
      typeof execErr.stdout === 'string'
        ? execErr.stdout
        : Buffer.isBuffer(execErr.stdout)
          ? execErr.stdout.toString('utf8')
          : '';
    const stderrText =
      typeof execErr.stderr === 'string'
        ? execErr.stderr
        : Buffer.isBuffer(execErr.stderr)
          ? execErr.stderr.toString('utf8')
          : '';
    let parsed: AgyValidateOutput | undefined;
    if (stdoutText.trim()) {
      try {
        parsed = JSON.parse(stdoutText) as AgyValidateOutput;
      } catch {}
    }
    const findings = parsed?.findings ?? [];
    const summary =
      findings.length > 0
        ? findings.map((item) => `[${item.severity}] ${item.file ?? 'plugin'}: ${item.message}`).join('; ')
        : stderrText.trim() || execErr.message || 'agy plugin validate failed';
    return {
      executed: true,
      passed: false,
      detail: `agy plugin validate --strict failed: ${summary}`,
      output: parsed
    };
  }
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

function isHttpsUrl(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('https://') && value.length > 'https://'.length;
}

export function validateAntigravityBundle(
  pluginDir: string,
  options: ValidateBundleOptions = {}
): BundleValidationResult {
  const resolvedPluginDir = path.resolve(pluginDir);
  const checks: DoctorCheck[] = [];
  const issues: string[] = [];
  const skills: string[] = [];
  const agents: string[] = [];
  let version: string | undefined;
  let rulesBytes: number | undefined;
  let mcpServerCommand: ResolvedMcpServerCommand | undefined;
  let agyValidateOutput: AgyValidateOutput | undefined;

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
  let manifest: AntigravityPluginManifest | undefined;
  if (!fs.existsSync(pluginJsonPath)) {
    recordCheck('plugin-manifest', false, `Missing plugin.json at ${pluginJsonPath}`);
  } else {
    try {
      const rawManifest = readJsonFile<Record<string, unknown>>(pluginJsonPath);
      const manifestErrors: string[] = [];
      const unknownKeys = Object.keys(rawManifest).filter((key) => !ALLOWED_PLUGIN_MANIFEST_KEYS.has(key));
      if (unknownKeys.length > 0) {
        manifestErrors.push(`unsupported top-level keys: ${unknownKeys.join(', ')}`);
      }
      manifest = rawManifest as unknown as AntigravityPluginManifest;

      if (manifest.name !== PLUGIN_NAME || !KEBAB_CASE_PATTERN.test(manifest.name)) {
        manifestErrors.push(`name must be "${PLUGIN_NAME}" (kebab-case)`);
      }
      if (typeof manifest.displayName !== 'string' || !manifest.displayName.trim()) {
        manifestErrors.push('displayName must be a non-empty string');
      }
      if (typeof manifest.description !== 'string' || !manifest.description.trim()) {
        manifestErrors.push('description must be a non-empty string');
      }
      if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
        manifestErrors.push('version must be a non-empty string');
      } else {
        version = manifest.version;
      }
      if (typeof manifest.logo !== 'string' || manifest.logo !== PLUGIN_LOGO) {
        manifestErrors.push(`logo must be "${PLUGIN_LOGO}"`);
      }
      if (
        !Array.isArray(manifest.suggestedPrompts) ||
        manifest.suggestedPrompts.length < 1 ||
        manifest.suggestedPrompts.length > 3 ||
        manifest.suggestedPrompts.some((item) => typeof item !== 'string' || !item.trim())
      ) {
        manifestErrors.push('suggestedPrompts must be an array of 1 to 3 non-empty strings');
      }
      if (typeof manifest.author === 'string') {
        if (!manifest.author.trim()) {
          manifestErrors.push('author string must be non-empty');
        }
      } else if (manifest.author && typeof manifest.author === 'object' && !Array.isArray(manifest.author)) {
        if (typeof manifest.author.name !== 'string' || !manifest.author.name.trim()) {
          manifestErrors.push('author.name must be a non-empty string');
        }
        if (manifest.author.url !== undefined && !isHttpsUrl(manifest.author.url)) {
          manifestErrors.push('author.url must be an https:// URL');
        }
      } else {
        manifestErrors.push('author must be a string or { name, url } object');
      }
      if (!isHttpsUrl(manifest.homepage)) {
        manifestErrors.push('homepage must be an https:// URL');
      }
      if (!isHttpsUrl(manifest.repository)) {
        manifestErrors.push('repository must be an https:// URL string');
      }

      if (manifestErrors.length === 0) {
        recordCheck(
          'plugin-manifest',
          true,
          `plugin.json valid (name=${manifest.name}, displayName=${manifest.displayName}, version=${manifest.version})`
        );
      } else {
        recordCheck('plugin-manifest', false, `plugin.json validation failed: ${manifestErrors.join('; ')}`);
      }
    } catch (error) {
      recordCheck('plugin-manifest', false, error instanceof Error ? error.message : String(error));
    }
  }

  const iconErrors: string[] = [];
  if (!manifest?.logo || typeof manifest.logo !== 'string') {
    iconErrors.push('Cannot verify plugin icon without valid plugin.json logo field');
  } else {
    const logoRel = manifest.logo.trim();
    if (path.isAbsolute(logoRel) || EXTERNAL_SCHEME_PATTERN.test(logoRel)) {
      iconErrors.push(`logo "${logoRel}" must be a relative path inside the plugin directory`);
    } else {
      const ext = path.extname(logoRel).toLowerCase();
      if (!ALLOWED_LOGO_EXTENSIONS.has(ext)) {
        iconErrors.push(`logo "${logoRel}" has unsupported extension "${ext}"`);
      }
      const resolvedLogo = path.resolve(resolvedPluginDir, logoRel);
      if (!isPathInside(resolvedPluginDir, resolvedLogo)) {
        iconErrors.push(`logo "${logoRel}" escapes plugin bundle root`);
      } else if (!fs.existsSync(resolvedLogo) || !fs.statSync(resolvedLogo).isFile()) {
        iconErrors.push(`logo file missing at ${logoRel}`);
      } else if (fs.statSync(resolvedLogo).size === 0) {
        iconErrors.push(`logo file is empty at ${logoRel}`);
      } else if (ext === '.svg') {
        const svgContent = fs.readFileSync(resolvedLogo, 'utf8');
        if (svgContent.includes('<!--')) {
          iconErrors.push(`logo SVG at ${logoRel} must not contain XML comments`);
        }
      }
    }
  }
  if (iconErrors.length === 0) {
    recordCheck('plugin-icon', true, `Plugin icon verified at ${manifest!.logo}`);
  } else {
    recordCheck('plugin-icon', false, iconErrors.join('; '));
  }

  const mcpPath = path.join(resolvedPluginDir, 'mcp_config.json');
  if (!fs.existsSync(mcpPath)) {
    recordCheck('mcp-config', false, `Missing mcp_config.json at ${mcpPath}`);
  } else {
    try {
      const resolved = resolveMcpServerCommand(resolvedPluginDir);
      mcpServerCommand = resolved;
      const mcpErrors: string[] = [];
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
        recordCheck(
          'mcp-config',
          true,
          `mcp_config.json valid (server=${resolved.serverName}, ${resolved.command} ${resolved.rawArgs.join(' ')})`
        );
      } else {
        recordCheck('mcp-config', false, `mcp_config.json validation failed: ${mcpErrors.join('; ')}`);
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
        'mcp-server',
        true,
        `Bundled stdio MCP runtime verified (${serverModules.length} compiled modules and ${REQUIRED_SERVER_DEP_PACKAGES.length} dependency roots at ${path.relative(resolvedPluginDir, scriptArg!)})`
      );
    } else {
      recordCheck('mcp-server', false, runtimeErrors.join('; '));
    }
  } else {
    recordCheck('mcp-server', false, 'Cannot verify MCP server runtime without valid mcp_config.json');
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
        skillErrors.push(
          `skills/${entry.name}/SKILL.md frontmatter name "${fm.name}" does not match folder "${entry.name}"`
        );
      }
      if (!fm.description) {
        skillErrors.push(`skills/${entry.name}/SKILL.md missing frontmatter description`);
      }
      if (entry.name === 'secondnature-review') {
        if (!skillContent.includes(VERBATIM_MAINTAINER_REVIEW_PROMPT)) {
          skillErrors.push('skills/secondnature-review/SKILL.md is missing verbatim Maintainer Review prompt');
        }
        if (!skillContent.includes(VERBATIM_EDGE_CASES_REVIEW_PROMPT)) {
          skillErrors.push('skills/secondnature-review/SKILL.md is missing verbatim Edge Case Discovery prompt');
        }
      }
      skills.push(entry.name);
    }
    for (const expectedSkill of EXPECTED_SKILL_NAMES) {
      if (!skills.includes(expectedSkill)) {
        skillErrors.push(`Missing required skill "${expectedSkill}"`);
      }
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
  if (!fs.existsSync(path.join(referencesDir, 'rubrics', 'visual-ux-rubric.md'))) {
    refErrors.push('Missing references/rubrics/visual-ux-rubric.md');
  }
  if (refErrors.length === 0) {
    recordCheck('references', true, 'Staged roles, rubrics, and templates verified inside skills/secondnature/references/');
  } else {
    recordCheck('references', false, refErrors.join('; '));
  }

  const agentsDir = path.join(resolvedPluginDir, 'agents');
  const parsedAgentsByRole = new Map<string, ParsedAgentFrontmatter>();
  if (!fs.existsSync(agentsDir) || !fs.statSync(agentsDir).isDirectory()) {
    recordCheck('agents', false, `Missing agents directory at ${agentsDir}`);
  } else {
    const agentErrors: string[] = [];
    const mdFiles = fs
      .readdirSync(agentsDir)
      .filter((name) => name.endsWith('.md'))
      .sort();

    for (const filename of mdFiles) {
      const stem = path.basename(filename, '.md');
      const fullPath = path.join(agentsDir, filename);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const fm = parseAgentFrontmatter(raw);
      agents.push(stem);

      if (!stem.startsWith(`${PLUGIN_NAME}-`)) {
        agentErrors.push(`${filename}: agent name must start with "${PLUGIN_NAME}-"`);
      }
      if (!fm.name || fm.name !== stem) {
        agentErrors.push(`${filename}: frontmatter name "${fm.name ?? '(missing)'}" must match filename stem "${stem}"`);
      }
      if (!fm.description) {
        agentErrors.push(`${filename}: missing required non-empty frontmatter description`);
      }
      if (!fm.model || !VALID_AGENT_MODELS.has(fm.model)) {
        agentErrors.push(`${filename}: invalid or missing model tier "${fm.model ?? '(missing)'}"`);
      }
      if (fm.mainAgent !== false) {
        agentErrors.push(`${filename}: mainAgent must be false`);
      }
      if (fm.subagent !== true) {
        agentErrors.push(`${filename}: subagent must be true`);
      }
      if (!fm.commandExecutionPolicy || !VALID_COMMAND_EXECUTION_POLICIES.has(fm.commandExecutionPolicy)) {
        agentErrors.push(
          `${filename}: invalid or missing commandExecutionPolicy "${fm.commandExecutionPolicy ?? '(missing)'}"`
        );
      }
      if (fm.inheritMcp !== true) {
        agentErrors.push(`${filename}: inheritMcp must be true`);
      }
      if (!fm.tools.includes('send_message')) {
        agentErrors.push(`${filename}: every subagent must include send_message in tools allowlist`);
      }
      if (fm.unknownKeys.length > 0) {
        agentErrors.push(`${filename}: unsupported frontmatter keys (${fm.unknownKeys.join(', ')})`);
      }
      if (fm.tools.length === 0) {
        agentErrors.push(`${filename}: tools allowlist must be non-empty`);
      } else {
        const forbiddenDynamicMcp = fm.tools.filter((tool) => MCP_DYNAMIC_TOOLS_FORBIDDEN_SET.has(tool));
        if (forbiddenDynamicMcp.length > 0) {
          agentErrors.push(
            `${filename}: dynamic MCP tools (${forbiddenDynamicMcp.join(', ')}) are injected by inheritMcp: true and must NOT appear in static tools frontmatter`
          );
        }
        const unverified = fm.tools.filter(
          (tool) => !VERIFIED_ANTIGRAVITY_TOOL_SET.has(tool) && !MCP_DYNAMIC_TOOLS_FORBIDDEN_SET.has(tool)
        );
        if (unverified.length > 0) {
          agentErrors.push(`${filename}: unverified Antigravity tool names (${unverified.join(', ')})`);
        }
      }
      if (!fm.body) {
        agentErrors.push(`${filename}: agent system prompt body is empty`);
      }

      const roleId = stem.slice(`${PLUGIN_NAME}-`.length);
      parsedAgentsByRole.set(roleId, fm);

      if (FLASH_MODEL_ROLE_SET.has(roleId)) {
        if (fm.model !== 'flash') {
          agentErrors.push(`${filename}: mechanical role "${roleId}" must set model to "flash"`);
        }
      } else if (EXPECTED_SUBAGENT_ROLE_SET.has(roleId) && fm.model !== 'inherit') {
        agentErrors.push(`${filename}: role "${roleId}" must set model to "inherit"`);
      }
      if (NO_NESTED_SUBAGENT_ROLE_SET.has(roleId)) {
        const nestedSubagentTools = fm.tools.filter(
          (tool) => tool === 'invoke_subagent' || tool === 'manage_subagents'
        );
        if (nestedSubagentTools.length > 0) {
          agentErrors.push(
            `${filename}: ${roleId} must exclude nested subagent tools (${nestedSubagentTools.join(', ')}); top-level orchestrator launches built-in browser`
          );
        }
      }

      if (NO_WRITE_ROLE_SET.has(roleId)) {
        const writeTools = fm.tools.filter((tool) => tool === 'write_file' || tool === 'edit_file');
        if (writeTools.length > 0) {
          agentErrors.push(`${filename}: no-write role must exclude file-editing tools (${writeTools.join(', ')})`);
        }
      }
      if (SHELL_FREE_ROLE_SET.has(roleId)) {
        if (fm.commandExecutionPolicy !== 'off') {
          agentErrors.push(`${filename}: shell-free role must set commandExecutionPolicy to "off"`);
        }
        const shellTools = fm.tools.filter((tool) => tool === 'run_command' || tool === 'manage_task');
        if (shellTools.length > 0) {
          agentErrors.push(`${filename}: shell-free role must exclude shell tools (${shellTools.join(', ')})`);
        }
      }
      if (READ_ONLY_SHELL_ROLE_SET.has(roleId)) {
        if (fm.commandExecutionPolicy !== 'sandbox') {
          agentErrors.push(`${filename}: read-only shell role must set commandExecutionPolicy to "sandbox"`);
        }
        if (!fm.tools.includes('run_command')) {
          agentErrors.push(`${filename}: read-only shell role must include run_command`);
        }
      }
      if (roleId === 'researcher' && !fm.tools.includes('search_web')) {
        agentErrors.push(`${filename}: researcher role must include search_web`);
      }
      if (roleId === 'final-review-maintainer' && !fm.body.includes(VERBATIM_MAINTAINER_REVIEW_PROMPT)) {
        agentErrors.push(`${filename}: missing verbatim Maintainer Review prompt from PRODUCT.md`);
      }
      if (roleId === 'final-review-edge-cases' && !fm.body.includes(VERBATIM_EDGE_CASES_REVIEW_PROMPT)) {
        agentErrors.push(`${filename}: missing verbatim Edge Case Discovery prompt from PRODUCT.md`);
      }
    }

    for (const roleId of EXPECTED_SUBAGENT_ROLE_IDS) {
      const expectedName = `${PLUGIN_NAME}-${roleId}`;
      if (!agents.includes(expectedName)) {
        agentErrors.push(`Missing required subagent "${expectedName}.md"`);
      }
    }

    if (agentErrors.length === 0) {
      recordCheck('agents', true, `${agents.length} bundled Antigravity subagents verified`);
    } else {
      recordCheck('agents', false, agentErrors.join('; '));
    }
  }

  const isolationErrors: string[] = [];
  for (const plannerRole of ['planner-a', 'planner-b'] as const) {
    const fm = parsedAgentsByRole.get(plannerRole);
    const agentName = `${PLUGIN_NAME}-${plannerRole}`;
    if (!fm) {
      isolationErrors.push(`Missing ${agentName}.md for blind planner isolation check`);
      continue;
    }
    const forbiddenPresent = fm.tools.filter((tool) =>
      (PLANNER_FORBIDDEN_TOOLS as readonly string[]).includes(tool)
    );
    if (forbiddenPresent.length > 0) {
      isolationErrors.push(
        `${agentName}: forbidden tools present in allowlist (${forbiddenPresent.join(', ')})`
      );
    }
    const dynamicMcpPresent = fm.tools.filter((tool) =>
      (MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER as readonly string[]).includes(tool)
    );
    if (dynamicMcpPresent.length > 0) {
      isolationErrors.push(
        `${agentName}: dynamic MCP tools (${dynamicMcpPresent.join(', ')}) must NOT appear in static tools allowlist`
      );
    }
    const extraTools = fm.tools.filter(
      (tool) =>
        tool !== 'read_file' &&
        tool !== 'send_message' &&
        !(PLANNER_FORBIDDEN_TOOLS as readonly string[]).includes(tool) &&
        !(MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER as readonly string[]).includes(tool)
    );
    if (extraTools.length > 0) {
      isolationErrors.push(
        `${agentName}: unexpected extra tools in blind planner allowlist (${extraTools.join(', ')})`
      );
    }
    if (!fm.tools.includes('read_file')) {
      isolationErrors.push(`${agentName}: missing read_file in read-only allowlist`);
    }
    if (!fm.tools.includes('send_message')) {
      isolationErrors.push(`${agentName}: missing send_message for parent-only metadata reply`);
    }
    if (fm.commandExecutionPolicy !== 'off') {
      isolationErrors.push(`${agentName}: commandExecutionPolicy must be "off"`);
    }
    if (fm.inheritMcp !== true) {
      isolationErrors.push(`${agentName}: inheritMcp must be true for sn_plan_submit access`);
    }
    if (!fm.body.includes('sn_plan_submit') || !fm.body.includes('"sealed": true')) {
      isolationErrors.push(`${agentName}: body must require sn_plan_submit and metadata-only sealed JSON handoff`);
    }
    if (!fm.body.includes('send_message') || !/parent caller ID/i.test(fm.body) || !/NEVER message any sibling/i.test(fm.body)) {
      isolationErrors.push(
        `${agentName}: body must restrict send_message to parent caller ID and forbid sibling messaging`
      );
    }
  }
  if (isolationErrors.length === 0) {
    recordCheck(
      'planner-isolation',
      true,
      'Blind Planner A & B allow strictly [read_file, send_message] with inheritMcp=true (zero static dynamic MCP or forbidden tools), set commandExecutionPolicy="off", and enforce metadata-only sealed handoff'
    );
  } else {
    recordCheck('planner-isolation', false, isolationErrors.join('; '));
  }

  const rulesPath = path.join(resolvedPluginDir, 'rules', 'AGENTS.md');
  if (!fs.existsSync(rulesPath) || !fs.statSync(rulesPath).isFile()) {
    recordCheck('rules', false, `Missing always-on plugin rules at ${rulesPath}`);
  } else {
    const rawRules = fs.readFileSync(rulesPath, 'utf8');
    const byteLength = Buffer.byteLength(rawRules, 'utf8');
    rulesBytes = byteLength;
    const ruleErrors: string[] = [];
    if (!rawRules.trim()) {
      ruleErrors.push('rules/AGENTS.md must not be empty');
    }
    const normalizedRules = rawRules.replace(/\r\n/g, '\n');
    if (normalizedRules.startsWith('---\n') || normalizedRules === '---') {
      ruleErrors.push('rules/AGENTS.md must be plain markdown with no YAML frontmatter');
    }
    if (byteLength >= MAX_RULES_BYTES) {
      ruleErrors.push(`rules/AGENTS.md is ${byteLength} bytes, which reaches/exceeds the ${MAX_RULES_BYTES}-byte cap`);
    }
    if (
      !rawRules.includes('Never auto-activate Secondnature or call `sn_*` MCP tools on ordinary requests') ||
      !rawRules.includes('Activate a Secondnature skill **ONLY** when the user explicitly requests Secondnature') ||
      !rawRules.includes(
        'ONLY when a Secondnature skill is active or when resuming an initialized Secondnature project'
      ) ||
      !rawRules.includes('ordinary non-Secondnature conversations')
    ) {
      ruleErrors.push(
        'rules/AGENTS.md must explicitly forbid auto-activation, scope Sections 2 and 3 to active Secondnature sessions, and exclude ordinary non-Secondnature conversations'
      );
    }
    if (ruleErrors.length === 0) {
      recordCheck('rules', true, `rules/AGENTS.md valid scoped plain markdown (${byteLength} bytes < ${MAX_RULES_BYTES} limit)`);
    } else {
      recordCheck('rules', false, ruleErrors.join('; '));
    }
  }

  const markdownFiles = [
    ...collectFilesRecursive(skillsDir, (p) => p.endsWith('.md')),
    ...collectFilesRecursive(agentsDir, (p) => p.endsWith('.md')),
    ...collectFilesRecursive(path.join(resolvedPluginDir, 'rules'), (p) => p.endsWith('.md'))
  ];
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

  const hostNeutralityErrors: string[] = [];
  const agentMdFiles = collectFilesRecursive(agentsDir, (p) => p.endsWith('.md'));
  for (const agentFile of agentMdFiles) {
    const content = fs.readFileSync(agentFile, 'utf8');
    const relPath = path.relative(resolvedPluginDir, agentFile);
    if (content.includes('../skills/')) {
      hostNeutralityErrors.push(`${relPath}: contains unresolvable "../skills/" relative link`);
    }
  }
  const neutralityScanFiles = [
    ...collectFilesRecursive(skillsDir, (p) => p.endsWith('.md') || p.endsWith('.html')),
    ...agentMdFiles,
    ...collectFilesRecursive(path.join(resolvedPluginDir, 'rules'), (p) => p.endsWith('.md'))
  ];
  for (const filePath of neutralityScanFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const relPath = path.relative(resolvedPluginDir, filePath);
    for (const check of CODEX_ISM_PATTERNS) {
      if (check.pattern.test(content)) {
        hostNeutralityErrors.push(`${relPath}: contains host-specific Codex reference (${check.label})`);
      }
    }
  }
  if (hostNeutralityErrors.length === 0) {
    recordCheck(
      'host-neutrality',
      true,
      `Zero Codex-isms across ${neutralityScanFiles.length} files and zero unresolvable ../skills/ links across ${agentMdFiles.length} agents`
    );
  } else {
    recordCheck('host-neutrality', false, hostNeutralityErrors.join('; '));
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
    mcpPath,
    path.join(resolvedPluginDir, 'README.md'),
    ...collectFilesRecursive(path.join(resolvedPluginDir, 'assets'), (p) => p.endsWith('.svg')),
    ...collectFilesRecursive(path.join(resolvedPluginDir, 'rules'), (p) => p.endsWith('.md')),
    ...collectFilesRecursive(skillsDir, (p) => p.endsWith('.md') || p.endsWith('.html') || p.endsWith('.json')),
    ...collectFilesRecursive(agentsDir, (p) => p.endsWith('.md')),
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

  if (options.runAgyValidate !== false) {
    const agyResult = runAgyPluginValidate(resolvedPluginDir, options.agyBinary);
    agyValidateOutput = agyResult.output;
    if (agyResult.executed) {
      recordCheck('agy-validate', agyResult.passed, agyResult.detail);
    } else if (options.runAgyValidate === true) {
      recordCheck('agy-validate', false, agyResult.detail);
    } else {
      recordCheck('agy-validate', true, `${agyResult.detail}; skipped optional strict agy validation`);
    }
  }

  return {
    valid: issues.length === 0,
    version,
    skills,
    agents,
    rulesBytes,
    mcpServerCommand,
    agyValidateOutput,
    checks,
    issues
  };
}

export function runMcpServerStartupCheck(
  pluginDir: string,
  mcpServerCommand: ResolvedMcpServerCommand
): DoctorCheck {
  const resolvedPluginDir = path.resolve(pluginDir);
  const expectedScriptArg = path.join(resolvedPluginDir, 'server', 'dist', 'cli.js');
  if (
    mcpServerCommand.command.trim() !== 'node' ||
    mcpServerCommand.rawArgs.length !== 1 ||
    mcpServerCommand.rawArgs[0] !== '${PLUGIN_ROOT}/server/dist/cli.js' ||
    mcpServerCommand.rawCwd !== '${PLUGIN_ROOT}'
  ) {
    return {
      name: 'mcp-server-startup',
      passed: false,
      detail: 'Refused to execute MCP startup probe: mcp_config.json command/args/cwd do not match strict bundled server contract'
    };
  }
  const scriptArg = mcpServerCommand.args[0];
  if (!scriptArg || path.resolve(scriptArg) !== expectedScriptArg || !isPathInside(resolvedPluginDir, scriptArg)) {
    return {
      name: 'mcp-server-startup',
      passed: false,
      detail: 'Refused to execute MCP startup probe outside verified plugin directory'
    };
  }
  const treeErrors = scanBundleTreeForUntrustedEntries(resolvedPluginDir);
  if (treeErrors.length > 0) {
    return {
      name: 'mcp-server-startup',
      passed: false,
      detail: `Refused to execute MCP startup probe: ${treeErrors[0]}`
    };
  }
  try {
    const scriptLstat = fs.lstatSync(scriptArg);
    if (scriptLstat.isSymbolicLink() || !scriptLstat.isFile()) {
      return {
        name: 'mcp-server-startup',
        passed: false,
        detail: 'Refused to execute MCP startup probe: server entrypoint is a symbolic link or not a regular file'
      };
    }
    const realPluginDir = fs.realpathSync(resolvedPluginDir);
    const realScript = fs.realpathSync(scriptArg);
    if (!isPathInside(realPluginDir, realScript)) {
      return {
        name: 'mcp-server-startup',
        passed: false,
        detail: 'Refused to execute MCP startup probe: resolved server entrypoint escapes verified plugin directory'
      };
    }
  } catch (error) {
    return {
      name: 'mcp-server-startup',
      passed: false,
      detail: `Refused to execute MCP startup probe: ${error instanceof Error ? error.message : String(error)}`
    };
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-agy-doctor-probe-'));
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
        clientInfo: { name: 'secondnature-antigravity-doctor', version: '1.0.0' }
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
      return {
        name: 'mcp-server-startup',
        passed: false,
        detail: `Isolated stdio MCP startup probe failed to launch: ${res.error.message}`
      };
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
      tools?: Array<{
        name: string;
        inputSchema?: Record<string, unknown>;
        _meta?: { ui?: { resourceUri?: string } };
      }>;
    } | undefined;
    const resourcesRes = byId.get(3) as {
      resources?: Array<{ uri?: string; mimeType?: string }>;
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
      return {
        name: 'mcp-server-startup',
        passed: false,
        detail: `Isolated stdio MCP startup probe failed (exit=${String(res.status)}, proto=${initRes?.protocolVersion ?? 'unknown'}, tools=${toolsRes?.tools?.length ?? 0}, oversized=${oversizedTools.length}, resources=${resourceCount}, uiOk=${String(uiContractOk)}${stderrSummary ? `, stderr=${stderrSummary}` : ''})`
      };
    }
    return {
      name: 'mcp-server-startup',
      passed: true,
      detail: `Isolated stdio MCP startup verified (${initRes.serverInfo.name}@${initRes.serverInfo.version ?? 'unknown'}, proto=${initRes.protocolVersion}, ${toolsRes.tools.length} tools, ${resourceCount} resources)`
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
