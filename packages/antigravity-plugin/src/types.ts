export const PLUGIN_NAME = 'secondnature';
export const PLUGIN_DISPLAY_NAME = 'Secondnature';
export const PLUGIN_DESCRIPTION =
  'Turn an idea into software. Preview the experience, approve the plan and see what independent tests and reviews found.';
export const PLUGIN_SCHEMA_URL = 'https://antigravity.google/schemas/v1/plugin.json';
export const PLUGIN_LOGO = 'assets/logo.svg';
export const PLUGIN_HOMEPAGE = 'https://secondnature.dev';
export const PLUGIN_SUPPORT_URL = 'https://secondnature.dev/support';
export const PLUGIN_PRIVACY_POLICY_URL = 'https://secondnature.dev/privacy';
export const PLUGIN_TERMS_OF_SERVICE_URL = 'https://secondnature.dev/terms';
export const PLUGIN_REPOSITORY = 'https://github.com/aaarslan/secondnature';
export const PLUGIN_LICENSE = 'MIT';
export const PLUGIN_AUTHOR = {
  name: 'Secondnature',
  url: 'https://secondnature.dev'
} as const;
export const PLUGIN_KEYWORDS = [
  'engineering',
  'workflow',
  'planning',
  'qa',
  'review',
  'mcp',
  'secondnature'
] as const;
export const PLUGIN_SUGGESTED_PROMPTS = [
  'Use Secondnature to build a personal task board. Let me add tasks, mark them done and keep them after I refresh. Show me a preview before you write project code.',
  'Use Secondnature to design a personal portfolio. Show me a working preview before I decide whether to build it.',
  'Use Secondnature to review this project without editing it. Show me what could go wrong for a real user.'
] as const;

export const MCP_SERVER_ENTRY = '${PLUGIN_ROOT}/server/dist/cli.js';
export const MCP_SERVER_NAME = 'secondnature';
export const INSTALL_RECORD_FILENAME = '.secondnature-install.json';
export const MIN_NODE_MAJOR = 22;
export const MAX_RULES_BYTES = 24_000;

export const VERBATIM_MAINTAINER_REVIEW_PROMPT =
  'If you were the reviewer and long-term maintainer of this repository, would you approve and merge this PR? Independently evaluate the implementation against the original requirements and the existing codebase. Identify any reasons you would hesitate to merge it, explain their practical implications, and support your findings with evidence from the code.';

export const VERBATIM_EDGE_CASES_REVIEW_PROMPT =
  'Identify any edge cases, failure modes, or unintended behaviors that the implementation may have overlooked. For every finding, provide concrete evidence that a real user or system can encounter it. Trace the execution path, establish the necessary preconditions, and demonstrate the observable consequences. Clearly distinguish reproducible defects from theoretical concerns.';

export const ALLOWED_PLUGIN_MANIFEST_KEYS = new Set<string>([
  '$schema',
  'name',
  'displayName',
  'description',
  'version',
  'disabled',
  'logo',
  'suggestedPrompts',
  'skills',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions'
]);

export const ALLOWED_MCP_SERVER_KEYS = new Set<string>([
  'command',
  'args',
  'env',
  'cwd',
  'url',
  'serverUrl',
  'headers',
  'disabled',
  'variables',
  'oauth',
  'authProviderType',
  'enabledTools',
  'disabledTools',
  'timeoutSeconds'
]);

export const VERIFIED_ANTIGRAVITY_TOOLS = [
  'read_file',
  'write_file',
  'edit_file',
  'run_command',
  'manage_task',
  'search_web',
  'invoke_subagent',
  'manage_subagents',
  'send_message',
  'ask_question'
] as const;

export type AntigravityBuiltinTool = (typeof VERIFIED_ANTIGRAVITY_TOOLS)[number];

export const VERIFIED_ANTIGRAVITY_TOOL_SET = new Set<string>(VERIFIED_ANTIGRAVITY_TOOLS);

export const MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER = [
  'call_mcp_tool',
  'list_resources',
  'read_resource'
] as const;

export const MCP_DYNAMIC_TOOLS_FORBIDDEN_SET = new Set<string>(
  MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER
);

