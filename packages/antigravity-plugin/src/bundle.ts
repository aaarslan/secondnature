import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AgentRoleProfile,
  AntigravityMcpConfigFile,
  AntigravityPluginManifest,
  BuildOptions,
  BuildResult,
  MCP_SERVER_NAME,
  MethodologyManifest,
  MethodologyRoleEntry,
  PLUGIN_AUTHOR,
  PLUGIN_DESCRIPTION,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_HOMEPAGE,
  PLUGIN_KEYWORDS,
  PLUGIN_LICENSE,
  PLUGIN_LOGO,
  PLUGIN_NAME,
  PLUGIN_REPOSITORY,
  PLUGIN_SCHEMA_URL,
  PLUGIN_SUGGESTED_PROMPTS,
  SubagentRoleId
} from './types.js';
import { readJsonFile, validateAntigravityBundle } from './validation.js';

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

const READ_ONLY_SHELL_ROLE_SET = new Set<string>([
  'researcher',
  'plan-critic',
  'ticket-planner',
  'final-review-maintainer',
  'final-review-edge-cases',
  'ticket-qa'
]);

const AGENT_ROLE_PROFILES: Record<SubagentRoleId, AgentRoleProfile> = {
  'planner-a': {
    roleId: 'planner-a',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'off',
    inheritMcp: true,
    tools: ['read_file', 'send_message']
  },
  'planner-b': {
    roleId: 'planner-b',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'off',
    inheritMcp: true,
    tools: ['read_file', 'send_message']
  },
  'plan-critic': {
    roleId: 'plan-critic',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'run_command', 'manage_task', 'send_message']
  },
  researcher: {
    roleId: 'researcher',
    model: 'flash',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'run_command', 'manage_task', 'search_web', 'send_message']
  },
  'final-review-maintainer': {
    roleId: 'final-review-maintainer',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'run_command', 'manage_task', 'send_message']
  },
  'final-review-edge-cases': {
    roleId: 'final-review-edge-cases',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'run_command', 'manage_task', 'send_message']
  },
  'ticket-planner': {
    roleId: 'ticket-planner',
    model: 'flash',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'run_command', 'manage_task', 'send_message']
  },
  'preview-designer': {
    roleId: 'preview-designer',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'write_file', 'edit_file', 'run_command', 'manage_task', 'send_message']
  },
  'discipline-lead': {
    roleId: 'discipline-lead',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'off',
    inheritMcp: true,
    tools: ['read_file', 'invoke_subagent', 'manage_subagents', 'send_message']
  },
  specialist: {
    roleId: 'specialist',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'write_file', 'edit_file', 'run_command', 'manage_task', 'send_message']
  },
  'ticket-qa': {
    roleId: 'ticket-qa',
    model: 'flash',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'run_command', 'manage_task', 'send_message']
  },
  integrator: {
    roleId: 'integrator',
    model: 'flash',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'write_file', 'edit_file', 'run_command', 'manage_task', 'send_message']
  },
  'e2e-tester': {
    roleId: 'e2e-tester',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'write_file', 'edit_file', 'run_command', 'manage_task', 'send_message']
  },
  'visual-ux-inspector': {
    roleId: 'visual-ux-inspector',
    model: 'inherit',
    mainAgent: false,
    subagent: true,
    commandExecutionPolicy: 'sandbox',
    inheritMcp: true,
    tools: ['read_file', 'run_command', 'manage_task', 'send_message']
  }
};

