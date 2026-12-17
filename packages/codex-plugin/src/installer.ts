import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultBundlePluginDir } from './bundle.js';
import {
  AGENT_MANAGED_MARKER,
  DoctorCheck,
  DoctorOptions,
  DoctorReport,
  INSTALL_RECORD_FILENAME,
  InstallMode,
  InstallOptions,
  InstallRecord,
  InstallResult,
  InstalledAgentRecord,
  MARKETPLACE_DEFAULT_DISPLAY_NAME,
  MARKETPLACE_DEFAULT_NAME,
  MarketplaceCatalog,
  MarketplacePluginEntry,
  PLUGIN_CATEGORY,
  PLUGIN_NAME,
  UninstallOptions,
  UninstallResult,
  UpgradeOptions,
  UpgradeResult
} from './types.js';
import {
  atomicWriteFile,
  findHardcodedMachinePaths,
  isPathInside,
  normalizeMarketplaceName,
  readJsonFile,
  sha256Hex,
  validatePluginBundle
} from './validation.js';

const SECONDNATURE_AGENT_NAME_PATTERN = new RegExp(`^name\\s*=\\s*"${PLUGIN_NAME}-[^"]+"\\s*$`, 'm');
const PLUGIN_PREFIX_PATTERN = new RegExp(`^${PLUGIN_NAME}-`);
const ANTIGRAVITY_SCHEMA_URL = 'https://antigravity.google/schemas/v1/plugin.json';

interface InstallLayout {
  mode: InstallMode;
  targetDir: string;
  agentsPluginsDir: string;
  marketplacePath: string;
  pluginDir: string;
  legacyPluginDir?: string;
  codexAgentsDir: string;
  marketplaceRelativePluginPath: string;
}

type DirectoryOwnershipKind =
  | 'absent'
  | 'symlink'
  | 'non_directory'
  | 'secondnature_codex'
  | 'secondnature_antigravity'
  | 'foreign_plugin'
  | 'foreign_record'
  | 'malformed_record'
  | 'conflict'
  | 'unknown_directory';

interface DirectoryInspection {
  kind: DirectoryOwnershipKind;
  path: string;
  detail: string;
  owner?: string;
  record?: InstallRecord;
  version?: string;
}

function resolveInstallLayout(mode: InstallMode, targetDir?: string): InstallLayout {
  const resolvedTarget = path.resolve(targetDir ?? (mode === 'personal' ? os.homedir() : process.cwd()));
  const agentsPluginsDir = path.join(resolvedTarget, '.agents', 'plugins');
  const codexPluginsDir = path.join(resolvedTarget, '.codex', 'plugins');
  if (mode === 'repo') {
    return {
      mode,
      targetDir: resolvedTarget,
      agentsPluginsDir,
      marketplacePath: path.join(agentsPluginsDir, 'marketplace.json'),
      pluginDir: path.join(codexPluginsDir, PLUGIN_NAME),
      legacyPluginDir: path.join(agentsPluginsDir, PLUGIN_NAME),
      codexAgentsDir: path.join(resolvedTarget, '.codex', 'agents'),
      marketplaceRelativePluginPath: `./.codex/plugins/${PLUGIN_NAME}`
    };
  }
  return {
    mode,
    targetDir: resolvedTarget,
    agentsPluginsDir,
    marketplacePath: path.join(agentsPluginsDir, 'marketplace.json'),
    pluginDir: path.join(agentsPluginsDir, PLUGIN_NAME),
    codexAgentsDir: path.join(resolvedTarget, '.codex', 'agents'),
    marketplaceRelativePluginPath: `./.agents/plugins/${PLUGIN_NAME}`
  };
}

function isRegularFileNoFollow(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function isRegularDirectoryNoFollow(dirPath: string): boolean {
  try {
    const stat = fs.lstatSync(dirPath);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function tryReadJsonObject(filePath: string): { ok: true; value: Record<string, unknown> } | { ok: false; detail: string } {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, detail: `${path.basename(filePath)} must contain a JSON object` };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `Invalid JSON in ${filePath}: ${detail}` };
  }
}

