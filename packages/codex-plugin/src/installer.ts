import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertCreatableDirectoryPath,
  atomicWriteFile,
  isRegularDirectoryNoFollow,
  isRegularFileNoFollow,
  removeEmptyDirectoryIfUnused,
  resolveComparablePath,
  sha256Hex
} from '#plugin-shared/fs.js';
import {
  executeTransactionalPluginSwap as executeSharedPluginSwap,
  FileRollbackJournal,
  writeInstallRecord as writeSharedInstallRecord
} from '#plugin-shared/install.js';
import { getDefaultBundlePluginDir } from './bundle.js';
import {
  formatOwnershipRejection,
  getMarketplaceCatalogName,
  inspectExistingPluginDir,
  InstallLayout,
  isLegacyRepoCodexInspection,
  pathEntryExistsNoFollow,
  readExistingMarketplace,
  resolveInstallLayout,
  resolveMarketplaceEntryTarget
} from './layout.js';
import {
  AGENT_MANAGED_MARKER,
  AgentConflict,
  INSTALL_RECORD_FILENAME,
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
  normalizeMarketplaceName,
  validatePluginBundle
} from './validation.js';

const PLUGIN_PREFIX_PATTERN = new RegExp(`^${PLUGIN_NAME}-`);

type AgentFileClassification =
  | 'absent'
  | 'clean_tracked'
  | 'modified_tracked'
  | 'untracked_marker_copy'
  | 'untracked_collision';

function writeInstallRecord(pluginDir: string, record: InstallRecord): void {
  writeSharedInstallRecord(pluginDir, INSTALL_RECORD_FILENAME, record);
}

function executeTransactionalPluginSwap(
  sourceBundleDir: string,
  targetPluginDir: string,
  initialRecord: InstallRecord,
  legacyDirToRemove: string | undefined,
  onAfterSwap: (journal: FileRollbackJournal) => void
): void {
  executeSharedPluginSwap({
    sourceBundleDir,
    targetPluginDir,
    pluginName: PLUGIN_NAME,
    installRecordFilename: INSTALL_RECORD_FILENAME,
    warningPrefix: 'secondnature-codex',
    initialRecord,
    legacyDirToRemove,
    onAfterSwap
  });
}

