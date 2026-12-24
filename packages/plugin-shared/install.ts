import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  atomicWriteFile,
  isPathInside,
  isRegularDirectoryNoFollow,
  isRegularFileNoFollow,
  removeEmptyDirectoryIfUnused,
  tryReadJsonObject
} from './fs.js';

const ANTIGRAVITY_SCHEMA_URL = 'https://antigravity.google/schemas/v1/plugin.json';

export type DirectoryOwnershipKind =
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

export interface DirectoryInspection<TRecord = unknown> {
  kind: DirectoryOwnershipKind;
  path: string;
  detail: string;
  owner?: string;
  record?: TRecord;
  version?: string;
}

interface FileBackupEntry {
  filePath: string;
  existed: boolean;
  bytes?: Buffer;
  mode?: number;
}

export class FileRollbackJournal {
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

export function inspectExistingPluginDir<TRecord extends { version?: string }>(
  dirPath: string,
  options: {
    expectedHost: 'codex' | 'antigravity';
    pluginName: string;
    installRecordFilename: string;
  }
): DirectoryInspection<TRecord> {
  const { expectedHost, pluginName, installRecordFilename } = options;
  const hostTitle = expectedHost === 'codex' ? 'Codex' : 'Antigravity';

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(dirPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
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

  const recordPath = path.join(dirPath, installRecordFilename);
  let parsedRecord: TRecord | undefined;
  let recordHost: 'codex' | 'antigravity' | undefined;
  let recordExists = false;

  try {
    const recStat = fs.lstatSync(recordPath);
    recordExists = true;
    if (recStat.isSymbolicLink() || !recStat.isFile()) {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${installRecordFilename} at ${recordPath} is not a regular file`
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
        detail: `${installRecordFilename} at ${recordPath} is malformed (${recJson.detail})`
      };
    }
    const raw = recJson.value;
    if (typeof raw.pluginName !== 'string' || !raw.pluginName.trim()) {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${installRecordFilename} at ${recordPath} is missing a valid pluginName`
      };
    }
    if (raw.pluginName !== pluginName) {
      return {
        kind: 'foreign_record',
        path: dirPath,
        owner: raw.pluginName,
        detail: `${installRecordFilename} at ${recordPath} belongs to plugin "${raw.pluginName}"`
      };
    }
    if (typeof raw.version !== 'string' || !raw.version.trim()) {
      return {
        kind: 'malformed_record',
        path: dirPath,
        detail: `${installRecordFilename} at ${recordPath} is missing a valid version`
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
          detail: `${installRecordFilename} at ${recordPath} has unrecognized host/mode combination`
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
        detail: `${installRecordFilename} at ${recordPath} is missing host/mode ownership metadata`
      };
    }

    if (recordHost === expectedHost) {
      parsedRecord = raw as unknown as TRecord;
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

  if (manifestName && manifestName !== pluginName) {
    return {
      kind: 'foreign_plugin',
      path: dirPath,
      owner: manifestName,
      detail: `${dirPath} contains a third-party plugin ("${manifestName}")`
    };
  }
  if (compatName && compatName !== pluginName) {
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
  const hasPrimarySkill = isRegularFileNoFollow(path.join(dirPath, 'skills', pluginName, 'SKILL.md'));

  const hasAntigravityMarkers =
    manifestName === pluginName &&
    (hasMcpConfigJson || (hasAgentsDir && hasRulesFile) || manifestSchema === ANTIGRAVITY_SCHEMA_URL);
  const hasCodexMarkers =
    (manifestName === pluginName || compatName === pluginName) &&
    (hasMcpJson || hasCompatManifest || hasOpenAiExtension);

  if (hasAntigravityMarkers && hasCodexMarkers) {
    return {
      kind: 'conflict',
      path: dirPath,
      detail: `${dirPath} mixes Antigravity and Codex Secondnature plugin files`
    };
  }

  const recordVersion = typeof parsedRecord?.version === 'string' ? parsedRecord.version : undefined;

  if (hasAntigravityMarkers) {
    if (recordHost === 'codex') {
      return {
        kind: 'conflict',
        path: dirPath,
        owner: 'Secondnature for Antigravity',
        detail: `${dirPath} contains Secondnature for Antigravity files, but ${installRecordFilename} claims Codex`
      };
    }
    if (expectedHost === 'antigravity') {
      const structurallyVerified =
        manifestName === pluginName && hasMcpConfigJson && hasCoreServer && hasPrimarySkill && !hasMcpJson;
      if (!parsedRecord && !structurallyVerified) {
        return {
          kind: 'conflict',
          path: dirPath,
          detail: `${dirPath} lacks a valid ${installRecordFilename} and does not match a complete Secondnature for Antigravity bundle`
        };
      }
    }
    return {
      kind: 'secondnature_antigravity',
      path: dirPath,
      owner: 'Secondnature for Antigravity',
      ...(expectedHost === 'antigravity' ? { record: parsedRecord } : {}),
      version: (expectedHost === 'antigravity' ? recordVersion : undefined) ?? manifestVersion,
      detail:
        expectedHost === 'antigravity'
          ? `${dirPath} is owned by Secondnature for Antigravity`
          : `${dirPath} belongs to Secondnature for Antigravity`
    };
  }

  if (hasCodexMarkers) {
    if (recordHost === 'antigravity') {
      return {
        kind: 'conflict',
        path: dirPath,
        owner: 'Secondnature for Codex',
        detail: `${dirPath} contains Secondnature for Codex files, but ${installRecordFilename} claims Antigravity`
      };
    }
    if (expectedHost === 'codex') {
      const structurallyVerified =
        (manifestName === pluginName || compatName === pluginName) &&
        hasMcpJson &&
        hasCoreServer &&
        hasPrimarySkill &&
        !hasMcpConfigJson;
      if (!parsedRecord && !structurallyVerified) {
        return {
          kind: 'conflict',
          path: dirPath,
          detail: `${dirPath} lacks a valid ${installRecordFilename} and does not match a complete Secondnature for Codex bundle`
        };
      }
    }
    return {
      kind: 'secondnature_codex',
      path: dirPath,
      owner: 'Secondnature for Codex',
      ...(expectedHost === 'codex' ? { record: parsedRecord } : {}),
      version: (expectedHost === 'codex' ? recordVersion : undefined) ?? manifestVersion ?? compatVersion,
      detail:
        expectedHost === 'codex'
          ? `${dirPath} is owned by Secondnature for Codex`
          : `${dirPath} belongs to Secondnature for Codex`
    };
  }

  if (recordHost && recordHost !== expectedHost) {
    return {
      kind: recordHost === 'codex' ? 'secondnature_codex' : 'secondnature_antigravity',
      path: dirPath,
      owner: recordHost === 'codex' ? 'Secondnature for Codex' : 'Secondnature for Antigravity',
      detail: `${dirPath} has ${recordHost === 'codex' ? 'a Codex' : 'an Antigravity'} install record`
    };
  }

  if (recordHost === expectedHost) {
    return {
      kind: 'conflict',
      path: dirPath,
      detail: `${dirPath} has ${installRecordFilename} for ${hostTitle}, but expected Secondnature plugin files are missing`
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
    detail: `${dirPath} already exists and is not a verified Secondnature for ${hostTitle} installation`
  };
}

export function findLeftoverRecoveryPaths(parentDirs: string[], pluginName: string): string[] {
  const found = new Set<string>();
  const uniqueParents = [...new Set(parentDirs.map((d) => path.resolve(d)))];
  for (const parentDir of uniqueParents) {
    if (!isRegularDirectoryNoFollow(parentDir)) {
      continue;
    }
    for (const name of fs.readdirSync(parentDir)) {
      if (name.startsWith(`.${pluginName}-staging-`) || name.startsWith(`.${pluginName}-backup-`)) {
        found.add(path.join(parentDir, name));
      }
    }
  }
  return [...found].sort();
}

export function copyDirectoryPreservingPermissions(
  srcDir: string,
  dstDir: string,
  installRecordFilename: string
): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === installRecordFilename) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to copy symbolic link inside plugin bundle: ${srcPath}`);
    }
    if (entry.isDirectory()) {
      copyDirectoryPreservingPermissions(srcPath, dstPath, installRecordFilename);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      const stat = fs.statSync(srcPath);
      fs.chmodSync(dstPath, stat.mode & 0o777);
    }
  }
}

export function writeInstallRecord(pluginDir: string, installRecordFilename: string, record: unknown): void {
  atomicWriteFile(path.join(pluginDir, installRecordFilename), `${JSON.stringify(record, null, 2)}\n`);
}

export function assertNonOverlappingSourceAndTarget(sourceBundleDir: string, targetPluginDir: string): void {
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

export function executeTransactionalPluginSwap(options: {
  sourceBundleDir: string;
  targetPluginDir: string;
  pluginName: string;
  installRecordFilename: string;
  warningPrefix: string;
  initialRecord: unknown;
  legacyDirToRemove?: string;
  onAfterSwap?: (journal: FileRollbackJournal) => void;
}): void {
  const resolvedSource = path.resolve(options.sourceBundleDir);
  const resolvedTarget = path.resolve(options.targetPluginDir);
  assertNonOverlappingSourceAndTarget(resolvedSource, resolvedTarget);

  const journal = new FileRollbackJournal();
  const parentDir = path.dirname(resolvedTarget);
  journal.ensureDirectory(parentDir);

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const stagingDir = path.join(parentDir, `.${options.pluginName}-staging-${suffix}`);
  const backupDir = path.join(parentDir, `.${options.pluginName}-backup-${suffix}`);
  const legacyBackupDir = options.legacyDirToRemove
    ? path.join(path.dirname(options.legacyDirToRemove), `.${options.pluginName}-backup-legacy-${suffix}`)
    : undefined;

  let movedExistingToBackup = false;
  let swappedStagingIntoTarget = false;
  let movedLegacyToBackup = false;

  try {
    copyDirectoryPreservingPermissions(resolvedSource, stagingDir, options.installRecordFilename);
    writeInstallRecord(stagingDir, options.installRecordFilename, options.initialRecord);
    if (fs.existsSync(resolvedTarget)) {
      fs.renameSync(resolvedTarget, backupDir);
      movedExistingToBackup = true;
    }
    fs.renameSync(stagingDir, resolvedTarget);
    swappedStagingIntoTarget = true;

    if (options.onAfterSwap) {
      options.onAfterSwap(journal);
    }

    if (options.legacyDirToRemove && legacyBackupDir && fs.existsSync(options.legacyDirToRemove)) {
      fs.renameSync(options.legacyDirToRemove, legacyBackupDir);
      movedLegacyToBackup = true;
    }
  } catch (error) {
    if (movedLegacyToBackup && options.legacyDirToRemove && legacyBackupDir && fs.existsSync(legacyBackupDir)) {
      try {
        if (!fs.existsSync(options.legacyDirToRemove)) {
          fs.renameSync(legacyBackupDir, options.legacyDirToRemove);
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
      `${options.warningPrefix} warning: install/upgrade succeeded, but temporary backup could not be removed automatically; remove manually: ${cleanupLeftovers.join(', ')}\n`
    );
  }
}