export const FLASH_MODEL_ROLES: readonly SubagentRoleId[] = [
  'researcher',
  'ticket-planner',
  'integrator',
  'ticket-qa'
];

export const NO_NESTED_SUBAGENT_ROLES: readonly SubagentRoleId[] = [
  'preview-designer',
  'visual-ux-inspector'
];

export const PLANNER_FORBIDDEN_TOOLS: readonly AntigravityBuiltinTool[] = [
  'write_file',
  'edit_file',
  'run_command',
  'manage_task',
  'invoke_subagent',
  'manage_subagents'
];

export const NO_WRITE_ROLES: readonly SubagentRoleId[] = [
  'planner-a',
  'planner-b',
  'plan-critic',
  'researcher',
  'ticket-planner',
  'final-review-maintainer',
  'final-review-edge-cases',
  'ticket-qa',
  'discipline-lead',
  'visual-ux-inspector'
];

export const SHELL_FREE_ROLES: readonly SubagentRoleId[] = [
  'planner-a',
  'planner-b',
  'discipline-lead'
];

export const READ_ONLY_SHELL_ROLES: readonly SubagentRoleId[] = [
  'researcher',
  'plan-critic',
  'ticket-planner',
  'final-review-maintainer',
  'final-review-edge-cases',
  'ticket-qa'
];

export const VALID_AGENT_MODELS = new Set<string>(['inherit', 'flash_lite', 'flash', 'pro']);
export const VALID_COMMAND_EXECUTION_POLICIES = new Set<string>(['off', 'auto', 'eager', 'sandbox']);

export const EXPECTED_SKILL_NAMES = [
  'secondnature',
  'secondnature-design',
  'secondnature-optimize',
  'secondnature-research',
  'secondnature-review'
] as const;

export const EXPECTED_SUBAGENT_ROLE_IDS = [
  'discipline-lead',
  'e2e-tester',
  'final-review-edge-cases',
  'final-review-maintainer',
  'integrator',
  'plan-critic',
  'planner-a',
  'planner-b',
  'preview-designer',
  'researcher',
  'specialist',
  'ticket-planner',
  'ticket-qa',
  'visual-ux-inspector'
] as const;

export type SubagentRoleId = (typeof EXPECTED_SUBAGENT_ROLE_IDS)[number];
export type AgentModelTier = 'inherit' | 'flash_lite' | 'flash' | 'pro';
export type CommandExecutionPolicy = 'off' | 'auto' | 'eager' | 'sandbox';
export type InstallMode = 'global' | 'workspace';
export type DoctorStatus = 'available' | 'unavailable' | 'issues';

export interface MethodologySkillEntry {
  name: string;
  path: string;
  kind?: string;
}

export interface MethodologyRoleEntry {
  id: string;
  name: string;
  description: string;
  path: string;
  readOnly: boolean;
  independent?: boolean;
}

export interface MethodologyAssetEntry {
  id: string;
  path: string;
}

export interface MethodologyManifest {
  version: string;
  skills: MethodologySkillEntry[];
  roles: MethodologyRoleEntry[];
  rubrics: MethodologyAssetEntry[];
  templates: MethodologyAssetEntry[];
}

export interface AntigravityPluginAuthor {
  name: string;
  url?: string;
  email?: string;
}

export interface AntigravityPluginManifest {
  $schema: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  logo: string;
  suggestedPrompts: string[];
  author: AntigravityPluginAuthor | string;
  homepage: string;
  repository: string;
  license: string;
  keywords: string[];
  disabled?: boolean;
}

