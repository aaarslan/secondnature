#!/usr/bin/env node
import { buildCodexBundle, findPackagedBundleRoot } from './bundle.js';
import {
  installCodexPlugin,
  runDoctor,
  uninstallCodexPlugin,
  upgradeCodexPlugin
} from './installer.js';
import { InstallMode } from './types.js';

interface ParsedArgs {
  command?: string;
  flags: Record<string, string | boolean>;
}

const KNOWN_COMMANDS = new Set(['build', 'install', 'upgrade', 'uninstall', 'doctor', 'help']);

const BOOLEAN_FLAGS = new Set(['with-agents', 'remove-agents', 'force', 'json', 'help']);

const VALUE_FLAGS = new Set([
  'mode',
  'target-dir',
  'bundle-dir',
  'marketplace-name',
  'output',
  'output-dir',
  'core-dir',
  'methodology-dir',
  'assets-dir',
  'version',
  'plugin-dir'
]);

const COMMAND_ALLOWED_FLAGS: Record<string, Set<string>> = {
  build: new Set([
    'output',
    'output-dir',
    'core-dir',
    'methodology-dir',
    'assets-dir',
    'version',
    'marketplace-name',
    'json',
    'help'
  ]),
  install: new Set([
    'mode',
    'target-dir',
    'bundle-dir',
    'marketplace-name',
    'with-agents',
    'force',
    'json',
    'help'
  ]),
  upgrade: new Set([
    'mode',
    'target-dir',
    'bundle-dir',
    'marketplace-name',
    'with-agents',
    'force',
    'json',
    'help'
  ]),
  uninstall: new Set([
    'mode',
    'target-dir',
    'marketplace-name',
    'with-agents',
    'remove-agents',
    'force',
    'json',
    'help'
  ]),
  doctor: new Set(['mode', 'target-dir', 'plugin-dir', 'marketplace-name', 'json', 'help']),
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
      throw new Error(`Unknown option "${token}". Use full "--" flags or run "secondnature-codex help".`);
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
      throw new Error(`Unknown option --${key}. Run "secondnature-codex help" for valid options.`);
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
    throw new Error(`Unknown command "${command}". Run "secondnature-codex help" for usage.`);
  }

  if (command === undefined) {
    const unknownTopLevel = Object.keys(flags).filter((k) => k !== 'help');
    if (unknownTopLevel.length > 0) {
      throw new Error(`Missing command before option --${unknownTopLevel[0]}. Run "secondnature-codex help" for usage.`);
    }
    if ('help' in flags && flags.help === false) {
      throw new Error('Missing command with --help=false. Run "secondnature-codex help" for usage.');
    }
    return { command, flags };
  }

  const allowed = COMMAND_ALLOWED_FLAGS[command] ?? new Set<string>();
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      throw new Error(`Option --${key} is not valid for command "${command}". Run "secondnature-codex help" for usage.`);
    }
  }

  if (command === 'build' && 'output' in flags && 'output-dir' in flags) {
    throw new Error('Conflicting options --output and --output-dir cannot be combined.');
  }
  if (command === 'uninstall' && 'with-agents' in flags && 'remove-agents' in flags) {
    throw new Error('Conflicting options --with-agents and --remove-agents cannot be combined.');
  }
  if (command === 'doctor' && 'plugin-dir' in flags && ('mode' in flags || 'target-dir' in flags)) {
    throw new Error('Conflicting options: --plugin-dir cannot be combined with --mode or --target-dir.');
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
  const raw = getStringFlag(flags, 'mode') ?? 'personal';
  if (raw !== 'personal' && raw !== 'repo') {
    throw new Error(`Invalid --mode "${raw}". Expected "personal" or "repo".`);
  }
  return raw;
}

