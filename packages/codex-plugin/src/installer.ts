import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultBundlePluginDir } from './bundle.js';
import {
  AGENT_MANAGED_MARKER,
  AgentConflict,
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
  RuntimePermissionInfo,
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
  probeMcpServer,
  readJsonFile,
  runMcpServerStartupCheck,
  sha256Hex,
  validatePluginBundle
} from './validation.js';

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
  codexAgentsStopDir: string;
  effectiveCodexHome?: string;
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

type AgentFileClassification =
  | 'absent'
  | 'clean_tracked'
  | 'modified_tracked'
  | 'untracked_marker_copy'
  | 'untracked_collision';

interface FileBackupEntry {
  filePath: string;
  existed: boolean;
  bytes?: Buffer;
  mode?: number;
}

class FileRollbackJournal {
  private readonly fileBackups = new Map<string, FileBackupEntry>();
  private readonly createdDirs: string[] = [];

  recordFileBeforeMutation(filePath: string): void {
    const resolved = path.resolve(filePath);
    if (this.fileBackups.has(resolved)) {
      return;
    }
    try {
      const lstat = fs.lstatSync(resolved);
      if (lstat.isFile() && !lstat.isSymbolicLink()) {
        this.fileBackups.set(resolved, {
          filePath: resolved,
          existed: true,
          bytes: fs.readFileSync(resolved),
          mode: lstat.mode & 0o777
        });
        return;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.fileBackups.set(resolved, { filePath: resolved, existed: false });
        return;
      }
      throw error;
    }
    this.fileBackups.set(resolved, { filePath: resolved, existed: false });
  }

  ensureDirectory(dirPath: string): void {
    const resolved = path.resolve(dirPath);
    const missingChain: string[] = [];
    let cursor = resolved;
    while (!fs.existsSync(cursor)) {
      missingChain.push(cursor);
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        break;
      }
      cursor = parent;
    }
    if (missingChain.length > 0) {
      fs.mkdirSync(resolved, { recursive: true });
      for (const created of missingChain.reverse()) {
        if (!this.createdDirs.includes(created)) {
          this.createdDirs.push(created);
        }
      }
    }
  }

  rollback(): void {
    const entries = [...this.fileBackups.values()].reverse();
    for (const entry of entries) {
      try {
        if (entry.existed && entry.bytes !== undefined) {
          atomicWriteFile(entry.filePath, entry.bytes, entry.mode);
        } else if (!entry.existed && fs.existsSync(entry.filePath)) {
          fs.unlinkSync(entry.filePath);
        }
      } catch {}
    }
    for (const dir of [...this.createdDirs].reverse()) {
      removeEmptyDirectoryIfUnused(dir);
    }
  }
}

function resolveComparablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const trailing: string[] = [];
    let cursor = resolved;
    while (true) {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      trailing.unshift(path.basename(cursor));
      cursor = parent;
      try {
        const realBase = fs.realpathSync(cursor);
        return path.join(realBase, ...trailing);
      } catch {}
    }
  }
}

