export const PLUGIN_NAME = 'secondnature';
export const PLUGIN_DISPLAY_NAME = 'Secondnature';
export const PLUGIN_SHORT_DESCRIPTION = 'Preview, build, and verify';
export const PLUGIN_LONG_DESCRIPTION = [
  'Describe what you want to build. Secondnature compares approaches, shows you a preview and waits for your approval before changing project code. Independent reviewers check the result. A delivery receipt explains what passed and what still needs attention.',
  'For a small fix you can choose a focused plan with the same testing and review requirements. You can also ask for research, design, review or optimization on its own.',
  'Requires Node.js 22 or later. The MIT-licensed local engine keeps your request and project records outside your repository and checks that the files still match the reviewed version. Your coding assistant runs the tests and reviews using your account.'
].join('\n\n');
export const PLUGIN_DESCRIPTION =
  'Turn an idea into software. Preview the experience, approve the plan and see what independent tests and reviews found.';
export const PLUGIN_DEVELOPER_NAME = 'Secondnature';
export const PLUGIN_CATEGORY = 'Developer Tools';
export const PLUGIN_CAPABILITIES = ['Read', 'Write'] as const;
export const PLUGIN_HOMEPAGE = 'https://secondnature.dev';
export const PLUGIN_REPOSITORY = 'https://github.com/aaarslan/secondnature';
export const PLUGIN_WEBSITE_URL = 'https://secondnature.dev';
export const PLUGIN_SUPPORT_URL = 'https://secondnature.dev/support';
export const PLUGIN_PRIVACY_POLICY_URL = 'https://secondnature.dev/privacy';
export const PLUGIN_TERMS_OF_SERVICE_URL = 'https://secondnature.dev/terms';
export const PLUGIN_DEFAULT_PROMPTS = [
  'Use Secondnature to build a personal task board. Let me add tasks, mark them done and keep them after I refresh. Show me a preview before you write project code.',
  'Use Secondnature to design a personal portfolio. Show me a working preview before I decide whether to build it.',
  'Use Secondnature to review this project without editing it. Show me what could go wrong for a real user.'
] as const;
export const PLUGIN_AUTHOR = {
  name: PLUGIN_DEVELOPER_NAME,
  url: PLUGIN_WEBSITE_URL
} as const;
export const PLUGIN_LICENSE = 'MIT';
export const PLUGIN_BRAND_COLOR = '#15803D';
export const PLUGIN_COMPOSER_ICON = './assets/icon.svg';
export const PLUGIN_LOGO = './assets/logo.png';
export const PLUGIN_SCHEMA_URL = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
export const MCP_SERVER_ENTRY = '${PLUGIN_ROOT}/server/dist/cli.js';
export const MCP_SCHEMA_URL = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
export const MARKETPLACE_DEFAULT_NAME = 'secondnature';
export const MARKETPLACE_DEFAULT_DISPLAY_NAME = 'Secondnature';
export const INSTALL_RECORD_FILENAME = '.secondnature-install.json';
export const AGENT_MANAGED_MARKER = 'Managed by Secondnature plugin (secondnature).';
export const MIN_NODE_MAJOR = 22;
export const MAX_DISPLAY_NAME_LENGTH = 30;
export const MAX_SHORT_DESCRIPTION_LENGTH = 30;
export const MAX_LONG_DESCRIPTION_LENGTH = 4000;
export const MAX_URL_LENGTH = 1024;

export type InstallMode = 'personal' | 'repo';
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

export interface PluginInterfaceMetadata {
  displayName: string;
  shortDescription: string;
  longDescription: string;
  developerName: string;
  category: string;
  capabilities: string[];
  websiteURL: string;
  supportURL: string;
  privacyPolicyURL: string;
  termsOfServiceURL: string;
  defaultPrompt: string[];
  brandColor: string;
  composerIcon: string;
  logo: string;
}

export type OpenAiPluginInterface = PluginInterfaceMetadata;

export interface PluginAuthorMetadata {
  name: string;
  url: string;
}

export interface PluginManifest {
  $schema: string;
  name: string;
  version: string;
  description: string;
  author: PluginAuthorMetadata;
  homepage: string;
  repository: string;
  license: string;
  keywords: string[];
  skills: string;
  mcpServers: string;
  extensions: {
    'com.openai': {
      interface: PluginInterfaceMetadata;
      onboardingSkill?: string;
    };
  };
}

export interface CodexCompatPluginManifest {
  name: string;
  version: string;
  description: string;
  author: PluginAuthorMetadata;
  homepage: string;
  repository: string;
  license: string;
  skills: string;
  mcpServers: string;
  interface: PluginInterfaceMetadata;
}