const SKILL_ANTIGRAVITY_NOTES: Record<string, string> = {
  secondnature: [
    '## Antigravity Host Notes',
    '',
    '- **Bundled subagents (`invoke_subagent`) & model tiers:** Delegate each role to its bundled `secondnature-<role>` agent in a fresh context (`researcher`, `ticket-planner`, `integrator`, `ticket-qa` use `model: flash`; all other roles use `model: inherit`). Every subagent sets `send_message` and `inheritMcp: true` (Antigravity injects `call_mcp_tool`, `list_resources`, and `read_resource` dynamically for `secondnature_secondnature` — never list them in static `tools:`).',
    '- **Permissions & sandbox hygiene:** Recommend granting `mcp(secondnature_secondnature/*)` via `/permissions` or Settings upfront so background subagents do not hit 60-second prompt timeouts. On a 60s timeout (*"not an explicit denial"*), pause at `BLOCKED_PERMISSION` and resume/retry sequentially instead of treating it as a permanent session denial. Prefix read-only `git` commands with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1` to avoid `~/.config/.../gitconfig` sandbox errors.',
    '- **Blind planner & read-only enforcement:** `secondnature-planner-a` and `secondnature-planner-b` run shell-free (`commandExecutionPolicy: "off"`, static `read_file`, `send_message`, `inheritMcp: true`), submit solely via `sn_plan_submit`, return sealed metadata JSON via `send_message` to the parent caller ID, and never read sibling transcripts or `tasks.json` sealed plans. Discovery, review, QA, and visual roles exclude `write_file`/`edit_file` and load shared references via `read_resource(ServerName="secondnature_secondnature", ...)`.',
    '- **Top-level 1-shot `browser` capture & batched wave:** Antigravity blocks nested `browser` subagents. For interactive previews and live Visual QA, the **main orchestrator** starts the local server (`run_command(IsDaemon: true)`), invokes `invoke_subagent(TypeName="browser", Model="flash")` once across desktop (`>=1280px`), tablet (`768–834px`) and mobile (`~390px`) in all supported themes, empty/populated/loading/error/recovery states, closed + open dropdowns, keyboard traversal, and console/404 checks (`BROWSER_HOST_FACTS`), stops the daemon (`manage_task(Action="kill")`), stores screenshots and `browser-facts.json` strictly in `recordPaths.visualQaDir` (never inside `previewsDir`), and for live QA passes those paths, facts, `recordPaths`, `scope: "build"`, and the latest `record_manifest` result (`revisionId`, `manifestToken`, `changedFiles`) to `secondnature-visual-ux-inspector` (`hostSurface: "host_browser_subagent"`, `sn_record_visual_qa`) alongside Final Reviews A & B (Full `dual_parallel`) or the combined dual-lens reviewer (Focused `combined_single`, `sn_record_review`) in **one turn** up to `maxConcurrentWorkers`. Use `ask_question` for consequential product/UX trade-offs.',
    '- **Bundled MCP engine & progressive MCP Apps:** Ground every workflow transition, hold lock, lease, `manifestToken`-bound review, and hygiene gate in `secondnature-core` (`sn_*` on `secondnature_secondnature`). On hosts supporting SEP-1865 MCP Apps, `sn_proposal_create` (`ui://secondnature/proposal-review`) and `sn_delivery_receipt` (`ui://secondnature/delivery-receipt`) render inline interactive UI while keeping full text output.',
    '- **Isolated `Workspace="branch"` specialist waves:** On Git repos with `>= 2` parallel tickets and `maxConcurrentWorkers >= 2`, spawn parallel `secondnature-specialist` subagents with `Workspace="branch"`, pass canonical parent `workspacePath` plus branch `worktreePath` to `sn_ticket_claim` / `sn_ticket_transition`, merge completed branches into canonical `workspacePath` verifying `ownedPaths` before QA/integration, and never call `manage_subagents(kill)` before merging edits. Keep read-only roles, 1-ticket builds, and non-Git workspaces on `Workspace="inherit"`.'
  ].join('\n'),
  'secondnature-research': [
    '## Antigravity Host Notes',
    '',
    '- Delegate discovery to the bundled `secondnature-researcher` agent via `invoke_subagent` (no-write static allowlist `read_file`, `run_command`, `manage_task`, `search_web`, `send_message`, `commandExecutionPolicy: "sandbox"`, and `inheritMcp: true` for read-only inspection and dynamically inherited `secondnature_secondnature` MCP access).',
    '- Use native `ask_question` only for consequential user preference trade-offs that primary-source research cannot resolve.'
  ].join('\n'),
  'secondnature-design': [
    '## Antigravity Host Notes',
    '',
    '- Delegate blind competing architectures to `secondnature-planner-a` and `secondnature-planner-b` via `invoke_subagent` on the same frozen `briefHash` — dispatching up to active `maxConcurrentWorkers` independent workers per wave (in parallel when `maxConcurrentWorkers >= 2`, or sequentially when capped at `1`) — critique to `secondnature-plan-critic`, and isolated nonvisual demos or compact interactive previews (`~300–600` lines inside `#preview-stage`) to `secondnature-preview-designer` (using dynamically inherited `sn_*` tools and `secondnature://references/*` resources on `secondnature_secondnature` via `inheritMcp: true`).',
    '- For interactive previews, Antigravity blocks nested `browser` subagent calls so the **main orchestrator** (never `secondnature-preview-designer`) serves `recordPaths.previewsDir` locally (`run_command(IsDaemon: true)`), invokes `browser` directly (`invoke_subagent(TypeName="browser", Model="flash")`) to inspect desktop (`>=1280px`), tablet (`768–834px`), mobile (`~390px`), all supported themes, and closed+open dropdown states (or surfaces via Generative UI), stops the daemon (`manage_task(Action="kill")`), and collects consequential UX trade-offs with `ask_question`.'
  ].join('\n'),
  'secondnature-review': [
    '## Antigravity Host Notes',
    '',
    '- Run Final Review A (`secondnature-final-review-maintainer`), Final Review B (`secondnature-final-review-edge-cases`) and UI Visual QA (`secondnature-visual-ux-inspector`) in **ONE batched verification wave**. Pass each reviewer `recordPaths`, `scope: "standalone"` and the standalone `record_manifest` result as `deliveryManifest` (`revisionId`, `manifestToken`, `changedFiles`). Queue any reviewers beyond `maxConcurrentWorkers` on the same `deliveryManifest.revisionId` and immutable `deliveryManifest.manifestToken`. Both code reviewers exclude `write_file`/`edit_file` and run with `commandExecutionPolicy: "sandbox"` + `inheritMcp: true` strictly for read-only diff/code/check inspection.',
    '- Because Antigravity blocks invoking the built-in `browser` subagent from inside nested subagents, for UI deliverables the **main orchestrator** starts the local app server (`run_command(IsDaemon: true)`), invokes `browser` directly (`invoke_subagent(TypeName="browser", Model="flash")`) to capture the complete visual checklist in **one pass** (desktop `>=1280px`, tablet `768–834px` and mobile `~390px` in all supported themes with `scrollWidth <= clientWidth`, empty/populated/loading/inline-validation error/recovery states, closed+open dropdown/select/popover menus, keyboard traversal, and zero console/404 errors + `BROWSER_HOST_FACTS`), stops the daemon (`manage_task(Action="kill")`), and passes the host-verified screenshot paths + `BROWSER_HOST_FACTS` to `secondnature-visual-ux-inspector` for independent rubric evaluation.'
  ].join('\n'),
  'secondnature-optimize': [
    '## Antigravity Host Notes',
    '',
    '- Delegate read-only profiling to `secondnature-researcher`, single-hypothesis edits to `secondnature-specialist`, and independent verification to `secondnature-ticket-qa` (`model: flash`, plus `secondnature-final-review-maintainer` / `secondnature-final-review-edge-cases` for substantive refactors) via `invoke_subagent`, recording contract state through dynamically inherited `secondnature_secondnature` MCP tools (`inheritMcp: true`).'
  ].join('\n')
};