export interface AntigravityStdioMcpServerEntry {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface AntigravityMcpConfigFile {
  mcpServers: Record<string, AntigravityStdioMcpServerEntry>;
}

export interface AgentRoleProfile {
  roleId: SubagentRoleId;
  model: AgentModelTier;
  mainAgent: boolean;
  subagent: boolean;
  commandExecutionPolicy: CommandExecutionPolicy;
  inheritMcp: boolean;
  tools: AntigravityBuiltinTool[];
}

export interface ParsedAgentFrontmatter {
  name?: string;
  description?: string;
  model?: string;
  mainAgent?: boolean;
  subagent?: boolean;
  commandExecutionPolicy?: string;
  inheritMcp?: boolean;
  tools: string[];
  unknownKeys: string[];
  body: string;
}

export interface InstallRecord {
  pluginName: string;
  host?: 'antigravity';
  version: string;
  mode: InstallMode;
  targetDir: string;
  pluginsDir: string;
  pluginDir: string;
  installedAt: string;
  updatedAt: string;
}

export interface ResolvedMcpServerCommand {
  serverName: string;
  command: string;
  args: string[];
  cwd: string;
  rawArgs: string[];
  rawCwd: string;
}

export interface DoctorCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface AgyValidateFinding {
  severity: string;
  file?: string;
  message: string;
}

export interface AgyValidateOutput {
  dir?: string;
  manifest?: string;
  name?: string;
  agentPluginsSpec?: boolean;
  components?: Record<string, number>;
  findings?: AgyValidateFinding[];
}

export interface ValidateBundleOptions {
  runAgyValidate?: boolean;
  agyBinary?: string;
}

export interface BundleValidationResult {
  valid: boolean;
  version?: string;
  skills: string[];
  agents: string[];
  rulesBytes?: number;
  mcpServerCommand?: ResolvedMcpServerCommand;
  agyValidateOutput?: AgyValidateOutput;
  checks: DoctorCheck[];
  issues: string[];
}

export interface BuildOptions {
  outputDir?: string;
  coreDir?: string;
  methodologyDir?: string;
  assetsDir?: string;
  version?: string;
  runAgyValidate?: boolean;
  agyBinary?: string;
}

export interface BuildResult {
  version: string;
  outputDir: string;
  pluginDir: string;
  skills: string[];
  agents: string[];
  stagedReferences: {
    roles: string[];
    rubrics: string[];
    templates: string[];
  };
  rulesBytes: number;
  bundledPackages: string[];
  bundleSizeBytes: number;
}

export interface InstallOptions {
  mode: InstallMode;
  targetDir?: string;
  pluginsDir?: string;
  bundleDir?: string;
  runAgyValidate?: boolean;
  agyBinary?: string;
}

export interface InstallResult {
  action: 'install';
  mode: InstallMode;
  targetDir: string;
  pluginsDir: string;
  pluginDir: string;
  pluginDirName: string;
  customizationLink: string;
  version: string;
  preservedPlugins: string[];
}

export interface UpgradeOptions {
  mode: InstallMode;
  targetDir?: string;
  pluginsDir?: string;
  bundleDir?: string;
  runAgyValidate?: boolean;
  agyBinary?: string;
}

export interface UpgradeResult {
  action: 'upgrade';
  mode: InstallMode;
  targetDir: string;
  pluginsDir: string;
  pluginDir: string;
  pluginDirName: string;
  customizationLink: string;
  previousVersion?: string;
  version: string;
  versionChange?: 'upgrade' | 'downgrade' | 'reinstall';
  warnings?: string[];
  preservedPlugins: string[];
}

export interface UninstallOptions {
  mode: InstallMode;
  targetDir?: string;
  pluginsDir?: string;
}

export interface UninstallResult {
  action: 'uninstall';
  mode: InstallMode;
  targetDir: string;
  pluginsDir: string;
  pluginDir: string;
  removedPlugin: boolean;
  preservedPlugins: string[];
}

export interface DoctorOptions {
  mode?: InstallMode;
  targetDir?: string;
  pluginsDir?: string;
  pluginDir?: string;
  runAgyValidate?: boolean;
  agyBinary?: string;
}

export interface DoctorReport {
  status: DoctorStatus;
  mode?: InstallMode;
  targetDir?: string;
  pluginsDir?: string;
  pluginDir: string;
  pluginDirName: string;
  customizationLink: string;
  version?: string;
  skills: string[];
  agents: string[];
  rulesBytes?: number;
  mcpServerCommand?: ResolvedMcpServerCommand;
  recoveryPaths?: string[];
  checks: DoctorCheck[];
  issues: string[];
}
