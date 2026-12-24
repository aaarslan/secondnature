import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isRegularDirectoryNoFollow,
  isRegularFileNoFollow,
  readJsonFile,
  resolveComparablePath
} from '#plugin-shared/fs.js';
import {
  DirectoryInspection as SharedDirectoryInspection,
  inspectExistingPluginDir as inspectSharedPluginDir
} from '#plugin-shared/install.js';
import {
  INSTALL_RECORD_FILENAME,
  InstallMode,
  InstallRecord,
  InstalledAgentRecord,
  MarketplaceCatalog,
  MarketplacePluginEntry,
  PLUGIN_NAME
} from './types.js';

export interface InstallLayout {
  mode: InstallMode;
  targetDir: string;
  agentsPluginsDir: string;
  marketplacePath: string;
  pluginDir: string;
  legacyPluginDir?: string;
  codexAgentsDir: string;
  codexAgentsStopDir: string;
  effectiveCodexHome?: string;
  marketplaceRelativePluginPath: string;
}

export type DirectoryInspection = SharedDirectoryInspection<InstallRecord>;

export function inspectExistingPluginDir(dirPath: string): DirectoryInspection {
  return inspectSharedPluginDir<InstallRecord>(dirPath, {
    expectedHost: 'codex',
    pluginName: PLUGIN_NAME,
    installRecordFilename: INSTALL_RECORD_FILENAME
  });
}

export function resolveInstallLayout(mode: InstallMode, targetDir?: string): InstallLayout {
  const resolvedTarget = path.resolve(targetDir ?? (mode === 'personal' ? os.homedir() : process.cwd()));
  const agentsPluginsDir = path.join(resolvedTarget, '.agents', 'plugins');
  const codexPluginsDir = path.join(resolvedTarget, '.codex', 'plugins');
  const envCodexHome = process.env.CODEX_HOME?.trim()
    ? path.resolve(process.env.CODEX_HOME.trim())
    : undefined;
  if (mode === 'repo') {
    const targetIsHome = resolveComparablePath(resolvedTarget) === resolveComparablePath(os.homedir());
    return {
      mode,
      targetDir: resolvedTarget,
      agentsPluginsDir,
      marketplacePath: path.join(agentsPluginsDir, 'marketplace.json'),
      pluginDir: path.join(codexPluginsDir, PLUGIN_NAME),
      ...(targetIsHome ? {} : { legacyPluginDir: path.join(agentsPluginsDir, PLUGIN_NAME) }),
      codexAgentsDir: path.join(resolvedTarget, '.codex', 'agents'),
      codexAgentsStopDir: resolvedTarget,
      ...(envCodexHome ? { effectiveCodexHome: envCodexHome } : {}),
      marketplaceRelativePluginPath: `./.codex/plugins/${PLUGIN_NAME}`
    };
  }
  const useEnvCodexHome = !targetDir && envCodexHome !== undefined;
  const effectiveCodexHome = useEnvCodexHome ? envCodexHome : path.join(resolvedTarget, '.codex');
  return {
    mode,
    targetDir: resolvedTarget,
    agentsPluginsDir,
    marketplacePath: path.join(agentsPluginsDir, 'marketplace.json'),
    pluginDir: path.join(agentsPluginsDir, PLUGIN_NAME),
    codexAgentsDir: path.join(effectiveCodexHome, 'agents'),
    codexAgentsStopDir: useEnvCodexHome ? effectiveCodexHome : resolvedTarget,
    effectiveCodexHome,
    marketplaceRelativePluginPath: `./.agents/plugins/${PLUGIN_NAME}`
  };
}

