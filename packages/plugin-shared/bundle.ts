import fs from 'node:fs';
import path from 'node:path';
import { isPathInside, readJsonFile } from './fs.js';

interface PackageJsonLite {
  dependencies?: Record<string, string>;
}

const SKIPPED_DEP_DIRS = new Set(['test', 'tests', '__tests__', 'docs', 'doc', 'examples', 'example', '.github']);

const STDIO_RUNTIME_ROOT_PACKAGES = [
  '@modelcontextprotocol/sdk',
  'zod',
  'zod-to-json-schema',
  'ajv',
  'ajv-formats',
  'saxes',
  'xmlchars'
] as const;

const V1_CORE_DIST_MODULES = [
  'audit.js',
  'mcp-apps.js',
  'mcp-apps-assets.js',
  'cli.js',
  'server.js',
  'engine.js',
  'engine-inputs.js',
  'engine-state.js',
  'lifecycle.js',
  'planning.js',
  'execution.js',
  'verification.js',
  'evidence.js',
  'carryover.js',
  'privacy.js',
  'receipt.js',
  'hygiene.js',
  'storage.js',
  'config.js',
  'types.js',
  'index.js'
] as const;

const V2_EXTRA_CORE_DIST_MODULES = [
  'comment-scanner.js',
  'git-workspace.js',
  'snapshot.js',
  'preview.js',
  'delivery-evaluation.js'
] as const;

const REQUIRED_SERVER_DIST_MODULES = [
  ...V1_CORE_DIST_MODULES,
  ...V2_EXTRA_CORE_DIST_MODULES
] as const;

const XML_PACKAGES = ['saxes', 'xmlchars'] as const;

const REQUIRED_SERVER_DEP_PACKAGES = [
  '@modelcontextprotocol/sdk',
  'zod',
  'zod-to-json-schema',
  'ajv',
  'ajv-formats'
] as const;

export const SHARED_CLI_MODULES = [
  'fs.js',
  'markdown.js',
  'bundle.js',
  'mcp-probe.js',
  'install.js',
  'cli.js'
] as const;

