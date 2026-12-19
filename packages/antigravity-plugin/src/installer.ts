import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultBundlePluginDir } from './bundle.js';
import {
  DoctorCheck,
  DoctorOptions,
  DoctorReport,
  INSTALL_RECORD_FILENAME,
  InstallMode,
  InstallOptions,
  InstallRecord,
  InstallResult,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_NAME,
  PLUGIN_SCHEMA_URL,
  UninstallOptions,
  UninstallResult,
  UpgradeOptions,
  UpgradeResult
} from './types.js';
import {
  atomicWriteFile,
  isPathInside,
  readJsonFile,
  runMcpServerStartupCheck,
  validateAntigravityBundle
} from './validation.js';

export interface AntigravityInstallLayout {
  mode: InstallMode;
  targetDir: string;
  pluginsDir: string;
  pluginDir: string;
  pluginDirName: string;
  customizationLink: string;
}

type DirectoryOwnershipKind =
  | 'absent'
  | 'symlink'
  | 'non_directory'
  | 'secondnature_antigravity'
  | 'secondnature_codex'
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

export function formatCustomizationLink(pluginDir: string): {
  pluginDirName: string;
  customizationLink: string;
} {
  const pluginDirName = path.basename(path.resolve(pluginDir));
  return {
    pluginDirName,
    customizationLink: `[${PLUGIN_DISPLAY_NAME}](customization://${pluginDirName})`
  };
}