function inspectExistingPluginDir(dirPath: string): DirectoryInspection {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(dirPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return { kind: 'absent', path: dirPath, detail: `Directory does not exist at ${dirPath}` };
    }
    throw error;
  }

  if (lstat.isSymbolicLink()) {
    return {
      kind: 'symlink',
      path: dirPath,
      detail: `${dirPath} is a symbolic link; refusing to follow, overwrite, or delete it`
    };
  }
  if (!lstat.isDirectory()) {
    return {
      kind: 'non_directory',
      path: dirPath,
      detail: `${dirPath} already exists and is not a directory`
    };
  }

  const recordPath = path.join(dirPath, INSTALL_RECORD_FILENAME);
  let parsedRecord: InstallRecord | undefined;
  let recordHost: 'codex' | 'antigravity' | undefined;
  let recordExists = false;

  try {
    const recStat = fs.lstatSync(recordPath);
    recordExists = true;
    if (recStat.isSymbolicLink() || !recStat.isFile()) {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} is not a regular file`
      };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  if (recordExists) {
    const recJson = tryReadJsonObject(recordPath);
    if (!recJson.ok) {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} is malformed (${recJson.detail})`
      };
    }
    const raw = recJson.value;
    if (typeof raw.pluginName !== 'string' || !raw.pluginName.trim()) {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} is missing a valid pluginName`
      };
    }
    if (raw.pluginName !== PLUGIN_NAME) {
      return {
        kind: 'foreign_record',
        path: dirPath,
        owner: raw.pluginName,
        detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} belongs to plugin "${raw.pluginName}"`
      };
    }
    if (typeof raw.version !== 'string' || !raw.version.trim()) {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} is missing a valid version`
      };
    }

    if (raw.host !== undefined) {
      if (raw.host === 'codex' && (raw.mode === 'personal' || raw.mode === 'repo')) {
        recordHost = 'codex';
      } else if (raw.host === 'antigravity' && (raw.mode === 'global' || raw.mode === 'workspace')) {
        recordHost = 'antigravity';
      } else {
        return {
          kind: 'malformed_record',
          path: dirPath,
          detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} has unrecognized host/mode combination`
        };
      }
    } else if (
      (raw.mode === 'personal' || raw.mode === 'repo') &&
      typeof raw.marketplaceName === 'string' &&
      raw.marketplaceName.trim()
    ) {
      recordHost = 'codex';
    } else if (
      (raw.mode === 'global' || raw.mode === 'workspace') &&
      typeof raw.pluginsDir === 'string' &&
      raw.pluginsDir.trim()
    ) {
      recordHost = 'antigravity';
    } else {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} is missing host/mode ownership metadata`
      };
    }

    if (recordHost === 'codex') {
      if (raw.installedAgents !== undefined && !Array.isArray(raw.installedAgents)) {
        return {
          kind: 'malformed_record',
          path: dirPath,
          detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} has invalid installedAgents field`
        };
      }
      parsedRecord = raw as unknown as InstallRecord;
    }
  }

  const rootManifestPath = path.join(dirPath, 'plugin.json');
  const compatManifestPath = path.join(dirPath, '.codex-plugin', 'plugin.json');

  let manifestName: string | undefined;
  let manifestVersion: string | undefined;
  let manifestSchema: string | undefined;
  let hasOpenAiExtension = false;
  let manifestMalformed = false;

  if (isRegularFileNoFollow(rootManifestPath)) {
    const res = tryReadJsonObject(rootManifestPath);
    if (res.ok) {
      manifestName = typeof res.value.name === 'string' ? res.value.name.trim() : undefined;
      manifestVersion = typeof res.value.version === 'string' ? res.value.version.trim() : undefined;
      manifestSchema = typeof res.value.$schema === 'string' ? res.value.$schema.trim() : undefined;
      const ext = res.value.extensions;
      hasOpenAiExtension =
        typeof ext === 'object' && ext !== null && !Array.isArray(ext) && 'com.openai' in ext;
    } else {
      manifestMalformed = true;
    }
  }

  let compatName: string | undefined;
  let compatVersion: string | undefined;
  if (isRegularFileNoFollow(compatManifestPath)) {
    const res = tryReadJsonObject(compatManifestPath);
    if (res.ok) {
      compatName = typeof res.value.name === 'string' ? res.value.name.trim() : undefined;
      compatVersion = typeof res.value.version === 'string' ? res.value.version.trim() : undefined;
    } else {
      manifestMalformed = true;
    }
  }

  if (manifestName && manifestName !== PLUGIN_NAME) {
    return {
      kind: 'foreign_plugin',
      path: dirPath,
      owner: manifestName,
      detail: `${dirPath} contains a third-party plugin ("${manifestName}")`
    };
  }
  if (compatName && compatName !== PLUGIN_NAME) {
    return {
      kind: 'foreign_plugin',
      path: dirPath,
      owner: compatName,
      detail: `${dirPath} contains a third-party plugin ("${compatName}")`
    };
  }

  const hasMcpJson = isRegularFileNoFollow(path.join(dirPath, 'mcp.json'));
  const hasMcpConfigJson = isRegularFileNoFollow(path.join(dirPath, 'mcp_config.json'));
  const hasCompatManifest = isRegularFileNoFollow(compatManifestPath);
  const hasAgentsDir = isRegularDirectoryNoFollow(path.join(dirPath, 'agents'));
  const hasRulesFile = isRegularFileNoFollow(path.join(dirPath, 'rules', 'AGENTS.md'));
  const hasCoreServer = isRegularFileNoFollow(path.join(dirPath, 'server', 'dist', 'cli.js'));
  const hasPrimarySkill = isRegularFileNoFollow(path.join(dirPath, 'skills', PLUGIN_NAME, 'SKILL.md'));

  const hasCodexMarkers =
    (manifestName === PLUGIN_NAME || compatName === PLUGIN_NAME) &&
    (hasMcpJson || hasCompatManifest || hasOpenAiExtension);
  const hasAntigravityMarkers =
    manifestName === PLUGIN_NAME &&
    (hasMcpConfigJson || (hasAgentsDir && hasRulesFile) || manifestSchema === ANTIGRAVITY_SCHEMA_URL);

  if (hasCodexMarkers && hasAntigravityMarkers) {
    return {
      kind: 'conflict',
      path: dirPath,
      detail: `${dirPath} mixes Codex and Antigravity Secondnature plugin files`
    };
  }

  if (hasAntigravityMarkers) {
    if (recordHost === 'codex') {
      return {
        kind: 'conflict',
        path: dirPath,
        owner: 'Secondnature for Antigravity',
        detail: `${dirPath} contains Secondnature for Antigravity files, but ${INSTALL_RECORD_FILENAME} claims Codex`
      };
    }
    return {
      kind: 'secondnature_antigravity',
      path: dirPath,
      owner: 'Secondnature for Antigravity',
      version: manifestVersion,
      detail: `${dirPath} belongs to Secondnature for Antigravity`
    };
  }

  if (hasCodexMarkers) {
    if (recordHost === 'antigravity') {
      return {
        kind: 'conflict',
        path: dirPath,
        owner: 'Secondnature for Codex',
        detail: `${dirPath} contains Secondnature for Codex files, but ${INSTALL_RECORD_FILENAME} claims Antigravity`
      };
    }
    const structurallyVerified =
      manifestName === PLUGIN_NAME &&
      hasMcpJson &&
      hasCompatManifest &&
      hasCoreServer &&
      hasPrimarySkill &&
      !hasMcpConfigJson;
    if (!parsedRecord && !structurallyVerified) {
      return {
        kind: 'conflict',
        path: dirPath,
        detail: `${dirPath} lacks a valid ${INSTALL_RECORD_FILENAME} and does not match a complete Secondnature for Codex bundle`
      };
    }
    return {
      kind: 'secondnature_codex',
      path: dirPath,
      owner: 'Secondnature for Codex',
      record: parsedRecord,
      version: parsedRecord?.version ?? manifestVersion ?? compatVersion,
      detail: `${dirPath} is owned by Secondnature for Codex`
    };
  }

  if (recordHost === 'antigravity') {
    return {
      kind: 'secondnature_antigravity',
      path: dirPath,
      owner: 'Secondnature for Antigravity',
      detail: `${dirPath} has an Antigravity install record`
    };
  }

  if (recordHost === 'codex') {
    return {
      kind: 'conflict',
      path: dirPath,
      detail: `${dirPath} has ${INSTALL_RECORD_FILENAME} for Codex, but expected Secondnature plugin files are missing`
    };
  }

  if (hasMcpJson || hasMcpConfigJson || manifestMalformed) {
    return {
      kind: 'foreign_plugin',
      path: dirPath,
      detail: `${dirPath} contains an unrecognized or non-Secondnature plugin directory`
    };
  }

  return {
    kind: 'unknown_directory',
    path: dirPath,
    detail: `${dirPath} already exists and is not a verified Secondnature for Codex installation`
  };
}