function printUsage(): void {
  const text = [
    'Usage: secondnature-codex <command> [options]',
    '',
    'Commands:',
    '  build      Assemble dist/bundle/secondnature and local marketplace catalog (source checkout only)',
    '  install    Install Secondnature into personal (~/.agents/plugins) or repo (.codex/plugins) scope',
    '  upgrade    Upgrade an existing Secondnature install preserving private data',
    '  uninstall  Remove Secondnature files while preserving private project records',
    '  doctor     Inspect an installed plugin or standalone bundle directory',
    '',
    'Common options:',
    '  --mode <personal|repo>       Marketplace scope (default: personal)',
    '  --target-dir <dir>           Override target home or repository root',
    '  --marketplace-name <name>    Marketplace catalog name (default: secondnature)',
    '  --bundle-dir <dir>           Path to built or extracted secondnature plugin bundle',
    '  --output <dir>               Output directory for build command',
    '  --plugin-dir <dir>           Inspect a standalone plugin directory with doctor',
    '  --with-agents                Opt in to installing/upgrading/removing tracked .codex/agents/*.toml',
    '  --force                      Overwrite colliding/modified tracked agent files (or remove modified tracked agents on uninstall)',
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
    const result = buildCodexBundle({
      outputDir: getStringFlag(flags, 'output') ?? getStringFlag(flags, 'output-dir'),
      coreDir: getStringFlag(flags, 'core-dir'),
      methodologyDir: getStringFlag(flags, 'methodology-dir'),
      assetsDir: getStringFlag(flags, 'assets-dir'),
      version: getStringFlag(flags, 'version'),
      marketplaceName: getStringFlag(flags, 'marketplace-name')
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      [
        `Built Secondnature Codex plugin bundle v${result.version}`,
        `  Plugin dir:       ${result.pluginDir}`,
        `  Marketplace:      ${result.marketplacePath}`,
        `  Marketplace name: ${result.marketplaceName}`,
        `  Skills (${result.skills.length}):       ${result.skills.join(', ')}`,
        `  Roles staged:     ${result.stagedReferences.roles.length}`,
        `  Rubrics staged:   ${result.stagedReferences.rubrics.length}`,
        `  Templates staged: ${result.stagedReferences.templates.length}`,
        `  Agent templates:  ${result.agentTemplates.length} (optional, not installed silently)`,
        `  Bundle size:      ${formatBytes(result.bundleSizeBytes)}`,
        'Activate in Codex CLI:',
        `  codex plugin marketplace add ${result.outputDir}`,
        `  codex plugin add secondnature@${result.marketplaceName}`
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'install') {
    const result = installCodexPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      bundleDir: getStringFlag(flags, 'bundle-dir'),
      marketplaceName: getStringFlag(flags, 'marketplace-name'),
      withAgents: getBooleanFlag(flags, 'with-agents'),
      force: getBooleanFlag(flags, 'force')
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    const activationLines =
      result.mode === 'repo'
        ? [
            'Activate in Codex CLI (repo marketplaces require explicit registration):',
            `  codex plugin marketplace add ${result.targetDir}`,
            `  codex plugin add secondnature@${result.marketplaceName}`
          ]
        : [
            'Activate in Codex CLI (auto-discovered from ~/.agents/plugins/marketplace.json):',
            `  codex plugin add secondnature@${result.marketplaceName}`
          ];
    process.stdout.write(
      [
        `Installed Secondnature v${result.version} (${result.mode} marketplace)`,
        `  Plugin dir:       ${result.pluginDir}`,
        `  Marketplace:      ${result.marketplacePath}`,
        `  Marketplace name: ${result.marketplaceName}`,
        `  Agents added:     ${result.installedAgents.length}`,
        ...(result.skippedAgents.length > 0
          ? [`  Agents preserved (conflict — pass --force to overwrite): ${result.skippedAgents.join(', ')}`]
          : []),
        ...(result.preservedMarketplacePlugins.length > 0
          ? [`  Preserved marketplace plugins: ${result.preservedMarketplacePlugins.join(', ')}`]
          : []),
        ...activationLines
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'upgrade') {
    const withAgentsFlag =
      'with-agents' in flags ? getBooleanFlag(flags, 'with-agents') : undefined;
    const result = upgradeCodexPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      bundleDir: getStringFlag(flags, 'bundle-dir'),
      marketplaceName: getStringFlag(flags, 'marketplace-name'),
      withAgents: withAgentsFlag,
      force: getBooleanFlag(flags, 'force')
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      [
        `Upgraded Secondnature ${result.previousVersion ?? '(unknown)'} -> v${result.version} (${result.mode} marketplace)`,
        `  Plugin dir:       ${result.pluginDir}`,
        `  Marketplace:      ${result.marketplacePath}`,
        `  Marketplace name: ${result.marketplaceName}`,
        `  Agents upgraded:  ${result.upgradedAgents.length}`,
        ...(result.skippedAgents.length > 0
          ? [`  Agents preserved (modified or untracked — pass --force to overwrite): ${result.skippedAgents.join(', ')}`]
          : []),
        '  Private project records and SECONDNATURE.md left untouched.',
        'Refresh cached runtime files in Codex ($CODEX_HOME/plugins/cache/):',
        ...(result.mode === 'repo' ? [`  codex plugin marketplace add ${result.targetDir}`] : []),
        `  (codex plugin remove secondnature@${result.marketplaceName} || true) && codex plugin add secondnature@${result.marketplaceName}`
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'uninstall') {
    const result = uninstallCodexPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      marketplaceName: getStringFlag(flags, 'marketplace-name'),
      withAgents: getBooleanFlag(flags, 'with-agents', 'remove-agents'),
      force: getBooleanFlag(flags, 'force')
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      [
        `Uninstalled Secondnature (${result.mode} marketplace)`,
        `  Plugin removed:      ${result.removedPlugin ? 'yes' : 'not present'}`,
        `  Marketplace updated: ${result.updatedMarketplace ? 'yes' : 'no change'}`,
        ...(result.marketplaceName ? [`  Marketplace name:    ${result.marketplaceName}`] : []),
        `  Agents removed:      ${result.removedAgents.length}`,
        ...(result.agentConflicts.length > 0
          ? [
              `  Modified/untracked agents preserved: ${result.agentConflicts.map((c) => `${c.filename} (${c.reason})`).join(', ')}`
            ]
          : []),
        ...(result.preservedMarketplacePlugins.length > 0
          ? [`  Preserved marketplace plugins: ${result.preservedMarketplacePlugins.join(', ')}`]
          : []),
        '  Private project records and SECONDNATURE.md left untouched.',
        ...(result.marketplaceName
          ? [`  If still active in Codex, run: codex plugin remove secondnature@${result.marketplaceName} || true`]
          : [])
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'doctor') {
    const pluginDir = getStringFlag(flags, 'plugin-dir');
    const report = runDoctor({
      mode: pluginDir ? undefined : parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      pluginDir,
      marketplaceName: getStringFlag(flags, 'marketplace-name')
    });
    if (asJson) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const lines = [
        `Secondnature Doctor Status: ${report.status}`,
        `  Plugin dir: ${report.pluginDir}`,
        ...(report.marketplacePath ? [`  Marketplace: ${report.marketplacePath}`] : []),
        ...(report.marketplaceName ? [`  Marketplace name: ${report.marketplaceName}`] : []),
        ...(report.version ? [`  Version: ${report.version}`] : []),
        `  Skills (${report.skills.length}): ${report.skills.join(', ') || '(none)'}`,
        `  Installed optional agents: ${report.installedAgents.length}`,
        ...(report.runtimePermission
          ? [`  Runtime permissions: not verified by doctor (${report.runtimePermission.state})`]
          : []),
        ...(report.recoveryPaths && report.recoveryPaths.length > 0
          ? [`  Recovery paths found: ${report.recoveryPaths.join(', ')}`]
          : []),
        'Checks:'
      ];
      for (const check of report.checks) {
        lines.push(`  [${check.passed ? 'PASS' : 'FAIL'}] ${check.name}: ${check.detail}`);
      }
      if (report.warnings && report.warnings.length > 0) {
        lines.push('Warnings:');
        for (const warning of report.warnings) {
          lines.push(`  - ${warning}`);
        }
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

  throw new Error(`Unknown command "${command}". Run "secondnature-codex help" for usage.`);
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`secondnature-codex error: ${message}\n`);
  process.exit(1);
}