export interface StdioMcpServerEntry {
  type: 'stdio';
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export interface McpConfigFile {
  $schema: string;
  mcpServers: Record<string, StdioMcpServerEntry>;
}

export interface MarketplacePluginSource {
  source: 'local';
  path: string;
}

export interface MarketplacePluginPolicy {
  installation: 'AVAILABLE' | 'INSTALLED_BY_DEFAULT' | 'NOT_AVAILABLE';
  authentication: 'ON_INSTALL' | 'ON_USE' | 'NONE';
}

export interface MarketplacePluginEntry {
  name: string;
  source: MarketplacePluginSource;
  policy: MarketplacePluginPolicy;
  category: string;
  [key: string]: unknown;
}

export interface MarketplaceCatalog {
  name: string;
  interface?: {
    displayName?: string;
    [key: string]: unknown;
  };
  plugins: MarketplacePluginEntry[];
  [key: string]: unknown;
}

export interface InstalledAgentRecord {
  filename: string;
  roleId: string;
  sha256: string;
}

export interface AgentConflict {
  filename: string;
  reason: 'modified_tracked' | 'untracked_collision' | 'untracked_marker_copy';
  detail: string;
}

export interface InstallRecord {
  host?: 'codex';
  pluginName: string;
  version: string;
  mode: InstallMode;
  marketplaceName?: string;
  createdMarketplace?: boolean;
  installedAt: string;
  updatedAt: string;
  installedAgents: InstalledAgentRecord[];
}

export interface ResolvedMcpServerCommand {
  serverName: string;
  type: 'stdio';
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

export interface BundleValidationResult {
  valid: boolean;
  version?: string;
  effectiveCodexHome?: string;
  agentsDir?: string;
  skills: string[];
  agentTemplates: string[];
  mcpServerCommand?: ResolvedMcpServerCommand;
  checks: DoctorCheck[];
  issues: string[];
}

export interface BuildOptions {
  outputDir?: string;
  coreDir?: string;
  methodologyDir?: string;
  assetsDir?: string;
  version?: string;
  marketplaceName?: string;
}

export interface BuildResult {
  version: string;
  outputDir: string;
  pluginDir: string;
  marketplacePath: string;
  marketplaceName: string;
  skills: string[];
  stagedReferences: {
    roles: string[];
    rubrics: string[];
    templates: string[];
  };
  agentTemplates: string[];
  bundledPackages: string[];
  bundleSizeBytes: number;
}

export interface InstallOptions {
  mode: InstallMode;
  targetDir?: string;
  bundleDir?: string;
  marketplaceName?: string;
  withAgents?: boolean;
  force?: boolean;
}

export interface InstallResult {
  action: 'install';
  mode: InstallMode;
  targetDir: string;
  pluginDir: string;
  marketplacePath: string;
  marketplaceName: string;
  version: string;
  installedAgents: string[];
  skippedAgents: string[];
  agentConflicts: AgentConflict[];
  preservedMarketplacePlugins: string[];
}

export interface UpgradeOptions {
  mode: InstallMode;
  targetDir?: string;
  bundleDir?: string;
  marketplaceName?: string;
  withAgents?: boolean;
  force?: boolean;
}

export interface UpgradeResult {
  action: 'upgrade';
  mode: InstallMode;
  targetDir: string;
  pluginDir: string;
  marketplacePath: string;
  marketplaceName: string;
  previousVersion?: string;
  version: string;
  versionChange?: 'upgrade' | 'downgrade' | 'reinstall';
  warnings?: string[];
  upgradedAgents: string[];
  skippedAgents: string[];
  agentConflicts: AgentConflict[];
  preservedMarketplacePlugins: string[];
}

export interface UninstallOptions {
  mode: InstallMode;
  targetDir?: string;
  marketplaceName?: string;
  withAgents?: boolean;
  force?: boolean;
}

export interface UninstallResult {
  action: 'uninstall';
  mode: InstallMode;
  targetDir: string;
  pluginDir: string;
  marketplacePath: string;
  marketplaceName?: string;
  removedPlugin: boolean;
  updatedMarketplace: boolean;
  removedMarketplaceFile: boolean;
  removedAgents: string[];
  preservedAgents: string[];
  agentConflicts: AgentConflict[];
  preservedMarketplacePlugins: string[];
}

export interface DoctorOptions {
  mode?: InstallMode;
  targetDir?: string;
  pluginDir?: string;
  marketplaceName?: string;
}

export type RuntimePermissionState =
  | 'unverified_host_runtime'
  | 'blocked_by_config_never'
  | 'configured_in_toml';

export interface RuntimePermissionInfo {
  verifiedByDoctor: false;
  state: RuntimePermissionState;
  configPath?: string;
  detail: string;
}

export interface DoctorReport {
  status: DoctorStatus;
  mode?: InstallMode;
  targetDir?: string;
  pluginDir: string;
  marketplacePath?: string;
  marketplaceName?: string;
  version?: string;
  effectiveCodexHome?: string;
  agentsDir?: string;
  skills: string[];
  agentTemplates: string[];
  installedAgents: string[];
  mcpServerCommand?: ResolvedMcpServerCommand;
  recoveryPaths?: string[];
  runtimePermission?: RuntimePermissionInfo;
  warnings?: string[];
  checks: DoctorCheck[];
  issues: string[];
}