export function findAntigravityPluginPackageRoot(): string {
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 10; depth += 1) {
    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = readJsonFile<PackageJsonLite>(pkgPath);
      if (pkg.name === '@secondnature/antigravity-plugin') {
        return current;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error('Unable to locate @secondnature/antigravity-plugin package root');
}

export function findPackagedBundleRoot(): string | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const parentDir = path.resolve(currentDir, '..');
  if (
    path.basename(currentDir) === 'cli' &&
    fs.existsSync(path.join(parentDir, 'plugin.json')) &&
    fs.existsSync(path.join(parentDir, 'mcp_config.json'))
  ) {
    return parentDir;
  }
  return undefined;
}

export function getDefaultBundleOutputDir(): string {
  return path.join(findAntigravityPluginPackageRoot(), 'dist', 'bundle');
}

export function getDefaultBundlePluginDir(): string {
  const packagedRoot = findPackagedBundleRoot();
  if (packagedRoot) {
    return packagedRoot;
  }
  return path.join(getDefaultBundleOutputDir(), PLUGIN_NAME);
}

function rewriteAgentLinks(roleMarkdown: string): string {
  return roleMarkdown
    .replace(
      /either from the bundled reference paths \(\[visual-ux-rubric\.md\]\(\.\.\/rubrics\/visual-ux-rubric\.md\), \[preview-shell\.html\]\(\.\.\/templates\/preview-shell\.html\)\) \*\*or\*\* via MCP resources \(`secondnature:\/\/references\/visual-ux-rubric`, `secondnature:\/\/references\/preview-shell`\)/g,
      'via MCP resources (`secondnature://references/visual-ux-rubric`, `secondnature://references/preview-shell` via `read_resource` on `secondnature_secondnature`) or the absolute paths passed by the orchestrator'
    )
    .replace(
      /\[preview-shell\.html\]\(\.\.\/templates\/preview-shell\.html\) \(or `secondnature:\/\/references\/preview-shell`\)/g,
      '`secondnature://references/preview-shell` (via `read_resource` on `secondnature_secondnature`, or the absolute path passed by the orchestrator)'
    )
    .replace(
      /\[[^\]]+\]\(\.\.\/rubrics\/visual-ux-rubric\.md\)/g,
      '`secondnature://references/visual-ux-rubric` (via `read_resource` on `secondnature_secondnature`, or the absolute path passed by the orchestrator)'
    )
    .replace(
      /\[[^\]]+\]\(\.\.\/templates\/preview-shell\.html\)/g,
      '`secondnature://references/preview-shell` (via `read_resource` on `secondnature_secondnature`, or the absolute path passed by the orchestrator)'
    )
    .replace(
      /\[[^\]]+\]\(\.\.\/templates\/SECONDNATURE\.md\)/g,
      '`secondnature://references/secondnature-config` (via `read_resource` on `secondnature_secondnature`, or the absolute path passed by the orchestrator)'
    )
    .replace(/\[[^\]]+\]\(\.\.\/roles\/([a-z0-9-]+)\.md\)/g, `\`${PLUGIN_NAME}-$1\``);
}

