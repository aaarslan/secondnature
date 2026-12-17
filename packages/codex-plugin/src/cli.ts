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

const BOOLEAN_FLAGS = new Set(['with-agents', 'remove-agents', 'force', 'json', 'help']);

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
    '  --with-agents                Opt in to installing/upgrading/removing .codex/agents/*.toml',
    '  --force                      Allow overwriting colliding non-Secondnature agent files',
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
    const result = buildCodexBundle({
      outputDir: getStringFlag(flags, 'output') ?? getStringFlag(flags, 'output-dir'),
      coreDir: getStringFlag(flags, 'core-dir'),
      methodologyDir: getStringFlag(flags, 'methodology-dir'),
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
          ? [`  Agents skipped (non-Secondnature collision): ${result.skippedAgents.join(', ')}`]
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
          ? [`  Agents skipped (non-Secondnature collision): ${result.skippedAgents.join(', ')}`]
          : []),
        '  Private project records and SECONDNATURE.md left untouched.',
        'Refresh cached runtime files in Codex ($CODEX_HOME/plugins/cache/):',
        `  codex plugin remove secondnature@${result.marketplaceName} && codex plugin add secondnature@${result.marketplaceName}`
      ].join('\n') + '\n'
    );
    return;
  }

  if (command === 'uninstall') {
    const result = uninstallCodexPlugin({
      mode: parseMode(flags),
      targetDir: getStringFlag(flags, 'target-dir'),
      marketplaceName: getStringFlag(flags, 'marketplace-name'),
      withAgents: getBooleanFlag(flags, 'with-agents', 'remove-agents')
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
        ...(result.preservedMarketplacePlugins.length > 0
          ? [`  Preserved marketplace plugins: ${result.preservedMarketplacePlugins.join(', ')}`]
          : []),
        '  Private project records and SECONDNATURE.md left untouched.',
        ...(result.marketplaceName
          ? [`  If still active in Codex, run: codex plugin remove secondnature@${result.marketplaceName}`]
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

  throw new Error(`Unknown command "${command}". Run "secondnature-codex help" for usage.`);
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`secondnature-codex error: ${message}\n`);
  process.exit(1);
}
