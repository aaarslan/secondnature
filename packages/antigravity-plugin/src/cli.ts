#!/usr/bin/env node
import os from 'node:os';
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

const KNOWN_COMMANDS = new Set(['build', 'install', 'upgrade', 'uninstall', 'doctor', 'help']);
const BOOLEAN_FLAGS = new Set(['no-agy-validate', 'json', 'help']);
const VALUE_FLAGS = new Set([
  'mode',
  'target-dir',
  'plugins-dir',
  'bundle-dir',
  'output',
  'output-dir',
  'core-dir',
  'methodology-dir',
  'assets-dir',
  'version',
  'plugin-dir',
  'agy-bin'
]);

const COMMAND_ALLOWED_FLAGS: Record<string, Set<string>> = {
  build: new Set([
    'output',
    'output-dir',
    'core-dir',
    'methodology-dir',
    'assets-dir',
    'version',
    'agy-bin',
    'no-agy-validate',
    'json',
    'help'
  ]),
  install: new Set([
    'mode',
    'target-dir',
    'plugins-dir',
    'bundle-dir',
    'agy-bin',
    'no-agy-validate',
    'json',
    'help'
  ]),
  upgrade: new Set([
    'mode',
    'target-dir',
    'plugins-dir',
    'bundle-dir',
    'agy-bin',
    'no-agy-validate',
    'json',
    'help'
  ]),
  uninstall: new Set(['mode', 'target-dir', 'plugins-dir', 'json', 'help']),
  doctor: new Set([
    'mode',
    'target-dir',
    'plugins-dir',
    'plugin-dir',
    'agy-bin',
    'no-agy-validate',
    'json',
    'help'
  ]),
  help: new Set(['help'])
};

function parseCliArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  let command: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (token === '-h') {
      if ('help' in flags) {
        throw new Error('Duplicate option --help');
      }
      flags.help = true;
      continue;
    }
    if (token === '--') {
      throw new Error('Unexpected "--" delimiter; positional arguments are not supported.');
    }
    if (token.startsWith('-') && !token.startsWith('--')) {
      throw new Error(`Unknown option "${token}". Use full "--" flags or run "secondnature-antigravity help".`);
    }
    if (!token.startsWith('--')) {
      if (command === undefined) {
        command = token;
        continue;
      }
      throw new Error(`Unexpected positional argument "${token}" for command "${command}".`);
    }

    const eqIdx = token.indexOf('=');
    const key = eqIdx > 2 ? token.slice(2, eqIdx) : token.slice(2);
    if (!key) {
      throw new Error(`Invalid empty option "${token}".`);
    }
    if (!BOOLEAN_FLAGS.has(key) && !VALUE_FLAGS.has(key)) {
      throw new Error(`Unknown option --${key}. Run "secondnature-antigravity help" for valid options.`);
    }
    if (key in flags) {
      throw new Error(`Duplicate option --${key}. Specify each option at most once.`);
    }

    if (BOOLEAN_FLAGS.has(key)) {
      if (eqIdx > 2) {
        const rawVal = token.slice(eqIdx + 1).trim().toLowerCase();
        if (rawVal === 'true') {
          flags[key] = true;
        } else if (rawVal === 'false') {
          flags[key] = false;
        } else {
          throw new Error(`Invalid boolean value "${token.slice(eqIdx + 1)}" for option --${key}. Expected true or false.`);
        }
      } else {
        flags[key] = true;
      }
      continue;
    }

    if (eqIdx > 2) {
      const value = token.slice(eqIdx + 1);
      if (!value.trim()) {
        throw new Error(`Missing value for option --${key}`);
      }
      flags[key] = value;
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('-') || !next.trim()) {
      throw new Error(`Missing value for option --${key}`);
    }
    flags[key] = next;
    i += 1;
  }

  if (command !== undefined && !KNOWN_COMMANDS.has(command)) {
    throw new Error(`Unknown command "${command}". Run "secondnature-antigravity help" for usage.`);
  }

  if (command === undefined) {
    const unknownTopLevel = Object.keys(flags).filter((k) => k !== 'help');
    if (unknownTopLevel.length > 0) {
      throw new Error(
        `Missing command before option --${unknownTopLevel[0]}. Run "secondnature-antigravity help" for usage.`
      );
    }
    if ('help' in flags && flags.help === false) {
      throw new Error('Missing command with --help=false. Run "secondnature-antigravity help" for usage.');
    }
    return { command, flags };
  }

  const allowed = COMMAND_ALLOWED_FLAGS[command] ?? new Set<string>();
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      throw new Error(
        `Option --${key} is not valid for command "${command}". Run "secondnature-antigravity help" for usage.`
      );
    }
  }

  if (command === 'build' && 'output' in flags && 'output-dir' in flags) {
    throw new Error('Conflicting options --output and --output-dir cannot be combined.');
  }
  if (
    command === 'doctor' &&
    'plugin-dir' in flags &&
    ('mode' in flags || 'target-dir' in flags || 'plugins-dir' in flags)
  ) {
    throw new Error(
      'Conflicting options: --plugin-dir cannot be combined with --mode, --target-dir, or --plugins-dir.'
    );
  }
  if ('plugins-dir' in flags && 'target-dir' in flags) {
    throw new Error('Conflicting options: --plugins-dir cannot be combined with --target-dir.');
  }
  if ('agy-bin' in flags && getBooleanFlag(flags, 'no-agy-validate')) {
    throw new Error('Conflicting options: --agy-bin cannot be combined with --no-agy-validate.');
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
  const agyBinary = getStringFlag(flags, 'agy-bin');
  const runAgyValidate = skipAgyValidate ? false : agyBinary ? true : undefined;

  if (command === undefined || command === 'help' || getBooleanFlag(flags, 'help')) {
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
    return;
  }

  throw new Error(`Unknown command "${command}". Run "secondnature-antigravity help" for usage.`);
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