function resolveNodePackageDir(startDir: string, packageName: string): string {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    const candidate = path.join(current, 'node_modules', packageName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return fs.realpathSync(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error(`Unable to resolve runtime dependency "${packageName}" from ${startDir}`);
}

function copyFilteredPackage(sourceDir: string, targetDir: string, isMcpSdk: boolean): void {
  const walk = (src: string, dst: string, relBase: string): void => {
    fs.mkdirSync(dst, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DEP_DIRS.has(entry.name)) {
          continue;
        }
        if (isMcpSdk && (rel === 'dist/cjs' || rel === 'src')) {
          continue;
        }
        walk(srcPath, dstPath, rel);
      } else if (entry.isFile()) {
        if (
          entry.name.endsWith('.ts') ||
          entry.name.endsWith('.d.mts') ||
          entry.name.endsWith('.d.cts') ||
          entry.name.endsWith('.map')
        ) {
          continue;
        }
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  };
  walk(sourceDir, targetDir, '');
}

export function stageCoreServer(coreDir: string, serverDir: string, version: string): string[] {
  const coreDistDir = path.join(coreDir, 'dist');
  const coreCliPath = path.join(coreDistDir, 'cli.js');
  if (!fs.existsSync(coreCliPath)) {
    throw new Error(
      `Missing compiled secondnature-core entrypoint at ${coreCliPath}. Run "npm --workspace=@secondnature/core run build" first.`
    );
  }

  const targetDistDir = path.join(serverDir, 'dist');
  fs.mkdirSync(targetDistDir, { recursive: true });
  for (const entry of fs.readdirSync(coreDistDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) {
      continue;
    }
    const src = path.join(coreDistDir, entry.name);
    const dst = path.join(targetDistDir, entry.name);
    fs.copyFileSync(src, dst);
    if (entry.name === 'cli.js') {
      fs.chmodSync(dst, 0o755);
    }
  }

  const serverPackageJson = {
    name: 'secondnature-core-runtime',
    version,
    runtimeLayoutVersion: 2,
    private: true,
    type: 'module'
  };
  fs.writeFileSync(
    path.join(serverDir, 'package.json'),
    `${JSON.stringify(serverPackageJson, null, 2)}\n`,
    'utf8'
  );

  const queue: string[] = [...STDIO_RUNTIME_ROOT_PACKAGES];
  const bundled = new Set<string>();
  const targetNodeModules = path.join(serverDir, 'node_modules');
  fs.mkdirSync(targetNodeModules, { recursive: true });

  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (!pkgName || bundled.has(pkgName)) {
      continue;
    }
    const resolvedDir = resolveNodePackageDir(coreDir, pkgName);
    bundled.add(pkgName);
    const destDir = path.join(targetNodeModules, pkgName);
    copyFilteredPackage(resolvedDir, destDir, pkgName === '@modelcontextprotocol/sdk');

    if (pkgName !== '@modelcontextprotocol/sdk') {
      const pkgMeta = readJsonFile<PackageJsonLite>(path.join(resolvedDir, 'package.json'));
      for (const depName of Object.keys(pkgMeta.dependencies ?? {})) {
        if (!bundled.has(depName)) {
          queue.push(depName);
        }
      }
    }
  }

  return [...bundled].sort();
}

export function stageBundleCli(options: {
  packageRoot: string;
  stagedPluginDir: string;
  version: string;
  cliPackageName: string;
  workspaceName: string;
  hostLabel: string;
  requiredModules: readonly string[];
}): void {
  const distDir = path.join(options.packageRoot, 'dist');
  const cliTargetDir = path.join(options.stagedPluginDir, 'cli');
  const sharedSourceDir = path.join(distDir, 'shared');
  const sharedTargetDir = path.join(cliTargetDir, 'shared');
  fs.mkdirSync(sharedTargetDir, { recursive: true });

  for (const filename of options.requiredModules) {
    const src = path.join(distDir, filename);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      throw new Error(
        `Missing compiled ${options.hostLabel} CLI module at ${src}. Run "npm --workspace=${options.workspaceName} run build" first.`
      );
    }
    const dst = path.join(cliTargetDir, filename);
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, filename === 'cli.js' ? 0o755 : 0o644);
  }

  for (const sharedFile of SHARED_CLI_MODULES) {
    const src = path.join(sharedSourceDir, sharedFile);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      throw new Error(
        `Missing compiled shared CLI module at ${src}. Run "npm --workspace=${options.workspaceName} run build" first.`
      );
    }
    const dst = path.join(sharedTargetDir, sharedFile);
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o644);
  }

  const cliPackageJson = {
    name: options.cliPackageName,
    version: options.version,
    private: true,
    type: 'module',
    imports: {
      '#plugin-shared/*.js': './shared/*.js'
    }
  };
  fs.writeFileSync(
    path.join(cliTargetDir, 'package.json'),
    `${JSON.stringify(cliPackageJson, null, 2)}\n`,
    'utf8'
  );
}

