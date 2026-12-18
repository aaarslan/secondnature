#!/usr/bin/env node
import { executeUnifiedAction, setupGuidance, UnifiedActionReport, UnifiedCommandOptions } from './commands.js';
import { detectEnvironment, HostSelector, UnifiedScope } from './detect.js';

interface ParsedCliArgs {
  command?: string;
  flags: Record<string, string | boolean>;
}

const KNOWN_COMMANDS = new Set(['install', 'doctor', 'upgrade', 'uninstall', 'detect', 'help']);
const BOOLEAN_FLAGS = new Set(['with-agents', 'no-agents', 'force', 'no-agy-validate', 'json', 'help']);
const VALUE_FLAGS = new Set([
  'host',
  'scope',
  'mode',
  'target-dir',
  'marketplace-name',
  'agy-bin',
  'codex-bundle-dir',
  'antigravity-bundle-dir'
]);

const COMMAND_ALLOWED_FLAGS: Record<string, Set<string>> = {
  install: new Set([
    'host',
    'scope',
    'mode',
    'target-dir',
    'marketplace-name',
    'with-agents',
    'no-agents',
    'force',
    'no-agy-validate',
    'agy-bin',
    'codex-bundle-dir',
    'antigravity-bundle-dir',
    'json',
    'help'
  ]),
  upgrade: new Set([
    'host',
    'scope',
    'mode',
    'target-dir',
    'marketplace-name',
    'with-agents',
    'no-agents',
    'force',
    'no-agy-validate',
    'agy-bin',
    'codex-bundle-dir',
    'antigravity-bundle-dir',
    'json',
    'help'
  ]),
  uninstall: new Set([
    'host',
    'scope',
    'mode',
    'target-dir',
    'marketplace-name',
    'with-agents',
    'no-agents',
    'force',
    'json',
    'help'
  ]),
  doctor: new Set([
    'host',
    'scope',
    'mode',
    'target-dir',
    'marketplace-name',
    'no-agy-validate',
    'agy-bin',
    'json',
    'help'
  ]),
  detect: new Set(['target-dir', 'json', 'help']),
  help: new Set(['help'])
};

export function parseUnifiedCliArgs(argv: string[]): ParsedCliArgs {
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
      throw new Error(`Unknown option "${token}". Use full "--" flags or run "secondnature help".`);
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
      throw new Error(`Unknown option --${key}. Run "secondnature help" for valid options.`);
    }
    if (key in flags) {
      throw new Error(`Duplicate option --${key}. Specify each option at most once.`);
    }

    if (BOOLEAN_FLAGS.has(key)) {
      if (eqIdx > 2) {
        const raw = token.slice(eqIdx + 1).trim().toLowerCase();
        if (raw === 'true') {
          flags[key] = true;
        } else if (raw === 'false') {
          flags[key] = false;
        } else {
          throw new Error(`Invalid boolean value "${token.slice(eqIdx + 1)}" for --${key}. Expected true or false.`);
        }
      } else {
        flags[key] = true;
      }
      continue;
    }

    if (eqIdx > 2) {
      const val = token.slice(eqIdx + 1);
      if (!val.trim()) {
        throw new Error(`Missing value for option --${key}`);
      }
      flags[key] = val;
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
    throw new Error(`Unknown command "${command}". Run "secondnature help" for usage.`);
  }
  if (command === undefined) {
    const unknownTopLevel = Object.keys(flags).filter((k) => k !== 'help');
    if (unknownTopLevel.length > 0) {
      throw new Error(`Missing command before --${unknownTopLevel[0]}. Run "secondnature help" for usage.`);
    }
    return { command, flags };
  }

  const allowed = COMMAND_ALLOWED_FLAGS[command] ?? new Set<string>();
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) {
      throw new Error(`Option --${key} is not valid for command "${command}". Run "secondnature help" for usage.`);
    }
  }
  if ('scope' in flags && 'mode' in flags) {
    throw new Error('Conflicting options: --scope and --mode cannot be combined.');
  }
  if ('with-agents' in flags && 'no-agents' in flags) {
    throw new Error('Conflicting options: --with-agents and --no-agents cannot be combined.');
  }
  if ('agy-bin' in flags && flags['no-agy-validate'] === true) {
    throw new Error('Conflicting options: --agy-bin cannot be combined with --no-agy-validate.');
  }

  return { command, flags };
}