export function resolveInstallLayout(
  mode: InstallMode,
  targetDir?: string,
  pluginsDir?: string
): AntigravityInstallLayout {
  if (pluginsDir && targetDir) {
    throw new Error('Conflicting options: --plugins-dir cannot be combined with --target-dir.');
  }

  let resolvedTarget: string;
  let resolvedPluginsDir: string;

  if (pluginsDir) {
    resolvedPluginsDir = path.resolve(pluginsDir);
    resolvedTarget = resolvedPluginsDir;
  } else if (mode === 'global') {
    resolvedTarget = path.resolve(targetDir ?? os.homedir());
    resolvedPluginsDir = path.join(resolvedTarget, '.gemini', 'config', 'plugins');
  } else {
    resolvedTarget = path.resolve(targetDir ?? process.cwd());
    resolvedPluginsDir = path.join(resolvedTarget, '.agents', 'plugins');
  }

  const pluginDir = path.join(resolvedPluginsDir, PLUGIN_NAME);
  const { pluginDirName, customizationLink } = formatCustomizationLink(pluginDir);

  return {
    mode,
    targetDir: resolvedTarget,
    pluginsDir: resolvedPluginsDir,
    pluginDir,
    pluginDirName,
    customizationLink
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
  let recordHost: 'antigravity' | 'codex' | undefined;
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
      if (raw.host === 'antigravity' && (raw.mode === 'global' || raw.mode === 'workspace')) {
        recordHost = 'antigravity';
      } else if (raw.host === 'codex' && (raw.mode === 'personal' || raw.mode === 'repo')) {
        recordHost = 'codex';
      } else {
        return {
          kind: 'malformed_record',
          path: dirPath,
          detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} has unrecognized host/mode combination`
        };
      }
    } else if (
      (raw.mode === 'global' || raw.mode === 'workspace') &&
      typeof raw.pluginsDir === 'string' &&
      raw.pluginsDir.trim()
    ) {
      recordHost = 'antigravity';
    } else if (
      (raw.mode === 'personal' || raw.mode === 'repo') &&
      typeof raw.marketplaceName === 'string' &&
      raw.marketplaceName.trim()
    ) {
      recordHost = 'codex';
    } else {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${INSTALL_RECORD_FILENAME} at ${recordPath} is missing host/mode ownership metadata`
      };
    }

    if (recordHost === 'antigravity') {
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

  const hasAntigravityMarkers =
    manifestName === PLUGIN_NAME &&
    (hasMcpConfigJson || (hasAgentsDir && hasRulesFile) || manifestSchema === PLUGIN_SCHEMA_URL);
  const hasCodexMarkers =
    (manifestName === PLUGIN_NAME || compatName === PLUGIN_NAME) &&
    (hasMcpJson || hasCompatManifest || hasOpenAiExtension);

  if (hasAntigravityMarkers && hasCodexMarkers) {
    return {
      kind: 'conflict',
      path: dirPath,
      detail: `${dirPath} mixes Antigravity and Codex Secondnature plugin files`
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
    return {
      kind: 'secondnature_codex',
      path: dirPath,
      owner: 'Secondnature for Codex',
      version: manifestVersion ?? compatVersion,
      detail: `${dirPath} belongs to Secondnature for Codex`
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
    const structurallyVerified =
      manifestName === PLUGIN_NAME &&
      hasMcpConfigJson &&
      hasCoreServer &&
      hasPrimarySkill &&
      !hasMcpJson;
    if (!parsedRecord && !structurallyVerified) {
      return {
        kind: 'conflict',
        path: dirPath,
        detail: `${dirPath} lacks a valid ${INSTALL_RECORD_FILENAME} and does not match a complete Secondnature for Antigravity bundle`
      };
    }
    return {
      kind: 'secondnature_antigravity',
      path: dirPath,
      owner: 'Secondnature for Antigravity',
      record: parsedRecord,
      version: parsedRecord?.version ?? manifestVersion,
      detail: `${dirPath} is owned by Secondnature for Antigravity`
    };
  }

  if (recordHost === 'codex') {
    return {
      kind: 'secondnature_codex',
      path: dirPath,
      owner: 'Secondnature for Codex',
      detail: `${dirPath} has a Codex install record`
    };
  }

  if (recordHost === 'antigravity') {
    return {
      kind: 'conflict',
      path: dirPath,
      detail: `${dirPath} has ${INSTALL_RECORD_FILENAME} for Antigravity, but expected Secondnature plugin files are missing`
    };
  }

  if (hasMcpConfigJson || hasMcpJson || manifestMalformed) {
    return {
      kind: 'foreign_plugin',
      path: dirPath,
      detail: `${dirPath} contains an unrecognized or non-Secondnature plugin directory`
    };
  }

  return {
    kind: 'unknown_directory',
    path: dirPath,
    detail: `${dirPath} already exists and is not a verified Secondnature for Antigravity installation`
  };
}

function getSystemBoundaryRoots(): Set<string> {
  const roots = new Set<string>([path.parse(path.resolve('/')).root]);
  for (const candidate of [os.tmpdir(), os.homedir()]) {
    if (!candidate) {
      continue;
    }
    const resolved = path.resolve(candidate);
    roots.add(resolved);
    try {
      roots.add(fs.realpathSync(resolved));
    } catch {}
  }
  if (process.platform === 'darwin') {
    roots.add('/tmp');
    roots.add('/private/tmp');
    roots.add('/var');
    roots.add('/private/var');
    roots.add('/etc');
    roots.add('/private/etc');
  }
  return roots;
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

function assertSafePluginsDir(layout: AntigravityInstallLayout, explicitPluginsDir: boolean): void {
  if (!explicitPluginsDir) {
    assertCreatableDirectoryPath(layout.pluginsDir, layout.targetDir, 'Antigravity plugins directory');
    return;
  }
  const boundaryRoots = getSystemBoundaryRoots();
  const chain: string[] = [];
  let cursor = path.resolve(layout.pluginsDir);
  while (true) {
    chain.unshift(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor || boundaryRoots.has(parent)) {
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
      throw new Error(`Refusing to proceed: Antigravity plugins directory path "${segment}" is a symbolic link.`);
    }
    if (!lstat.isDirectory()) {
      throw new Error(
        `Refusing to proceed: Antigravity plugins directory path "${segment}" already exists and is not a directory.`
      );
    }
  }
}

function formatOwnershipRejection(
  action: 'install' | 'upgrade' | 'uninstall',
  inspection: DirectoryInspection,
  mode: InstallMode
): string {
  if (inspection.kind === 'secondnature_codex') {
    const guidance =
      mode === 'workspace'
        ? 'Upgrade the Secondnature plugin for Codex to move its repository install to .codex/plugins/secondnature, or install Antigravity globally (--mode global) or into a separate --plugins-dir.'
        : 'Choose a separate --plugins-dir or inspect/move the existing Codex installation manually.';
    return `Refusing to ${action} Secondnature for Antigravity at ${inspection.path}: that directory is owned by Secondnature for Codex. ${guidance}`;
  }
  if (inspection.kind === 'foreign_plugin' || inspection.kind === 'foreign_record') {
    const label = inspection.owner ? `"${inspection.owner}"` : 'another plugin';
    return `Refusing to ${action} Secondnature for Antigravity at ${inspection.path}: directory is owned by ${label}. Choose a separate --plugins-dir or --target-dir, or inspect the existing directory manually.`;
  }
  if (inspection.kind === 'malformed_record') {
    return `Refusing to ${action} Secondnature for Antigravity at ${inspection.path}: ${inspection.detail}. Inspect the directory and repair or remove it manually before retrying.`;
  }
  if (inspection.kind === 'symlink') {
    return `Refusing to ${action} Secondnature for Antigravity at ${inspection.path}: ${inspection.detail}. Replace the symlink manually or choose a different --plugins-dir.`;
  }
  return `Refusing to ${action} Secondnature for Antigravity at ${inspection.path}: ${inspection.detail}. Choose a separate --plugins-dir or --target-dir, or inspect the existing path manually.`;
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

function listOtherPlugins(pluginsDir: string): string[] {
  if (!isRegularDirectoryNoFollow(pluginsDir)) {
    return [];
  }
  const names: string[] = [];
  for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (entry.name === PLUGIN_NAME || entry.name.startsWith('.')) {
      continue;
    }
    names.push(entry.name);
  }
  return names.sort();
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
  record: InstallRecord,
  onAfterSwap?: () => void
): void {
  const resolvedSource = path.resolve(sourceBundleDir);
  const resolvedTarget = path.resolve(targetPluginDir);
  assertNonOverlappingSourceAndTarget(resolvedSource, resolvedTarget);

  const parentDir = path.dirname(resolvedTarget);
  const createdDirs: string[] = [];
  let cursor = parentDir;
  while (!fs.existsSync(cursor)) {
    createdDirs.unshift(cursor);
    const nextParent = path.dirname(cursor);
    if (nextParent === cursor) {
      break;
    }
    cursor = nextParent;
  }
  if (createdDirs.length > 0) {
    fs.mkdirSync(parentDir, { recursive: true });
  }

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const stagingDir = path.join(parentDir, `.${PLUGIN_NAME}-staging-${suffix}`);
  const backupDir = path.join(parentDir, `.${PLUGIN_NAME}-backup-${suffix}`);
  let movedExistingToBackup = false;
  let swappedStagingIntoTarget = false;

  try {
    copyDirectoryPreservingPermissions(resolvedSource, stagingDir);
    writeInstallRecord(stagingDir, record);
    if (fs.existsSync(resolvedTarget)) {
      fs.renameSync(resolvedTarget, backupDir);
      movedExistingToBackup = true;
    }
    fs.renameSync(stagingDir, resolvedTarget);
    swappedStagingIntoTarget = true;
    if (onAfterSwap) {
      onAfterSwap();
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
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    for (const dir of [...createdDirs].reverse()) {
      removeEmptyDirectoryIfUnused(dir);
    }
    throw error;
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
  }

  if (movedExistingToBackup) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      process.stderr.write(
        `secondnature-antigravity warning: install/upgrade succeeded, but temporary backup could not be removed automatically; remove manually: ${backupDir}\n`
      );
    }
  }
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

export function installAntigravityPlugin(options: InstallOptions): InstallResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir, options.pluginsDir);
  const bundleDir = path.resolve(options.bundleDir ?? getDefaultBundlePluginDir());

  if (!fs.existsSync(bundleDir)) {
    throw new Error(
      `Plugin bundle directory not found at ${bundleDir}. Build from source or extract a Secondnature release archive first.`
    );
  }

  const validation = validateAntigravityBundle(bundleDir, {
    runAgyValidate: options.runAgyValidate,
    agyBinary: options.agyBinary
  });
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to install invalid Antigravity plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  assertSafePluginsDir(layout, Boolean(options.pluginsDir));

  const existingInspection = inspectExistingPluginDir(layout.pluginDir);
  if (
    existingInspection.kind !== 'absent' &&
    existingInspection.kind !== 'secondnature_antigravity'
  ) {
    throw new Error(formatOwnershipRejection('install', existingInspection, layout.mode));
  }

  const existingRecord = existingInspection.record;
  const preservedPlugins = listOtherPlugins(layout.pluginsDir);

  const now = new Date().toISOString();
  const nextRecord: InstallRecord = {
    pluginName: PLUGIN_NAME,
    host: 'antigravity',
    version: validation.version,
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now
  };

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir, nextRecord);

  return {
    action: 'install',
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    pluginDirName: layout.pluginDirName,
    customizationLink: layout.customizationLink,
    version: validation.version,
    preservedPlugins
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

export function upgradeAntigravityPlugin(options: UpgradeOptions): UpgradeResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir, options.pluginsDir);
  const bundleDir = path.resolve(options.bundleDir ?? getDefaultBundlePluginDir());

  assertSafePluginsDir(layout, Boolean(options.pluginsDir));

  const existingInspection = inspectExistingPluginDir(layout.pluginDir);
  if (existingInspection.kind === 'absent') {
    throw new Error(
      `Secondnature plugin is not installed at ${layout.pluginDir}. Run "install" instead of "upgrade".`
    );
  }
  if (existingInspection.kind !== 'secondnature_antigravity') {
    throw new Error(formatOwnershipRejection('upgrade', existingInspection, layout.mode));
  }

  if (!fs.existsSync(bundleDir)) {
    throw new Error(
      `Plugin bundle directory not found at ${bundleDir}. Build from source or extract a Secondnature release archive first.`
    );
  }

  const validation = validateAntigravityBundle(bundleDir, {
    runAgyValidate: options.runAgyValidate,
    agyBinary: options.agyBinary
  });
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to upgrade with invalid Antigravity plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  const existingRecord = existingInspection.record;
  const previousVersion = existingInspection.version;
  const preservedPlugins = listOtherPlugins(layout.pluginsDir);

  const now = new Date().toISOString();
  const nextRecord: InstallRecord = {
    pluginName: PLUGIN_NAME,
    host: 'antigravity',
    version: validation.version,
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now
  };

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir, nextRecord);

  const semverDelta = compareSemver(validation.version, previousVersion);
  const versionChange: UpgradeResult['versionChange'] =
    semverDelta === undefined
      ? undefined
      : semverDelta < 0
        ? 'downgrade'
        : semverDelta > 0
          ? 'upgrade'
          : 'reinstall';
  const warnings: string[] = [];
  if (versionChange === 'downgrade' && previousVersion) {
    warnings.push(
      `Bundle version ${validation.version} is older than previously installed version ${previousVersion}; a downgrade was performed.`
    );
  }

  return {
    action: 'upgrade',
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    pluginDirName: layout.pluginDirName,
    customizationLink: layout.customizationLink,
    previousVersion,
    version: validation.version,
    ...(versionChange ? { versionChange } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    preservedPlugins
  };
}

export function uninstallAntigravityPlugin(options: UninstallOptions): UninstallResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir, options.pluginsDir);
  assertSafePluginsDir(layout, Boolean(options.pluginsDir));
  const existingInspection = inspectExistingPluginDir(layout.pluginDir);
  if (
    existingInspection.kind !== 'absent' &&
    existingInspection.kind !== 'secondnature_antigravity'
  ) {
    throw new Error(formatOwnershipRejection('uninstall', existingInspection, layout.mode));
  }

  const preservedPlugins = listOtherPlugins(layout.pluginsDir);

  let removedPlugin = false;
  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const backupDir = path.join(path.dirname(layout.pluginDir), `.${PLUGIN_NAME}-backup-uninstall-${suffix}`);
  let movedToBackup = false;

  if (existingInspection.kind === 'secondnature_antigravity') {
    try {
      fs.renameSync(layout.pluginDir, backupDir);
      movedToBackup = true;
      removedPlugin = true;
    } catch (error) {
      if (movedToBackup && !fs.existsSync(layout.pluginDir) && fs.existsSync(backupDir)) {
        try {
          fs.renameSync(backupDir, layout.pluginDir);
        } catch {}
      }
      throw error;
    }
  }

  if (movedToBackup) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      process.stderr.write(
        `secondnature-antigravity warning: uninstall succeeded, but temporary backup could not be removed automatically; remove manually: ${backupDir}\n`
      );
    }
  }

  if (layout.mode === 'workspace' && !options.pluginsDir) {
    removeEmptyDirectoryIfUnused(layout.pluginsDir);
    if (path.basename(path.dirname(layout.pluginsDir)) === '.agents') {
      removeEmptyDirectoryIfUnused(path.dirname(layout.pluginsDir));
    }
  }

  return {
    action: 'uninstall',
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    removedPlugin,
    preservedPlugins
  };
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  if (options.pluginDir) {
    const resolvedPluginDir = path.resolve(options.pluginDir);
    const recoveryPaths = findLeftoverRecoveryPaths([path.dirname(resolvedPluginDir)]);
    const { pluginDirName, customizationLink } = formatCustomizationLink(resolvedPluginDir);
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
        pluginDirName,
        customizationLink,
        skills: [],
        agents: [],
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
        pluginDirName,
        customizationLink,
        skills: [],
        agents: [],
        ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
        checks: [{ name: 'plugin-directory', passed: false, detail }],
        issues: [detail]
      };
    }

    const validation = validateAntigravityBundle(resolvedPluginDir, {
      runAgyValidate: options.runAgyValidate,
      agyBinary: options.agyBinary
    });
    const checks = [...validation.checks];
    const issues = [...validation.issues];
    if (recoveryPaths.length > 0) {
      const detail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}. Inspect and manually restore or remove them.`;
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
    return {
      status: issues.length === 0 ? 'available' : 'issues',
      pluginDir: resolvedPluginDir,
      pluginDirName,
      customizationLink,
      version: validation.version,
      skills: validation.skills,
      agents: validation.agents,
      rulesBytes: validation.rulesBytes,
      mcpServerCommand: validation.mcpServerCommand,
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
    };
  }

  const mode: InstallMode = options.mode ?? 'global';
  const layout = resolveInstallLayout(mode, options.targetDir, options.pluginsDir);
  try {
    assertSafePluginsDir(layout, Boolean(options.pluginsDir));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginsDir: layout.pluginsDir,
      pluginDir: layout.pluginDir,
      pluginDirName: layout.pluginDirName,
      customizationLink: layout.customizationLink,
      skills: [],
      agents: [],
      checks: [{ name: 'path-safety', passed: false, detail }],
      issues: [detail]
    };
  }
  const recoveryPaths = findLeftoverRecoveryPaths([layout.pluginsDir]);
  const inspection = inspectExistingPluginDir(layout.pluginDir);

  if (inspection.kind === 'absent') {
    const checks: DoctorCheck[] = [
      {
        name: 'installation-presence',
        passed: false,
        detail: `Secondnature is not installed at ${layout.pluginDir}`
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
      pluginsDir: layout.pluginsDir,
      pluginDir: layout.pluginDir,
      pluginDirName: layout.pluginDirName,
      customizationLink: layout.customizationLink,
      skills: [],
      agents: [],
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
    };
  }

  if (inspection.kind !== 'secondnature_antigravity') {
    const detail = formatOwnershipRejection('install', inspection, mode);
    const checks: DoctorCheck[] = [{ name: 'installation-ownership', passed: false, detail }];
    const issues: string[] = [detail];
    if (recoveryPaths.length > 0) {
      const recDetail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}`;
      checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
      issues.push(recDetail);
    }
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginsDir: layout.pluginsDir,
      pluginDir: layout.pluginDir,
      pluginDirName: layout.pluginDirName,
      customizationLink: layout.customizationLink,
      skills: [],
      agents: [],
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
    };
  }

  const checks: DoctorCheck[] = [
    {
      name: 'installation-ownership',
      passed: true,
      detail: `Verified Secondnature for Antigravity ownership at ${layout.pluginDir}`
    }
  ];
  const issues: string[] = [];

  if (recoveryPaths.length > 0) {
    const detail = `Found leftover interrupted-install directories in ${layout.pluginsDir}: ${recoveryPaths.join(', ')}`;
    checks.push({ name: 'staging-hygiene', passed: false, detail });
    issues.push(detail);
  }

  const validation = validateAntigravityBundle(layout.pluginDir, {
    runAgyValidate: options.runAgyValidate,
    agyBinary: options.agyBinary
  });
  checks.push(...validation.checks);
  issues.push(...validation.issues);

  if (validation.valid && validation.mcpServerCommand) {
    const startup = runMcpServerStartupCheck(layout.pluginDir, validation.mcpServerCommand);
    checks.push(startup);
    if (!startup.passed) {
      issues.push(startup.detail);
    }
  }

  const recordPath = path.join(layout.pluginDir, INSTALL_RECORD_FILENAME);
  if (fs.existsSync(recordPath)) {
    try {
      const record = readJsonFile<InstallRecord>(recordPath);
      if (record.pluginName !== PLUGIN_NAME) {
        const detail = `${INSTALL_RECORD_FILENAME} pluginName "${record.pluginName}" does not match "${PLUGIN_NAME}"`;
        checks.push({ name: 'install-record', passed: false, detail });
        issues.push(detail);
      } else if (record.host && record.host !== 'antigravity') {
        const detail = `${INSTALL_RECORD_FILENAME} host "${record.host}" does not match "antigravity"`;
        checks.push({ name: 'install-record', passed: false, detail });
        issues.push(detail);
      } else if (validation.version && record.version !== validation.version) {
        const detail = `${INSTALL_RECORD_FILENAME} version "${record.version}" does not match plugin.json "${validation.version}"`;
        checks.push({ name: 'install-record', passed: false, detail });
        issues.push(detail);
      } else {
        checks.push({
          name: 'install-record',
          passed: true,
          detail: `${INSTALL_RECORD_FILENAME} verified (host=${record.host ?? 'antigravity'}, mode=${record.mode}, version=${record.version})`
        });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      checks.push({ name: 'install-record', passed: false, detail });
      issues.push(detail);
    }
  }

  return {
    status: issues.length === 0 ? 'available' : 'issues',
    mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    pluginDirName: layout.pluginDirName,
    customizationLink: layout.customizationLink,
    version: validation.version,
    skills: validation.skills,
    agents: validation.agents,
    rulesBytes: validation.rulesBytes,
    mcpServerCommand: validation.mcpServerCommand,
    ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
    checks,
    issues
  };
}
