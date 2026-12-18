import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type SupportedHost = 'codex' | 'antigravity';
export type HostSelector = SupportedHost | 'all' | 'auto';
export type UnifiedScope = 'personal' | 'project';

export interface HostDetectionEntry {
  host: SupportedHost;
  detected: boolean;
  reasons: string[];
  binaryPath: string | null;
  personalPluginInstalled: boolean;
  projectPluginInstalled: boolean;
}

export interface EnvironmentDetection {
  nodeVersion: string;
  nodeMajor: number;
  nodeSupported: boolean;
  platform: NodeJS.Platform;
  homeDir: string;
  targetDir: string;
  hosts: Record<SupportedHost, HostDetectionEntry>;
  detectedHosts: SupportedHost[];
}

function findBinaryOnPath(binaryName: string, envPath?: string): string | null {
  const pathValue = envPath ?? process.env.PATH ?? '';
  if (!pathValue) {
    return null;
  }
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter((e) => e.length > 0)
      : [''];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    for (const ext of exts) {
      const candidate = path.join(dir, `${binaryName}${ext}`);
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) {
          continue;
        }
        if (process.platform !== 'win32') {
          fs.accessSync(candidate, fs.constants.X_OK);
        }
        return candidate;
      } catch {}
    }
  }
  return null;
}

function directoryExists(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function fileExists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function sharedPluginMode(rootDir: string): 'personal' | 'repo' | 'workspace' | undefined {
  const recordPath = path.join(rootDir, '.agents', 'plugins', 'secondnature', '.secondnature-install.json');
  try {
    const stat = fs.lstatSync(recordPath);
    if (!stat.isFile() || stat.size > 1024 * 1024) {
      return undefined;
    }
    const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    if (record?.pluginName !== 'secondnature') {
      return undefined;
    }
    if (record.mode === 'repo' || record.mode === 'personal') {
      const legacy = record.host === undefined && typeof record.marketplaceName === 'string' && record.marketplaceName.trim();
      if (record.host === 'codex' || legacy) {
        return record.mode;
      }
    } else if (record.mode === 'workspace') {
      const legacy = record.host === undefined && typeof record.pluginsDir === 'string' && record.pluginsDir.trim();
      if (record.host === 'antigravity' || legacy) {
        return record.mode;
      }
    }
  } catch {}
  return undefined;
}

export function detectEnvironment(options: {
  homeDir?: string;
  targetDir?: string;
  envPath?: string;
  checkMacApps?: boolean;
} = {}): EnvironmentDetection {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const targetDir = path.resolve(options.targetDir ?? process.cwd());
  const nodeVersion = process.versions.node;
  const nodeMajor = Number.parseInt(nodeVersion.split('.')[0] ?? '0', 10) || 0;
  const checkMacApps = options.checkMacApps ?? (process.platform === 'darwin' && options.homeDir === undefined);
  const homePluginMode = sharedPluginMode(homeDir);
  const targetPluginMode = targetDir === homeDir ? homePluginMode : sharedPluginMode(targetDir);

  const codexBin = findBinaryOnPath('codex', options.envPath);
  const codexReasons: string[] = [];
  if (codexBin) {
    codexReasons.push(`codex CLI on PATH (${codexBin})`);
  }
  if (directoryExists(path.join(homeDir, '.codex'))) {
    codexReasons.push('~/.codex directory found');
  }
  if (homePluginMode !== 'workspace' && directoryExists(path.join(homeDir, '.agents', 'plugins'))) {
    codexReasons.push('~/.agents/plugins directory found');
  }
  if (checkMacApps && directoryExists('/Applications/Codex.app')) {
    codexReasons.push('/Applications/Codex.app found');
  }
  const codexPersonalInstalled = homePluginMode === 'personal';
  const codexProjectInstalled = targetPluginMode === 'repo' || fileExists(
    path.join(targetDir, '.codex', 'plugins', 'secondnature', '.secondnature-install.json')
  );

  const agyBin = findBinaryOnPath('agy', options.envPath);
  const agyReasons: string[] = [];
  if (agyBin) {
    agyReasons.push(`agy CLI on PATH (${agyBin})`);
  }
  if (directoryExists(path.join(homeDir, '.gemini', 'config', 'plugins'))) {
    agyReasons.push('~/.gemini/config/plugins directory found');
  }
  if (directoryExists(path.join(homeDir, '.gemini', 'antigravity'))) {
    agyReasons.push('~/.gemini/antigravity directory found');
  }
  if (checkMacApps && directoryExists('/Applications/Antigravity.app')) {
    agyReasons.push('/Applications/Antigravity.app found');
  }
  const agyPersonalInstalled = fileExists(
    path.join(homeDir, '.gemini', 'config', 'plugins', 'secondnature', '.secondnature-install.json')
  );
  const agyProjectInstalled = targetPluginMode === 'workspace';

  const hosts: Record<SupportedHost, HostDetectionEntry> = {
    codex: {
      host: 'codex',
      detected: codexReasons.length > 0 || codexPersonalInstalled || codexProjectInstalled,
      reasons: codexReasons,
      binaryPath: codexBin,
      personalPluginInstalled: codexPersonalInstalled,
      projectPluginInstalled: codexProjectInstalled
    },
    antigravity: {
      host: 'antigravity',
      detected: agyReasons.length > 0 || agyPersonalInstalled || agyProjectInstalled,
      reasons: agyReasons,
      binaryPath: agyBin,
      personalPluginInstalled: agyPersonalInstalled,
      projectPluginInstalled: agyProjectInstalled
    }
  };

  const detectedHosts: SupportedHost[] = [];
  if (hosts.codex.detected) {
    detectedHosts.push('codex');
  }
  if (hosts.antigravity.detected) {
    detectedHosts.push('antigravity');
  }

  return {
    nodeVersion,
    nodeMajor,
    nodeSupported: nodeMajor >= 22,
    platform: process.platform,
    homeDir,
    targetDir,
    hosts,
    detectedHosts
  };
}