function renderAntigravityAgentMarkdown(role: MethodologyRoleEntry, roleMarkdown: string): string {
  const roleId = role.id as SubagentRoleId;
  const profile = AGENT_ROLE_PROFILES[roleId];
  if (!profile) {
    throw new Error(`No Antigravity agent profile configured for methodology role "${role.id}"`);
  }
  const agentName = `${PLUGIN_NAME}-${role.id}`;
  const frontmatterLines = [
    '---',
    `name: ${agentName}`,
    `description: ${JSON.stringify(role.description)}`,
    `model: ${profile.model}`,
    `mainAgent: ${profile.mainAgent}`,
    `subagent: ${profile.subagent}`,
    `commandExecutionPolicy: ${JSON.stringify(profile.commandExecutionPolicy)}`,
    `inheritMcp: ${profile.inheritMcp}`,
    'tools:',
    ...profile.tools.map((tool) => `  - ${tool}`),
    '---'
  ];

  const normalizedBody = rewriteAgentLinks(roleMarkdown.trim());
  const sections = [frontmatterLines.join('\n'), '', normalizedBody];

  if (role.id === 'planner-a' || role.id === 'planner-b') {
    const slot = role.id === 'planner-a' ? 'A' : 'B';
    sections.push(
      '',
      '## Antigravity Host Isolation Enforcement',
      '',
      '- This subagent runs shell-free (`commandExecutionPolicy: "off"`) with static allowlist `read_file`, `send_message` and `inheritMcp: true` (Antigravity injects MCP access dynamically at runtime to invoke `sn_plan_submit` and `sn_project_status` on `secondnature_secondnature`).',
      '- File-writing, editing, shell execution, and subagent management tools (`write_file`, `edit_file`, `run_command`, `manage_task`, `invoke_subagent`, `manage_subagents`) are explicitly excluded.',
      `- Use \`send_message\` ONLY to reply to your parent caller ID with \`{ "slot": "${slot}", "briefHash": "<exact-briefHash>", "sealed": true }\`; NEVER message any sibling or peer agent, and NEVER read sibling transcripts or \`tasks.json\` sealed plans.`
    );
  } else if (READ_ONLY_SHELL_ROLE_SET.has(role.id)) {
    sections.push(
      '',
      '## Antigravity Read-Only Command Discipline',
      '',
      '- `run_command` (with `manage_task`) is granted under `commandExecutionPolicy: "sandbox"` strictly for read-only inspection (`ls`, `rg`/`grep`, `git status`, `git diff`, toolchain checks, non-mutating test/benchmark runs) because `write_file` and `edit_file` are excluded from this allowlist.',
      '- Prefix read-only `git` commands with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1` to avoid `~/.config/.../gitconfig` sandbox errors, and prefer `read_file` over redundant `git`/`node -v` probes when files are already accessible.',
      '- Never modify repository files, never install packages, and never alter git state via shell commands; report concise structured results to your parent caller ID via `send_message`.'
    );
  } else if (role.id === 'preview-designer') {
    sections.push(
      '',
      '## Antigravity Preview Execution',
      '',
      '- For interactive previews, load `secondnature://references/preview-shell` and `secondnature://references/visual-ux-rubric` via dynamically inherited `read_resource(ServerName="secondnature_secondnature", ...)` (or absolute paths provided by the orchestrator).',
      '- Use the supplied `recordPaths.previewsDir` for every artifact. For `nonvisual_demo`, show representative inputs, exact outputs, failure and recovery, then return the labeled demo path without browser work.',
      '- For `interactive_ui`, write a compact (`~300–600` lines inside `#preview-stage`), isolated, zero-comment HTML preview.',
      '- Prefix any read-only `git` commands with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1` and keep all checks inside the workspace or `recordPaths.previewsDir`.',
      '- Do NOT attempt to launch Antigravity\'s built-in `browser` subagent from this nested subagent (live Antigravity blocks nested `browser` subagents; `invoke_subagent` and `manage_subagents` are intentionally excluded). Use `run_command` only for lightweight local static syntax checks if needed; the **main orchestrator** starts the local preview server (`run_command(IsDaemon: true)`), invokes `invoke_subagent(TypeName="browser", Model="flash")` directly to verify desktop (`>=1280px`), tablet (`768–834px`), mobile (`~390px`), all supported themes, and closed+open dropdown states, and stops the daemon (`manage_task(Action="kill")`).',
      '- Reply to your parent caller ID via `send_message` with the exact preview file path, covered journeys/states, and how the orchestrator should serve and verify it.'
    );
  } else if (role.id === 'visual-ux-inspector') {
    sections.push(
      '',
      '## Antigravity Live Browser QA (Orchestrator-Driven Capture)',
      '',
      '- Load `secondnature://references/visual-ux-rubric` via dynamically inherited `read_resource(ServerName="secondnature_secondnature", ...)` (and `secondnature://references/preview-shell` if needed).',
      '- Use the supplied `scope` and `record_manifest` result (`revisionId`, `manifestToken`, `changedFiles`). For `scope: "standalone"`, never use build status to obtain the manifest. Ask the parent caller for any missing fields.',
      '- **Orchestrator-driven `browser` capture:** Live Antigravity blocks invoking the built-in `browser` subagent from inside a nested subagent (`invoke_subagent` and `manage_subagents` are intentionally excluded from this role). The **main orchestrator** starts the running deliverable (`run_command(IsDaemon: true)`), invokes `invoke_subagent(TypeName="browser", Model="flash")` directly to capture desktop (`>=1280px`), tablet (`768–834px`), mobile (`~390px`), all supported themes, and closed+open dropdown/select/popover screenshots plus console/DOM checks, stops the daemon (`manage_task(Action="kill")`), and passes the host-verified screenshot paths + `BROWSER_HOST_FACTS` to you.',
      '- Inspect every provided host-verified screenshot image via `read_file` alongside `BROWSER_HOST_FACTS` (using read-only `run_command` only if static asset/CSS inspection is needed — never editing files) to independently evaluate all 7 rubric dimensions, the Shipped Product Test, and the 7-Point AI Slop Audit in **ONE batched verification wave** alongside Final Reviews A and B on `deliveryManifest.revisionId` and `deliveryManifest.manifestToken` (scheduled within active `maxConcurrentWorkers`).',
      '- If live running-app screenshots and `BROWSER_HOST_FACTS` were not supplied by the orchestrator (no graphical surface available), never fabricate passing booleans — record `applicable: true`, `surface: "UNVERIFIED_VISUAL"`, `hostSurface: "unverified_headless"`, and mark uninspected dimensions `false`.',
      '- Call `sn_record_visual_qa` with the same `scope`, `hostSurface: "host_browser_subagent"` (when host-verified captures exist), `browserFacts` / `browserFactsFile` from `recordPaths.visualQaDir`, and exact `deliveryManifest.manifestToken` and `deliveryManifest.revisionId`. Return concise findings to the parent via `send_message`. Only recommend reopens for build verification.'
    );
  } else if (role.id === 'specialist') {
    sections.push(
      '',
      '## Antigravity Isolated Worktree Handoff',
      '',
      '- When spawned with `Workspace="branch"`, pass the canonical parent `workspacePath` plus your isolated checkout path as `worktreePath` to `sn_ticket_claim` and `sn_ticket_transition(targetStatus="IN_QA")`.',
      '- Prefix read-only `git` commands with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1` and keep all execution checks inside the workspace.',
      '- Report your branch name, `worktreePath`, and modified `ownedPaths` back to the parent caller via `send_message` so edits can be merged into canonical `workspacePath` before the subagent is terminated.'
    );
  } else if (role.id === 'ticket-qa') {
    sections.push(
      '',
      '## Antigravity Worktree QA Verification',
      '',
      '- When inspecting an unmerged `Workspace="branch"` ticket, pass that `worktreePath` to `sn_ticket_transition(targetStatus="ACCEPTED")` (alongside canonical `workspacePath`) so zero-comment hygiene scans the branch under review; otherwise omit `worktreePath` to scan merged canonical `workspacePath`.'
    );
  } else if (role.id === 'integrator') {
    sections.push(
      '',
      '## Antigravity Branch Integration Check',
      '',
      '- Prefix read-only `git` commands with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1` and keep verification commands inside canonical `workspacePath`.',
      '- Ensure all `Workspace="branch"` specialist edits have been merged into canonical `workspacePath` before claiming/transitioning `INTEGRATED` or calling `sn_verify_delivery(action="record_manifest")`, and never pass an unmerged `worktreePath` as the final integration root.'
    );
  } else if (role.id === 'e2e-tester') {
    sections.push(
      '',
      '## Antigravity Sandboxed Test Execution',
      '',
      '- Prefix read-only `git` commands with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1` to avoid `~/.config/.../gitconfig` sandbox errors, and prefer `read_file` over redundant `git`/`node -v` probes.',
      '- Execute all tests strictly inside the workspace (never execute copies under `<appDataDir>/brain/.../scratch/`). Run original-code failure checks inline (`node --input-type=module -e ...`) or via a workspace-local temp file deleted before `record_manifest`.'
    );
  }

  return `${sections.join('\n')}\n`;
}

