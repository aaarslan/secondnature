export const PLUGIN_NAME = 'secondnature';
export const PLUGIN_DISPLAY_NAME = 'Secondnature';
export const PLUGIN_SHORT_DESCRIPTION = 'Professional software team workflow in one conversation';
export const PLUGIN_DESCRIPTION =
  'Disciplined software engineering workflow, independent planning, interactive previews, and deterministic state guardrails for local coding assistants.';
export const PLUGIN_CATEGORY = 'Coding';
export const PLUGIN_LICENSE = 'MIT';
export const PLUGIN_BRAND_COLOR = '#15803D';
export const PLUGIN_COMPOSER_ICON = './assets/icon.svg';
export const PLUGIN_LOGO = './assets/logo.png';
export const PLUGIN_SCHEMA_URL = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
export const MCP_SCHEMA_URL = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
export const MARKETPLACE_DEFAULT_NAME = 'secondnature';
export const MARKETPLACE_DEFAULT_DISPLAY_NAME = 'Secondnature';
export const INSTALL_RECORD_FILENAME = '.secondnature-install.json';
export const AGENT_MANAGED_MARKER = 'Managed by Secondnature plugin (secondnature).';
export const MIN_NODE_MAJOR = 22;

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
  category: string;
  brandColor: string;
  composerIcon: string;
  logo: string;
}

export type OpenAiPluginInterface = PluginInterfaceMetadata;

export interface PluginManifest {
  $schema: string;
  name: string;
  version: string;
  description: string;
  license: string;
  keywords: string[];
  skills: string;
  mcpServers: string;
  extensions: {
    'com.openai': {
      interface: PluginInterfaceMetadata;
    };
  };
}

export interface CodexCompatPluginManifest {
  name: string;
  version: string;
  description: string;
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

export interface InstallRecord {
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
  upgradedAgents: string[];
  skippedAgents: string[];
  preservedMarketplacePlugins: string[];
}

export interface UninstallOptions {
  mode: InstallMode;
  targetDir?: string;
  marketplaceName?: string;
  withAgents?: boolean;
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
  preservedMarketplacePlugins: string[];
}

export interface DoctorOptions {
  mode?: InstallMode;
  targetDir?: string;
  pluginDir?: string;
  marketplaceName?: string;
}

export interface DoctorReport {
  status: DoctorStatus;
  mode?: InstallMode;
  targetDir?: string;
  pluginDir: string;
  marketplacePath?: string;
  marketplaceName?: string;
  version?: string;
  skills: string[];
  agentTemplates: string[];
  installedAgents: string[];
  mcpServerCommand?: ResolvedMcpServerCommand;
  checks: DoctorCheck[];
  issues: string[];
}
