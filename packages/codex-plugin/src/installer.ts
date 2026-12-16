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
  normalizeMarketplaceName,
  readJsonFile,
  sha256Hex,
  validatePluginBundle
} from './validation.js';

interface InstallLayout {
  mode: InstallMode;
  targetDir: string;
  agentsPluginsDir: string;
  marketplacePath: string;
  pluginDir: string;
  codexAgentsDir: string;
  marketplaceRelativePluginPath: string;
}

function resolveInstallLayout(mode: InstallMode, targetDir?: string): InstallLayout {
  const resolvedTarget = path.resolve(targetDir ?? (mode === 'personal' ? os.homedir() : process.cwd()));
  const agentsPluginsDir = path.join(resolvedTarget, '.agents', 'plugins');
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

function copyDirectoryPreservingPermissions(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === INSTALL_RECORD_FILENAME) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryPreservingPermissions(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      const stat = fs.statSync(srcPath);
      fs.chmodSync(dstPath, stat.mode & 0o777);
    }
  }
}

function replacePluginDirectoryAtomically(sourceBundleDir: string, targetPluginDir: string): void {
  const resolvedSource = path.resolve(sourceBundleDir);
  const resolvedTarget = path.resolve(targetPluginDir);
  if (resolvedSource === resolvedTarget) {
    throw new Error(`Source bundle directory and install target are identical: ${resolvedTarget}`);
  }

  const parentDir = path.dirname(resolvedTarget);
  fs.mkdirSync(parentDir, { recursive: true });

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const stagingDir = path.join(parentDir, `.${PLUGIN_NAME}-staging-${suffix}`);
  const backupDir = path.join(parentDir, `.${PLUGIN_NAME}-backup-${suffix}`);
  let movedExistingToBackup = false;

  try {
    copyDirectoryPreservingPermissions(resolvedSource, stagingDir);
    if (fs.existsSync(resolvedTarget)) {
      fs.renameSync(resolvedTarget, backupDir);
      movedExistingToBackup = true;
    }
    fs.renameSync(stagingDir, resolvedTarget);
    if (movedExistingToBackup && fs.existsSync(backupDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (error) {
    if (movedExistingToBackup && !fs.existsSync(resolvedTarget) && fs.existsSync(backupDir)) {
      try {
        fs.renameSync(backupDir, resolvedTarget);
      } catch {
        void 0;
      }
    }
    throw error;
  } finally {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}

function readInstallRecord(pluginDir: string): InstallRecord | undefined {
  const recordPath = path.join(pluginDir, INSTALL_RECORD_FILENAME);
  if (!fs.existsSync(recordPath)) {
    return undefined;
  }
  try {
    return readJsonFile<InstallRecord>(recordPath);
  } catch {
    return undefined;
  }
}

function writeInstallRecord(pluginDir: string, record: InstallRecord): void {
  atomicWriteFile(
    path.join(pluginDir, INSTALL_RECORD_FILENAME),
    `${JSON.stringify(record, null, 2)}\n`
  );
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
  return trimmed ? trimmed : undefined;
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
  if (!fs.existsSync(dirPath)) {
    return;
  }
  try {
    const entries = fs.readdirSync(dirPath);
    if (entries.length === 0) {
      fs.rmdirSync(dirPath);
    }
  } catch {
    void 0;
  }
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
    removeEmptyDirectoryIfUnused(layout.agentsPluginsDir);
    removeEmptyDirectoryIfUnused(path.dirname(layout.agentsPluginsDir));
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
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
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
  const hasSecondnatureName = new RegExp(`^name\\s*=\\s*"${PLUGIN_NAME}-[^"]+"\\s*$`, 'm').test(content);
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
    const roleId = filename.replace(new RegExp(`^${PLUGIN_NAME}-`), '').replace(/\.toml$/, '');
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
  if (!fs.existsSync(codexAgentsDir)) {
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
      `Plugin bundle directory not found at ${bundleDir}. Run "secondnature-codex build" first.`
    );
  }

  const validation = validatePluginBundle(bundleDir);
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to install invalid plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  const existingMarketplace = readExistingMarketplace(layout.marketplacePath);
  const existingRecord = readInstallRecord(layout.pluginDir);
  assertMarketplaceNameCompatible(layout.marketplacePath, existingMarketplace, requestedMarketplaceName);
  const previousAgentRecords = existingRecord?.installedAgents ?? [];

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir);
  const marketplaceUpdate = upsertMarketplaceEntry(
    layout,
    existingMarketplace,
    requestedMarketplaceName,
    existingRecord?.marketplaceName
  );

  let installedAgentRecords: InstalledAgentRecord[] = [];
  let installedAgents: string[] = [];
  let skippedAgents: string[] = [];

  if (options.withAgents) {
    const syncResult = syncOptionalAgents(
      bundleDir,
      layout.codexAgentsDir,
      previousAgentRecords,
      options.force === true
    );
    installedAgentRecords = syncResult.writtenRecords;
    installedAgents = syncResult.writtenFiles;
    skippedAgents = syncResult.skippedFiles;
  } else {
    installedAgentRecords = previousAgentRecords.filter((rec) =>
      fs.existsSync(path.join(layout.codexAgentsDir, rec.filename))
    );
  }

  const now = new Date().toISOString();
  writeInstallRecord(layout.pluginDir, {
    pluginName: PLUGIN_NAME,
    version: validation.version,
    mode: layout.mode,
    marketplaceName: marketplaceUpdate.marketplaceName,
    createdMarketplace: existingRecord?.createdMarketplace ?? marketplaceUpdate.createdMarketplace,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now,
    installedAgents: installedAgentRecords
  });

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

  if (!fs.existsSync(layout.pluginDir)) {
    throw new Error(
      `Secondnature plugin is not installed at ${layout.pluginDir}. Run "install" instead of "upgrade".`
    );
  }
  if (!fs.existsSync(bundleDir)) {
    throw new Error(
      `Plugin bundle directory not found at ${bundleDir}. Run "secondnature-codex build" first.`
    );
  }

  const validation = validatePluginBundle(bundleDir);
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to upgrade with invalid plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  const existingMarketplace = readExistingMarketplace(layout.marketplacePath);
  const existingRecord = readInstallRecord(layout.pluginDir);
  assertMarketplaceNameCompatible(layout.marketplacePath, existingMarketplace, requestedMarketplaceName);
  let previousVersion = existingRecord?.version;
  if (!previousVersion) {
    const prevManifestPath = path.join(layout.pluginDir, 'plugin.json');
    if (fs.existsSync(prevManifestPath)) {
      try {
        const prevManifest = readJsonFile<{ version?: string }>(prevManifestPath);
        previousVersion = prevManifest.version;
      } catch {
        void 0;
      }
    }
  }

  const previousAgentRecords = existingRecord?.installedAgents ?? [];
  const existingOwnedAgents = findInstalledSecondnatureAgents(layout.codexAgentsDir, previousAgentRecords);
  const shouldSyncAgents =
    options.withAgents === true ||
    (options.withAgents === undefined && (previousAgentRecords.length > 0 || existingOwnedAgents.length > 0));

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir);
  const marketplaceUpdate = upsertMarketplaceEntry(
    layout,
    existingMarketplace,
    requestedMarketplaceName,
    existingRecord?.marketplaceName
  );

  let nextAgentRecords: InstalledAgentRecord[] = previousAgentRecords;
  let upgradedAgents: string[] = [];
  let skippedAgents: string[] = [];

  if (shouldSyncAgents) {
    const syncResult = syncOptionalAgents(
      bundleDir,
      layout.codexAgentsDir,
      previousAgentRecords,
      options.force === true
    );
    nextAgentRecords = syncResult.writtenRecords;
    upgradedAgents = syncResult.writtenFiles;
    skippedAgents = syncResult.skippedFiles;
  }

  const now = new Date().toISOString();
  writeInstallRecord(layout.pluginDir, {
    pluginName: PLUGIN_NAME,
    version: validation.version,
    mode: layout.mode,
    marketplaceName: marketplaceUpdate.marketplaceName,
    createdMarketplace: existingRecord?.createdMarketplace ?? marketplaceUpdate.createdMarketplace,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now,
    installedAgents: nextAgentRecords
  });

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
  const existingRecord = readInstallRecord(layout.pluginDir);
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
  if (fs.existsSync(layout.pluginDir)) {
    fs.rmSync(layout.pluginDir, { recursive: true, force: true });
    removedPlugin = true;
  }

  const marketplaceResult = removeMarketplaceEntry(
    layout,
    existingMarketplace,
    ownedMarketplaceName,
    existingRecord?.createdMarketplace
  );
  removeEmptyDirectoryIfUnused(layout.agentsPluginsDir);
  removeEmptyDirectoryIfUnused(path.dirname(layout.agentsPluginsDir));

  const removedAgents: string[] = [];
  const preservedAgents: string[] = [];

  if (fs.existsSync(layout.codexAgentsDir)) {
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
    pluginDir: layout.pluginDir,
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
    if (!fs.existsSync(resolvedPluginDir)) {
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

    const validation = validatePluginBundle(resolvedPluginDir);
    const checks = [...validation.checks];
    const issues = [...validation.issues];
    const adjacentMarketplacePath = path.join(
      path.dirname(resolvedPluginDir),
      '.agents',
      'plugins',
      'marketplace.json'
    );
    let detectedMarketplaceName: string | undefined;

    if (fs.existsSync(adjacentMarketplacePath)) {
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
      marketplacePath: fs.existsSync(adjacentMarketplacePath) ? adjacentMarketplacePath : undefined,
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
  const pluginExists = fs.existsSync(layout.pluginDir);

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

  if (!pluginExists && !marketplaceHasSecondnature && !marketplaceError) {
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
          detail: `Secondnature is not installed for ${mode} marketplace at ${layout.targetDir}`
        }
      ],
      issues: []
    };
  }

  const checks: DoctorCheck[] = [];
  const issues: string[] = [];

  if (!pluginExists) {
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

  const validation = validatePluginBundle(layout.pluginDir);
  checks.push(...validation.checks);
  issues.push(...validation.issues);

  const existingRecord = readInstallRecord(layout.pluginDir);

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
        if (resolvedSource !== path.resolve(layout.pluginDir)) {
          catalogErrors.push(
            `marketplace entry source.path "${entry.source.path}" resolves to ${resolvedSource}, expected ${layout.pluginDir}`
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
    pluginDir: layout.pluginDir,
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
