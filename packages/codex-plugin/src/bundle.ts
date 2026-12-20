import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_MANAGED_MARKER,
  BuildOptions,
  BuildResult,
  CodexCompatPluginManifest,
  MARKETPLACE_DEFAULT_DISPLAY_NAME,
  MARKETPLACE_DEFAULT_NAME,
  MCP_SCHEMA_URL,
  MarketplaceCatalog,
  McpConfigFile,
  MethodologyManifest,
  MethodologyRoleEntry,
  PLUGIN_AUTHOR,
  PLUGIN_BRAND_COLOR,
  PLUGIN_CAPABILITIES,
  PLUGIN_CATEGORY,
  PLUGIN_COMPOSER_ICON,
  PLUGIN_DEFAULT_PROMPTS,
  PLUGIN_DESCRIPTION,
  PLUGIN_DEVELOPER_NAME,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_HOMEPAGE,
  PLUGIN_LICENSE,
  PLUGIN_LOGO,
  PLUGIN_LONG_DESCRIPTION,
  PLUGIN_NAME,
  PLUGIN_PRIVACY_POLICY_URL,
  PLUGIN_REPOSITORY,
  PLUGIN_SCHEMA_URL,
  PLUGIN_SHORT_DESCRIPTION,
  PLUGIN_SUPPORT_URL,
  PLUGIN_TERMS_OF_SERVICE_URL,
  PLUGIN_WEBSITE_URL,
  PluginInterfaceMetadata,
  PluginManifest
} from './types.js';
import { atomicWriteFile, normalizeMarketplaceName, readJsonFile, validatePluginBundle } from './validation.js';

const STDIO_RUNTIME_ROOT_PACKAGES = [
  '@modelcontextprotocol/sdk',
  'zod',
  'zod-to-json-schema',
  'ajv',
  'ajv-formats'
];

const SKIPPED_DEP_DIRS = new Set(['test', 'tests', '__tests__', 'docs', '.github']);

interface PackageJsonLite {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
}

export function findCodexPluginPackageRoot(): string {
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 10; depth += 1) {
    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = readJsonFile<PackageJsonLite>(pkgPath);
      if (pkg.name === '@secondnature/codex-plugin') {
        return current;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error('Unable to locate @secondnature/codex-plugin package root');
}

export function findPackagedBundleRoot(): string | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const parentDir = path.resolve(currentDir, '..');
  if (
    path.basename(currentDir) === 'cli' &&
    fs.existsSync(path.join(parentDir, 'plugin.json')) &&
    fs.existsSync(path.join(parentDir, 'mcp.json'))
  ) {
    return parentDir;
  }
  return undefined;
}

export function getDefaultBundleOutputDir(): string {
  return path.join(findCodexPluginPackageRoot(), 'dist', 'bundle');
}

export function getDefaultBundlePluginDir(): string {
  const packagedRoot = findPackagedBundleRoot();
  if (packagedRoot) {
    return packagedRoot;
  }
  return path.join(getDefaultBundleOutputDir(), PLUGIN_NAME);
}

function escapeTomlBasicString(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t');
}

function escapeTomlMultilineString(value: string): string {
  let escaped = value.replace(/\r\n/g, '\n').trim();
  escaped = escaped.replaceAll('\\', '\\\\');
  while (escaped.includes('"""')) {
    escaped = escaped.replace('"""', '\\"\\"\\"');
  }
  if (escaped.endsWith('"')) {
    escaped = `${escaped.slice(0, -1)}\\"`;
  }
  return escaped;
}

