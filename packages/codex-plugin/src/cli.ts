#!/usr/bin/env node
import { formatBytes, getStringFlag, parsePluginCliArgs } from '#plugin-shared/cli.js';
import { buildCodexBundle, findPackagedBundleRoot } from './bundle.js';
import { runDoctor } from './doctor.js';
import {
  installCodexPlugin,
  uninstallCodexPlugin,
  upgradeCodexPlugin
} from './installer.js';
import { InstallMode } from './types.js';

const BOOLEAN_FLAGS = new Set(['with-agents', 'remove-agents', 'force', 'json', 'help']);
const TARGET_FLAGS = ['mode', 'target-dir', 'marketplace-name', 'json', 'help'];
const INSTALL_FLAGS = [...TARGET_FLAGS, 'bundle-dir', 'with-agents', 'force'];
const COMMAND_ALLOWED_FLAGS = {
  build: ['output', 'output-dir', 'core-dir', 'methodology-dir', 'assets-dir', 'version', 'marketplace-name', 'json', 'help'],
  install: INSTALL_FLAGS,
  upgrade: INSTALL_FLAGS,
  uninstall: [...TARGET_FLAGS, 'with-agents', 'remove-agents', 'force'],
  doctor: [...TARGET_FLAGS, 'plugin-dir'],
  help: ['help']
};

function parseCliArgs(argv: string[]) {
  const parsed = parsePluginCliArgs(argv, {
    cliName: 'secondnature-codex',
    booleanFlags: BOOLEAN_FLAGS,
    commandAllowedFlags: COMMAND_ALLOWED_FLAGS
  });
  if (parsed.command === 'uninstall' && 'with-agents' in parsed.flags && 'remove-agents' in parsed.flags) {
    throw new Error('Conflicting options --with-agents and --remove-agents cannot be combined.');
  }
  if (parsed.command === 'doctor' && 'plugin-dir' in parsed.flags && ('mode' in parsed.flags || 'target-dir' in parsed.flags)) {
    throw new Error('Conflicting options: --plugin-dir cannot be combined with --mode or --target-dir.');
  }
  return parsed;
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

function main(): void {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const asJson = flags.json === true;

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
      withAgents: flags['with-agents'] === true,
      force: flags.force === true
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
      'with-agents' in flags ? flags['with-agents'] === true : undefined;
    const result = upgradeCodexPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      bundleDir: getStringFlag(flags, 'bundle-dir'),
      marketplaceName: getStringFlag(flags, 'marketplace-name'),
      withAgents: withAgentsFlag,
      force: flags.force === true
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
      withAgents: flags['with-agents'] === true || flags['remove-agents'] === true,
      force: flags.force === true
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
  }
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`secondnature-codex error: ${message}\n`);
  process.exit(1);
}
