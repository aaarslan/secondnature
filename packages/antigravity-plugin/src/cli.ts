#!/usr/bin/env node
import { buildAntigravityBundle, findPackagedBundleRoot } from './bundle.js';
import {
  installAntigravityPlugin,
  runDoctor,
  uninstallAntigravityPlugin,
  upgradeAntigravityPlugin
} from './installer.js';
import { InstallMode } from './types.js';

interface ParsedArgs {
  command?: string;
  flags: Record<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set(['no-agy-validate', 'json', 'help']);

function parseCliArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  let command: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (!token.startsWith('--')) {
      if (!command) {
        command = token;
      }
      continue;
    }

    const eqIdx = token.indexOf('=');
    if (eqIdx > 2) {
      const key = token.slice(2, eqIdx);
      const value = token.slice(eqIdx + 1);
      flags[key] = value;
      continue;
    }

    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`Missing value for option --${key}`);
    }
    flags[key] = next;
    i += 1;
  }

  return { command, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function getBooleanFlag(flags: Record<string, string | boolean>, ...keys: string[]): boolean {
  for (const key of keys) {
    const value = flags[key];
    if (value === true || value === 'true') {
      return true;
    }
  }
  return false;
}

function parseMode(flags: Record<string, string | boolean>): InstallMode {
  const raw = getStringFlag(flags, 'mode') ?? 'global';
  if (raw !== 'global' && raw !== 'workspace') {
    throw new Error(`Invalid --mode "${raw}". Expected "global" or "workspace".`);
  }
  return raw;
}

function printUsage(): void {
  const text = [
    'Usage: secondnature-antigravity <command> [options]',
    '',
    'Commands:',
    '  build      Assemble self-contained Antigravity plugin at dist/bundle/secondnature (source checkout only)',
    '  install    Install Secondnature into global (~/.gemini/config/plugins) or workspace (.agents/plugins)',
    '  upgrade    Upgrade an existing Secondnature install preserving unrelated plugins and private data',
    '  uninstall  Remove Secondnature plugin files while preserving unrelated plugins and project state',
    '  doctor     Inspect an installed Antigravity plugin or standalone bundle directory',
    '',
    'Common options:',
    '  --mode <global|workspace>    Install scope (default: global)',
    '  --target-dir <dir>           Override home/plugins-parent (global) or repository root (workspace)',
    '  --plugins-dir <dir>          Explicit parent plugins/ directory override',
    '  --bundle-dir <dir>           Path to built or extracted secondnature plugin bundle',
    '  --output <dir>               Output parent directory for build command',
    '  --plugin-dir <dir>           Inspect a standalone plugin directory with doctor',
    '  --agy-bin <path>             Explicit path to agy CLI binary for strict validation',
    '  --no-agy-validate            Skip optional agy plugin validate --strict check',
    '  --json                       Print machine-readable JSON output'
  ].join('\n');
  process.stdout.write(`${text}\n`);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function main(): void {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const asJson = getBooleanFlag(flags, 'json');
  const skipAgyValidate = getBooleanFlag(flags, 'no-agy-validate');
  const runAgyValidate = skipAgyValidate ? false : undefined;
  const agyBinary = getStringFlag(flags, 'agy-bin');

  if (!command || command === 'help' || getBooleanFlag(flags, 'help')) {
    printUsage();
    return;
  }

  if (command === 'build') {
    if (findPackagedBundleRoot()) {
      throw new Error(
        'The "build" command requires a Secondnature source checkout. From an extracted release archive, use "install", "upgrade", "uninstall", or "doctor".'
      );
    }
    const result = buildAntigravityBundle({
      outputDir: getStringFlag(flags, 'output') ?? getStringFlag(flags, 'output-dir'),
      coreDir: getStringFlag(flags, 'core-dir'),
      methodologyDir: getStringFlag(flags, 'methodology-dir'),
      assetsDir: getStringFlag(flags, 'assets-dir'),
      version: getStringFlag(flags, 'version'),
      runAgyValidate,
      agyBinary
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      [
        `Built Secondnature Antigravity plugin bundle v${result.version}`,
        `  Plugin dir:       ${result.pluginDir}`,
        `  Skills (${result.skills.length}):       ${result.skills.join(', ')}`,
        `  Agents (${result.agents.length}):      ${result.agents.join(', ')}`,
        `  Roles staged:     ${result.stagedReferences.roles.length}`,
        `  Rubrics staged:   ${result.stagedReferences.rubrics.length}`,
        `  Templates staged: ${result.stagedReferences.templates.length}`,
        `  Rules size:       ${result.rulesBytes} B`,
        `  Bundle size:      ${formatBytes(result.bundleSizeBytes)}`,
        'Validate with Antigravity CLI:',
        `  agy plugin validate --strict --json ${result.pluginDir}`
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'install') {
    const result = installAntigravityPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      pluginsDir: getStringFlag(flags, 'plugins-dir'),
      bundleDir: getStringFlag(flags, 'bundle-dir'),
      runAgyValidate,
      agyBinary
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      [
        `Installed Secondnature v${result.version} (${result.mode} Antigravity plugin)`,
        `  Plugin dir: ${result.pluginDir}`,
        ...(result.preservedPlugins.length > 0
          ? [`  Preserved plugins: ${result.preservedPlugins.join(', ')}`]
          : []),
        '  ~/.gemini/config/config.json was not modified.',
        `  Manage in Antigravity Customizations: ${result.customizationLink}`
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'upgrade') {
    const result = upgradeAntigravityPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      pluginsDir: getStringFlag(flags, 'plugins-dir'),
      bundleDir: getStringFlag(flags, 'bundle-dir'),
      runAgyValidate,
      agyBinary
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      [
        `Upgraded Secondnature ${result.previousVersion ?? '(unknown)'} -> v${result.version} (${result.mode} Antigravity plugin)`,
        `  Plugin dir: ${result.pluginDir}`,
        ...(result.preservedPlugins.length > 0
          ? [`  Preserved plugins: ${result.preservedPlugins.join(', ')}`]
          : []),
        '  Unrelated plugins, ~/.gemini/config/config.json, SECONDNATURE.md, and private project records left untouched.',
        `  Manage in Antigravity Customizations: ${result.customizationLink}`
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'uninstall') {
    const result = uninstallAntigravityPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      pluginsDir: getStringFlag(flags, 'plugins-dir')
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      [
        `Uninstalled Secondnature (${result.mode} Antigravity plugin)`,
        `  Plugin removed: ${result.removedPlugin ? 'yes' : 'not present'}`,
        `  Plugin dir:     ${result.pluginDir}`,
        ...(result.preservedPlugins.length > 0
          ? [`  Preserved plugins: ${result.preservedPlugins.join(', ')}`]
          : []),
        '  Unrelated plugins, ~/.gemini/config/config.json, SECONDNATURE.md, and private project records left untouched.'
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'doctor') {
    const pluginDir = getStringFlag(flags, 'plugin-dir');
    const report = runDoctor({
      mode: pluginDir ? undefined : parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      pluginsDir: getStringFlag(flags, 'plugins-dir'),
      pluginDir,
      runAgyValidate,
      agyBinary
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const lines = [
        `Secondnature Antigravity Doctor Status: ${report.status}`,
        `  Plugin dir:  ${report.pluginDir}`,
        `  Manage link: ${report.customizationLink}`,
        ...(report.version ? [`  Version:     ${report.version}`] : []),
        `  Skills (${report.skills.length}):  ${report.skills.join(', ') || '(none)'}`,
        `  Agents (${report.agents.length}): ${report.agents.join(', ') || '(none)'}`,
        ...(report.rulesBytes !== undefined ? [`  Rules size:  ${report.rulesBytes} B`] : []),
        'Checks:'
      ];
      for (const check of report.checks) {
        lines.push(`  [${check.passed ? 'PASS' : 'FAIL'}] ${check.name}: ${check.detail}`);
      }
      if (report.issues.length > 0) {
        lines.push('Issues:');
        for (const issue of report.issues) {
          lines.push(`  - ${issue}`);
        }
      }
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (report.status !== 'available') {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown command "${command}". Run "secondnature-antigravity help" for usage.`);
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`secondnature-antigravity error: ${message}\n`);
  process.exit(1);
}