function renderPluginRulesMarkdown(): string {
  return [
    '# Secondnature Engineering Rules',
    '',
    '## 1. When to Activate Secondnature Skills (Explicit Opt-In Only)',
    '',
    '> **Never auto-activate Secondnature or call `sn_*` MCP tools on ordinary requests** that do not mention Secondnature (even if the user asks to build software or preview before editing). Activate a Secondnature skill **ONLY** when the user explicitly requests Secondnature (e.g., `"Use Secondnature..."`, `/secondnature`) or when continuing an active Secondnature conversation.',
    '',
    '- When explicitly invoked for end-to-end feature or application builds, or when resuming an active Secondnature project, use `secondnature`.',
    '- When explicitly invoked for read-only discovery, feasibility analysis, or stack comparison without writing code, use `secondnature-research`.',
    '- When explicitly invoked for independent architecture comparison and isolated interactive previews without production edits, use `secondnature-design`.',
    '- When explicitly invoked for independent pre-merge maintainer, edge-case, hygiene, and visual UX audits without editing files, use `secondnature-review`.',
    '- When explicitly invoked for bounded performance or simplification improvements under a recorded 6-part pre-edit contract (max 2 attempts), use `secondnature-optimize`.',
    '',
    '## 2. Deterministic Core Gates (`secondnature-core` MCP)',
    '',
    '> Apply Sections 2 and 3 **ONLY when a Secondnature skill is active or when resuming an initialized Secondnature project**. Never impose Secondnature workflow gates, `sn_project_init`, or zero-comment defaults on ordinary non-Secondnature conversations.',
    '',
    '- Ground workflow state in the bundled `secondnature-core` MCP server (`sn_*` tools and `secondnature://references/*` resources, exposed in Antigravity under the runtime-namespaced server `secondnature_secondnature` via dynamically inherited `call_mcp_tool` / `read_resource` when lazy-loaded) rather than ad-hoc workspace markdown.',
    '- If the host rejects any `sn_*` tool call due to approval or permission policy, never retry the same denied call or probe plugin cache files; disclose the exact block and unavailable guarantees (external records, approval locks, digest and hygiene checks, and delivery receipt), explain how to approve the full Secondnature MCP server, and end with an explicit 2-option choice between stopping to enable permissions or continuing locally without Secondnature guarantees. By contrast, a 60-second subagent permission-prompt timeout (`timed out waiting for user response after 60s`) is not an explicit denial: pause at `BLOCKED_PERMISSION`, recommend granting `mcp(secondnature_secondnature/*)` via `/permissions`, and allow resuming and retrying (sequentially if per-call prompts remain active).',
    '- Check `sn_project_status` read-only first. Resume active runs in their recorded mode. Before initializing a new build explain likely host effort and recommend Full by default. Offer Focused only for a small, isolated, single-module low-risk fix or utility. Require explicit agreement before passing `workflowMode: "focused"`. Never downgrade Full. If risk grows, stop, agree to upgrade in place, replan and seek fresh approval.',
    '- Capture the verbatim request via `sn_project_init` (default `sensitiveInputHandling: "reject"` blocks detected credentials before writing across persisted tool inputs, explicit `"redact"` masks them) and freeze requirements before planning.',
    '- When `requireIndependentPlans` is `true`, run blind Planner A and Planner B against the same frozen `briefHash` using bundled `secondnature-planner-a` and `secondnature-planner-b` subagents (`invoke_subagent`) — dispatching up to active `maxConcurrentWorkers` independent workers per wave (in parallel when `maxConcurrentWorkers >= 2`, or sequentially when capped at `1`); planners write architectural content exclusively via `sn_plan_submit` and reply via `send_message` only to the parent caller ID with sealed metadata JSON. When `requireIndependentPlans` is `false`, record the single plan via `sn_plan_finalize(action="record_review", decision="single_plan")`.',
    '- After `sn_proposal_create`, present the exact proposal and preview or demonstration in plain language and stop. Only after explicit approval in a later turn, recheck the current run and `proposalHash` against what the user saw before calling `sn_proposal_approve`. Never ask users to copy a hash or claim implementation tickets before approval.',
    '- Enforce distinct reported worker IDs across code contributors (including code-writing integrators) and verification roles (`ticket-qa` required on `>= 2` active tickets, optional on 1-ticket builds; Full `dual_parallel` requires distinct Maintainer and Edge-Case reviewers while Focused `combined_single` allows one fresh non-author dual-lens reviewer via `sn_record_review(reviewType="combined")`), bounded per-issue retries, project-wide reopen caps (default `3`), batched verification waves pinned to the immutable `manifestToken` (dispatching up to active `maxConcurrentWorkers` independent reviewers per wave and queuing any remainder across waves on the same `revisionId` + `manifestToken`, with `scope: "standalone"` isolating standalone research/review from active builds), parsed test receipts (`sn_record_tests`, `receipt_parsed`) and anti-reward-hacking diff audits, `visualQaDir` captures + `browser-facts.json` (`sn_record_visual_qa`), file-diff-audited targeted reopens, read-only `sn_project_status` / `sn_delivery_receipt` separated from mutating `sn_project_control` / `sn_project_reset`, and authoritative `sn_verify_delivery(action="evaluate")` before declaring work `VERIFIED`.',
    '',
    '## 3. Craft & Native Antigravity Surfaces',
    '',
    '> Apply Sections 2 and 3 **ONLY when a Secondnature skill is active or when resuming an initialized Secondnature project**. Never impose Secondnature workflow gates, `sn_project_init`, or zero-comment defaults on ordinary non-Secondnature conversations.',
    '',
    '- Use strict craft defaults of **zero comments** in generated source, tests and previews except mandatory legal headers, shebangs or compiler directives, and high-value testing at the end of the initial phase. Honor `SECONDNATURE.md` comment and testing preferences while retaining independent final tests. Delete confirmed obsolete code directly.',
    '- UI builds must pass the 7-dimension Visual UX/UI Rubric, Shipped Product Test, and AI Slop Audit.',
    '- Use `ask_question` for consequential product/UX trade-offs; for interactive previews and live running-app Visual QA, the top-level orchestrator starts the local server (`run_command(IsDaemon: true)`), invokes Antigravity\'s built-in `browser` subagent directly (never from nested subagents), stops the daemon (`manage_task(Action="kill")`), and passes host-verified screenshots + `BROWSER_HOST_FACTS` to `secondnature-visual-ux-inspector`.',
    '- Parallel `>= 2`-ticket specialist waves on Git repos may use `Workspace="branch"` (passing canonical `workspacePath` + branch `worktreePath`); always merge branch edits before `manage_subagents(kill)` or `INTEGRATED`. Progressive SEP-1865 MCP Apps (`ui://secondnature/proposal-review`, `ui://secondnature/delivery-receipt`) enhance proposal and receipt reviews without replacing text verification.',
    '',
    '## 4. Antigravity Safety & Lifecycle',
    '',
    '- Never read, modify, or overwrite `~/.gemini/config/config.json`, and never call restricted Language Server mutation RPCs from terminal commands.',
    '- Direct users to manage this plugin via `[Secondnature](customization://secondnature)` (always keyed on the install directory name, never `plugin://`).',
    '- Strictly preserve unrelated installed plugins, workspace `SECONDNATURE.md`, and private 4-record project state outside the workspace and containing Git worktree.'
  ].join('\n') + '\n';
}