function preflightInstallDestinations(
  layout: InstallLayout,
  bundleDir: string,
  willSyncAgents: boolean
): void {
  assertCreatableDirectoryPath(path.dirname(layout.pluginDir), layout.targetDir, 'plugin parent');
  assertCreatableDirectoryPath(layout.agentsPluginsDir, layout.targetDir, 'marketplace parent');

  try {
    const mStat = fs.lstatSync(layout.marketplacePath);
    if (mStat.isSymbolicLink() || !mStat.isFile()) {
      throw new Error(
        `Refusing to proceed: marketplace path "${layout.marketplacePath}" is not a regular file.`
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  if (willSyncAgents) {
    assertCreatableDirectoryPath(layout.codexAgentsDir, layout.codexAgentsStopDir, 'Codex agents directory');
    const templatesDir = path.join(bundleDir, 'agent-templates');
    if (isRegularDirectoryNoFollow(templatesDir) && isRegularDirectoryNoFollow(layout.codexAgentsDir)) {
      for (const name of fs.readdirSync(templatesDir).filter((n) => n.endsWith('.toml'))) {
        const dst = path.join(layout.codexAgentsDir, name);
        try {
          const stat = fs.lstatSync(dst);
          if (stat.isSymbolicLink() || stat.isDirectory()) {
            throw new Error(
              `Refusing to proceed: agent destination "${dst}" is a directory or symbolic link.`
            );
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
          }
        }
      }
    }
  }
}

function defaultMarketplaceDisplayName(marketplaceName: string): string {
  return marketplaceName === MARKETPLACE_DEFAULT_NAME
    ? MARKETPLACE_DEFAULT_DISPLAY_NAME
    : `${MARKETPLACE_DEFAULT_DISPLAY_NAME} (${marketplaceName})`;
}

function isDefaultMarketplaceInterface(
  iface: MarketplaceCatalog['interface'],
  marketplaceName: string
): boolean {
  if (iface === undefined) {
    return true;
  }
  if (iface === null || typeof iface !== 'object' || Array.isArray(iface)) {
    return false;
  }
  const ifaceKeys = Object.keys(iface);
  return (
    ifaceKeys.length === 0 ||
    (ifaceKeys.length === 1 &&
      ifaceKeys[0] === 'displayName' &&
      iface.displayName === defaultMarketplaceDisplayName(marketplaceName))
  );
}

function assertMarketplaceOwnershipForWrite(
  layout: InstallLayout,
  catalog: MarketplaceCatalog | undefined,
  ownedPluginDirs: string[],
  requestedMarketplaceName: string | undefined,
  createdMarketplace?: boolean
): void {
  if (!catalog) {
    return;
  }
  const ownedSet = new Set(ownedPluginDirs.map((dir) => resolveComparablePath(dir)));
  for (const plugin of catalog.plugins ?? []) {
    if (!plugin || plugin.name !== PLUGIN_NAME) {
      continue;
    }
    const entryTarget = resolveMarketplaceEntryTarget(layout.targetDir, plugin);
    if (!entryTarget || !ownedSet.has(entryTarget)) {
      const rawSource =
        typeof plugin.source?.path === 'string'
          ? plugin.source.path
          : JSON.stringify(plugin.source ?? null);
      throw new Error(
        `Refusing to overwrite foreign marketplace entry "${PLUGIN_NAME}" in ${layout.marketplacePath} pointing to "${rawSource}" (expected ${layout.marketplaceRelativePluginPath}). Inspect marketplace.json or install into a separate --target-dir.`
      );
    }
  }
  if (requestedMarketplaceName) {
    const existingName = getMarketplaceCatalogName(catalog);
    const ownedPresent = (catalog.plugins ?? []).some((plugin) => {
      if (!plugin || plugin.name !== PLUGIN_NAME) {
        return false;
      }
      const entryTarget = resolveMarketplaceEntryTarget(layout.targetDir, plugin);
      return entryTarget !== undefined && ownedSet.has(entryTarget);
    });
    const unrelatedNames = (catalog.plugins ?? [])
      .filter((plugin) => plugin && plugin.name !== PLUGIN_NAME)
      .map((plugin) => String(plugin.name));
    if (
      existingName &&
      existingName !== requestedMarketplaceName &&
      (!ownedPresent || unrelatedNames.length > 0 || createdMarketplace === false)
    ) {
      const reason =
        unrelatedNames.length > 0
          ? `with unrelated plugins (${unrelatedNames.join(', ')})`
          : 'that was not created for this installation';
      throw new Error(
        `Existing marketplace.json at ${layout.marketplacePath} uses marketplace name "${existingName}" ${reason}; omit --marketplace-name to register inside it or choose a separate target directory.`
      );
    }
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
  existing: MarketplaceCatalog | undefined,
  ownedPluginDirs: string[],
  journal: FileRollbackJournal,
  requestedMarketplaceName?: string,
  fallbackMarketplaceName?: string,
  createdMarketplace?: boolean
): {
  marketplaceName: string;
  preservedPlugins: string[];
  createdMarketplace: boolean;
} {
  const catalog = existing ?? readExistingMarketplace(layout.marketplacePath);
  const entry = createMarketplaceEntry(layout.marketplaceRelativePluginPath);

  journal.ensureDirectory(path.dirname(layout.marketplacePath));
  journal.recordFileBeforeMutation(layout.marketplacePath);

  if (!catalog) {
    const resolvedName = requestedMarketplaceName ?? fallbackMarketplaceName ?? MARKETPLACE_DEFAULT_NAME;
    const freshCatalog: MarketplaceCatalog = {
      name: resolvedName,
      interface: {
        displayName: defaultMarketplaceDisplayName(resolvedName)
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

  assertMarketplaceOwnershipForWrite(layout, catalog, ownedPluginDirs, requestedMarketplaceName, createdMarketplace);

  const currentPlugins = catalog.plugins ?? [];
  const ownedSet = new Set(ownedPluginDirs.map((dir) => resolveComparablePath(dir)));
  const preservedNames = currentPlugins
    .filter((plugin) => plugin && plugin.name !== PLUGIN_NAME)
    .map((plugin) => String(plugin.name));

  const nextPlugins: MarketplacePluginEntry[] = [];
  let replaced = false;
  for (const plugin of currentPlugins) {
    const entryTarget = resolveMarketplaceEntryTarget(layout.targetDir, plugin);
    if (plugin && plugin.name === PLUGIN_NAME && entryTarget && ownedSet.has(entryTarget)) {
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
  const shouldUpdateDefaultDisplayName = Boolean(
    existingName &&
      resolvedName !== existingName &&
      catalog.interface &&
      typeof catalog.interface === 'object' &&
      !Array.isArray(catalog.interface) &&
      Object.keys(catalog.interface).length === 1 &&
      catalog.interface.displayName === defaultMarketplaceDisplayName(existingName)
  );
  const updatedCatalog: MarketplaceCatalog = {
    ...catalog,
    name: resolvedName,
    ...(shouldUpdateDefaultDisplayName ? { interface: { displayName: defaultMarketplaceDisplayName(resolvedName) } } : {}),
    plugins: nextPlugins
  };
  atomicWriteFile(layout.marketplacePath, `${JSON.stringify(updatedCatalog, null, 2)}\n`);
  return {
    marketplaceName: resolvedName,
    preservedPlugins: preservedNames,
    createdMarketplace: false
  };
}


function removeMarketplaceEntry(
  layout: InstallLayout,
  existing: MarketplaceCatalog | undefined,
  ownedMarketplaceName: string,
  ownedPluginDirs: string[],
  journal: FileRollbackJournal,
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

  const ownedSet = new Set(ownedPluginDirs.map((dir) => resolveComparablePath(dir)));
  const currentPlugins = catalog.plugins ?? [];
  const remaining: MarketplacePluginEntry[] = [];
  let removedOwnedCount = 0;

  for (const plugin of currentPlugins) {
    const entryTarget = resolveMarketplaceEntryTarget(layout.targetDir, plugin);
    const isOwnedMatch =
      Boolean(plugin) &&
      plugin.name === PLUGIN_NAME &&
      entryTarget !== undefined &&
      ownedSet.has(entryTarget);
    if (isOwnedMatch) {
      removedOwnedCount += 1;
    } else {
      remaining.push(plugin);
    }
  }

  const preservedPlugins = remaining.map((plugin) => String(plugin?.name ?? ''));
  if (removedOwnedCount === 0) {
    return { updated: false, removedFile: false, preservedPlugins };
  }

  const standardKeys = new Set(['name', 'interface', 'plugins']);
  const extraKeys = Object.keys(catalog).filter((key) => !standardKeys.has(key));
  const defaultInterfaceOnly = isDefaultMarketplaceInterface(catalog.interface, ownedMarketplaceName);
  const catalogName = getMarketplaceCatalogName(catalog);
  const provenOwnedCatalog =
    createdMarketplace === true &&
    catalogName === ownedMarketplaceName &&
    extraKeys.length === 0 &&
    defaultInterfaceOnly;

  journal.recordFileBeforeMutation(layout.marketplacePath);
  if (remaining.length === 0 && provenOwnedCatalog) {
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

function classifyAgentFile(
  filePath: string,
  previousRecords: InstalledAgentRecord[]
): { classification: AgentFileClassification; record?: InstalledAgentRecord } {
  if (!isRegularFileNoFollow(filePath)) {
    return { classification: 'absent' };
  }
  const filename = path.basename(filePath);
  const content = fs.readFileSync(filePath, 'utf8');
  const currentHash = sha256Hex(content);
  const matchedRecord = previousRecords.find((rec) => rec.filename === filename);
  if (matchedRecord) {
    return {
      classification: matchedRecord.sha256 === currentHash ? 'clean_tracked' : 'modified_tracked',
      record: matchedRecord
    };
  }
  if (content.includes(AGENT_MANAGED_MARKER)) {
    return { classification: 'untracked_marker_copy' };
  }
  return { classification: 'untracked_collision' };
}

function syncOptionalAgents(
  bundleDir: string,
  codexAgentsDir: string,
  previousRecords: InstalledAgentRecord[],
  force: boolean,
  journal: FileRollbackJournal
): {
  writtenRecords: InstalledAgentRecord[];
  writtenFiles: string[];
  skippedFiles: string[];
  agentConflicts: AgentConflict[];
} {
  const templatesDir = path.join(bundleDir, 'agent-templates');
  if (!fs.existsSync(templatesDir)) {
    return { writtenRecords: [], writtenFiles: [], skippedFiles: [], agentConflicts: [] };
  }

  journal.ensureDirectory(codexAgentsDir);
  const templateFiles = fs
    .readdirSync(templatesDir)
    .filter((name) => name.endsWith('.toml'))
    .sort();

  const writtenRecords: InstalledAgentRecord[] = [];
  const writtenFiles: string[] = [];
  const skippedFiles: string[] = [];
  const agentConflicts: AgentConflict[] = [];
  const activeTemplateNames = new Set(templateFiles);

  for (const filename of templateFiles) {
    const srcPath = path.join(templatesDir, filename);
    const dstPath = path.join(codexAgentsDir, filename);
    const content = fs.readFileSync(srcPath, 'utf8');
    const { classification, record } = classifyAgentFile(dstPath, previousRecords);

    if (classification !== 'absent' && classification !== 'clean_tracked' && !force) {
      skippedFiles.push(filename);
      const detail =
        classification === 'modified_tracked'
          ? `Preserved customized Secondnature agent file ${filename} (SHA-256 differs from recorded template). Pass --force to overwrite.`
          : classification === 'untracked_marker_copy'
            ? `Preserved untracked agent file ${filename} (not recorded in ${INSTALL_RECORD_FILENAME}, even though it contains the managed marker). Pass --force to overwrite.`
            : `Preserved colliding non-Secondnature agent file ${filename}. Pass --force to overwrite.`;
      agentConflicts.push({ filename, reason: classification, detail });
      if (record) {
        writtenRecords.push(record);
      }
      continue;
    }

    journal.recordFileBeforeMutation(dstPath);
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
    const { classification } = classifyAgentFile(stalePath, previousRecords);
    if (classification === 'clean_tracked' || (classification === 'modified_tracked' && force)) {
      journal.recordFileBeforeMutation(stalePath);
      fs.unlinkSync(stalePath);
    } else if (classification === 'modified_tracked') {
      skippedFiles.push(prev.filename);
      agentConflicts.push({
        filename: prev.filename,
        reason: 'modified_tracked',
        detail: `Preserved retired but user-modified agent file ${prev.filename}. Pass --force to remove.`
      });
      writtenRecords.push(prev);
    }
  }

  return { writtenRecords, writtenFiles, skippedFiles, agentConflicts };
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

  preflightInstallDestinations(layout, bundleDir, options.withAgents === true);

  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  if (primaryInspection.kind !== 'absent' && primaryInspection.kind !== 'secondnature_codex') {
    throw new Error(formatOwnershipRejection('install', primaryInspection, layout.mode));
  }

  const existingMarketplace = readExistingMarketplace(layout.marketplacePath);

  const legacyInspection =
    layout.legacyPluginDir && primaryInspection.kind === 'absent'
      ? inspectExistingPluginDir(layout.legacyPluginDir)
      : undefined;
  const migratingLegacyCodex = isLegacyRepoCodexInspection(
    legacyInspection,
    layout.targetDir,
    existingMarketplace
  );
  const existingRecord =
    primaryInspection.kind === 'secondnature_codex'
      ? primaryInspection.record
      : migratingLegacyCodex
        ? legacyInspection?.record
        : undefined;
  const ownedPluginDirs = [
    layout.pluginDir,
    ...(migratingLegacyCodex && layout.legacyPluginDir ? [layout.legacyPluginDir] : [])
  ];
  assertMarketplaceOwnershipForWrite(
    layout,
    existingMarketplace,
    ownedPluginDirs,
    requestedMarketplaceName,
    existingRecord?.createdMarketplace
  );
  const previousAgentRecords = existingRecord?.installedAgents ?? [];

  const marketplacePlan = previewMarketplacePlan(
    existingMarketplace,
    requestedMarketplaceName,
    existingRecord?.marketplaceName
  );
  const now = new Date().toISOString();
  const preservedAgentRecords = previousAgentRecords.filter((rec) =>
    isRegularFileNoFollow(path.join(layout.codexAgentsDir, rec.filename))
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
  let agentConflicts: AgentConflict[] = [];

  executeTransactionalPluginSwap(
    bundleDir,
    layout.pluginDir,
    initialRecord,
    migratingLegacyCodex ? layout.legacyPluginDir : undefined,
    (journal) => {
      marketplaceUpdate = upsertMarketplaceEntry(
        layout,
        existingMarketplace,
        ownedPluginDirs,
        journal,
        requestedMarketplaceName,
        existingRecord?.marketplaceName,
        existingRecord?.createdMarketplace
      );
      if (options.withAgents) {
        const syncResult = syncOptionalAgents(
          bundleDir,
          layout.codexAgentsDir,
          previousAgentRecords,
          options.force === true,
          journal
        );
        installedAgents = syncResult.writtenFiles;
        skippedAgents = syncResult.skippedFiles;
        agentConflicts = syncResult.agentConflicts;
        writeInstallRecord(layout.pluginDir, {
          ...initialRecord,
          marketplaceName: marketplaceUpdate.marketplaceName,
          createdMarketplace: existingRecord?.createdMarketplace ?? marketplaceUpdate.createdMarketplace,
          installedAgents: syncResult.writtenRecords
        });
      }
    }
  );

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
    agentConflicts,
    preservedMarketplacePlugins: marketplaceUpdate.preservedPlugins
  };
}

function compareSemver(a: string | undefined, b: string | undefined): number | undefined {
  if (!a || !b) {
    return undefined;
  }
  const parse = (raw: string): number[] | undefined => {
    const match = raw.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!match) {
      return undefined;
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) {
    return undefined;
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! !== pb[i]!) {
      return pa[i]! < pb[i]! ? -1 : 1;
    }
  }
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

export function upgradeCodexPlugin(options: UpgradeOptions): UpgradeResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir);
  const bundleDir = path.resolve(options.bundleDir ?? getDefaultBundlePluginDir());
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);

  assertCreatableDirectoryPath(path.dirname(layout.pluginDir), layout.targetDir, 'plugin parent');
  assertCreatableDirectoryPath(layout.agentsPluginsDir, layout.targetDir, 'marketplace parent');

  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  let migratingLegacyCodex = false;
  let activeInspection = primaryInspection;
  let preloadedMarketplace: MarketplaceCatalog | undefined;
  let marketplaceLoaded = false;

  if (primaryInspection.kind === 'absent') {
    if (layout.legacyPluginDir) {
      const legacyInspection = inspectExistingPluginDir(layout.legacyPluginDir);
      if (legacyInspection.kind === 'secondnature_codex' && !legacyInspection.record) {
        preloadedMarketplace = readExistingMarketplace(layout.marketplacePath);
        marketplaceLoaded = true;
      }
      if (isLegacyRepoCodexInspection(legacyInspection, layout.targetDir, preloadedMarketplace)) {
        migratingLegacyCodex = true;
        activeInspection = legacyInspection;
      } else if (legacyInspection.kind !== 'absent') {
        throw new Error(
          `Secondnature for Codex is not installed at ${layout.pluginDir}. Found ${legacyInspection.detail} at ${layout.legacyPluginDir}; left untouched. Run "install" to install Codex into ${layout.pluginDir}.`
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

  const existingRecord = activeInspection.record;
  const previousAgentRecords = existingRecord?.installedAgents ?? [];
  const shouldSyncAgents =
    options.withAgents === true || (options.withAgents === undefined && previousAgentRecords.length > 0);

  preflightInstallDestinations(layout, bundleDir, shouldSyncAgents);

  const existingMarketplace = marketplaceLoaded
    ? preloadedMarketplace
    : readExistingMarketplace(layout.marketplacePath);
  const ownedPluginDirs = [
    layout.pluginDir,
    ...(migratingLegacyCodex && layout.legacyPluginDir ? [layout.legacyPluginDir] : [])
  ];
  assertMarketplaceOwnershipForWrite(
    layout,
    existingMarketplace,
    ownedPluginDirs,
    requestedMarketplaceName,
    existingRecord?.createdMarketplace
  );
  const previousVersion = activeInspection.version;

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
  let agentConflicts: AgentConflict[] = [];

  executeTransactionalPluginSwap(
    bundleDir,
    layout.pluginDir,
    initialRecord,
    migratingLegacyCodex ? layout.legacyPluginDir : undefined,
    (journal) => {
      marketplaceUpdate = upsertMarketplaceEntry(
        layout,
        existingMarketplace,
        ownedPluginDirs,
        journal,
        requestedMarketplaceName,
        existingRecord?.marketplaceName,
        existingRecord?.createdMarketplace
      );
      if (shouldSyncAgents) {
        const syncResult = syncOptionalAgents(
          bundleDir,
          layout.codexAgentsDir,
          previousAgentRecords,
          options.force === true,
          journal
        );
        upgradedAgents = syncResult.writtenFiles;
        skippedAgents = syncResult.skippedFiles;
        agentConflicts = syncResult.agentConflicts;
        writeInstallRecord(layout.pluginDir, {
          ...initialRecord,
          marketplaceName: marketplaceUpdate.marketplaceName,
          createdMarketplace: existingRecord?.createdMarketplace ?? marketplaceUpdate.createdMarketplace,
          installedAgents: syncResult.writtenRecords
        });
      }
    }
  );

  const semverDelta = compareSemver(validation.version, previousVersion);
  const versionChange: UpgradeResult['versionChange'] =
    semverDelta === undefined
      ? undefined
      : semverDelta < 0
        ? 'downgrade'
        : semverDelta > 0
          ? 'upgrade'
          : 'reinstall';
  const upgradeWarnings: string[] = [];
  if (versionChange === 'downgrade' && previousVersion) {
    upgradeWarnings.push(
      `Bundle version ${validation.version} is older than previously installed version ${previousVersion}; a downgrade was performed.`
    );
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
    ...(versionChange ? { versionChange } : {}),
    ...(upgradeWarnings.length > 0 ? { warnings: upgradeWarnings } : {}),
    upgradedAgents,
    skippedAgents,
    agentConflicts,
    preservedMarketplacePlugins: marketplaceUpdate.preservedPlugins
  };
}

export function uninstallCodexPlugin(options: UninstallOptions): UninstallResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir);
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);

  assertCreatableDirectoryPath(path.dirname(layout.pluginDir), layout.targetDir, 'plugin parent');
  assertCreatableDirectoryPath(layout.agentsPluginsDir, layout.targetDir, 'marketplace parent');
  if (options.withAgents) {
    assertCreatableDirectoryPath(layout.codexAgentsDir, layout.codexAgentsStopDir, 'Codex agents directory');
  }

  const existingMarketplace = readExistingMarketplace(layout.marketplacePath);

  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  if (primaryInspection.kind !== 'absent' && primaryInspection.kind !== 'secondnature_codex') {
    throw new Error(formatOwnershipRejection('uninstall', primaryInspection, layout.mode));
  }

  const legacyInspection = layout.legacyPluginDir
    ? inspectExistingPluginDir(layout.legacyPluginDir)
    : undefined;
  const legacyIsOwnedRepo = isLegacyRepoCodexInspection(
    legacyInspection,
    layout.targetDir,
    existingMarketplace
  );

  const matchingMarketplaceEntries = (existingMarketplace?.plugins ?? []).filter(
    (plugin) => plugin && plugin.name === PLUGIN_NAME
  );
  const marketplacePointsToLegacy =
    Boolean(layout.legacyPluginDir) &&
    matchingMarketplaceEntries.some(
      (entry) =>
        resolveMarketplaceEntryTarget(layout.targetDir, entry) ===
        resolveComparablePath(layout.legacyPluginDir!)
    );

  if (
    primaryInspection.kind === 'absent' &&
    legacyInspection &&
    legacyInspection.kind !== 'absent' &&
    !legacyIsOwnedRepo &&
    legacyInspection.kind !== 'secondnature_antigravity' &&
    legacyInspection.record?.mode !== 'personal' &&
    marketplacePointsToLegacy
  ) {
    throw new Error(formatOwnershipRejection('uninstall', legacyInspection, layout.mode));
  }

  const existingRecord =
    primaryInspection.kind === 'secondnature_codex'
      ? primaryInspection.record
      : legacyIsOwnedRepo
        ? legacyInspection?.record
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

  const ownedPluginDirs: string[] = [];
  let effectivePluginDir = layout.pluginDir;
  const removePrimary = primaryInspection.kind === 'secondnature_codex';
  const removeLegacy = Boolean(legacyIsOwnedRepo && layout.legacyPluginDir);
  if (removePrimary) {
    ownedPluginDirs.push(layout.pluginDir);
  }
  if (removeLegacy && layout.legacyPluginDir) {
    ownedPluginDirs.push(layout.legacyPluginDir);
    if (!removePrimary) {
      effectivePluginDir = layout.legacyPluginDir;
    }
  }

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const primaryBackupDir = path.join(path.dirname(layout.pluginDir), `.${PLUGIN_NAME}-backup-uninstall-${suffix}`);
  const legacyBackupDir = layout.legacyPluginDir
    ? path.join(path.dirname(layout.legacyPluginDir), `.${PLUGIN_NAME}-backup-uninstall-legacy-${suffix}`)
    : undefined;
  const journal = new FileRollbackJournal();

  let movedPrimary = false;
  let movedLegacy = false;
  let removedPlugin = false;
  let marketplaceResult: { updated: boolean; removedFile: boolean; preservedPlugins: string[] } = {
    updated: false,
    removedFile: false,
    preservedPlugins: []
  };
  const removedAgents: string[] = [];
  const preservedAgents: string[] = [];
  const agentConflicts: AgentConflict[] = [];

  try {
    if (removePrimary) {
      fs.renameSync(layout.pluginDir, primaryBackupDir);
      movedPrimary = true;
      removedPlugin = true;
    }
    if (removeLegacy && layout.legacyPluginDir && legacyBackupDir) {
      fs.renameSync(layout.legacyPluginDir, legacyBackupDir);
      movedLegacy = true;
      removedPlugin = true;
    }

    marketplaceResult = removeMarketplaceEntry(
      layout,
      existingMarketplace,
      ownedMarketplaceName,
      ownedPluginDirs,
      journal,
      existingRecord?.createdMarketplace
    );

    if (isRegularDirectoryNoFollow(layout.codexAgentsDir)) {
      const candidateNames = new Set<string>(previousAgentRecords.map((rec) => rec.filename));
      for (const entry of fs.readdirSync(layout.codexAgentsDir)) {
        if (entry.endsWith('.toml')) {
          candidateNames.add(entry);
        }
      }

      for (const filename of [...candidateNames].sort()) {
        const fullPath = path.join(layout.codexAgentsDir, filename);
        if (!pathEntryExistsNoFollow(fullPath)) {
          continue;
        }
        const { classification } = classifyAgentFile(fullPath, previousAgentRecords);
        if (options.withAgents) {
          if (classification === 'clean_tracked') {
            journal.recordFileBeforeMutation(fullPath);
            fs.unlinkSync(fullPath);
            removedAgents.push(filename);
          } else if (classification === 'modified_tracked' && options.force === true) {
            journal.recordFileBeforeMutation(fullPath);
            fs.unlinkSync(fullPath);
            removedAgents.push(filename);
          } else {
            preservedAgents.push(filename);
            if (classification === 'modified_tracked') {
              agentConflicts.push({
                filename,
                reason: 'modified_tracked',
                detail: `Preserved user-modified tracked agent file ${filename} at ${fullPath}. Remove it manually if unwanted (--with-agents --force only applies while ${INSTALL_RECORD_FILENAME} is present before uninstalling).`
              });
            } else if (classification === 'untracked_marker_copy') {
              agentConflicts.push({
                filename,
                reason: 'untracked_marker_copy',
                detail: `Preserved untracked agent copy ${filename} at ${fullPath} (retains managed marker but is not in ${INSTALL_RECORD_FILENAME}). Remove manually if unwanted.`
              });
            }
          }
        } else {
          preservedAgents.push(filename);
        }
      }
    }
  } catch (error) {
    journal.rollback();
    if (movedLegacy && layout.legacyPluginDir && legacyBackupDir && fs.existsSync(legacyBackupDir)) {
      try {
        fs.mkdirSync(path.dirname(layout.legacyPluginDir), { recursive: true });
        if (!fs.existsSync(layout.legacyPluginDir)) {
          fs.renameSync(legacyBackupDir, layout.legacyPluginDir);
        }
      } catch {}
    }
    if (movedPrimary && fs.existsSync(primaryBackupDir)) {
      try {
        fs.mkdirSync(path.dirname(layout.pluginDir), { recursive: true });
        if (!fs.existsSync(layout.pluginDir)) {
          fs.renameSync(primaryBackupDir, layout.pluginDir);
        }
      } catch {}
    }
    throw error;
  }

  const cleanupLeftovers: string[] = [];
  if (movedPrimary) {
    try {
      fs.rmSync(primaryBackupDir, { recursive: true, force: true });
    } catch {
      cleanupLeftovers.push(primaryBackupDir);
    }
  }
  if (movedLegacy && legacyBackupDir) {
    try {
      fs.rmSync(legacyBackupDir, { recursive: true, force: true });
    } catch {
      cleanupLeftovers.push(legacyBackupDir);
    }
  }
  if (cleanupLeftovers.length > 0) {
    process.stderr.write(
      `secondnature-codex warning: uninstall succeeded, but temporary backup could not be removed automatically; remove manually: ${cleanupLeftovers.join(', ')}\n`
    );
  }

  removeEmptyDirectoryIfUnused(path.dirname(layout.pluginDir));
  removeEmptyDirectoryIfUnused(path.dirname(path.dirname(layout.pluginDir)));
  removeEmptyDirectoryIfUnused(layout.agentsPluginsDir);
  removeEmptyDirectoryIfUnused(path.dirname(layout.agentsPluginsDir));
  if (options.withAgents) {
    removeEmptyDirectoryIfUnused(layout.codexAgentsDir);
    removeEmptyDirectoryIfUnused(path.dirname(layout.codexAgentsDir));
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
    agentConflicts,
    preservedMarketplacePlugins: marketplaceResult.preservedPlugins
  };
}