function rewriteAgentTemplateLinks(roleMarkdown: string): string {
  return roleMarkdown.replace(/\(\.\.\/(roles|rubrics|templates)\//g, '(skills/secondnature/references/$1/');
}

const CODEX_ROLE_REASONING_EFFORT: Partial<Record<string, 'low' | 'medium'>> = {
  'ticket-planner': 'low',
  integrator: 'low',
  'discipline-lead': 'low',
  'ticket-qa': 'medium',
  researcher: 'medium',
  'preview-designer': 'medium',
  'visual-ux-inspector': 'medium'
};

const CODEX_ONBOARDING_SKILL_CONTENT = [
  '---',
  'name: secondnature-setup',
  'description: First-run setup guide for Secondnature in Codex covering Node.js prerequisites, Full vs Focused modes, MCP approvals, and Browser QA host surfaces.',
  '---',
  '',
  '# Secondnature Setup for Codex',
  '',
  '1. **Prerequisite:** Ensure Node.js `>= 22.0.0` is available on `PATH`.',
  '2. **Choose a mode per request:** **Full** (default) compares two blind plans, builds an isolated interactive preview, runs multi-ticket QA, and uses dual parallel reviewers (`maintainer` + `edge_cases`). **Focused** (explicit opt-in for isolated low-risk fixes or small single-module utilities) uses a single plan and one fresh non-author dual-lens reviewer (`combined_single`).',
  '3. **MCP approval profile (18 tools):** All 18 `sn_*` tools declare `openWorldHint: false` and schemas `< 4 KB`. Two read-only (`sn_project_status`, `sn_delivery_receipt`) and seven strictly additive tools (`sn_project_init`, `sn_record_research`, `sn_plan_submit`, `sn_ticket_claim`, `sn_record_tests`, `sn_record_review`, `sn_record_visual_qa`) declare `destructiveHint: false` and auto-approve under `mode = "auto"`. Nine destructive or state-updating tools (`sn_project_reset`, `sn_project_control`, `sn_update_brief`, `sn_plan_finalize`, `sn_ticket_upsert`, `sn_proposal_create`, `sn_proposal_approve`, `sn_ticket_transition`, `sn_verify_delivery`) declare `destructiveHint: true`. For non-interactive `codex exec`, use `--approve-for-me` or `[plugins."secondnature@secondnature".mcp_servers.secondnature]` with `default_tools_approval_mode = "approve"` in Codex `config.toml`.',
  '4. **Browser QA host surfaces:** Use Codex Desktop built-in `@Browser` (`hostSurface: "desktop_app_browser"`) or host-level MCP outside the shell sandbox (`"host_mcp_browser"`). Sandboxed Codex CLI `workspace-write` blocks Chromium/Playwright launches by OS policy — stop after one probe and record `surface: "UNVERIFIED_VISUAL"` with `hostSurface: "unverified_sandboxed_cli"` and `sandboxBlockedReason`. Store screenshots and `browser-facts.json` in `recordPaths.visualQaDir` (never inside `previewsDir`).',
  '5. **Optional workspace config:** Add `SECONDNATURE.md` to override `strict` defaults (`commentPolicy`, `testingTiming`, or structural limits).'
].join('\n') + '\n';

const SKILL_CODEX_NOTES: Record<string, string> = {
  secondnature: [
    '## Codex Host Notes',
    '',
    '- **Clean non-forked subagents (`fork_turns: "none"`) & single-turn sibling batching:** On Codex CLI, `collaboration.spawn_agent` defaults to `fork_turns: "all"`, which copies the entire parent history into every child and weakens clean-room isolation. ALWAYS pass `fork_turns: "none"` on every `spawn_agent` call, respect active `maxConcurrentWorkers` by emitting up to the available concurrent capacity of independent siblings (`planner-a` + `planner-b`; `final-review-maintainer` + `final-review-edge-cases` + `visual-ux-inspector` in Full mode, or the combined reviewer + `visual-ux-inspector` in Focused mode) in **one turn**, read `SKILL.md` once in full (never slice via `sed`) and wait on parallel sibling batches together rather than polling one by one, and include exact verbatim `recordPaths` (`brief`, `decisions`, `plan`, `tasks`, `previewsDir`, `visualQaDir`) plus `workspacePath` and active IDs (`briefHash`/`ticketId`/`manifestToken`/`revisionId`, `ownedPaths`) directly in `message` so children never search parent directories or call `sn_project_status` redundantly.',
    '- **Optional `.codex/agents/secondnature-*.toml` & `workspace-write` inheritance caveat:** Under a `workspace-write` parent session, custom `.codex/agents/*.toml` files declaring `sandbox_mode = "read-only"` inherit `workspace-write` rather than receiving OS-level read-only enforcement. Enforce read-only discipline on discovery, planning, QA, and review roles through role instructions and workspace diff checks.',
    '- **Blind Planner A/B isolation (`collaboration.list_agents`):** Because `collaboration.list_agents` exposes a finished subagent\'s final reply verbatim in `agent_status.completed`, `secondnature-planner-a` and `secondnature-planner-b` must run with `fork_turns: "none"`, submit all architectural content strictly via `sn_plan_submit`, NEVER call `list_agents` or `send_message`, and return ONLY `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }` as their final reply.',
    '- **MCP annotations & Codex approval policy (18 tools):** All 18 `sn_*` tools declare `openWorldHint: false`. Two read-only (`sn_project_status`, `sn_delivery_receipt`) and 7 strictly additive tools (`sn_project_init`, `sn_record_research`, `sn_plan_submit`, `sn_ticket_claim`, `sn_record_tests`, `sn_record_review`, `sn_record_visual_qa`) declare `destructiveHint: false` and auto-approve under `mode = "auto"`. The 9 destructive/state-resetting tools (`sn_project_reset`, `sn_project_control`, `sn_update_brief`, `sn_plan_finalize`, `sn_ticket_upsert`, `sn_proposal_create`, `sn_proposal_approve`, `sn_ticket_transition`, `sn_verify_delivery`) declare `destructiveHint: true` (with `sn_ticket_upsert` also declaring `idempotentHint: true`). Interactive Codex (`approval_policy = "on-request"`) prompts before destructive-annotated MCP calls. Under non-interactive `codex exec -s workspace-write -c \'approval_policy="never"\'` without user MCP approval, Codex rejects destructive-annotated `sn_*` calls (`MCP tool call requires approval, but approval policy is never`). Non-interactive runs require either `--approve-for-me` (implies `workspace-write` — never combine with `-s workspace-write`) or adding `[plugins."secondnature@secondnature".mcp_servers.secondnature]` with `default_tools_approval_mode = "approve"` in Codex `config.toml` (covering all 9 destructive `sn_*` tools; replace `@secondnature` if using a custom marketplace name). On host denial, stop retrying immediately, do not probe plugin cache files, disclose unavailable external records, approval locks, digest and hygiene checks, and delivery receipts, provide the server-wide approval options above, and end with the mandatory 2-option choice between stopping to enable Secondnature permissions or continuing locally without Secondnature guarantees.',
    '- **Codex Host-Surface Browser QA Matrix & 1-probe stop rule:** Prefer Codex Desktop built-in `@Browser` (`hostSurface: "desktop_app_browser"`) or host-level browser MCP outside the shell sandbox (`hostSurface: "host_mcp_browser"`). Under sandboxed `codex exec` `workspace-write`, Chromium/Playwright crashes are structural OS sandbox blocks — stop after **one** probe (never retry multiple browsers/drivers in a loop), create any temp browser profiles via `mktemp -d` (honoring `$TMPDIR`, never hardcoded `/private/tmp/...`) with `trap \'rm -rf "$d"\' EXIT`, store captures and `browser-facts.json` strictly in `recordPaths.visualQaDir` (never inside `previewsDir`), pass any Turn 1 sandboxed browser failure into Turn 2 while the sandboxed environment stays unchanged, and record `surface: "UNVERIFIED_VISUAL"` with `hostSurface: "unverified_sandboxed_cli"` and `sandboxBlockedReason` honestly.'
  ].join('\n'),
  'secondnature-research': [
    '## Codex Host Notes',
    '',
    '- Always pass `fork_turns: "none"` on `collaboration.spawn_agent` with compact handoff paths (`workspacePath`, `recordPaths`) so `secondnature-researcher` starts cleanly without parent history.',
    '- Under non-interactive `approval_policy = "never"`, mutating `sn_*` calls require `--approve-for-me` or `[plugins."secondnature@secondnature".mcp_servers.secondnature]` with `default_tools_approval_mode = "approve"` in Codex `config.toml`.'
  ].join('\n'),
  'secondnature-design': [
    '## Codex Host Notes',
    '',
    '- Always pass `fork_turns: "none"` on `collaboration.spawn_agent` with compact handoff paths (`workspacePath`, `recordPaths`, `briefHash`) so planners, critic, and preview designer stay isolated without parent history.',
    '- Under non-interactive `approval_policy = "never"`, mutating `sn_*` calls require `--approve-for-me` or `[plugins."secondnature@secondnature".mcp_servers.secondnature]` with `default_tools_approval_mode = "approve"` in Codex `config.toml`.'
  ].join('\n'),
  'secondnature-review': [
    '## Codex Host Notes',
    '',
    '- Always pass `fork_turns: "none"` on `collaboration.spawn_agent` with compact handoff paths (`workspacePath`, `recordPaths`, `revisionId`, `manifestToken`, `changedFiles`) so reviewers stay genuinely independent without parent history.',
    '- Under non-interactive `approval_policy = "never"`, mutating `sn_*` calls require `--approve-for-me` or `[plugins."secondnature@secondnature".mcp_servers.secondnature]` with `default_tools_approval_mode = "approve"` in Codex `config.toml`.'
  ].join('\n'),
  'secondnature-optimize': [
    '## Codex Host Notes',
    '',
    '- Always pass `fork_turns: "none"` on `collaboration.spawn_agent` with compact handoff paths (`workspacePath`, `recordPaths`, `ticketId`) so workers start cleanly without parent history.',
    '- Under non-interactive `approval_policy = "never"`, mutating `sn_*` calls require `--approve-for-me` or `[plugins."secondnature@secondnature".mcp_servers.secondnature]` with `default_tools_approval_mode = "approve"` in Codex `config.toml`.'
  ].join('\n')
};

function renderCodexRoleMarkdown(role: MethodologyRoleEntry, roleMarkdown: string): string {
  const sections = [roleMarkdown.trimEnd()];
  if (role.id === 'planner-a' || role.id === 'planner-b') {
    const slot = role.id === 'planner-a' ? 'A' : 'B';
    sections.push(
      [
        '## Codex Host Isolation Notes',
        '',
        '- Verified `codex-cli 0.177.4 / 0.178.0` boundary: under a `workspace-write` parent session, `sandbox_mode = "read-only"` inherits `workspace-write`, so enforce strict zero-write discipline manually.',
        `- Because \`collaboration.list_agents\` exposes a finished subagent's final reply verbatim in \`agent_status.completed\`, NEVER call \`list_agents\` or \`send_message\`, submit all architectural details strictly via \`sn_plan_submit\`, and return ONLY \`{ "slot": "${slot}", "briefHash": "<exact-briefHash>", "sealed": true }\`.`
      ].join('\n')
    );
  } else if (role.id === 'visual-ux-inspector') {
    sections.push(
      [
        '## Codex Host Visual Inspection Notes',
        '',
        '- Inspect the actual running deliverable in the Codex desktop browser (`hostSurface: "desktop_app_browser"`) or host-level MCP outside the shell sandbox (`hostSurface: "host_mcp_browser"`).',
        '- In headless or sandboxed CLI runs where no graphical surface is available or a browser launch crashes (`SIGABRT`/sandbox denial), stop after **one** probe (or zero only when the orchestrator reported a Turn 1 sandbox crash in the same unchanged environment — always inspect fresh if graphical/browser access is now available, such as after resuming in Codex Desktop), when launching a browser yourself create temporary profiles via `mktemp -d` (honoring `$TMPDIR`, never hardcoded `/private/tmp/...`) with `trap \'rm -rf "$d"\' EXIT`, store screenshots and `browser-facts.json` strictly inside `recordPaths.visualQaDir` (never inside `previewsDir`), and record `applicable: true`, `surface: "UNVERIFIED_VISUAL"`, `hostSurface: "unverified_sandboxed_cli"` (with `sandboxBlockedReason`), and `false` for uninspected rubric dimensions — never fabricate visual passes.',
        '- Verified `codex-cli 0.177.4 / 0.178.0` boundary: under a `workspace-write` parent session, `sandbox_mode = "read-only"` inherits `workspace-write`; keep inspection strictly read-only and never leave ad-hoc `checks/` folders or screenshots inside the delivered repository root.'
      ].join('\n')
    );
  }
  return `${sections.join('\n\n')}\n`;
}

function renderRoleAgentToml(role: MethodologyRoleEntry, roleMarkdown: string): string {
  const agentName = `${PLUGIN_NAME}-${role.id}`;
  const lines: string[] = [
    `name = "${escapeTomlBasicString(agentName)}"`,
    `description = "${escapeTomlBasicString(role.description)}"`
  ];
  if (role.readOnly) {
    lines.push('sandbox_mode = "read-only"');
  }
  const effort = CODEX_ROLE_REASONING_EFFORT[role.id];
  if (effort) {
    lines.push(`model_reasoning_effort = "${effort}"`);
  }
  const instructionsBody = `${AGENT_MANAGED_MARKER}\n\n${rewriteAgentTemplateLinks(roleMarkdown.trim())}`;
  lines.push(`developer_instructions = """\n${escapeTomlMultilineString(instructionsBody)}\n"""`);
  return `${lines.join('\n')}\n`;
}

function resolveNodePackageDir(startDir: string, packageName: string): string {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    const candidate = path.join(current, 'node_modules', packageName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return fs.realpathSync(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error(`Unable to resolve runtime dependency "${packageName}" from ${startDir}`);
}

function copyFilteredPackage(sourceDir: string, targetDir: string, isMcpSdk: boolean): void {
  const walk = (src: string, dst: string, relBase: string): void => {
    fs.mkdirSync(dst, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DEP_DIRS.has(entry.name)) {
          continue;
        }
        if (isMcpSdk && (rel === 'dist/cjs' || rel === 'src')) {
          continue;
        }
        walk(srcPath, dstPath, rel);
      } else if (entry.isFile()) {
        if (
          entry.name.endsWith('.ts') ||
          entry.name.endsWith('.d.mts') ||
          entry.name.endsWith('.d.cts') ||
          entry.name.endsWith('.map')
        ) {
          continue;
        }
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  };
  walk(sourceDir, targetDir, '');
}

function stageCoreServer(coreDir: string, serverDir: string, version: string): string[] {
  const coreDistDir = path.join(coreDir, 'dist');
  const coreCliPath = path.join(coreDistDir, 'cli.js');
  if (!fs.existsSync(coreCliPath)) {
    throw new Error(
      `Missing compiled secondnature-core entrypoint at ${coreCliPath}. Run "npm --workspace=@secondnature/core run build" first.`
    );
  }

  const targetDistDir = path.join(serverDir, 'dist');
  fs.mkdirSync(targetDistDir, { recursive: true });
  for (const entry of fs.readdirSync(coreDistDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) {
      continue;
    }
    const src = path.join(coreDistDir, entry.name);
    const dst = path.join(targetDistDir, entry.name);
    fs.copyFileSync(src, dst);
    if (entry.name === 'cli.js') {
      fs.chmodSync(dst, 0o755);
    }
  }

  const serverPackageJson = {
    name: 'secondnature-core-runtime',
    version,
    private: true,
    type: 'module'
  };
  fs.writeFileSync(
    path.join(serverDir, 'package.json'),
    `${JSON.stringify(serverPackageJson, null, 2)}\n`,
    'utf8'
  );

  const queue: string[] = [...STDIO_RUNTIME_ROOT_PACKAGES];
  const bundled = new Set<string>();
  const targetNodeModules = path.join(serverDir, 'node_modules');
  fs.mkdirSync(targetNodeModules, { recursive: true });

  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (!pkgName || bundled.has(pkgName)) {
      continue;
    }
    const resolvedDir = resolveNodePackageDir(coreDir, pkgName);
    bundled.add(pkgName);
    const destDir = path.join(targetNodeModules, pkgName);
    copyFilteredPackage(resolvedDir, destDir, pkgName === '@modelcontextprotocol/sdk');

    if (pkgName !== '@modelcontextprotocol/sdk') {
      const pkgMeta = readJsonFile<PackageJsonLite>(path.join(resolvedDir, 'package.json'));
      for (const depName of Object.keys(pkgMeta.dependencies ?? {})) {
        if (!bundled.has(depName)) {
          queue.push(depName);
        }
      }
    }
  }

  return [...bundled].sort();
}

function copyDirectoryTree(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryTree(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function measureDirectoryBytes(rootDir: string): number {
  let total = 0;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        total += fs.statSync(fullPath).size;
      }
    }
  };
  walk(rootDir);
  return total;
}

function stagePluginIcons(assetsDir: string, stagedPluginDir: string): void {
  const iconMappings: Array<{ sourceName: string; targetRelPath: string }> = [
    { sourceName: 'secondnature-icon.svg', targetRelPath: PLUGIN_COMPOSER_ICON },
    { sourceName: 'secondnature-icon.png', targetRelPath: PLUGIN_LOGO }
  ];

  for (const mapping of iconMappings) {
    const srcPath = path.join(assetsDir, mapping.sourceName);
    if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
      throw new Error(`Missing required plugin icon asset at ${srcPath}`);
    }
    if (fs.statSync(srcPath).size === 0) {
      throw new Error(`Required plugin icon asset is empty at ${srcPath}`);
    }
    const dstPath = path.resolve(stagedPluginDir, mapping.targetRelPath);
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.copyFileSync(srcPath, dstPath);
  }
}

function createInterfaceMetadata(): PluginInterfaceMetadata {
  return {
    displayName: PLUGIN_DISPLAY_NAME,
    shortDescription: PLUGIN_SHORT_DESCRIPTION,
    longDescription: PLUGIN_LONG_DESCRIPTION,
    developerName: PLUGIN_DEVELOPER_NAME,
    category: PLUGIN_CATEGORY,
    capabilities: [...PLUGIN_CAPABILITIES],
    websiteURL: PLUGIN_WEBSITE_URL,
    supportURL: PLUGIN_SUPPORT_URL,
    privacyPolicyURL: PLUGIN_PRIVACY_POLICY_URL,
    termsOfServiceURL: PLUGIN_TERMS_OF_SERVICE_URL,
    defaultPrompt: [...PLUGIN_DEFAULT_PROMPTS],
    brandColor: PLUGIN_BRAND_COLOR,
    composerIcon: PLUGIN_COMPOSER_ICON,
    logo: PLUGIN_LOGO
  };
}

function createRootManifest(version: string): PluginManifest {
  return {
    $schema: PLUGIN_SCHEMA_URL,
    name: PLUGIN_NAME,
    version,
    description: PLUGIN_DESCRIPTION,
    author: { ...PLUGIN_AUTHOR },
    homepage: PLUGIN_HOMEPAGE,
    repository: PLUGIN_REPOSITORY,
    license: PLUGIN_LICENSE,
    keywords: ['engineering', 'workflow', 'planning', 'qa', 'review', 'mcp', 'secondnature'],
    skills: './skills/',
    mcpServers: './mcp.json',
    extensions: {
      'com.openai': {
        interface: createInterfaceMetadata(),
        onboardingSkill: './skills/secondnature-setup/SKILL.md'
      }
    }
  };
}

function createCompatManifest(version: string): CodexCompatPluginManifest {
  return {
    name: PLUGIN_NAME,
    version,
    description: PLUGIN_DESCRIPTION,
    author: { ...PLUGIN_AUTHOR },
    homepage: PLUGIN_HOMEPAGE,
    repository: PLUGIN_REPOSITORY,
    license: PLUGIN_LICENSE,
    skills: './skills/',
    mcpServers: './mcp.json',
    interface: createInterfaceMetadata()
  };
}

function createMcpConfig(): McpConfigFile {
  return {
    $schema: MCP_SCHEMA_URL,
    mcpServers: {
      [PLUGIN_NAME]: {
        type: 'stdio',
        command: 'node',
        args: ['${PLUGIN_ROOT}/server/dist/cli.js'],
        cwd: '${PLUGIN_ROOT}'
      }
    }
  };
}

function createBundleMarketplaceCatalog(marketplaceName: string): MarketplaceCatalog {
  return {
    name: marketplaceName,
    interface: {
      displayName:
        marketplaceName === MARKETPLACE_DEFAULT_NAME
          ? MARKETPLACE_DEFAULT_DISPLAY_NAME
          : `${MARKETPLACE_DEFAULT_DISPLAY_NAME} (${marketplaceName})`
    },
    plugins: [
      {
        name: PLUGIN_NAME,
        source: {
          source: 'local',
          path: `./${PLUGIN_NAME}`
        },
        policy: {
          installation: 'AVAILABLE',
          authentication: 'ON_INSTALL'
        },
        category: PLUGIN_CATEGORY
      }
    ]
  };
}

function stageBundleCli(packageRoot: string, stagedPluginDir: string, version: string): void {
  const distDir = path.join(packageRoot, 'dist');
  const cliTargetDir = path.join(stagedPluginDir, 'cli');
  fs.mkdirSync(cliTargetDir, { recursive: true });
  const requiredModules = ['cli.js', 'installer.js', 'validation.js', 'types.js', 'bundle.js', 'index.js'];
  for (const filename of requiredModules) {
    const src = path.join(distDir, filename);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      throw new Error(`Missing compiled Codex CLI module at ${src}. Run "npm --workspace=@secondnature/codex-plugin run build" first.`);
    }
    const dst = path.join(cliTargetDir, filename);
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, filename === 'cli.js' ? 0o755 : 0o644);
  }
  const cliPackageJson = {
    name: 'secondnature-codex-cli',
    version,
    private: true,
    type: 'module'
  };
  fs.writeFileSync(
    path.join(cliTargetDir, 'package.json'),
    `${JSON.stringify(cliPackageJson, null, 2)}\n`,
    'utf8'
  );
}

