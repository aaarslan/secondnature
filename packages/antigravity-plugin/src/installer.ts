import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertCreatableDirectoryPath,
  isRegularDirectoryNoFollow,
  readJsonFile,
  removeEmptyDirectoryIfUnused
} from '#plugin-shared/fs.js';
import {
  DirectoryInspection as SharedDirectoryInspection,
  executeTransactionalPluginSwap,
  findLeftoverRecoveryPaths as findSharedLeftoverRecoveryPaths,
  inspectExistingPluginDir as inspectSharedPluginDir
} from '#plugin-shared/install.js';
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
  UninstallOptions,
  UninstallResult,
  UpgradeOptions,
  UpgradeResult
} from './types.js';
import {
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

type DirectoryInspection = SharedDirectoryInspection<InstallRecord>;

function inspectExistingPluginDir(dirPath: string): DirectoryInspection {
  return inspectSharedPluginDir<InstallRecord>(dirPath, {
    expectedHost: 'antigravity',
    pluginName: PLUGIN_NAME,
    installRecordFilename: INSTALL_RECORD_FILENAME
  });
}

function findLeftoverRecoveryPaths(parentDirs: string[]): string[] {
  return findSharedLeftoverRecoveryPaths(parentDirs, PLUGIN_NAME);
}

function replacePluginDirectoryAtomically(
  sourceBundleDir: string,
  targetPluginDir: string,
  record: InstallRecord,
  onAfterSwap?: () => void
): void {
  executeTransactionalPluginSwap({
    sourceBundleDir,
    targetPluginDir,
    pluginName: PLUGIN_NAME,
    installRecordFilename: INSTALL_RECORD_FILENAME,
    warningPrefix: 'secondnature-antigravity',
    initialRecord: record,
    onAfterSwap: onAfterSwap ? () => onAfterSwap() : undefined
  });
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