function renderPluginReadme(version: string): string {
  return [
    '# Secondnature for Google Antigravity',
    '',
    `Version ${version}. Describe the software you need and how you will know it works. Review the proposed result before Secondnature writes project code, then see what passed and what remains open.`,
    '',
    '## Try a build',
    '',
    `> ${PLUGIN_SUGGESTED_PROMPTS[0]}`,
    '',
    '## Included Components',
    '',
    '- **5 Skills:** `secondnature`, `secondnature-research`, `secondnature-design`, `secondnature-review`, and `secondnature-optimize`.',
    '- **14 Bundled Subagents:** Shell-free blind planners (`secondnature-planner-a`, `secondnature-planner-b`) and `secondnature-discipline-lead`, no-write read-only shell roles (`secondnature-researcher`, `secondnature-plan-critic`, `secondnature-ticket-planner`, `secondnature-final-review-maintainer`, `secondnature-final-review-edge-cases`, `secondnature-ticket-qa`, `secondnature-visual-ux-inspector`), and sandboxed builders (`secondnature-preview-designer`, `secondnature-specialist`, `secondnature-integrator`, `secondnature-e2e-tester`). All 14 set `inheritMcp: true` without listing dynamic MCP tool names in static `tools:` frontmatter; discovery and mechanical roles (`researcher`, `ticket-planner`, `integrator`, `ticket-qa`) use `model: flash` while architectural, coding, preview, and final review roles use `model: inherit`. Built-in `browser` capture is invoked directly by the top-level orchestrator.',
    '- **MCP Server (`secondnature` -> runtime `secondnature_secondnature`):** Local Node.js >= 22 stdio `secondnature-core` server providing 18 deterministic `sn_*` tools (2 read-only, 7 strictly additive, 9 destructive/state-updating; all schemas < 4 KB) with parsed test receipts, anti-reward-hacking diff audits, `browser-facts.json` checks, and `worktreePath` isolation support for `Workspace="branch"` parallel specialist waves, plus 3 MCP reference resources (`secondnature://references/{visual-ux-rubric,preview-shell,secondnature-config}`) and 2 progressive SEP-1865 MCP App UI resources (`ui://secondnature/proposal-review`, `ui://secondnature/delivery-receipt`) with private 4-record state, `visualQaDir`, and external `receipt.md` enforced outside the workspace and containing Git worktree.',
    '- **Standalone CLI (`cli/cli.js`):** Self-contained `install`, `upgrade`, `uninstall`, and `doctor` commands runnable directly from an extracted release archive.',
    '- **Scoped Always-On Rules (`rules/AGENTS.md`):** Skill routing, active-session-only deterministic gates & craft defaults, and Antigravity lifecycle safety.',
    '',
    '## Recommended Antigravity Permissions',
    '',
    '- Add `mcp(secondnature_secondnature/*)` via `/permissions` or Settings so background subagents do not hit 60-second MCP prompt timeouts across the 18 `sn_*` tools.',
    '- If Node.js is installed under a home-directory version manager (for example `mise`, `nvm`, `asdf`, `fnm`, or `volta`), allow read access inside `/permissions` (for example `read_file(~/.local/share/mise/*)`) so sandboxed subagents can run `node`.',
    '',
    '## Requirements',
    '',
    '- Node.js >= 22.0.0 on `PATH`.',
    '- MIT-licensed local runtime; no external Secondnature service or API keys required (standard host model usage applies).',
    '',
    '## Documentation',
    '',
    '- Homepage: https://secondnature.dev',
    '- License: MIT'
  ].join('\n') + '\n';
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

function stagePluginLogo(assetsDir: string, stagedPluginDir: string): void {
  const srcPath = path.join(assetsDir, 'secondnature-icon.svg');
  if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
    throw new Error(`Missing required plugin icon asset at ${srcPath}`);
  }
  if (fs.statSync(srcPath).size === 0) {
    throw new Error(`Required plugin icon asset is empty at ${srcPath}`);
  }
  const dstPath = path.resolve(stagedPluginDir, PLUGIN_LOGO);
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  fs.copyFileSync(srcPath, dstPath);
}