export function pathEntryExistsNoFollow(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function resolveMarketplaceEntryTarget(
  targetDir: string,
  entry: MarketplacePluginEntry | undefined
): string | undefined {
  if (!entry || entry.source?.source !== 'local' || typeof entry.source?.path !== 'string') {
    return undefined;
  }
  const trimmed = entry.source.path.trim();
  if (!trimmed) {
    return undefined;
  }
  return resolveComparablePath(path.resolve(targetDir, trimmed));
}

export function isLegacyRepoCodexInspection(
  inspection: DirectoryInspection | undefined,
  targetDir: string,
  marketplaceCatalog?: MarketplaceCatalog
): boolean {
  if (!inspection || inspection.kind !== 'secondnature_codex') {
    return false;
  }
  if (inspection.record) {
    return inspection.record.mode === 'repo';
  }
  const isGitRepo = pathEntryExistsNoFollow(path.join(targetDir, '.git'));
  if (!isGitRepo || !marketplaceCatalog) {
    return false;
  }
  const legacyResolved = resolveComparablePath(inspection.path);
  return (marketplaceCatalog.plugins ?? []).some(
    (plugin) =>
      Boolean(plugin) &&
      plugin.name === PLUGIN_NAME &&
      resolveMarketplaceEntryTarget(targetDir, plugin) === legacyResolved
  );
}

export function formatOwnershipRejection(
  action: 'install' | 'upgrade' | 'uninstall',
  inspection: DirectoryInspection,
  mode: InstallMode
): string {
  const alternative =
    mode === 'repo'
      ? 'Use a separate --target-dir, install in personal scope (--mode personal), or inspect/move the existing path manually.'
      : 'Use a separate --target-dir, install in repo scope (--mode repo --target-dir <repo>), or inspect/move the existing path manually.';
  if (inspection.kind === 'secondnature_antigravity') {
    return `Refusing to ${action} Secondnature for Codex at ${inspection.path}: that directory is owned by Secondnature for Antigravity. ${alternative}`;
  }
  if (inspection.kind === 'foreign_plugin' || inspection.kind === 'foreign_record') {
    const label = inspection.owner ? `"${inspection.owner}"` : 'another plugin';
    return `Refusing to ${action} Secondnature for Codex at ${inspection.path}: directory is owned by ${label}. ${alternative}`;
  }
  if (inspection.kind === 'malformed_record') {
    return `Refusing to ${action} Secondnature for Codex at ${inspection.path}: ${inspection.detail}. Inspect the directory and repair or remove it manually before retrying.`;
  }
  if (inspection.kind === 'symlink') {
    return `Refusing to ${action} Secondnature for Codex at ${inspection.path}: ${inspection.detail}. Replace the symlink manually or choose a different --target-dir.`;
  }
  return `Refusing to ${action} Secondnature for Codex at ${inspection.path}: ${inspection.detail}. ${alternative}`;
}

export function readExistingMarketplace(marketplacePath: string): MarketplaceCatalog | undefined {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(marketplacePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new Error(
      `Refusing to read or modify marketplace file at ${marketplacePath}: path is a symbolic link or not a regular file`
    );
  }
  const parsed = readJsonFile<unknown>(marketplacePath);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Existing marketplace file at ${marketplacePath} must be a JSON object`);
  }
  const catalog = parsed as MarketplaceCatalog;
  if (catalog.plugins !== undefined && !Array.isArray(catalog.plugins)) {
    throw new Error(`Existing marketplace file at ${marketplacePath} has non-array "plugins" field`);
  }
  return catalog;
}

export function getMarketplaceCatalogName(catalog?: MarketplaceCatalog): string | undefined {
  if (!catalog || typeof catalog.name !== 'string') {
    return undefined;
  }
  const trimmed = catalog.name.trim();
  return trimmed || undefined;
}

export function findTrackedInstalledAgents(
  codexAgentsDir: string,
  previousRecords: InstalledAgentRecord[]
): string[] {
  if (!isRegularDirectoryNoFollow(codexAgentsDir)) {
    return [];
  }
  const names: string[] = [];
  for (const rec of previousRecords) {
    const fullPath = path.join(codexAgentsDir, rec.filename);
    if (isRegularFileNoFollow(fullPath)) {
      names.push(rec.filename);
    }
  }
  return names.sort();
}
