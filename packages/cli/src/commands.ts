import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectEnvironment, EnvironmentDetection, HostSelector, SupportedHost, UnifiedScope } from './detect.js';

export const FIRST_USE_PROMPT =
  'Use Secondnature to build a personal task board. Let me add tasks, mark them done and keep them after I refresh. Show me a preview before you write project code.';

const DEFAULT_MARKETPLACE_NAME = 'secondnature';

function readCliVersion(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const pkgPath = path.join(cursor, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: unknown; version?: unknown };
        if (pkg.name === '@secondnature/cli' && typeof pkg.version === 'string' && pkg.version.trim()) {
          return pkg.version.trim();
        }
      } catch {}
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return '0.0.0';
}

export const CLI_VERSION = readCliVersion();
const HOST_SETUP = {
  codex: 'Sign in with ChatGPT in Codex on your computer. Get started at https://developers.openai.com/codex/quickstart/',
  antigravity: 'Open Google Antigravity and sign in with your Google account. Get the app at https://antigravity.google/download/'
};
const NODE_SETUP = 'Install Node.js 22 or newer from https://nodejs.org/en/download and reopen your terminal. Check with node --version.';

export interface UnifiedCommandOptions {
  host?: HostSelector;
  scope?: UnifiedScope;
  targetDir?: string;
  marketplaceName?: string;
  withAgents?: boolean;
  force?: boolean;
  noAgyValidate?: boolean;
  agyBinary?: string;
  codexBundleDir?: string;
  antigravityBundleDir?: string;
}

export interface DoctorCheckSummary {
  name: string;
  passed: boolean;
  detail: string;
}

export interface DoctorRuntimePermissionSummary {
  verifiedByDoctor: boolean;
  state: string;
  configPath?: string;
  detail: string;
}

export interface DoctorReportSummary {
  status: string;
  pluginDir: string;
  marketplaceName?: string;
  customizationLink?: string;
  runtimePermission?: DoctorRuntimePermissionSummary;
  warnings?: string[];
  checks: DoctorCheckSummary[];
  issues: string[];
  [key: string]: unknown;
}

export interface HostExecutionOutcome {
  host: SupportedHost;
  ok: boolean;
  action: 'install' | 'upgrade' | 'uninstall' | 'doctor';
  scope: UnifiedScope;
  result?: Record<string, unknown>;
  doctor?: DoctorReportSummary;
  nextSteps: string[];
  error?: string;
}

export interface UnifiedActionReport {
  cliVersion: string;
  action: 'install' | 'upgrade' | 'uninstall' | 'doctor';
  ok: boolean;
  scope: UnifiedScope;
  selectedHosts: SupportedHost[];
  environment: EnvironmentDetection;
  results: HostExecutionOutcome[];
  nextSteps?: string[];
  firstUsePrompt?: string;
}

function findPackageRoot(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i += 1) {
    if (fs.existsSync(path.join(cursor, 'package.json'))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

export function resolveHostBundleDir(host: SupportedHost, explicitDir?: string): string {
  if (explicitDir) {
    const resolved = path.resolve(explicitDir);
    if (!fs.existsSync(path.join(resolved, 'cli', 'cli.js'))) {
      throw new Error(`Bundle directory "${resolved}" is missing standalone cli/cli.js.`);
    }
    return resolved;
  }

  const pkgRoot = findPackageRoot();
  const candidates =
    host === 'codex'
      ? [
          path.join(pkgRoot, 'bundles', 'codex'),
          path.resolve(pkgRoot, '..', 'codex-plugin', 'dist', 'bundle', 'secondnature')
        ]
      : [
          path.join(pkgRoot, 'bundles', 'antigravity'),
          path.resolve(pkgRoot, '..', 'antigravity-plugin', 'dist', 'bundle', 'secondnature')
        ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'cli', 'cli.js')) && fs.existsSync(path.join(candidate, 'plugin.json'))) {
      return candidate;
    }
  }

  throw new Error(
    `Packaged ${host} plugin bundle was not found. From a source checkout, run "npm run package:${host}" or "npm --workspace=@secondnature/cli run stage" first.`
  );
}