function createAntigravityManifest(version: string): AntigravityPluginManifest {
  return {
    $schema: PLUGIN_SCHEMA_URL,
    name: PLUGIN_NAME,
    displayName: PLUGIN_DISPLAY_NAME,
    version,
    description: PLUGIN_DESCRIPTION,
    logo: PLUGIN_LOGO,
    suggestedPrompts: [...PLUGIN_SUGGESTED_PROMPTS],
    author: { ...PLUGIN_AUTHOR },
    homepage: PLUGIN_HOMEPAGE,
    repository: PLUGIN_REPOSITORY,
    license: PLUGIN_LICENSE,
    keywords: [...PLUGIN_KEYWORDS]
  };
}

function createAntigravityMcpConfig(): AntigravityMcpConfigFile {
  return {
    mcpServers: {
      [MCP_SERVER_NAME]: {
        command: 'node',
        args: ['${PLUGIN_ROOT}/server/dist/cli.js'],
        cwd: '${PLUGIN_ROOT}'
      }
    }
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
      throw new Error(
        `Missing compiled Antigravity CLI module at ${src}. Run "npm --workspace=@secondnature/antigravity-plugin run build" first.`
      );
    }
    const dst = path.join(cliTargetDir, filename);
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, filename === 'cli.js' ? 0o755 : 0o644);
  }
  const cliPackageJson = {
    name: 'secondnature-antigravity-cli',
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

export function buildAntigravityBundle(options: BuildOptions = {}): BuildResult {
  const packageRoot = findAntigravityPluginPackageRoot();
  const repoRoot = path.resolve(packageRoot, '..', '..');
  const pkgMeta = readJsonFile<PackageJsonLite>(path.join(packageRoot, 'package.json'));

  const coreDir = path.resolve(options.coreDir ?? path.join(repoRoot, 'packages', 'core'));
  const methodologyDir = path.resolve(options.methodologyDir ?? path.join(repoRoot, 'packages', 'methodology'));
  const assetsDir = path.resolve(options.assetsDir ?? path.join(repoRoot, 'assets'));
  const outputDir = path.resolve(options.outputDir ?? getDefaultBundleOutputDir());
  const version = options.version ?? pkgMeta.version ?? '1.0.0-rc.2';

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

  try {
    fs.mkdirSync(stagedPluginDir, { recursive: true });

    fs.writeFileSync(
      path.join(stagedPluginDir, 'plugin.json'),
      `${JSON.stringify(createAntigravityManifest(version), null, 2)}\n`,
      'utf8'
    );

    fs.writeFileSync(
      path.join(stagedPluginDir, 'mcp_config.json'),
      `${JSON.stringify(createAntigravityMcpConfig(), null, 2)}\n`,
      'utf8'
    );

    fs.writeFileSync(path.join(stagedPluginDir, 'README.md'), renderPluginReadme(version), 'utf8');

    const licenseSrc = path.join(repoRoot, 'LICENSE');
    if (fs.existsSync(licenseSrc)) {
      fs.copyFileSync(licenseSrc, path.join(stagedPluginDir, 'LICENSE'));
    }

    stagePluginLogo(assetsDir, stagedPluginDir);

    const rulesDir = path.join(stagedPluginDir, 'rules');
    fs.mkdirSync(rulesDir, { recursive: true });
    const rulesContent = renderPluginRulesMarkdown();
    fs.writeFileSync(path.join(rulesDir, 'AGENTS.md'), rulesContent, 'utf8');
    const rulesBytes = Buffer.byteLength(rulesContent, 'utf8');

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

      const hostNote = SKILL_ANTIGRAVITY_NOTES[skill.name];
      if (hostNote) {
        const stagedSkillPath = path.join(skillDstDir, 'SKILL.md');
        const original = fs.readFileSync(stagedSkillPath, 'utf8').trimEnd();
        fs.writeFileSync(stagedSkillPath, `${original}\n\n${hostNote}\n`, 'utf8');
      }

      stagedSkills.push(skill.name);
    }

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

    const agentsTargetDir = path.join(stagedPluginDir, 'agents');
    fs.mkdirSync(agentsTargetDir, { recursive: true });
    const generatedAgents: string[] = [];

    for (const role of methodologyManifest.roles) {
      const roleSrc = path.resolve(methodologyDir, role.path);
      if (!fs.existsSync(roleSrc)) {
        throw new Error(`Methodology manifest role file missing: ${roleSrc}`);
      }
      const basename = path.basename(roleSrc);
      fs.copyFileSync(roleSrc, path.join(rolesRefDir, basename));
      stagedRoles.push(basename);

      if (role.id !== 'orchestrator') {
        const roleContent = fs.readFileSync(roleSrc, 'utf8');
        const agentName = `${PLUGIN_NAME}-${role.id}`;
        fs.writeFileSync(
          path.join(agentsTargetDir, `${agentName}.md`),
          renderAntigravityAgentMarkdown(role, roleContent),
          'utf8'
        );
        generatedAgents.push(agentName);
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

    const validation = validateAntigravityBundle(stagedPluginDir, {
      runAgyValidate: options.runAgyValidate,
      agyBinary: options.agyBinary
    });
    if (!validation.valid) {
      throw new Error(`Assembled Antigravity bundle failed validation:\n- ${validation.issues.join('\n- ')}`);
    }

    fs.rmSync(finalPluginDir, { recursive: true, force: true });
    fs.renameSync(stagedPluginDir, finalPluginDir);

    const bundleSizeBytes = measureDirectoryBytes(finalPluginDir);

    return {
      version,
      outputDir,
      pluginDir: finalPluginDir,
      skills: stagedSkills.sort(),
      agents: generatedAgents.sort(),
      stagedReferences: {
        roles: stagedRoles.sort(),
        rubrics: stagedRubrics.sort(),
        templates: stagedTemplates.sort()
      },
      rulesBytes,
      bundledPackages,
      bundleSizeBytes
    };
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}