function resolveScopeFlag(flags: Record<string, string | boolean>): {
  scope: UnifiedScope;
  explicit: boolean;
} {
  const explicit = typeof flags.scope === 'string' || typeof flags.mode === 'string';
  const raw =
    typeof flags.scope === 'string'
      ? flags.scope.trim().toLowerCase()
      : typeof flags.mode === 'string'
        ? flags.mode.trim().toLowerCase()
        : 'personal';
  if (raw === 'personal' || raw === 'global') {
    return { scope: 'personal', explicit };
  }
  if (raw === 'project' || raw === 'repo' || raw === 'workspace') {
    return { scope: 'project', explicit };
  }
  throw new Error(`Invalid scope/mode "${raw}". Expected personal, global, project, repo, or workspace.`);
}

function resolveHostFlag(flags: Record<string, string | boolean>): HostSelector {
  const raw = typeof flags.host === 'string' ? flags.host.trim().toLowerCase() : 'auto';
  if (raw === 'codex' || raw === 'antigravity' || raw === 'all' || raw === 'auto') {
    return raw;
  }
  throw new Error(`Invalid --host "${raw}". Expected auto, codex, antigravity, or all.`);
}

const SHELL_GUIDANCE = process.platform === 'win32' ? ['Run the following commands in PowerShell.'] : [];

function formatHelp(): string {
  const runner = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return [
    'Secondnature CLI — Install, verify, upgrade, and remove Secondnature plugins',
    '',
    'Choose an app to get started:',
    ...SHELL_GUIDANCE,
    `  ${runner} @secondnature/cli install --host codex          ChatGPT with Codex`,
    `  ${runner} @secondnature/cli install --host antigravity    Google Antigravity`,
    '',
    'Usage:',
    '  secondnature install [options]',
    '  secondnature doctor [options]',
    '  secondnature upgrade [options]',
    '  secondnature uninstall [options]',
    '  secondnature detect [--target-dir <dir>] [--json]',
    '',
    'Options:',
    '  --host <auto|codex|antigravity|all>   Target host(s) (default: auto, can select both apps)',
    '  --scope <personal|project>            Install scope (aliases: --mode global|workspace|repo)',
    '  --target-dir <dir>                    Project directory (requires --scope project)',
    '  --marketplace-name <name>             Explicit Codex marketplace name (optional; reuses existing catalog if present)',
    '  --with-agents / --no-agents           Include or skip optional Codex agent templates (default: include)',
    '  --force                               Overwrite conflicting Codex agent templates on install/upgrade',
    '  --no-agy-validate                     Skip agy plugin validate --strict during Antigravity checks',
    '  --agy-bin <path>                      Custom agy binary path',
    '  --json                                Print machine-readable JSON output',
    '  --help, -h                            Show this help message'
  ].join('\n');
}

function formatActionReport(report: UnifiedActionReport): string {
  const lines: string[] = [
    `Secondnature ${report.action} (${report.scope} scope) — ${report.ok ? 'OK' : 'ISSUES FOUND'}`,
    `Node.js: v${report.environment.nodeVersion} (${report.environment.nodeSupported ? 'supported' : 'requires >= 22'})`,
    ...SHELL_GUIDANCE
  ];

  if (report.nextSteps?.length) {
    lines.push('', ...report.nextSteps);
  }

  for (const outcome of report.results) {
    lines.push('', `[${outcome.host}] ${outcome.ok ? 'PASS' : 'FAIL'}`);
    if (outcome.result && 'pluginDir' in outcome.result) {
      lines.push(`  Location: ${outcome.result.pluginDir}`);
    } else if (outcome.doctor) {
      lines.push(`  Location: ${outcome.doctor.pluginDir}`);
    }
    if (outcome.doctor?.checks) {
      const passed = outcome.doctor.checks.filter((c) => c.passed).length;
      lines.push(`  Doctor: ${outcome.doctor.status} (${passed}/${outcome.doctor.checks.length} local checks passed)`);
    }
    if (outcome.doctor?.runtimePermission?.detail) {
      lines.push(`  Permissions: ${outcome.doctor.runtimePermission.detail}`);
    }
    if (outcome.doctor?.warnings?.length) {
      for (const warning of outcome.doctor.warnings) {
        lines.push(`  Warning: ${warning}`);
      }
    }
    if (outcome.error) {
      lines.push(`  Error: ${outcome.error}`);
    }
    for (const step of outcome.nextSteps) {
      lines.push(`  Next: ${step}`);
    }
  }

  if (report.ok && report.firstUsePrompt) {
    const folder = report.scope === 'project' ? report.environment.targetDir : 'an empty project folder';
    lines.push(
      '',
      `After enabling Secondnature, open ${folder} and start a new chat. Try this prompt:`,
      `  ${report.firstUsePrompt}`,
      'Review the preview and request changes or approve the plan. Your usual AI usage limits apply.'
    );
  }

  return lines.join('\n');
}

