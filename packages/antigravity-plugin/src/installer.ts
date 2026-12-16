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
  UninstallOptions,
  UninstallResult,
  UpgradeOptions,
  UpgradeResult
} from './types.js';
import { atomicWriteFile, readJsonFile, validateAntigravityBundle } from './validation.js';

export interface AntigravityInstallLayout {
  mode: InstallMode;
  targetDir: string;
  pluginsDir: string;
  pluginDir: string;
  pluginDirName: string;
  customizationLink: string;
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
  let resolvedTarget: string;
  let resolvedPluginsDir: string;

  if (pluginsDir) {
    resolvedPluginsDir = path.resolve(pluginsDir);
    resolvedTarget = path.resolve(targetDir ?? resolvedPluginsDir);
  } else if (mode === 'global') {
    if (!targetDir) {
      resolvedTarget = path.resolve(os.homedir());
      resolvedPluginsDir = path.join(resolvedTarget, '.gemini', 'config', 'plugins');
    } else {
      resolvedTarget = path.resolve(targetDir);
      if (path.basename(resolvedTarget) === 'plugins') {
        resolvedPluginsDir = resolvedTarget;
      } else {
        resolvedPluginsDir = path.join(resolvedTarget, '.gemini', 'config', 'plugins');
      }
    }
  } else {
    resolvedTarget = path.resolve(targetDir ?? process.cwd());
    if (
      path.basename(resolvedTarget) === 'plugins' &&
      path.basename(path.dirname(resolvedTarget)) === '.agents'
    ) {
      resolvedPluginsDir = resolvedTarget;
    } else {
      resolvedPluginsDir = path.join(resolvedTarget, '.agents', 'plugins');
    }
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

function listOtherPlugins(pluginsDir: string): string[] {
  if (!fs.existsSync(pluginsDir) || !fs.statSync(pluginsDir).isDirectory()) {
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
    if (movedExistingToBackup) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (error) {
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

function removeEmptyDirectoryIfUnused(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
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
      `Plugin bundle directory not found at ${bundleDir}. Run "secondnature-antigravity build" first.`
    );
  }

  const validation = validateAntigravityBundle(bundleDir, {
    runAgyValidate: options.runAgyValidate,
    agyBinary: options.agyBinary
  });
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to install invalid Antigravity plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  const existingRecord = readInstallRecord(layout.pluginDir);
  const preservedPlugins = listOtherPlugins(layout.pluginsDir);

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir);

  const now = new Date().toISOString();
  writeInstallRecord(layout.pluginDir, {
    pluginName: PLUGIN_NAME,
    version: validation.version,
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now
  });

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

export function upgradeAntigravityPlugin(options: UpgradeOptions): UpgradeResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir, options.pluginsDir);
  const bundleDir = path.resolve(options.bundleDir ?? getDefaultBundlePluginDir());

  if (!fs.existsSync(layout.pluginDir)) {
    throw new Error(
      `Secondnature plugin is not installed at ${layout.pluginDir}. Run "install" instead of "upgrade".`
    );
  }
  if (!fs.existsSync(bundleDir)) {
    throw new Error(
      `Plugin bundle directory not found at ${bundleDir}. Run "secondnature-antigravity build" first.`
    );
  }

  const validation = validateAntigravityBundle(bundleDir, {
    runAgyValidate: options.runAgyValidate,
    agyBinary: options.agyBinary
  });
  if (!validation.valid || !validation.version) {
    throw new Error(`Refusing to upgrade with invalid Antigravity plugin bundle:\n- ${validation.issues.join('\n- ')}`);
  }

  const existingRecord = readInstallRecord(layout.pluginDir);
  let previousVersion = existingRecord?.version;
  if (!previousVersion) {
    const prevManifestPath = path.join(layout.pluginDir, 'plugin.json');
    if (fs.existsSync(prevManifestPath)) {
      try {
        const prevManifest = readJsonFile<{ version?: string }>(prevManifestPath);
        previousVersion = prevManifest.version;
      } catch {}
    }
  }

  const preservedPlugins = listOtherPlugins(layout.pluginsDir);

  replacePluginDirectoryAtomically(bundleDir, layout.pluginDir);

  const now = new Date().toISOString();
  writeInstallRecord(layout.pluginDir, {
    pluginName: PLUGIN_NAME,
    version: validation.version,
    mode: layout.mode,
    targetDir: layout.targetDir,
    pluginsDir: layout.pluginsDir,
    pluginDir: layout.pluginDir,
    installedAt: existingRecord?.installedAt ?? now,
    updatedAt: now
  });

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
    preservedPlugins
  };
}

export function uninstallAntigravityPlugin(options: UninstallOptions): UninstallResult {
  const layout = resolveInstallLayout(options.mode, options.targetDir, options.pluginsDir);
  const preservedPlugins = listOtherPlugins(layout.pluginsDir);

  let removedPlugin = false;
  if (fs.existsSync(layout.pluginDir)) {
    fs.rmSync(layout.pluginDir, { recursive: true, force: true });
    removedPlugin = true;
  }

  if (layout.mode === 'workspace') {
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
    const { pluginDirName, customizationLink } = formatCustomizationLink(resolvedPluginDir);
    if (!fs.existsSync(resolvedPluginDir)) {
      return {
        status: 'unavailable',
        pluginDir: resolvedPluginDir,
        pluginDirName,
        customizationLink,
        skills: [],
        agents: [],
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

    const validation = validateAntigravityBundle(resolvedPluginDir, {
      runAgyValidate: options.runAgyValidate,
      agyBinary: options.agyBinary
    });
    return {
      status: validation.issues.length === 0 ? 'available' : 'issues',
      pluginDir: resolvedPluginDir,
      pluginDirName,
      customizationLink,
      version: validation.version,
      skills: validation.skills,
      agents: validation.agents,
      rulesBytes: validation.rulesBytes,
      mcpServerCommand: validation.mcpServerCommand,
      checks: validation.checks,
      issues: validation.issues
    };
  }

  const mode: InstallMode = options.mode ?? 'global';
  const layout = resolveInstallLayout(mode, options.targetDir, options.pluginsDir);

  if (!fs.existsSync(layout.pluginDir)) {
    return {
      status: 'unavailable',
      mode,
      targetDir: layout.targetDir,
      pluginsDir: layout.pluginsDir,
      pluginDir: layout.pluginDir,
      pluginDirName: layout.pluginDirName,
      customizationLink: layout.customizationLink,
      skills: [],
      agents: [],
      checks: [
        {
          name: 'installation-presence',
          passed: false,
          detail: `Secondnature is not installed at ${layout.pluginDir}`
        }
      ],
      issues: []
    };
  }

  const validation = validateAntigravityBundle(layout.pluginDir, {
    runAgyValidate: options.runAgyValidate,
    agyBinary: options.agyBinary
  });
  const checks: DoctorCheck[] = [...validation.checks];
  const issues: string[] = [...validation.issues];

  const recordPath = path.join(layout.pluginDir, INSTALL_RECORD_FILENAME);
  if (fs.existsSync(recordPath)) {
    try {
      const record = readJsonFile<InstallRecord>(recordPath);
      if (record.pluginName !== PLUGIN_NAME) {
        const detail = `${INSTALL_RECORD_FILENAME} pluginName "${record.pluginName}" does not match "${PLUGIN_NAME}"`;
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
          detail: `${INSTALL_RECORD_FILENAME} verified (mode=${record.mode}, version=${record.version})`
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
    checks,
    issues
  };
}