export function validateBundledServerRuntime(options: {
  resolvedPluginDir: string;
  scriptArg: string | undefined;
  version: string | undefined;
  treeIntegrityErrors: string[];
  configFileName: string;
  checkName: string;
  hasValidMcpConfig: boolean;
  recordCheck: (name: string, passed: boolean, detail: string) => void;
}): { expectsV2Cli: boolean } {
  if (!options.hasValidMcpConfig) {
    options.recordCheck(
      options.checkName,
      false,
      `Cannot verify MCP server runtime without valid ${options.configFileName}`
    );
    return { expectsV2Cli: false };
  }

  const runtimeErrors: string[] = [];
  const realPluginDir = fs.realpathSync(options.resolvedPluginDir);
  const checkTrustedRegularFile = (filePath: string, label: string, requireNonEmpty = true): void => {
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(filePath);
    } catch {
      runtimeErrors.push(`Missing ${label}`);
      return;
    }
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      runtimeErrors.push(`Untrusted or non-regular ${label} (symbolic links are not permitted)`);
      return;
    }
    if (requireNonEmpty && lstat.size === 0) {
      runtimeErrors.push(`Empty ${label}`);
      return;
    }
    const realFile = fs.realpathSync(filePath);
    if (!isPathInside(realPluginDir, realFile)) {
      runtimeErrors.push(`${label} escapes plugin root`);
    }
  };

  if (!options.scriptArg) {
    runtimeErrors.push('MCP server entrypoint missing: (none)');
  } else if (!isPathInside(options.resolvedPluginDir, options.scriptArg)) {
    runtimeErrors.push(`MCP server entrypoint escapes plugin root: ${options.scriptArg}`);
  } else {
    checkTrustedRegularFile(
      options.scriptArg,
      `MCP server entrypoint ${path.relative(options.resolvedPluginDir, options.scriptArg)}`
    );
  }

  const serverDir = path.join(options.resolvedPluginDir, 'server');
  const serverDistDir = path.join(serverDir, 'dist');
  const serverPackage = path.join(serverDir, 'package.json');
  checkTrustedRegularFile(serverPackage, 'bundled server/package.json');

  let serverPkg: Record<string, unknown> | undefined;
  if (runtimeErrors.length === 0 && options.treeIntegrityErrors.length === 0) {
    try {
      const parsed = readJsonFile<unknown>(serverPackage);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        runtimeErrors.push('Invalid bundled server/package.json');
      } else {
        serverPkg = parsed as Record<string, unknown>;
      }
    } catch {
      runtimeErrors.push('Invalid bundled server/package.json');
    }
  }

  const originalV1 =
    serverPkg !== undefined &&
    /^1\.0\.0(?:-rc\.[12])?$/.test(options.version ?? '') &&
    serverPkg.name === 'secondnature-core-runtime' &&
    serverPkg.version === options.version &&
    serverPkg.runtimeLayoutVersion === undefined &&
    XML_PACKAGES.every((name) => !fs.existsSync(path.join(serverDir, 'node_modules', name)));

  const legacyBundle = /^0\.1\.[4-6]$/.test(options.version ?? '');
  const legacyModules =
    legacyBundle && !fs.lstatSync(path.join(serverDistDir, 'evidence.js'), { throwIfNoEntry: false });

  const serverModules: string[] = legacyModules
    ? V1_CORE_DIST_MODULES.filter((name) => !['evidence.js', 'mcp-apps.js', 'mcp-apps-assets.js'].includes(name))
    : legacyBundle || originalV1
      ? [...V1_CORE_DIST_MODULES]
      : [...REQUIRED_SERVER_DIST_MODULES];

  for (const modName of serverModules) {
    checkTrustedRegularFile(
      path.join(serverDistDir, modName),
      `compiled MCP server module server/dist/${modName}`
    );
  }

  const dependencies =
    legacyBundle || originalV1
      ? [...REQUIRED_SERVER_DEP_PACKAGES]
      : [...REQUIRED_SERVER_DEP_PACKAGES, ...XML_PACKAGES];

  for (const depName of dependencies) {
    const depPkgPath = path.join(options.resolvedPluginDir, 'server', 'node_modules', ...depName.split('/'), 'package.json');
    checkTrustedRegularFile(depPkgPath, `bundled runtime dependency ${depName}`);
  }

  if (runtimeErrors.length === 0) {
    options.recordCheck(
      options.checkName,
      true,
      `Bundled stdio MCP runtime verified (${serverModules.length} compiled modules and ${dependencies.length} dependency roots at ${path.relative(options.resolvedPluginDir, options.scriptArg!)})`
    );
  } else {
    options.recordCheck(options.checkName, false, runtimeErrors.join('; '));
  }

  const hasV2RuntimeLayout =
    typeof serverPkg?.runtimeLayoutVersion === 'number' && serverPkg.runtimeLayoutVersion >= 2;
  return { expectsV2Cli: hasV2RuntimeLayout || (!legacyBundle && !originalV1) };
}