export function runCli(argv: string[]): { exitCode: number; stdout: string; stderr: string } {
  try {
    const parsed = parseUnifiedCliArgs(argv);
    if (!parsed.command || parsed.command === 'help' || parsed.flags.help === true) {
      return { exitCode: 0, stdout: `${formatHelp()}\n`, stderr: '' };
    }

    const asJson = parsed.flags.json === true;
    const targetDir = typeof parsed.flags['target-dir'] === 'string' ? parsed.flags['target-dir'] : undefined;

    if (parsed.command === 'detect') {
      const env = detectEnvironment({ targetDir });
      if (asJson) {
        return { exitCode: 0, stdout: `${JSON.stringify(env, null, 2)}\n`, stderr: '' };
      }
      const lines = [
        `Node.js: v${env.nodeVersion} (${env.nodeSupported ? 'OK' : 'requires >= 22'})`,
        `Codex: ${env.hosts.codex.detected ? 'detected' : 'not detected'}${env.hosts.codex.reasons.length > 0 ? ` (${env.hosts.codex.reasons.join(', ')})` : ''}`,
        `Antigravity: ${env.hosts.antigravity.detected ? 'detected' : 'not detected'}${env.hosts.antigravity.reasons.length > 0 ? ` (${env.hosts.antigravity.reasons.join(', ')})` : ''}`
      ];
      const guidance = setupGuidance(env, 'detect', targetDir ? { scope: 'project' } : {});
      if (guidance.length > 0) {
        lines.push('', ...SHELL_GUIDANCE, ...guidance);
      }
      return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
    }

    const scopeInfo = resolveScopeFlag(parsed.flags);
    if (targetDir !== undefined) {
      if (!scopeInfo.explicit) {
        throw new Error(
          'Ambiguous scope: --target-dir was provided without --scope project. Pass --scope project --target-dir <dir> to target a project installation, or omit --target-dir to target personal scope.'
        );
      }
      if (scopeInfo.scope !== 'project') {
        throw new Error(
          'Conflicting options: --target-dir requires --scope project (or --mode repo|workspace), not personal/global scope.'
        );
      }
    }

    const withAgents = parsed.flags['no-agents'] === true ? false : parsed.flags['with-agents'] === false ? false : true;
    const options: UnifiedCommandOptions = {
      host: resolveHostFlag(parsed.flags),
      scope: scopeInfo.scope,
      targetDir,
      marketplaceName: typeof parsed.flags['marketplace-name'] === 'string' ? parsed.flags['marketplace-name'] : undefined,
      withAgents,
      force: parsed.flags.force === true,
      noAgyValidate: parsed.flags['no-agy-validate'] === true,
      agyBinary: typeof parsed.flags['agy-bin'] === 'string' ? parsed.flags['agy-bin'] : undefined,
      codexBundleDir: typeof parsed.flags['codex-bundle-dir'] === 'string' ? parsed.flags['codex-bundle-dir'] : undefined,
      antigravityBundleDir:
        typeof parsed.flags['antigravity-bundle-dir'] === 'string' ? parsed.flags['antigravity-bundle-dir'] : undefined
    };

    const report = executeUnifiedAction(
      parsed.command as 'install' | 'upgrade' | 'uninstall' | 'doctor',
      options
    );
    const stdout = asJson ? `${JSON.stringify(report, null, 2)}\n` : `${formatActionReport(report)}\n`;
    return { exitCode: report.ok ? 0 : 1, stdout, stderr: '' };
  } catch (error) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `${error instanceof Error ? error.message : String(error)}\n`
    };
  }
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('/cli.js') || process.argv[1].endsWith('\\cli.js') || process.argv[1].endsWith('/secondnature'));

if (isDirectEntry) {
  const outcome = runCli(process.argv.slice(2));
  if (outcome.stdout) {
    process.stdout.write(outcome.stdout);
  }
  if (outcome.stderr) {
    process.stderr.write(outcome.stderr);
  }
  process.exitCode = outcome.exitCode;
}
