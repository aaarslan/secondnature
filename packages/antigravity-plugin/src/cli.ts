#!/usr/bin/env node
import os from 'node:os';
import { formatBytes, getStringFlag, parsePluginCliArgs } from '#plugin-shared/cli.js';
import { buildAntigravityBundle, findPackagedBundleRoot } from './bundle.js';
import {
  installAntigravityPlugin,
  runDoctor,
  uninstallAntigravityPlugin,
  upgradeAntigravityPlugin
} from './installer.js';
import { InstallMode } from './types.js';

const BOOLEAN_FLAGS = new Set(['no-agy-validate', 'json', 'help']);
const TARGET_FLAGS = ['mode', 'target-dir', 'plugins-dir', 'json', 'help'];
const VALIDATION_FLAGS = ['agy-bin', 'no-agy-validate'];
const INSTALL_FLAGS = [...TARGET_FLAGS, ...VALIDATION_FLAGS, 'bundle-dir'];
const COMMAND_ALLOWED_FLAGS = {
  build: ['output', 'output-dir', 'core-dir', 'methodology-dir', 'assets-dir', 'version', ...VALIDATION_FLAGS, 'json', 'help'],
  install: INSTALL_FLAGS,
  upgrade: INSTALL_FLAGS,
  uninstall: TARGET_FLAGS,
  doctor: [...TARGET_FLAGS, ...VALIDATION_FLAGS, 'plugin-dir'],
  help: ['help']
};

function parseCliArgs(argv: string[]) {
  const parsed = parsePluginCliArgs(argv, {
    cliName: 'secondnature-antigravity',
    booleanFlags: BOOLEAN_FLAGS,
    commandAllowedFlags: COMMAND_ALLOWED_FLAGS
  });
  if (
    parsed.command === 'doctor' &&
    'plugin-dir' in parsed.flags &&
    ('mode' in parsed.flags || 'target-dir' in parsed.flags || 'plugins-dir' in parsed.flags)
  ) {
    throw new Error(
      'Conflicting options: --plugin-dir cannot be combined with --mode, --target-dir, or --plugins-dir.'
    );
  }
  if ('plugins-dir' in parsed.flags && 'target-dir' in parsed.flags) {
    throw new Error('Conflicting options: --plugins-dir cannot be combined with --target-dir.');
  }
  if ('agy-bin' in parsed.flags && parsed.flags['no-agy-validate'] === true) {
    throw new Error('Conflicting options: --agy-bin cannot be combined with --no-agy-validate.');
  }
  return parsed;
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
    '  --target-dir <dir>           Override home directory (global) or repository root (workspace)',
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

function main(): void {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const asJson = flags.json === true;
  const skipAgyValidate = flags['no-agy-validate'] === true;
  const agyBinary = getStringFlag(flags, 'agy-bin');
  const runAgyValidate = skipAgyValidate ? false : agyBinary ? true : undefined;

  if (command === undefined || command === 'help' || flags.help === true) {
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
        ...(report.recoveryPaths && report.recoveryPaths.length > 0
          ? [`  Recovery paths found: ${report.recoveryPaths.join(', ')}`]
          : []),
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
      if (report.status === 'available') {
        lines.push('Recommended Permissions:');
        lines.push('  - Grant mcp(secondnature_secondnature/*) via /permissions to prevent 60s subagent MCP prompt timeouts.');
        const nodeManagerRule = detectNodeManagerReadRule(process.execPath, os.homedir());
        if (nodeManagerRule) {
          lines.push(`  - Grant ${nodeManagerRule} via /permissions so sandboxed subagents can run node.`);
        }
      }
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (report.status !== 'available') {
      process.exitCode = 1;
    }
  }
}

function detectNodeManagerReadRule(execPath: string, homeDir: string): string | undefined {
  const normalizedExec = execPath.replace(/\\/g, '/');
  const normalizedHome = homeDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const managers = [
    '.local/share/mise',
    '.nvm',
    '.asdf',
    '.fnm',
    '.volta'
  ];
  for (const rel of managers) {
    const absPrefix = `${normalizedHome}/${rel}`;
    if (normalizedExec === absPrefix || normalizedExec.startsWith(`${absPrefix}/`)) {
      return `read_file(~/${rel}/*)`;
    }
  }
  return undefined;
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`secondnature-antigravity error: ${message}\n`);
  process.exit(1);
}