export function buildCodexBundle(options: BuildOptions = {}): BuildResult {
  const packageRoot = findCodexPluginPackageRoot();
  const repoRoot = path.resolve(packageRoot, '..', '..');
  const pkgMeta = readJsonFile<PackageJsonLite>(path.join(packageRoot, 'package.json'));

  const coreDir = path.resolve(options.coreDir ?? path.join(repoRoot, 'packages', 'core'));
  const methodologyDir = path.resolve(options.methodologyDir ?? path.join(repoRoot, 'packages', 'methodology'));
  const assetsDir = path.resolve(options.assetsDir ?? path.join(repoRoot, 'assets'));
  const outputDir = path.resolve(options.outputDir ?? getDefaultBundleOutputDir());
  const version = options.version ?? pkgMeta.version ?? '1.0.0-rc.2';
  const marketplaceName = normalizeMarketplaceName(options.marketplaceName) ?? MARKETPLACE_DEFAULT_NAME;

  const manifestPath = path.join(methodologyDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing methodology manifest at ${manifestPath}`);
  }
  const methodologyManifest = readJsonFile<MethodologyManifest>(manifestPath);

  fs.mkdirSync(outputDir, { recursive: true });
  const stagingRoot = path.join(
    outputDir,
    `.staging-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  const stagedPluginDir = path.join(stagingRoot, PLUGIN_NAME);
  const finalPluginDir = path.join(outputDir, PLUGIN_NAME);
  const marketplacePath = path.join(outputDir, '.agents', 'plugins', 'marketplace.json');

  try {
    fs.mkdirSync(stagedPluginDir, { recursive: true });

    fs.writeFileSync(
      path.join(stagedPluginDir, 'plugin.json'),
      `${JSON.stringify(createRootManifest(version), null, 2)}\n`,
      'utf8'
    );

    const compatDir = path.join(stagedPluginDir, '.codex-plugin');
    fs.mkdirSync(compatDir, { recursive: true });
    fs.writeFileSync(
      path.join(compatDir, 'plugin.json'),
      `${JSON.stringify(createCompatManifest(version), null, 2)}\n`,
      'utf8'
    );

    fs.writeFileSync(
      path.join(stagedPluginDir, 'mcp.json'),
      `${JSON.stringify(createMcpConfig(), null, 2)}\n`,
      'utf8'
    );

    const licenseSrc = path.join(repoRoot, 'LICENSE');
    if (fs.existsSync(licenseSrc)) {
      fs.copyFileSync(licenseSrc, path.join(stagedPluginDir, 'LICENSE'));
    }

    stagePluginIcons(assetsDir, stagedPluginDir);

    const skillsTargetDir = path.join(stagedPluginDir, 'skills');
    fs.mkdirSync(skillsTargetDir, { recursive: true });
    const stagedSkills: string[] = [];
    for (const skill of methodologyManifest.skills) {
      const skillFileSrc = path.resolve(methodologyDir, skill.path);
      if (!fs.existsSync(skillFileSrc)) {
        throw new Error(`Methodology manifest skill file missing: ${skillFileSrc}`);
      }
      const skillSrcDir = path.dirname(skillFileSrc);
      const skillDstDir = path.join(skillsTargetDir, skill.name);
      copyDirectoryTree(skillSrcDir, skillDstDir);
      const codexNote = SKILL_CODEX_NOTES[skill.name];
      if (codexNote) {
        const stagedSkillPath = path.join(skillDstDir, 'SKILL.md');
        const original = fs.readFileSync(stagedSkillPath, 'utf8').trimEnd();
        const fallback = '- With `--no-agents`, use the generic worker fallback above. Pass each role file path in `message` with `fork_turns: "none"`.';
        fs.writeFileSync(stagedSkillPath, `${original}\n\n${codexNote}\n${fallback}\n`, 'utf8');
      }
      stagedSkills.push(skill.name);
    }

    const setupSkillDir = path.join(skillsTargetDir, 'secondnature-setup');
    fs.mkdirSync(setupSkillDir, { recursive: true });
    fs.writeFileSync(path.join(setupSkillDir, 'SKILL.md'), CODEX_ONBOARDING_SKILL_CONTENT, 'utf8');
    stagedSkills.push('secondnature-setup');

    const referencesRoot = path.join(skillsTargetDir, PLUGIN_NAME, 'references');
    const rolesRefDir = path.join(referencesRoot, 'roles');
    const rubricsRefDir = path.join(referencesRoot, 'rubrics');
    const templatesRefDir = path.join(referencesRoot, 'templates');
    fs.mkdirSync(rolesRefDir, { recursive: true });
    fs.mkdirSync(rubricsRefDir, { recursive: true });
    fs.mkdirSync(templatesRefDir, { recursive: true });

    const stagedRoles: string[] = [];
    const stagedRubrics: string[] = [];
    const stagedTemplates: string[] = [];

    const agentTemplatesDir = path.join(stagedPluginDir, 'agent-templates');
    fs.mkdirSync(agentTemplatesDir, { recursive: true });
    const generatedAgents: string[] = [];

    for (const role of methodologyManifest.roles) {
      const roleSrc = path.resolve(methodologyDir, role.path);
      if (!fs.existsSync(roleSrc)) {
        throw new Error(`Methodology manifest role file missing: ${roleSrc}`);
      }
      const basename = path.basename(roleSrc);
      const roleContent = renderCodexRoleMarkdown(role, fs.readFileSync(roleSrc, 'utf8'));
      fs.writeFileSync(path.join(rolesRefDir, basename), roleContent, 'utf8');
      stagedRoles.push(basename);

      if (role.id !== 'orchestrator') {
        const tomlFilename = `${PLUGIN_NAME}-${role.id}.toml`;
        fs.writeFileSync(
          path.join(agentTemplatesDir, tomlFilename),
          renderRoleAgentToml(role, roleContent),
          'utf8'
        );
        generatedAgents.push(tomlFilename);
      }
    }

    for (const rubric of methodologyManifest.rubrics) {
      const rubricSrc = path.resolve(methodologyDir, rubric.path);
      if (!fs.existsSync(rubricSrc)) {
        throw new Error(`Methodology manifest rubric file missing: ${rubricSrc}`);
      }
      const basename = path.basename(rubricSrc);
      fs.copyFileSync(rubricSrc, path.join(rubricsRefDir, basename));
      stagedRubrics.push(basename);
    }

    for (const template of methodologyManifest.templates) {
      const templateSrc = path.resolve(methodologyDir, template.path);
      if (!fs.existsSync(templateSrc)) {
        throw new Error(`Methodology manifest template file missing: ${templateSrc}`);
      }
      const basename = path.basename(templateSrc);
      fs.copyFileSync(templateSrc, path.join(templatesRefDir, basename));
      stagedTemplates.push(basename);
    }

    const bundledPackages = stageCoreServer(coreDir, path.join(stagedPluginDir, 'server'), version);
    stageBundleCli(packageRoot, stagedPluginDir, version);

    const validation = validatePluginBundle(stagedPluginDir);
    if (!validation.valid) {
      throw new Error(`Assembled bundle failed validation:\n- ${validation.issues.join('\n- ')}`);
    }

    fs.rmSync(finalPluginDir, { recursive: true, force: true });
    fs.renameSync(stagedPluginDir, finalPluginDir);

    atomicWriteFile(
      marketplacePath,
      `${JSON.stringify(createBundleMarketplaceCatalog(marketplaceName), null, 2)}\n`
    );

    const bundleSizeBytes = measureDirectoryBytes(finalPluginDir);

    return {
      version,
      outputDir,
      pluginDir: finalPluginDir,
      marketplacePath,
      marketplaceName,
      skills: stagedSkills.sort(),
      stagedReferences: {
        roles: stagedRoles.sort(),
        rubrics: stagedRubrics.sort(),
        templates: stagedTemplates.sort()
      },
      agentTemplates: generatedAgents.sort(),
      bundledPackages,
      bundleSizeBytes
    };
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}