function formatOwnershipRejection(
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

function findLeftoverStagingArtifacts(parentDir: string): string[] {
  if (!isRegularDirectoryNoFollow(parentDir)) {
    return [];
  }
  return fs
    .readdirSync(parentDir)
    .filter(
      (name) =>
        name.startsWith(`.${PLUGIN_NAME}-staging-`) || name.startsWith(`.${PLUGIN_NAME}-backup-`)
    )
    .sort();
}

function copyDirectoryPreservingPermissions(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === INSTALL_RECORD_FILENAME) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to copy symbolic link inside plugin bundle: ${srcPath}`);
    }
    if (entry.isDirectory()) {
      copyDirectoryPreservingPermissions(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      const stat = fs.statSync(srcPath);
      fs.chmodSync(dstPath, stat.mode & 0o777);
    }
  }
}

function writeInstallRecord(pluginDir: string, record: InstallRecord): void {
  atomicWriteFile(
    path.join(pluginDir, INSTALL_RECORD_FILENAME),
    `${JSON.stringify(record, null, 2)}\n`
  );
}

function assertNonOverlappingSourceAndTarget(sourceBundleDir: string, targetPluginDir: string): void {
  const resolvedSource = path.resolve(sourceBundleDir);
  const resolvedTarget = path.resolve(targetPluginDir);
  if (resolvedSource === resolvedTarget) {
    throw new Error(
      `Source bundle directory and install target are identical: ${resolvedTarget}. Run from a separate extracted bundle or pass --bundle-dir <path>.`
    );
  }
  const realSource = fs.realpathSync(resolvedSource);
  if (fs.existsSync(resolvedTarget)) {
    const realTarget = fs.realpathSync(resolvedTarget);
    if (
      realSource === realTarget ||
      isPathInside(realSource, realTarget) ||
      isPathInside(realTarget, realSource)
    ) {
      throw new Error(
        `Source bundle directory (${resolvedSource}) overlaps install target (${resolvedTarget}). Pass a separate --bundle-dir.`
      );
    }
  } else {
    const parentDir = path.dirname(resolvedTarget);
    if (fs.existsSync(parentDir)) {
      const realParentTarget = path.join(fs.realpathSync(parentDir), path.basename(resolvedTarget));
      if (isPathInside(realSource, realParentTarget) || isPathInside(realParentTarget, realSource)) {
        throw new Error(
          `Source bundle directory (${resolvedSource}) overlaps install target (${resolvedTarget}). Pass a separate --bundle-dir.`
        );
      }
    }
  }
}

function replacePluginDirectoryAtomically(
  sourceBundleDir: string,
  targetPluginDir: string,
  initialRecord: InstallRecord,
  onAfterSwap?: () => void
): void {
  const resolvedSource = path.resolve(sourceBundleDir);
  const resolvedTarget = path.resolve(targetPluginDir);
  assertNonOverlappingSourceAndTarget(resolvedSource, resolvedTarget);

  const parentDir = path.dirname(resolvedTarget);
  fs.mkdirSync(parentDir, { recursive: true });

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const stagingDir = path.join(parentDir, `.${PLUGIN_NAME}-staging-${suffix}`);
  const backupDir = path.join(parentDir, `.${PLUGIN_NAME}-backup-${suffix}`);
  let movedExistingToBackup = false;
  let swappedStagingIntoTarget = false;

  try {
    copyDirectoryPreservingPermissions(resolvedSource, stagingDir);
    writeInstallRecord(stagingDir, initialRecord);
    if (fs.existsSync(resolvedTarget)) {
      fs.renameSync(resolvedTarget, backupDir);
      movedExistingToBackup = true;
    }
    fs.renameSync(stagingDir, resolvedTarget);
    swappedStagingIntoTarget = true;
    if (onAfterSwap) {
      onAfterSwap();
    }
    if (movedExistingToBackup) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (error) {
    if (swappedStagingIntoTarget) {
      try {
        fs.rmSync(resolvedTarget, { recursive: true, force: true });
      } catch {}
    }
    if (movedExistingToBackup && !fs.existsSync(resolvedTarget) && fs.existsSync(backupDir)) {
      try {
        fs.renameSync(backupDir, resolvedTarget);
      } catch {}
    }
    throw error;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function readExistingMarketplace(marketplacePath: string): MarketplaceCatalog | undefined {
  if (!fs.existsSync(marketplacePath)) {
    return undefined;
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

function getMarketplaceCatalogName(catalog?: MarketplaceCatalog): string | undefined {
  if (!catalog || typeof catalog.name !== 'string') {
    return undefined;
  }
  const trimmed = catalog.name.trim();
  return trimmed || undefined;
}

function assertMarketplaceNameCompatible(
  marketplacePath: string,
  catalog: MarketplaceCatalog | undefined,
  requestedMarketplaceName: string | undefined
): void {
  if (!catalog || !requestedMarketplaceName) {
    return;
  }
  const existingName = getMarketplaceCatalogName(catalog);
  const unrelatedNames = (catalog.plugins ?? [])
    .filter((plugin) => plugin && plugin.name !== PLUGIN_NAME)
    .map((plugin) => String(plugin.name));
  if (unrelatedNames.length > 0 && existingName && existingName !== requestedMarketplaceName) {
    throw new Error(
      `Existing marketplace.json at ${marketplacePath} uses marketplace name "${existingName}" with unrelated plugins (${unrelatedNames.join(', ')}); omit --marketplace-name to register inside it or choose a separate target directory.`
    );
  }
}

function createMarketplaceEntry(relativePluginPath: string): MarketplacePluginEntry {
  return {
    name: PLUGIN_NAME,
    source: {
      source: 'local',
      path: relativePluginPath
    },
    policy: {
      installation: 'AVAILABLE',
      authentication: 'ON_INSTALL'
    },
    category: PLUGIN_CATEGORY
  };
}

function previewMarketplacePlan(
  catalog: MarketplaceCatalog | undefined,
  requestedMarketplaceName?: string,
  fallbackMarketplaceName?: string
): { marketplaceName: string; createdMarketplace: boolean } {
  if (!catalog) {
    return {
      marketplaceName: requestedMarketplaceName ?? fallbackMarketplaceName ?? MARKETPLACE_DEFAULT_NAME,
      createdMarketplace: true
    };
  }
  const existingName = getMarketplaceCatalogName(catalog);
  return {
    marketplaceName: requestedMarketplaceName ?? existingName ?? fallbackMarketplaceName ?? MARKETPLACE_DEFAULT_NAME,
    createdMarketplace: false
  };
}

function upsertMarketplaceEntry(
  layout: InstallLayout,
  existing?: MarketplaceCatalog,
  requestedMarketplaceName?: string,
  fallbackMarketplaceName?: string
): {
  marketplaceName: string;
  preservedPlugins: string[];
  createdMarketplace: boolean;
} {
  const catalog = existing ?? readExistingMarketplace(layout.marketplacePath);
  const entry = createMarketplaceEntry(layout.marketplaceRelativePluginPath);

  if (!catalog) {
    const resolvedName = requestedMarketplaceName ?? fallbackMarketplaceName ?? MARKETPLACE_DEFAULT_NAME;
    const freshCatalog: MarketplaceCatalog = {
      name: resolvedName,
      interface: {
        displayName:
          resolvedName === MARKETPLACE_DEFAULT_NAME
            ? MARKETPLACE_DEFAULT_DISPLAY_NAME
            : `${MARKETPLACE_DEFAULT_DISPLAY_NAME} (${resolvedName})`
      },
      plugins: [entry]
    };
    atomicWriteFile(layout.marketplacePath, `${JSON.stringify(freshCatalog, null, 2)}\n`);
    return {
      marketplaceName: resolvedName,
      preservedPlugins: [],
      createdMarketplace: true
    };
  }

  assertMarketplaceNameCompatible(layout.marketplacePath, catalog, requestedMarketplaceName);

  const currentPlugins = catalog.plugins ?? [];
  const preservedNames = currentPlugins
    .filter((plugin) => plugin && plugin.name !== PLUGIN_NAME)
    .map((plugin) => String(plugin.name));

  const nextPlugins: MarketplacePluginEntry[] = [];
  let replaced = false;
  for (const plugin of currentPlugins) {
    if (plugin && plugin.name === PLUGIN_NAME) {
      if (!replaced) {
        nextPlugins.push(entry);
        replaced = true;
      }
    } else {
      nextPlugins.push(plugin);
    }
  }
  if (!replaced) {
    nextPlugins.push(entry);
  }

  const existingName = getMarketplaceCatalogName(catalog);
  const resolvedName = requestedMarketplaceName ?? existingName ?? fallbackMarketplaceName ?? MARKETPLACE_DEFAULT_NAME;
  const updatedCatalog: MarketplaceCatalog = {
    ...catalog,
    name: resolvedName,
    plugins: nextPlugins
  };
  atomicWriteFile(layout.marketplacePath, `${JSON.stringify(updatedCatalog, null, 2)}\n`);
  return {
    marketplaceName: resolvedName,
    preservedPlugins: preservedNames,
    createdMarketplace: false
  };
}

function removeEmptyDirectoryIfUnused(dirPath: string): void {
  if (!isRegularDirectoryNoFollow(dirPath)) {
    return;
  }
  try {
    const entries = fs.readdirSync(dirPath);
    if (entries.length === 0) {
      fs.rmdirSync(dirPath);
    }
  } catch {}
}

function removeMarketplaceEntry(
  layout: InstallLayout,
  existing: MarketplaceCatalog | undefined,
  ownedMarketplaceName: string,
  createdMarketplace?: boolean
): {
  updated: boolean;
  removedFile: boolean;
  preservedPlugins: string[];
} {
  const catalog = existing ?? readExistingMarketplace(layout.marketplacePath);
  if (!catalog) {
    return { updated: false, removedFile: false, preservedPlugins: [] };
  }

  const currentPlugins = catalog.plugins ?? [];
  const remaining = currentPlugins.filter((plugin) => !plugin || plugin.name !== PLUGIN_NAME);
  const preservedPlugins = remaining.map((plugin) => String(plugin.name));

  if (remaining.length === currentPlugins.length) {
    return { updated: false, removedFile: false, preservedPlugins };
  }

  const standardKeys = new Set(['name', 'interface', 'plugins']);
  const extraKeys = Object.keys(catalog).filter((key) => !standardKeys.has(key));
  const catalogName = getMarketplaceCatalogName(catalog);
  const isSecondnatureCatalog =
    catalogName === ownedMarketplaceName && extraKeys.length === 0 && createdMarketplace !== false;

  if (remaining.length === 0 && isSecondnatureCatalog) {
    fs.unlinkSync(layout.marketplacePath);
    return { updated: true, removedFile: true, preservedPlugins: [] };
  }

  const updatedCatalog: MarketplaceCatalog = {
    ...catalog,
    plugins: remaining
  };
  atomicWriteFile(layout.marketplacePath, `${JSON.stringify(updatedCatalog, null, 2)}\n`);
  return { updated: true, removedFile: false, preservedPlugins };
}

function isSecondnatureOwnedAgentFile(
  filePath: string,
  previousRecords: InstalledAgentRecord[]
): boolean {
  if (!isRegularFileNoFollow(filePath)) {
    return false;
  }
  const content = fs.readFileSync(filePath, 'utf8');
  const filename = path.basename(filePath);
  const currentHash = sha256Hex(content);
  const matchedRecord = previousRecords.find((rec) => rec.filename === filename);
  if (matchedRecord && matchedRecord.sha256 === currentHash) {
    return true;
  }
  const hasMarker = content.includes(AGENT_MANAGED_MARKER);
  const hasSecondnatureName = SECONDNATURE_AGENT_NAME_PATTERN.test(content);
  return hasMarker && hasSecondnatureName;
}

function syncOptionalAgents(
  bundleDir: string,
  codexAgentsDir: string,
  previousRecords: InstalledAgentRecord[],
  force: boolean
): {
  writtenRecords: InstalledAgentRecord[];
  writtenFiles: string[];
  skippedFiles: string[];
} {
  const templatesDir = path.join(bundleDir, 'agent-templates');
  if (!fs.existsSync(templatesDir)) {
    return { writtenRecords: [], writtenFiles: [], skippedFiles: [] };
  }

  fs.mkdirSync(codexAgentsDir, { recursive: true });
  const templateFiles = fs
    .readdirSync(templatesDir)
    .filter((name) => name.endsWith('.toml'))
    .sort();

  const writtenRecords: InstalledAgentRecord[] = [];
  const writtenFiles: string[] = [];
  const skippedFiles: string[] = [];
  const activeTemplateNames = new Set(templateFiles);

  for (const filename of templateFiles) {
    const srcPath = path.join(templatesDir, filename);
    const dstPath = path.join(codexAgentsDir, filename);
    const content = fs.readFileSync(srcPath, 'utf8');

    if (fs.existsSync(dstPath) && !isSecondnatureOwnedAgentFile(dstPath, previousRecords) && !force) {
      skippedFiles.push(filename);
      continue;
    }

    atomicWriteFile(dstPath, content);
    const roleId = filename.replace(PLUGIN_PREFIX_PATTERN, '').replace(/\.toml$/, '');
    writtenRecords.push({
      filename,
      roleId,
      sha256: sha256Hex(content)
    });
    writtenFiles.push(filename);
  }

  for (const prev of previousRecords) {
    if (activeTemplateNames.has(prev.filename)) {
      continue;
    }
    const stalePath = path.join(codexAgentsDir, prev.filename);
    if (fs.existsSync(stalePath) && isSecondnatureOwnedAgentFile(stalePath, previousRecords)) {
      fs.unlinkSync(stalePath);
    }
  }

  return { writtenRecords, writtenFiles, skippedFiles };
}

function findInstalledSecondnatureAgents(
  codexAgentsDir: string,
  previousRecords: InstalledAgentRecord[]
): string[] {
  if (!isRegularDirectoryNoFollow(codexAgentsDir)) {
    return [];
  }
  const names = new Set<string>();
  for (const entry of fs.readdirSync(codexAgentsDir)) {
    if (!entry.endsWith('.toml')) {
      continue;
    }
    const fullPath = path.join(codexAgentsDir, entry);
    if (isSecondnatureOwnedAgentFile(fullPath, previousRecords)) {
      names.add(entry);
    }
  }
  return [...names].sort();
}

export function installCodexPlugin(options: InstallOptions): InstallResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir);
  const bundleDir = path.resolve(options.bundleDir ?? getDefaultBundlePluginDir());
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);

  if (!fs.existsSync(bundleDir)) {
    throw new Error(
      `Plugin bundle directory not found at ${bundleDir}. Build from source or extract a Secondnature release archive first.`
    );
  }

  const validation = validatePluginBundle(bundleDir);
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to install invalid plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  if (primaryInspection.kind !== 'absent' && primaryInspection.kind !== 'secondnature_codex') {
    throw new Error(formatOwnershipRejection('install', primaryInspection, layout.mode));
  }

  const legacyInspection =
    layout.legacyPluginDir && primaryInspection.kind === 'absent'
      ? inspectExistingPluginDir(layout.legacyPluginDir)
      : undefined;
  const migratingLegacyCodex = legacyInspection?.kind === 'secondnature_codex';

  const existingMarketplace = readExistingMarketplace(layout.marketplacePath);
  const existingRecord =
    primaryInspection.kind === 'secondnature_codex'
      ? primaryInspection.record
      : migratingLegacyCodex
        ? legacyInspection?.record
        : undefined;
  assertMarketplaceNameCompatible(layout.marketplacePath, existingMarketplace, requestedMarketplaceName);
  const previousAgentRecords = existingRecord?.installedAgents ?? [];

  const marketplacePlan = previewMarketplacePlan(
    existingMarketplace,
    requestedMarketplaceName,
    existingRecord?.marketplaceName
  );
  const now = new Date().toISOString();
  const preservedAgentRecords = previousAgentRecords.filter((rec) =>
    fs.existsSync(path.join(layout.codexAgentsDir, rec.filename))
  );
  const initialRecord: InstallRecord = {
    pluginName: PLUGIN_NAME,
    host: 'codex',
    version: validation.version,
    mode: layout.mode,
    marketplaceName: marketplacePlan.marketplaceName,
    createdMarketplace: existingRecord?.createdMarketplace ?? marketplacePlan.createdMarketplace,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now,
    installedAgents: preservedAgentRecords
  };

  let marketplaceUpdate: {
    marketplaceName: string;
    preservedPlugins: string[];
    createdMarketplace: boolean;
  } = {
    marketplaceName: marketplacePlan.marketplaceName,
    preservedPlugins: [],
    createdMarketplace: marketplacePlan.createdMarketplace
  };
  let installedAgents: string[] = [];
  let skippedAgents: string[] = [];

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir, initialRecord, () => {
    marketplaceUpdate = upsertMarketplaceEntry(
      layout,
      existingMarketplace,
      requestedMarketplaceName,
      existingRecord?.marketplaceName
    );
    if (options.withAgents) {
      const syncResult = syncOptionalAgents(
        bundleDir,
        layout.codexAgentsDir,
        previousAgentRecords,
        options.force === true
      );
      installedAgents = syncResult.writtenFiles;
      skippedAgents = syncResult.skippedFiles;
      writeInstallRecord(layout.pluginDir, {
        ...initialRecord,
        marketplaceName: marketplaceUpdate.marketplaceName,
        createdMarketplace: existingRecord?.createdMarketplace ?? marketplaceUpdate.createdMarketplace,
        installedAgents: syncResult.writtenRecords
      });
    }
  });

  if (migratingLegacyCodex && layout.legacyPluginDir) {
    fs.rmSync(layout.legacyPluginDir, { recursive: true, force: true });
  }

  return {
    action: 'install',
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginDir: layout.pluginDir,
    marketplacePath: layout.marketplacePath,
    marketplaceName: marketplaceUpdate.marketplaceName,
    version: validation.version,
    installedAgents,
    skippedAgents,
    preservedMarketplacePlugins: marketplaceUpdate.preservedPlugins
  };
}

export function upgradeCodexPlugin(options: UpgradeOptions): UpgradeResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir);
  const bundleDir = path.resolve(options.bundleDir ?? getDefaultBundlePluginDir());
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);

  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  let migratingLegacyCodex = false;
  let activeInspection = primaryInspection;

  if (primaryInspection.kind === 'absent') {
    if (layout.legacyPluginDir) {
      const legacyInspection = inspectExistingPluginDir(layout.legacyPluginDir);
      if (legacyInspection.kind === 'secondnature_codex') {
        migratingLegacyCodex = true;
        activeInspection = legacyInspection;
      } else if (legacyInspection.kind !== 'absent') {
        throw new Error(
          `Secondnature for Codex is not installed at ${layout.pluginDir}. Found ${legacyInspection.detail} at legacy path ${layout.legacyPluginDir}; left untouched. Run "install" to install Codex into ${layout.pluginDir}.`
        );
      } else {
        throw new Error(
          `Secondnature plugin is not installed at ${layout.pluginDir}. Run "install" instead of "upgrade".`
        );
      }
    } else {
      throw new Error(
        `Secondnature plugin is not installed at ${layout.pluginDir}. Run "install" instead of "upgrade".`
      );
    }
  } else if (primaryInspection.kind !== 'secondnature_codex') {
    throw new Error(formatOwnershipRejection('upgrade', primaryInspection, layout.mode));
  }

  if (!fs.existsSync(bundleDir)) {
    throw new Error(
      `Plugin bundle directory not found at ${bundleDir}. Build from source or extract a Secondnature release archive first.`
    );
  }

  const validation = validatePluginBundle(bundleDir);
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to upgrade with invalid plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  const existingMarketplace = readExistingMarketplace(layout.marketplacePath);
  const existingRecord = activeInspection.record;
  assertMarketplaceNameCompatible(layout.marketplacePath, existingMarketplace, requestedMarketplaceName);
  const previousVersion = activeInspection.version;

  const previousAgentRecords = existingRecord?.installedAgents ?? [];
  const existingOwnedAgents = findInstalledSecondnatureAgents(layout.codexAgentsDir, previousAgentRecords);
  const shouldSyncAgents =
    options.withAgents === true ||
    (options.withAgents === undefined && (previousAgentRecords.length > 0 || existingOwnedAgents.length > 0));

  const marketplacePlan = previewMarketplacePlan(
    existingMarketplace,
    requestedMarketplaceName,
    existingRecord?.marketplaceName
  );
  const now = new Date().toISOString();
  const initialRecord: InstallRecord = {
    pluginName: PLUGIN_NAME,
    host: 'codex',
    version: validation.version,
    mode: layout.mode,
    marketplaceName: marketplacePlan.marketplaceName,
    createdMarketplace: existingRecord?.createdMarketplace ?? marketplacePlan.createdMarketplace,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now,
    installedAgents: previousAgentRecords
  };

  let marketplaceUpdate: {
    marketplaceName: string;
    preservedPlugins: string[];
    createdMarketplace: boolean;
  } = {
    marketplaceName: marketplacePlan.marketplaceName,
    preservedPlugins: [],
    createdMarketplace: marketplacePlan.createdMarketplace
  };
  let upgradedAgents: string[] = [];
  let skippedAgents: string[] = [];

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir, initialRecord, () => {
    marketplaceUpdate = upsertMarketplaceEntry(
      layout,
      existingMarketplace,
      requestedMarketplaceName,
      existingRecord?.marketplaceName
    );
    if (shouldSyncAgents) {
      const syncResult = syncOptionalAgents(
        bundleDir,
        layout.codexAgentsDir,
        previousAgentRecords,
        options.force === true
      );
      upgradedAgents = syncResult.writtenFiles;
      skippedAgents = syncResult.skippedFiles;
      writeInstallRecord(layout.pluginDir, {
        ...initialRecord,
        marketplaceName: marketplaceUpdate.marketplaceName,
        createdMarketplace: existingRecord?.createdMarketplace ?? marketplaceUpdate.createdMarketplace,
        installedAgents: syncResult.writtenRecords
      });
    }
  });

  if (migratingLegacyCodex && layout.legacyPluginDir) {
    fs.rmSync(layout.legacyPluginDir, { recursive: true, force: true });
  }

  return {
    action: 'upgrade',
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginDir: layout.pluginDir,
    marketplacePath: layout.marketplacePath,
    marketplaceName: marketplaceUpdate.marketplaceName,
    previousVersion,
    version: validation.version,
    upgradedAgents,
    skippedAgents,
    preservedMarketplacePlugins: marketplaceUpdate.preservedPlugins
  };
}

export function uninstallCodexPlugin(options: UninstallOptions): UninstallResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir);
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);
  const existingMarketplace = readExistingMarketplace(layout.marketplacePath);

  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  if (primaryInspection.kind !== 'absent' && primaryInspection.kind !== 'secondnature_codex') {
    throw new Error(formatOwnershipRejection('uninstall', primaryInspection, layout.mode));
  }

  const legacyInspection = layout.legacyPluginDir
    ? inspectExistingPluginDir(layout.legacyPluginDir)
    : undefined;
  const legacyEntry = (existingMarketplace?.plugins ?? []).find(
    (plugin) => plugin && plugin.name === PLUGIN_NAME
  );
  const marketplacePointsToLegacy =
    Boolean(layout.legacyPluginDir) &&
    typeof legacyEntry?.source?.path === 'string' &&
    path.resolve(layout.targetDir, legacyEntry.source.path) === path.resolve(layout.legacyPluginDir!);

  if (
    primaryInspection.kind === 'absent' &&
    legacyInspection &&
    legacyInspection.kind !== 'absent' &&
    legacyInspection.kind !== 'secondnature_codex' &&
    legacyInspection.kind !== 'secondnature_antigravity' &&
    marketplacePointsToLegacy
  ) {
    throw new Error(formatOwnershipRejection('uninstall', legacyInspection, layout.mode));
  }

  const existingRecord =
    primaryInspection.kind === 'secondnature_codex'
      ? primaryInspection.record
      : legacyInspection?.kind === 'secondnature_codex'
        ? legacyInspection.record
        : undefined;
  const previousAgentRecords = existingRecord?.installedAgents ?? [];

  const recordedMarketplaceName = existingRecord?.marketplaceName;
  const catalogMarketplaceName = getMarketplaceCatalogName(existingMarketplace);
  if (requestedMarketplaceName) {
    if (recordedMarketplaceName && recordedMarketplaceName !== requestedMarketplaceName) {
      throw new Error(
        `Installed Secondnature at ${layout.pluginDir} belongs to marketplace "${recordedMarketplaceName}", not "${requestedMarketplaceName}".`
      );
    }
    if (!recordedMarketplaceName && catalogMarketplaceName && catalogMarketplaceName !== requestedMarketplaceName) {
      throw new Error(
        `Marketplace at ${layout.marketplacePath} is named "${catalogMarketplaceName}", not "${requestedMarketplaceName}".`
      );
    }
  }
  const ownedMarketplaceName = requestedMarketplaceName ?? recordedMarketplaceName ?? MARKETPLACE_DEFAULT_NAME;

  let removedPlugin = false;
  let effectivePluginDir = layout.pluginDir;
  if (primaryInspection.kind === 'secondnature_codex') {
    fs.rmSync(layout.pluginDir, { recursive: true, force: true });
    removedPlugin = true;
  }
  if (legacyInspection?.kind === 'secondnature_codex' && layout.legacyPluginDir) {
    fs.rmSync(layout.legacyPluginDir, { recursive: true, force: true });
    if (!removedPlugin) {
      effectivePluginDir = layout.legacyPluginDir;
    }
    removedPlugin = true;
  }

  const marketplaceResult = removeMarketplaceEntry(
    layout,
    existingMarketplace,
    ownedMarketplaceName,
    existingRecord?.createdMarketplace
  );
  removeEmptyDirectoryIfUnused(path.dirname(layout.pluginDir));
  removeEmptyDirectoryIfUnused(path.dirname(path.dirname(layout.pluginDir)));
  removeEmptyDirectoryIfUnused(layout.agentsPluginsDir);
  removeEmptyDirectoryIfUnused(path.dirname(layout.agentsPluginsDir));

  const removedAgents: string[] = [];
  const preservedAgents: string[] = [];

  if (isRegularDirectoryNoFollow(layout.codexAgentsDir)) {
    const candidateNames = new Set<string>(previousAgentRecords.map((rec) => rec.filename));
    for (const entry of fs.readdirSync(layout.codexAgentsDir)) {
      if (entry.endsWith('.toml')) {
        candidateNames.add(entry);
      }
    }

    for (const filename of [...candidateNames].sort()) {
      const fullPath = path.join(layout.codexAgentsDir, filename);
      if (!fs.existsSync(fullPath)) {
        continue;
      }
      const owned = isSecondnatureOwnedAgentFile(fullPath, previousAgentRecords);
      if (options.withAgents && owned) {
        fs.unlinkSync(fullPath);
        removedAgents.push(filename);
      } else {
        preservedAgents.push(filename);
      }
    }

    if (options.withAgents) {
      removeEmptyDirectoryIfUnused(layout.codexAgentsDir);
      removeEmptyDirectoryIfUnused(path.dirname(layout.codexAgentsDir));
    }
  }

  return {
    action: 'uninstall',
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginDir: effectivePluginDir,
    marketplacePath: layout.marketplacePath,
    marketplaceName: catalogMarketplaceName ?? recordedMarketplaceName ?? requestedMarketplaceName,
    removedPlugin,
    updatedMarketplace: marketplaceResult.updated,
    removedMarketplaceFile: marketplaceResult.removedFile,
    removedAgents,
    preservedAgents,
    preservedMarketplacePlugins: marketplaceResult.preservedPlugins
  };
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);

  if (options.pluginDir) {
    const resolvedPluginDir = path.resolve(options.pluginDir);
    let lstat: fs.Stats | undefined;
    try {
      lstat = fs.lstatSync(resolvedPluginDir);
    } catch {}
    if (!lstat) {
      return {
        status: 'unavailable',
        pluginDir: resolvedPluginDir,
        marketplaceName: requestedMarketplaceName,
        skills: [],
        agentTemplates: [],
        installedAgents: [],
        checks: [
          {
            name: 'plugin-directory',
            passed: false,
            detail: `Plugin directory not found at ${resolvedPluginDir}`
          }
        ],
        issues: [`Plugin directory not found at ${resolvedPluginDir}`]
      };
    }
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      const detail = `${resolvedPluginDir} is not a regular directory`;
      return {
        status: 'issues',
        pluginDir: resolvedPluginDir,
        marketplaceName: requestedMarketplaceName,
        skills: [],
        agentTemplates: [],
        installedAgents: [],
        checks: [{ name: 'plugin-directory', passed: false, detail }],
        issues: [detail]
      };
    }

    const validation = validatePluginBundle(resolvedPluginDir);
    const checks = [...validation.checks];
    const issues = [...validation.issues];
    const adjacentMarketplacePath = path.join(
      path.dirname(resolvedPluginDir),
      '.agents',
      'plugins',
      'marketplace.json'
    );
    const hasAdjacentMarketplace = fs.existsSync(adjacentMarketplacePath);
    let detectedMarketplaceName: string | undefined;

    if (hasAdjacentMarketplace) {
      try {
        const adjacentCatalog = readExistingMarketplace(adjacentMarketplacePath);
        detectedMarketplaceName = getMarketplaceCatalogName(adjacentCatalog);
        if (requestedMarketplaceName) {
          if (detectedMarketplaceName !== requestedMarketplaceName) {
            const detail = `marketplace.json name "${detectedMarketplaceName ?? '(missing)'}" does not match expected --marketplace-name "${requestedMarketplaceName}"`;
            checks.push({ name: 'marketplace-catalog', passed: false, detail });
            issues.push(detail);
          } else {
            checks.push({
              name: 'marketplace-catalog',
              passed: true,
              detail: `marketplace.json (${detectedMarketplaceName}) matches --marketplace-name`
            });
          }
        }
      } catch (error) {
        if (requestedMarketplaceName) {
          const detail = error instanceof Error ? error.message : String(error);
          checks.push({ name: 'marketplace-catalog', passed: false, detail });
          issues.push(detail);
        }
      }
    } else if (requestedMarketplaceName) {
      const detail = `Missing marketplace.json at ${adjacentMarketplacePath} for expected --marketplace-name "${requestedMarketplaceName}"`;
      checks.push({ name: 'marketplace-catalog', passed: false, detail });
      issues.push(detail);
    }

    return {
      status: issues.length === 0 ? 'available' : 'issues',
      pluginDir: resolvedPluginDir,
      marketplacePath: hasAdjacentMarketplace ? adjacentMarketplacePath : undefined,
      marketplaceName: detectedMarketplaceName ?? requestedMarketplaceName,
      version: validation.version,
      skills: validation.skills,
      agentTemplates: validation.agentTemplates,
      installedAgents: [],
      mcpServerCommand: validation.mcpServerCommand,
      checks,
      issues
    };
  }

  const mode: InstallMode = options.mode ?? 'personal';
  const layout = resolveInstallLayout(mode, options.targetDir);
  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  const legacyInspection =
    layout.legacyPluginDir && primaryInspection.kind === 'absent'
      ? inspectExistingPluginDir(layout.legacyPluginDir)
      : undefined;

  let marketplaceHasSecondnature = false;
  let marketplaceError: string | undefined;
  let marketplaceCatalog: MarketplaceCatalog | undefined;

  if (fs.existsSync(layout.marketplacePath)) {
    try {
      marketplaceCatalog = readExistingMarketplace(layout.marketplacePath);
      marketplaceHasSecondnature = (marketplaceCatalog?.plugins ?? []).some(
        (plugin) => plugin && plugin.name === PLUGIN_NAME
      );
    } catch (error) {
      marketplaceError = error instanceof Error ? error.message : String(error);
    }
  }

  const actualMarketplaceName = getMarketplaceCatalogName(marketplaceCatalog);
  const usingLegacyCodex =
    primaryInspection.kind === 'absent' && legacyInspection?.kind === 'secondnature_codex';
  const activeInspection = usingLegacyCodex ? legacyInspection! : primaryInspection;
  const activePluginDir = activeInspection.path;

  if (
    activeInspection.kind === 'absent' &&
    !marketplaceHasSecondnature &&
    !marketplaceError
  ) {
    const legacyAntigravityNote =
      legacyInspection?.kind === 'secondnature_antigravity'
        ? ` (Secondnature for Antigravity is present at ${legacyInspection.path} and does not conflict with Codex v0.1.2 repo installs)`
        : '';
    return {
      status: 'unavailable',
      mode,
      targetDir: layout.targetDir,
      pluginDir: layout.pluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: requestedMarketplaceName ?? actualMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      checks: [
        {
          name: 'installation-presence',
          passed: false,
          detail: `Secondnature is not installed for ${mode} marketplace at ${layout.targetDir}${legacyAntigravityNote}`
        }
      ],
      issues: []
    };
  }

  const checks: DoctorCheck[] = [];
  const issues: string[] = [];

  if (activeInspection.kind === 'absent') {
    const detail = `Marketplace references "${PLUGIN_NAME}" (or marketplace.json is corrupt), but plugin directory is missing at ${layout.pluginDir}`;
    checks.push({ name: 'installation-presence', passed: false, detail });
    issues.push(detail);
    if (marketplaceError) {
      checks.push({ name: 'marketplace-catalog', passed: false, detail: marketplaceError });
      issues.push(marketplaceError);
    }
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginDir: layout.pluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: actualMarketplaceName ?? requestedMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      checks,
      issues
    };
  }

  if (activeInspection.kind !== 'secondnature_codex') {
    const detail = formatOwnershipRejection('install', activeInspection, mode);
    checks.push({ name: 'installation-ownership', passed: false, detail });
    issues.push(detail);
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginDir: activePluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: actualMarketplaceName ?? requestedMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      checks,
      issues
    };
  }

  checks.push({
    name: 'installation-ownership',
    passed: true,
    detail: usingLegacyCodex
      ? `Verified legacy v0.1.1 Secondnature for Codex repo install at ${activePluginDir}; run "upgrade --mode repo" to migrate to ${layout.pluginDir}`
      : `Verified Secondnature for Codex ownership at ${activePluginDir}`
  });

  const leftoverArtifacts = findLeftoverStagingArtifacts(path.dirname(activePluginDir));
  if (leftoverArtifacts.length > 0) {
    const detail = `Found leftover interrupted-install directories in ${path.dirname(activePluginDir)}: ${leftoverArtifacts.join(', ')}`;
    checks.push({ name: 'staging-hygiene', passed: false, detail });
    issues.push(detail);
  }

  const validation = validatePluginBundle(activePluginDir);
  checks.push(...validation.checks);
  issues.push(...validation.issues);

  const existingRecord = activeInspection.record;
  if (existingRecord) {
    if (validation.version && existingRecord.version !== validation.version) {
      const detail = `${INSTALL_RECORD_FILENAME} version "${existingRecord.version}" does not match plugin.json "${validation.version}"`;
      checks.push({ name: 'install-record', passed: false, detail });
      issues.push(detail);
    } else {
      checks.push({
        name: 'install-record',
        passed: true,
        detail: `${INSTALL_RECORD_FILENAME} verified (host=${existingRecord.host ?? 'codex'}, mode=${existingRecord.mode}, version=${existingRecord.version})`
      });
    }
  }

  if (marketplaceError) {
    checks.push({ name: 'marketplace-catalog', passed: false, detail: marketplaceError });
    issues.push(marketplaceError);
  } else if (!marketplaceCatalog) {
    const detail = `Missing marketplace.json at ${layout.marketplacePath}`;
    checks.push({ name: 'marketplace-catalog', passed: false, detail });
    issues.push(detail);
  } else {
    const entry = (marketplaceCatalog.plugins ?? []).find((plugin) => plugin && plugin.name === PLUGIN_NAME);
    const catalogErrors: string[] = [];
    if (!actualMarketplaceName) {
      catalogErrors.push('marketplace.json is missing a non-empty "name" field');
    } else if (requestedMarketplaceName && actualMarketplaceName !== requestedMarketplaceName) {
      catalogErrors.push(
        `marketplace.json name "${actualMarketplaceName}" does not match expected --marketplace-name "${requestedMarketplaceName}"`
      );
    } else if (
      !requestedMarketplaceName &&
      existingRecord?.marketplaceName &&
      actualMarketplaceName !== existingRecord.marketplaceName
    ) {
      catalogErrors.push(
        `marketplace.json name "${actualMarketplaceName}" does not match install record marketplaceName "${existingRecord.marketplaceName}"`
      );
    }
    if (!entry) {
      catalogErrors.push(`marketplace.json does not register "${PLUGIN_NAME}"`);
    } else {
      if (entry.source?.source !== 'local') {
        catalogErrors.push(`marketplace entry source.source must be "local"`);
      }
      if (typeof entry.source?.path !== 'string' || !entry.source.path.startsWith('./')) {
        catalogErrors.push(`marketplace entry source.path must be a relative path starting with "./"`);
      } else {
        const resolvedSource = path.resolve(layout.targetDir, entry.source.path);
        if (resolvedSource !== path.resolve(activePluginDir)) {
          catalogErrors.push(
            `marketplace entry source.path "${entry.source.path}" resolves to ${resolvedSource}, expected ${activePluginDir}`
          );
        }
      }
    }
    const rawMarketplace = fs.readFileSync(layout.marketplacePath, 'utf8');
    const hardcoded = findHardcodedMachinePaths(rawMarketplace);
    if (hardcoded.length > 0) {
      catalogErrors.push(`marketplace.json contains hardcoded machine paths: ${hardcoded.join(', ')}`);
    }
    if (catalogErrors.length === 0) {
      checks.push({
        name: 'marketplace-catalog',
        passed: true,
        detail: `marketplace.json (${actualMarketplaceName}) registers "${PLUGIN_NAME}" -> ${entry!.source.path}`
      });
    } else {
      const detail = catalogErrors.join('; ');
      checks.push({ name: 'marketplace-catalog', passed: false, detail });
      issues.push(detail);
    }
  }

  const installedAgents = findInstalledSecondnatureAgents(
    layout.codexAgentsDir,
    existingRecord?.installedAgents ?? []
  );

  return {
    status: issues.length === 0 ? 'available' : 'issues',
    mode,
    targetDir: layout.targetDir,
    pluginDir: activePluginDir,
    marketplacePath: layout.marketplacePath,
    marketplaceName: actualMarketplaceName ?? requestedMarketplaceName ?? existingRecord?.marketplaceName,
    version: validation.version,
    skills: validation.skills,
    agentTemplates: validation.agentTemplates,
    installedAgents,
    mcpServerCommand: validation.mcpServerCommand,
    checks,
    issues
  };
}