export function validateBundledCliDir(options: {
  resolvedPluginDir: string;
  version: string | undefined;
  baseModules: readonly string[];
  v2ExtraModules?: readonly string[];
  expectsV2Cli?: boolean;
  recordCheck: (name: string, passed: boolean, detail: string) => void;
}): void {
  const cliDir = path.join(options.resolvedPluginDir, 'cli');
  const requiresBundledCli = options.version !== undefined && options.version !== '0.1.0' && options.version !== '0.1.1';
  let cliDirStat: fs.Stats | undefined;
  try {
    cliDirStat = fs.lstatSync(cliDir);
  } catch {}

  if (!cliDirStat) {
    if (requiresBundledCli) {
      options.recordCheck('bundle-cli', false, 'Missing standalone installer/doctor CLI directory at cli/');
    }
    return;
  }

  const cliErrors: string[] = [];
  const realPluginDirForCli = fs.realpathSync(options.resolvedPluginDir);
  if (cliDirStat.isSymbolicLink() || !cliDirStat.isDirectory()) {
    cliErrors.push('cli/ must be a regular directory (symbolic links are not permitted)');
  } else {
    const cliPkgPath = path.join(cliDir, 'package.json');
    let cliPkg: Record<string, unknown> | undefined;
    let cliPkgStat: fs.Stats | undefined;
    try {
      cliPkgStat = fs.lstatSync(cliPkgPath);
    } catch {}

    if (
      cliPkgStat &&
      !cliPkgStat.isSymbolicLink() &&
      cliPkgStat.isFile() &&
      cliPkgStat.size > 0 &&
      isPathInside(realPluginDirForCli, fs.realpathSync(cliPkgPath))
    ) {
      try {
        const parsed = readJsonFile<unknown>(cliPkgPath);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          cliErrors.push('Invalid bundled cli/package.json: expected a JSON object');
        } else {
          cliPkg = parsed as Record<string, unknown>;
          if (cliPkg.type !== 'module') {
            cliErrors.push('Bundled cli/package.json must set "type": "module"');
          }
        }
      } catch {
        cliErrors.push('Invalid bundled cli/package.json');
      }
    }

    const importsField = cliPkg?.imports;
    const hasImportsObject =
      typeof importsField === 'object' && importsField !== null && !Array.isArray(importsField);
    const hasSharedMapping =
      hasImportsObject && (importsField as Record<string, unknown>)['#plugin-shared/*.js'] === './shared/*.js';
    const requiresV2Modules = options.expectsV2Cli === true || hasImportsObject;

    if (requiresV2Modules && cliPkg && !hasSharedMapping) {
      cliErrors.push('Bundled cli/package.json must map "#plugin-shared/*.js" to "./shared/*.js"');
    }

    const requiredFiles: string[] = [...options.baseModules];
    if (requiresV2Modules) {
      for (const extra of options.v2ExtraModules ?? []) {
        requiredFiles.push(extra);
      }
      for (const sharedMod of SHARED_CLI_MODULES) {
        requiredFiles.push(`shared/${sharedMod}`);
      }
    }

    for (const cliMod of requiredFiles) {
      const modPath = path.join(cliDir, cliMod);
      let modStat: fs.Stats;
      try {
        modStat = fs.lstatSync(modPath);
      } catch {
        cliErrors.push(`Missing bundled CLI file at cli/${cliMod}`);
        continue;
      }
      if (modStat.isSymbolicLink() || !modStat.isFile()) {
        cliErrors.push(`Untrusted or non-regular bundled CLI file at cli/${cliMod}`);
        continue;
      }
      if (modStat.size === 0) {
        cliErrors.push(`Empty bundled CLI file at cli/${cliMod}`);
        continue;
      }
      if (!isPathInside(realPluginDirForCli, fs.realpathSync(modPath))) {
        cliErrors.push(`Bundled CLI file cli/${cliMod} escapes plugin root`);
      }
    }
  }

  if (cliErrors.length === 0) {
    options.recordCheck('bundle-cli', true, 'Standalone installer/doctor CLI verified at cli/cli.js');
  } else {
    options.recordCheck('bundle-cli', false, cliErrors.join('; '));
  }
}