function runBundledCli(
  bundleDir: string,
  args: string[]
): { status: number; parsed?: Record<string, unknown>; stdout: string; stderr: string } {
  const cliPath = path.join(bundleDir, 'cli', 'cli.js');
  try {
    const stdout = execFileSync(process.execPath, [cliPath, ...args, '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const parsed = stdout.trim() ? (JSON.parse(stdout) as Record<string, unknown>) : undefined;
    return { status: 0, parsed, stdout, stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string; message?: string };
    const stdout = err.stdout ?? '';
    const stderr = err.stderr ?? err.message ?? '';
    let parsed: Record<string, unknown> | undefined;
    try {
      if (stdout.trim()) {
        parsed = JSON.parse(stdout) as Record<string, unknown>;
      }
    } catch {}
    return { status: err.status ?? 1, parsed, stdout, stderr };
  }
}

export function resolveSelectedHosts(
  selector: HostSelector,
  env: EnvironmentDetection,
  action: 'install' | 'upgrade' | 'uninstall' | 'doctor',
  scope: UnifiedScope
): SupportedHost[] {
  if (selector === 'codex') {
    return ['codex'];
  }
  if (selector === 'antigravity') {
    return ['antigravity'];
  }
  if (selector === 'all') {
    return ['codex', 'antigravity'];
  }
  if (action === 'upgrade' || action === 'uninstall') {
    const installed: SupportedHost[] = [];
    for (const host of ['codex', 'antigravity'] as const) {
      const entry = env.hosts[host];
      if (scope === 'personal' ? entry.personalPluginInstalled : entry.projectPluginInstalled) {
        installed.push(host);
      }
    }
    if (installed.length > 0) {
      return installed;
    }
  }
  return [...env.detectedHosts];
}

function quoteShellArg(value: string, platform = process.platform): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  const escaped = platform === 'win32' ? value.replace(/'/g, "''") : value.replace(/'/g, "'\\''");
  return `'${escaped}'`;
}

function nextCommand(
  action: 'doctor' | 'install',
  host: SupportedHost,
  env: Pick<EnvironmentDetection, 'targetDir' | 'platform'>,
  options: UnifiedCommandOptions
): string {
  const args = [
    env.platform === 'win32' ? 'npx.cmd' : 'npx',
    `@secondnature/cli@${CLI_VERSION}`,
    action,
    '--host',
    host
  ];
  if (options.scope === 'project') {
    args.push('--scope', 'project', '--target-dir', env.targetDir);
  }
  if (host === 'codex') {
    if (options.marketplaceName?.trim()) {
      args.push('--marketplace-name', options.marketplaceName.trim());
    }
    if (action === 'install' && options.withAgents === false) {
      args.push('--no-agents');
    }
  } else if (options.agyBinary) {
    args.push('--agy-bin', options.agyBinary);
  }
  return args.map((arg) => quoteShellArg(arg, env.platform)).join(' ');
}

export function setupGuidance(
  env: Pick<EnvironmentDetection, 'nodeSupported' | 'detectedHosts' | 'platform' | 'targetDir'>,
  action: UnifiedActionReport['action'] | 'detect',
  options: UnifiedCommandOptions = {}
): string[] {
  if (!env.nodeSupported) {
    return [NODE_SETUP];
  }
  if (env.detectedHosts.length > 0) {
    return [];
  }
  const message = 'No local Codex or Google Antigravity app was detected.';
  if (action === 'uninstall' || action === 'upgrade') {
    return [
      message,
      'Check the original scope and project folder before retrying. You can check either location with doctor.',
      nextCommand('doctor', 'codex', env, options),
      nextCommand('doctor', 'antigravity', env, options)
    ];
  }
  const next = action === 'install' ? 'install' : 'doctor';
  return [
    message,
    'Choose one setup path. Then run the command for that app.',
    HOST_SETUP.codex,
    nextCommand(next, 'codex', env, options),
    HOST_SETUP.antigravity,
    nextCommand(next, 'antigravity', env, options)
  ];
}

function buildCodexNextSteps(
  scope: UnifiedScope,
  targetDir: string,
  marketplaceName: string,
  hasCodexCli: boolean,
  action: 'install' | 'upgrade' | 'doctor' = 'install'
): string[] {
  const quotedTarget = quoteShellArg(targetDir);
  const pluginRef = quoteShellArg(`secondnature@${marketplaceName}`);
  const prefix =
    action === 'upgrade'
      ? 'Refresh Codex active plugin cache (required for Codex CLI to switch from the previous cached version)'
      : 'Activate in Codex CLI';
  if (scope === 'personal') {
    return hasCodexCli
      ? [
          `${prefix}: codex plugin add ${pluginRef}`,
          'Or refresh the ChatGPT desktop app plugin picker in Codex and enable Secondnature.'
        ]
      : ['Restart or refresh the ChatGPT / Codex desktop app and enable Secondnature in the local plugin picker.'];
  }
  return hasCodexCli
    ? [
        `${prefix}: codex plugin marketplace add ${quotedTarget}`,
        `After registration succeeds, run: codex plugin add ${pluginRef}`,
        `Or open ${quotedTarget} in the ChatGPT / Codex desktop app and enable Secondnature.`
      ]
    : [`Open ${quotedTarget} in the ChatGPT / Codex desktop app and enable Secondnature from its local plugin picker.`];
}

function buildAntigravityNextSteps(customizationLink: string): string[] {
  return [
    `In Google Antigravity, open Customizations > Installed and make sure ${customizationLink} is enabled.`,
    'Secondnature never reads or modifies ~/.gemini/config/config.json.'
  ];
}

function bundledArgs(
  host: SupportedHost,
  action: UnifiedActionReport['action'],
  targetDir: string,
  options: UnifiedCommandOptions
): string[] {
  const project = options.scope === 'project';
  const mode = host === 'codex' ? (project ? 'repo' : 'personal') : (project ? 'workspace' : 'global');
  const args = [action, '--mode', mode];
  if (project) {
    args.push('--target-dir', targetDir);
  }
  if (host === 'codex') {
    if (options.marketplaceName?.trim()) {
      args.push('--marketplace-name', options.marketplaceName.trim());
    }
    if (action !== 'doctor') {
      args.push(options.withAgents === false ? '--with-agents=false' : '--with-agents');
      if (options.force) {
        args.push('--force');
      }
    }
  } else if (action !== 'uninstall') {
    if (options.noAgyValidate) {
      args.push('--no-agy-validate');
    } else if (options.agyBinary) {
      args.push('--agy-bin', options.agyBinary);
    }
  }
  return args;
}

function uninstallNextSteps(
  host: SupportedHost,
  marketplaceName: string,
  hasCodexCli: boolean,
  options: {
    scope?: UnifiedScope;
    removedMarketplaceFile?: boolean;
    preservedMarketplacePlugins?: string[];
  } = {}
): string[] {
  if (host === 'antigravity') {
    return ['Existing unrelated plugins, ~/.gemini/config/config.json, SECONDNATURE.md, and private project records were preserved.'];
  }
  if (!hasCodexCli) {
    return ['Restart or refresh the ChatGPT / Codex desktop app to refresh the local plugin list.'];
  }
  const steps = [
    `Remove Codex active cache and enabled setting: codex plugin remove ${quoteShellArg(`secondnature@${marketplaceName}`)}`
  ];
  const shouldRemoveDedicatedMarketplace =
    options.scope === 'project' &&
    options.removedMarketplaceFile === true &&
    (options.preservedMarketplacePlugins?.length ?? 0) === 0;
  if (shouldRemoveDedicatedMarketplace) {
    steps.push(
      `If this repository marketplace is no longer used and is not shared with another plugin or location, deregister it so "codex plugin list" stays healthy: codex plugin marketplace remove ${quoteShellArg(marketplaceName)}`
    );
  }
  return steps;
}

export function executeUnifiedAction(
  action: 'install' | 'upgrade' | 'uninstall' | 'doctor',
  options: UnifiedCommandOptions = {}
): UnifiedActionReport {
  if (options.targetDir !== undefined && options.scope !== 'project') {
    throw new Error(
      options.scope === undefined
        ? 'Ambiguous scope: targetDir was provided without scope="project". Specify scope="project" explicitly or omit targetDir.'
        : 'Conflicting options: targetDir requires scope="project", not personal scope.'
    );
  }
  const scope: UnifiedScope = options.scope ?? 'personal';
  const targetDir = path.resolve(options.targetDir ?? process.cwd());
  const env = detectEnvironment({ targetDir });
  const selectedHosts = resolveSelectedHosts(options.host ?? 'auto', env, action, scope);
  const results: HostExecutionOutcome[] = [];
  const report = { cliVersion: CLI_VERSION, action, scope, selectedHosts, environment: env, results };
  if (!env.nodeSupported || selectedHosts.length === 0) {
    return { ...report, ok: false, nextSteps: setupGuidance(env, action, options) };
  }

  for (const host of selectedHosts) {
    const outcome = { host, action, scope };
    const recheck = nextCommand('doctor', host, env, options);
    try {
      const bundleDir = resolveHostBundleDir(
        host,
        host === 'codex' ? options.codexBundleDir : options.antigravityBundleDir
      );
      const hasCodexCli = Boolean(env.hosts.codex.binaryPath);
      let marketplaceName = options.marketplaceName?.trim() || DEFAULT_MARKETPLACE_NAME;
      let result: Record<string, unknown> | undefined;
      if (action !== 'doctor') {
        const run = runBundledCli(bundleDir, bundledArgs(host, action, targetDir, options));
        if (run.status !== 0 || !run.parsed) {
          throw new Error((run.stderr || run.stdout || `${host} ${action} failed`).trim());
        }
        result = run.parsed;
        if (typeof result.marketplaceName === 'string') {
          marketplaceName = result.marketplaceName;
        }
        if (action === 'uninstall') {
          const nextSteps = result.removedPlugin === true
            ? uninstallNextSteps(host, marketplaceName, hasCodexCli, {
                scope,
                removedMarketplaceFile: result.removedMarketplaceFile === true,
                preservedMarketplacePlugins: Array.isArray(result.preservedMarketplacePlugins)
                  ? result.preservedMarketplacePlugins.map((item) => String(item))
                  : []
              })
            : ['No Secondnature plugin was removed from this scope. Check the app and project folder if you expected to find one.'];
          results.push({ ...outcome, ok: true, result, nextSteps });
          continue;
        }
      }

      const check = runBundledCli(bundleDir, bundledArgs(host, 'doctor', targetDir, options));
      const doctor = check.parsed as DoctorReportSummary | undefined;
      const checked = { ...outcome, ...(result ? { result } : {}), doctor };
      if (check.status !== 0 || doctor?.status !== 'available') {
        const error = doctor?.issues?.join('; ') || doctor?.checks?.find((item) => !item.passed)?.detail
          || check.stderr.trim() || 'The plugin check did not finish. See https://secondnature.dev/support';
        const nextSteps = action === 'doctor' && doctor?.status === 'unavailable'
          ? [
              ...(!env.hosts[host].detected ? [HOST_SETUP[host]] : []),
              'To add Secondnature to this location, run the following command.',
              nextCommand('install', host, env, options)
            ]
          : ['Resolve the issue above before continuing. See https://secondnature.dev/install#maintenance and check again.', recheck];
        results.push({ ...checked, ok: false, error, nextSteps });
        continue;
      }

      const nextSteps = host === 'codex'
        ? buildCodexNextSteps(scope, targetDir, doctor.marketplaceName ?? marketplaceName, hasCodexCli, action)
        : buildAntigravityNextSteps(
            typeof result?.customizationLink === 'string'
              ? result.customizationLink
              : doctor.customizationLink ?? '[Secondnature](customization://secondnature)'
          );
      results.push({ ...checked, ok: true, nextSteps });
    } catch (error) {
      results.push({
        ...outcome,
        ok: false,
        nextSteps: ['Check the selected location and the issue above. See https://secondnature.dev/install#maintenance', recheck],
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  const ok = results.every((r) => r.ok);
  return {
    ...report,
    ok,
    ...(ok && action === 'install' ? { firstUsePrompt: FIRST_USE_PROMPT } : {})
  };
}