function resolveInstallLayout(mode: InstallMode, targetDir?: string): InstallLayout {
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

function pathEntryExistsNoFollow(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isLegacyRepoCodexInspection(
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

function assertCreatableDirectoryPath(dirPath: string, stopAtDir: string, label: string): void {
  const resolvedStop = path.resolve(stopAtDir);
  const resolvedDir = path.resolve(dirPath);
  if (resolvedDir !== resolvedStop) {
    if (!isPathInside(resolvedStop, resolvedDir)) {
      throw new Error(`Refusing to proceed: ${label} path "${resolvedDir}" is outside expected root "${resolvedStop}".`);
    }
    let stopStat: fs.Stats | undefined;
    try {
      stopStat = fs.statSync(resolvedStop);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    if (stopStat && !stopStat.isDirectory()) {
      throw new Error(`Refusing to proceed: target root "${resolvedStop}" already exists and is not a directory.`);
    }
  }
  const chain: string[] = [];
  let cursor = resolvedDir;
  while (cursor !== resolvedStop) {
    chain.unshift(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  for (const segment of chain) {
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(segment);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }
      throw error;
    }
    if (lstat.isSymbolicLink()) {
      throw new Error(`Refusing to proceed: ${label} path "${segment}" is a symbolic link.`);
    }
    if (!lstat.isDirectory()) {
      throw new Error(`Refusing to proceed: ${label} path "${segment}" already exists and is not a directory.`);
    }
  }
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
      if (raw.installedAgents !== undefined) {
        if (!Array.isArray(raw.installedAgents)) {
          return {
            kind: 'malformed_record',
            path: dirPath,
            detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} has invalid installedAgents field`
          };
        }
        for (const item of raw.installedAgents) {
          if (typeof item !== 'object' || item === null || Array.isArray(item)) {
            return {
              kind: 'malformed_record',
              path: dirPath,
              detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} has malformed installedAgents entry`
            };
          }
          const rec = item as Record<string, unknown>;
          const validFilename =
            typeof rec.filename === 'string' &&
            rec.filename.length > 0 &&
            rec.filename === path.basename(rec.filename) &&
            !rec.filename.includes('/') &&
            !rec.filename.includes('\\') &&
            rec.filename !== '.' &&
            rec.filename !== '..';
          const validRoleId = typeof rec.roleId === 'string' && rec.roleId.trim().length > 0;
          const validSha = typeof rec.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(rec.sha256);
          if (!validFilename || !validRoleId || !validSha) {
            return {
              kind: 'malformed_record',
              path: dirPath,
              detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} has malformed installedAgents entry`
            };
          }
        }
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

function findLeftoverRecoveryPaths(parentDirs: string[]): string[] {
  const found = new Set<string>();
  const uniqueParents = [...new Set(parentDirs.map((d) => path.resolve(d)))];
  for (const parentDir of uniqueParents) {
    if (!isRegularDirectoryNoFollow(parentDir)) {
      continue;
    }
    for (const name of fs.readdirSync(parentDir)) {
      if (name.startsWith(`.${PLUGIN_NAME}-staging-`) || name.startsWith(`.${PLUGIN_NAME}-backup-`)) {
        found.add(path.join(parentDir, name));
      }
    }
  }
  return [...found].sort();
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

function executeTransactionalPluginSwap(
  sourceBundleDir: string,
  targetPluginDir: string,
  initialRecord: InstallRecord,
  legacyDirToRemove: string | undefined,
  onAfterSwap: (journal: FileRollbackJournal) => void
): void {
  const resolvedSource = path.resolve(sourceBundleDir);
  const resolvedTarget = path.resolve(targetPluginDir);
  assertNonOverlappingSourceAndTarget(resolvedSource, resolvedTarget);

  const journal = new FileRollbackJournal();
  const parentDir = path.dirname(resolvedTarget);
  journal.ensureDirectory(parentDir);

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const stagingDir = path.join(parentDir, `.${PLUGIN_NAME}-staging-${suffix}`);
  const backupDir = path.join(parentDir, `.${PLUGIN_NAME}-backup-${suffix}`);
  const legacyBackupDir = legacyDirToRemove
    ? path.join(path.dirname(legacyDirToRemove), `.${PLUGIN_NAME}-backup-legacy-${suffix}`)
    : undefined;

  let movedExistingToBackup = false;
  let swappedStagingIntoTarget = false;
  let movedLegacyToBackup = false;

  try {
    copyDirectoryPreservingPermissions(resolvedSource, stagingDir);
    writeInstallRecord(stagingDir, initialRecord);
    if (fs.existsSync(resolvedTarget)) {
      fs.renameSync(resolvedTarget, backupDir);
      movedExistingToBackup = true;
    }
    fs.renameSync(stagingDir, resolvedTarget);
    swappedStagingIntoTarget = true;

    onAfterSwap(journal);

    if (legacyDirToRemove && legacyBackupDir && fs.existsSync(legacyDirToRemove)) {
      fs.renameSync(legacyDirToRemove, legacyBackupDir);
      movedLegacyToBackup = true;
    }
  } catch (error) {
    if (movedLegacyToBackup && legacyDirToRemove && legacyBackupDir && fs.existsSync(legacyBackupDir)) {
      try {
        if (!fs.existsSync(legacyDirToRemove)) {
          fs.renameSync(legacyBackupDir, legacyDirToRemove);
        }
      } catch {}
    }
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
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    journal.rollback();
    throw error;
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
  }

  const cleanupLeftovers: string[] = [];
  if (movedExistingToBackup) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      cleanupLeftovers.push(backupDir);
    }
  }
  if (movedLegacyToBackup && legacyBackupDir) {
    try {
      fs.rmSync(legacyBackupDir, { recursive: true, force: true });
    } catch {
      cleanupLeftovers.push(legacyBackupDir);
    }
  }
  if (cleanupLeftovers.length > 0) {
    process.stderr.write(
      `secondnature-codex warning: install/upgrade succeeded, but temporary backup could not be removed automatically; remove manually: ${cleanupLeftovers.join(', ')}\n`
    );
  }
}

function readExistingMarketplace(marketplacePath: string): MarketplaceCatalog | undefined {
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

function getMarketplaceCatalogName(catalog?: MarketplaceCatalog): string | undefined {
  if (!catalog || typeof catalog.name !== 'string') {
    return undefined;
  }
  const trimmed = catalog.name.trim();
  return trimmed || undefined;
}

function resolveMarketplaceEntryTarget(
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

function findTrackedInstalledAgents(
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

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

interface ServerApprovals {
  defaultApproved?: boolean;
  tools: Map<string, boolean>;
  unresolved?: boolean;
}

interface CodexApprovals {
  plugin: ServerApprovals;
  standalone: ServerApprovals;
}

function parseTomlKey(key: string): string[] {
  const parts: string[] = [];
  const segment = /(?:^|\s*\.\s*)(?:"([^"]*)"|'([^']*)'|([\w-]+))/y;
  while (segment.lastIndex < key.length) {
    const match = segment.exec(key);
    if (!match) {
      return [];
    }
    parts.push(match[1] ?? match[2] ?? match[3]!);
  }
  return parts;
}

function recordToolApproval(target: ServerApprovals, key: string[], value: string): void {
  const [tool, field] = key;
  if (tool && key.length === 1) {
    target.tools.set(tool, /^\{\s*approval_mode\s*=\s*(["'])approve\1\s*\}$/.test(value));
  } else if (tool && key.length === 2 && field === 'approval_mode') {
    target.tools.set(tool, /^(["'])approve\1$/.test(value));
  } else {
    target.unresolved = true;
  }
}

function parseCodexApprovalConfig(
  rawToml: string,
  marketplace: string,
  approvals: CodexApprovals
): string | undefined {
  let section = '';
  let topLevelApprovalPolicy: string | undefined;
  let multiline: string | undefined;

  for (const rawLine of rawToml.split(/\r?\n/)) {
    if (multiline) {
      if (rawLine.includes(multiline)) {
        multiline = undefined;
      }
      continue;
    }
    const stripped = stripTomlComment(rawLine).trim();
    const delimiter = stripped.match(/=\s*("""|''')/)?.[1];
    if (delimiter && stripped.indexOf(delimiter) === stripped.lastIndexOf(delimiter)) {
      multiline = delimiter;
      continue;
    }
    if (stripped.startsWith('[') && stripped.endsWith(']')) {
      section = stripped.slice(1, -1).trim() + '.';
      continue;
    }
    const separator = stripped.indexOf('=');
    if (separator < 1) {
      continue;
    }
    const key = parseTomlKey(section + stripped.slice(0, separator).trim());
    const value = stripped.slice(separator + 1).trim();
    if (key.length === 1 && key[0] === 'approval_policy') {
      topLevelApprovalPolicy = value.match(/^(["'])([^"']*)\1$/)?.[2];
      continue;
    }
    const plugin = key[0] === 'plugins' && key[1] === `${PLUGIN_NAME}@${marketplace}`;
    const [group, server, field, ...rest] = plugin ? key.slice(2) : key;
    if (group !== 'mcp_servers' || server !== PLUGIN_NAME) {
      continue;
    }
    const target = plugin ? approvals.plugin : approvals.standalone;
    if (field === undefined) {
      target.defaultApproved = /^\{\s*default_tools_approval_mode\s*=\s*(["'])approve\1\s*\}$/.test(value);
    } else if (field === 'default_tools_approval_mode' && rest.length === 0) {
      target.defaultApproved = /^(["'])approve\1$/.test(value);
    } else if (field === 'tools' && rest.length > 0) {
      recordToolApproval(target, rest, value);
    } else if (field === 'tools') {
      if (!value.startsWith('{') || !value.endsWith('}')) {
        target.unresolved = true;
        continue;
      }
      const table = value.slice(1, -1).trim();
      for (const entry of table ? table.split(',') : []) {
        const index = entry.indexOf('=');
        if (index < 1) {
          target.unresolved = true;
          break;
        }
        recordToolApproval(target, parseTomlKey(entry.slice(0, index).trim()), entry.slice(index + 1).trim());
      }
    }
  }
  return topLevelApprovalPolicy;
}

function inspectStaleLocalMarketplaces(configPath: string | undefined): string[] {
  if (!configPath || !isRegularFileNoFollow(configPath)) {
    return [];
  }
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    return [];
  }
  const entries = new Map<string, { sourceType?: string; source?: string }>();
  let currentName: string | undefined;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) {
      continue;
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      const header = line.slice(1, -1).trim();
      const headerSegments = parseTomlKey(header);
      if (headerSegments.length === 2 && headerSegments[0] === 'marketplaces' && headerSegments[1]) {
        currentName = headerSegments[1];
        if (!entries.has(currentName)) {
          entries.set(currentName, {});
        }
      } else {
        currentName = undefined;
      }
      continue;
    }
    if (!currentName) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const keySegments = parseTomlKey(line.slice(0, eqIndex).trim());
    const val = parseTomlStringValue(line.slice(eqIndex + 1).trim());
    const entry = entries.get(currentName);
    if (!entry || val === undefined || keySegments.length !== 1) {
      continue;
    }
    if (keySegments[0] === 'source_type') {
      entry.sourceType = val;
    } else if (keySegments[0] === 'source') {
      entry.source = val;
    }
  }
  const warnings: string[] = [];
  for (const [name, entry] of entries) {
    if (entry.sourceType !== 'local' || !entry.source) {
      continue;
    }
    const manifestPath = path.join(entry.source, '.agents', 'plugins', 'marketplace.json');
    if (!pathEntryExistsNoFollow(manifestPath)) {
      warnings.push(
        `Registered local Codex marketplace "${name}" points to "${entry.source}", which is missing .agents/plugins/marketplace.json. Run "codex plugin marketplace remove ${name}" only if that dedicated marketplace is no longer used.`
      );
    }
  }
  return warnings;
}

function parseTomlStringValue(rawValue: string): string | undefined {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return undefined;
}

function inspectCodexHostApprovalPolicy(options: {
  destructiveTools?: string[];
  mode?: InstallMode;
  targetDir?: string;
  explicitTargetDir?: boolean;
  marketplaceName?: string;
}): { check: DoctorCheck; runtimePermission: RuntimePermissionInfo; warnings: string[] } {
  const effectiveMarketplace = options.marketplaceName?.trim() || MARKETPLACE_DEFAULT_NAME;
  const approvalSnippet = `[plugins."secondnature@${effectiveMarketplace}".mcp_servers.secondnature] with default_tools_approval_mode = "approve"`;
  const candidates: string[] = [];
  if (options.mode) {
    const resolvedCodexHome = process.env.CODEX_HOME?.trim()
      ? path.resolve(process.env.CODEX_HOME.trim())
      : undefined;
    if (options.mode === 'personal') {
      if (options.explicitTargetDir && options.targetDir) {
        candidates.push(path.join(options.targetDir, '.codex', 'config.toml'));
        if (resolvedCodexHome && isPathInside(options.targetDir, resolvedCodexHome)) {
          candidates.push(path.join(resolvedCodexHome, 'config.toml'));
        }
      } else if (resolvedCodexHome) {
        candidates.push(path.join(resolvedCodexHome, 'config.toml'));
      } else if (options.targetDir) {
        candidates.push(path.join(options.targetDir, '.codex', 'config.toml'));
      }
    } else {
      if (!options.explicitTargetDir) {
        candidates.push(
          resolvedCodexHome
            ? path.join(resolvedCodexHome, 'config.toml')
            : path.join(os.homedir(), '.codex', 'config.toml')
        );
      }
      if (options.targetDir) {
        candidates.push(path.join(options.targetDir, '.codex', 'config.toml'));
      }
    }
  }

  const uniqueCandidates = [...new Set(candidates.map((p) => path.resolve(p)))];
  let topLevelApprovalPolicy: string | undefined;
  const approvals: CodexApprovals = {
    plugin: { tools: new Map() },
    standalone: { tools: new Map() }
  };
  let observedConfigPath: string | undefined;
  let policySourcePath: string | undefined;

  for (const configPath of uniqueCandidates) {
    try {
      const stat = fs.lstatSync(configPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        continue;
      }
      const raw = fs.readFileSync(configPath, 'utf8');
      observedConfigPath = configPath;
      const policy = parseCodexApprovalConfig(raw, effectiveMarketplace, approvals);
      if (policy !== undefined) {
        topLevelApprovalPolicy = policy;
        policySourcePath = configPath;
      }
    } catch {}
  }

  const { plugin, standalone } = approvals;
  const server = plugin.unresolved || plugin.defaultApproved !== undefined || plugin.tools.size > 0 ? plugin : standalone;
  const allApproved = !server.unresolved && options.destructiveTools?.length &&
    options.destructiveTools.every((tool) => server.tools.get(tool) ?? server.defaultApproved);
  if (topLevelApprovalPolicy === 'never' && !allApproved) {
    const sourcePath = policySourcePath ?? observedConfigPath;
    const detail = `Inspected ${sourcePath} (read-only): top-level approval_policy="never" is set and doctor could not confirm approval for all destructive Secondnature MCP tools. Codex may reject mutating sn_* calls. Run interactively with approvals, pass --approve-for-me, or configure ${approvalSnippet} in Codex config.toml and check for per-tool overrides.`;
    return {
      check: { name: 'host-approval-policy', passed: true, detail },
      runtimePermission: {
        verifiedByDoctor: false,
        state: 'blocked_by_config_never',
        configPath: sourcePath,
        detail
      },
      warnings: [detail]
    };
  }

  if (topLevelApprovalPolicy === 'never') {
    const sourcePath = policySourcePath ?? observedConfigPath;
    const detail = `Inspected ${sourcePath} (read-only): top-level approval_policy="never" appears alongside approvals covering all destructive Secondnature MCP tools. Verify live execution in Codex because doctor does not run Codex runtime policy enforcement.`;
    return {
      check: { name: 'host-approval-policy', passed: true, detail },
      runtimePermission: {
        verifiedByDoctor: false,
        state: 'configured_in_toml',
        configPath: sourcePath,
        detail
      },
      warnings: []
    };
  }

  const destructiveCount = options.destructiveTools?.length ?? 9;
  const detail = observedConfigPath
    ? `Inspected ${observedConfigPath} (read-only): no blocking top-level approval_policy="never" detected. Local install checks do not verify Codex runtime MCP approvals: ${destructiveCount} mutating sn_* tools declare destructiveHint=true (2 read-only and 7 strictly additive tools declare destructiveHint=false and auto-approve under mode="auto"; interactive Codex prompts on destructive tools; non-interactive codex exec requires --approve-for-me or ${approvalSnippet} in Codex config.toml).`
    : `Local install and stdio server checks do not verify Codex runtime MCP approvals. ${destructiveCount} mutating sn_* tools declare destructiveHint=true (2 read-only and 7 strictly additive tools declare destructiveHint=false and auto-approve under mode="auto"): interactive Codex prompts on destructive tools; non-interactive codex exec requires --approve-for-me or ${approvalSnippet} in Codex config.toml (approval_policy="never" without tool approval rejects destructive sn_* calls).`;

  return {
    check: { name: 'host-approval-policy', passed: true, detail },
    runtimePermission: {
      verifiedByDoctor: false,
      state: 'unverified_host_runtime',
      ...(observedConfigPath ? { configPath: observedConfigPath } : {}),
      detail
    },
    warnings: []
  };
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);

  if (options.pluginDir) {
    const resolvedPluginDir = path.resolve(options.pluginDir);
    const recoveryPaths = findLeftoverRecoveryPaths([path.dirname(resolvedPluginDir)]);
    let lstat: fs.Stats | undefined;
    try {
      lstat = fs.lstatSync(resolvedPluginDir);
    } catch {}
    if (!lstat) {
      const checks: DoctorCheck[] = [
        {
          name: 'plugin-directory',
          passed: false,
          detail: `Plugin directory not found at ${resolvedPluginDir}`
        }
      ];
      const issues: string[] = [`Plugin directory not found at ${resolvedPluginDir}`];
      if (recoveryPaths.length > 0) {
        const recDetail = `Found interrupted-install recovery artifact(s) near missing target: ${recoveryPaths.join(', ')}. Inspect and manually restore or delete these directories; doctor will not auto-delete or execute unverified files.`;
        checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
        issues.push(recDetail);
      }
      return {
        status: recoveryPaths.length > 0 ? 'issues' : 'unavailable',
        pluginDir: resolvedPluginDir,
        marketplaceName: requestedMarketplaceName,
        skills: [],
        agentTemplates: [],
        installedAgents: [],
        ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
        checks,
        issues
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
        ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
        checks: [{ name: 'plugin-directory', passed: false, detail }],
        issues: [detail]
      };
    }

    const validation = validatePluginBundle(resolvedPluginDir);
    const checks = [...validation.checks];
    const issues = [...validation.issues];
    if (recoveryPaths.length > 0) {
      const detail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}. Inspect and manually remove or restore them.`;
      checks.push({ name: 'staging-hygiene', passed: false, detail });
      issues.push(detail);
    }
    if (validation.valid && validation.mcpServerCommand) {
      const startup = runMcpServerStartupCheck(resolvedPluginDir, validation.mcpServerCommand);
      checks.push(startup);
      if (!startup.passed) {
        issues.push(startup.detail);
      }
    }

    const adjacentMarketplacePath = path.join(
      path.dirname(resolvedPluginDir),
      '.agents',
      'plugins',
      'marketplace.json'
    );
    const hasAdjacentMarketplace = pathEntryExistsNoFollow(adjacentMarketplacePath);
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
        const detail = error instanceof Error ? error.message : String(error);
        checks.push({ name: 'marketplace-catalog', passed: false, detail });
        issues.push(detail);
      }
    } else if (requestedMarketplaceName) {
      const detail = `Missing marketplace.json at ${adjacentMarketplacePath} for expected --marketplace-name "${requestedMarketplaceName}"`;
      checks.push({ name: 'marketplace-catalog', passed: false, detail });
      issues.push(detail);
    }

    const hostApproval = inspectCodexHostApprovalPolicy({
      marketplaceName: detectedMarketplaceName ?? requestedMarketplaceName
    });
    checks.push(hostApproval.check);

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
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      runtimePermission: hostApproval.runtimePermission,
      ...(hostApproval.warnings.length > 0 ? { warnings: hostApproval.warnings } : {}),
      checks,
      issues
    };
  }

  const mode: InstallMode = options.mode ?? 'personal';
  const layout = resolveInstallLayout(mode, options.targetDir);
  const pathSafetyErrors: string[] = [];
  for (const [checkDir, label] of [
    [path.dirname(layout.pluginDir), 'plugin parent'],
    [layout.agentsPluginsDir, 'marketplace parent']
  ] as const) {
    try {
      assertCreatableDirectoryPath(checkDir, layout.targetDir, label);
    } catch (error) {
      pathSafetyErrors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (pathSafetyErrors.length > 0) {
    const detail = [...new Set(pathSafetyErrors)].join('; ');
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginDir: layout.pluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: requestedMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      checks: [{ name: 'path-safety', passed: false, detail }],
      issues: [detail]
    };
  }
  const recoveryPaths = findLeftoverRecoveryPaths([
    path.dirname(layout.pluginDir),
    layout.agentsPluginsDir
  ]);
  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  const legacyInspection =
    layout.legacyPluginDir && primaryInspection.kind === 'absent'
      ? inspectExistingPluginDir(layout.legacyPluginDir)
      : undefined;

  let marketplaceHasSecondnature = false;
  let marketplaceError: string | undefined;
  let marketplaceCatalog: MarketplaceCatalog | undefined;

  if (pathEntryExistsNoFollow(layout.marketplacePath)) {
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
    primaryInspection.kind === 'absent' &&
    isLegacyRepoCodexInspection(legacyInspection, layout.targetDir, marketplaceCatalog);
  const activeInspection = usingLegacyCodex ? legacyInspection! : primaryInspection;
  const activePluginDir = activeInspection.path;

  if (
    activeInspection.kind === 'absent' &&
    !marketplaceHasSecondnature &&
    !marketplaceError
  ) {
    const legacyAntigravityNote =
      legacyInspection?.kind === 'secondnature_antigravity'
        ? ` (Secondnature for Antigravity is present at ${legacyInspection.path} and does not conflict with the current Codex repo install)`
        : '';
    const checks: DoctorCheck[] = [
      {
        name: 'installation-presence',
        passed: false,
        detail: `Secondnature is not installed for ${mode} marketplace at ${layout.targetDir}${legacyAntigravityNote}`
      }
    ];
    const issues: string[] = [];
    if (recoveryPaths.length > 0) {
      const recDetail = `Found interrupted-install recovery artifact(s) even though target plugin directory is absent: ${recoveryPaths.join(', ')}. Inspect the backup/staging directory and manually restore or delete it; doctor does not auto-delete or execute unverified recovery files.`;
      checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
      issues.push(recDetail);
    }
    return {
      status: recoveryPaths.length > 0 ? 'issues' : 'unavailable',
      mode,
      targetDir: layout.targetDir,
      pluginDir: layout.pluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: requestedMarketplaceName ?? actualMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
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
    if (recoveryPaths.length > 0) {
      const recDetail = `Found interrupted-install recovery artifact(s): ${recoveryPaths.join(', ')}. Inspect and manually restore or remove them.`;
      checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
      issues.push(recDetail);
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
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
    };
  }

  if (activeInspection.kind !== 'secondnature_codex') {
    const detail = formatOwnershipRejection('install', activeInspection, mode);
    checks.push({ name: 'installation-ownership', passed: false, detail });
    issues.push(detail);
    if (recoveryPaths.length > 0) {
      const recDetail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}`;
      checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
      issues.push(recDetail);
    }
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
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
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

  if (recoveryPaths.length > 0) {
    const detail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}`;
    checks.push({ name: 'staging-hygiene', passed: false, detail });
    issues.push(detail);
  }

  const validation = validatePluginBundle(activePluginDir);
  checks.push(...validation.checks);
  issues.push(...validation.issues);

  const startup = validation.valid && validation.mcpServerCommand
    ? probeMcpServer(activePluginDir, validation.mcpServerCommand)
    : undefined;
  if (startup) {
    checks.push(startup.check);
    if (!startup.check.passed) {
      issues.push(startup.check.detail);
    }
  }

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
    const matchingEntries = (marketplaceCatalog.plugins ?? []).filter(
      (plugin) => plugin && plugin.name === PLUGIN_NAME
    );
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
    if (matchingEntries.length === 0) {
      catalogErrors.push(`marketplace.json does not register "${PLUGIN_NAME}"`);
    } else {
      if (matchingEntries.length > 1) {
        catalogErrors.push(
          `marketplace.json contains ${matchingEntries.length} duplicate "${PLUGIN_NAME}" entries`
        );
      }
      for (const entry of matchingEntries) {
        if (entry.source?.source !== 'local') {
          catalogErrors.push(`marketplace entry source.source must be "local"`);
        }
        if (typeof entry.source?.path !== 'string' || !entry.source.path.startsWith('./')) {
          catalogErrors.push(`marketplace entry source.path must be a relative path starting with "./"`);
        } else {
          const resolvedSource = resolveComparablePath(path.resolve(layout.targetDir, entry.source.path));
          if (resolvedSource !== resolveComparablePath(activePluginDir)) {
            catalogErrors.push(
              `marketplace entry source.path "${entry.source.path}" resolves to ${resolvedSource}, expected ${activePluginDir}`
            );
          }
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
        detail: `marketplace.json (${actualMarketplaceName}) registers "${PLUGIN_NAME}" -> ${matchingEntries[0]!.source.path}`
      });
    } else {
      const detail = catalogErrors.join('; ');
      checks.push({ name: 'marketplace-catalog', passed: false, detail });
      issues.push(detail);
    }
  }

  const installedAgents = findTrackedInstalledAgents(
    layout.codexAgentsDir,
    existingRecord?.installedAgents ?? []
  );
  const trackedAgentCount = existingRecord?.installedAgents.length ?? 0;
  if (trackedAgentCount > 0) {
    const missingAgents = (existingRecord?.installedAgents ?? [])
      .map((rec) => rec.filename)
      .filter((filename) => !installedAgents.includes(filename));
    checks.push({
      name: 'agent-roles-dir',
      passed: missingAgents.length === 0,
      detail:
        missingAgents.length === 0
          ? `${installedAgents.length} role definition(s) verified in ${layout.codexAgentsDir}`
          : `Missing ${missingAgents.length} tracked role definition(s) in ${layout.codexAgentsDir}: ${missingAgents.join(', ')}`
    });
    if (missingAgents.length > 0) {
      issues.push(`Missing tracked role definition(s) in ${layout.codexAgentsDir}: ${missingAgents.join(', ')}`);
    }
  }

  const hostApproval = inspectCodexHostApprovalPolicy({
    destructiveTools: startup?.destructiveTools,
    mode,
    targetDir: layout.targetDir,
    explicitTargetDir: options.targetDir !== undefined,
    marketplaceName: actualMarketplaceName ?? requestedMarketplaceName ?? existingRecord?.marketplaceName
  });
  checks.push(hostApproval.check);

  const staleMarketplaceWarnings = inspectStaleLocalMarketplaces(
    hostApproval.runtimePermission.configPath ??
      (layout.effectiveCodexHome ? path.join(layout.effectiveCodexHome, 'config.toml') : undefined)
  );
  const combinedWarnings = [...hostApproval.warnings, ...staleMarketplaceWarnings];

  return {
    status: issues.length === 0 ? 'available' : 'issues',
    mode,
    targetDir: layout.targetDir,
    pluginDir: activePluginDir,
    marketplacePath: layout.marketplacePath,
    marketplaceName: actualMarketplaceName ?? requestedMarketplaceName ?? existingRecord?.marketplaceName,
    version: validation.version,
    ...(layout.effectiveCodexHome ? { effectiveCodexHome: layout.effectiveCodexHome } : {}),
    agentsDir: layout.codexAgentsDir,
    skills: validation.skills,
    agentTemplates: validation.agentTemplates,
    installedAgents,
    mcpServerCommand: validation.mcpServerCommand,
    ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
    runtimePermission: hostApproval.runtimePermission,
    ...(combinedWarnings.length > 0 ? { warnings: combinedWarnings } : {}),
    checks,
    issues
  };
}
