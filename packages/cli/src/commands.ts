import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectEnvironment, EnvironmentDetection, HostSelector, SupportedHost, UnifiedScope } from './detect.js';

export const FIRST_USE_PROMPT =
  'Use Secondnature to build a tiny CLI calculator in Node.js with add and multiply commands. Pause at the preview and approval gate before writing code.';

const DEFAULT_MARKETPLACE_NAME = 'secondnature';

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

export interface DoctorReportSummary {
  status: string;
  pluginDir: string;
  marketplaceName?: string;
  customizationLink?: string;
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
  action: 'install' | 'upgrade' | 'uninstall' | 'doctor';
  ok: boolean;
  scope: UnifiedScope;
  selectedHosts: SupportedHost[];
  environment: EnvironmentDetection;
  results: HostExecutionOutcome[];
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

function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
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
          'Or restart/refresh the ChatGPT / Codex desktop app plugin picker.'
        ]
      : ['Restart or refresh the ChatGPT / Codex desktop app and enable Secondnature in the local plugin picker.'];
  }
  return hasCodexCli
    ? [
        `${prefix}: codex plugin marketplace add ${quotedTarget} && codex plugin add ${pluginRef}`,
        `Or open ${quotedTarget} in the ChatGPT / Codex desktop app and enable Secondnature.`
      ]
    : [`Open ${quotedTarget} in the ChatGPT / Codex desktop app and enable Secondnature from its local plugin picker.`];
}

function buildAntigravityNextSteps(customizationLink: string): string[] {
  return [
    `Open Google Antigravity Customizations and toggle ${customizationLink}.`,
    'Secondnature never reads or modifies ~/.gemini/config/config.json.'
  ];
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
  const explicitMarketplaceName = options.marketplaceName?.trim() || undefined;
  const fallbackMarketplaceName = explicitMarketplaceName ?? DEFAULT_MARKETPLACE_NAME;
  const env = detectEnvironment({ targetDir });
  const selector: HostSelector = options.host ?? 'auto';
  const selectedHosts = resolveSelectedHosts(selector, env, action, scope);

  if (!env.nodeSupported) {
    return {
      action,
      ok: false,
      scope,
      selectedHosts,
      environment: env,
      results: [
        {
          host: selectedHosts[0] ?? 'codex',
          ok: false,
          action,
          scope,
          nextSteps: ['Install Node.js >= 22.0.0 and retry.'],
          error: `Node.js >= 22.0.0 is required (detected v${env.nodeVersion}).`
        }
      ]
    };
  }

  if (selectedHosts.length === 0) {
    return {
      action,
      ok: false,
      scope,
      selectedHosts: [],
      environment: env,
      results: [],
      ...(action === 'install' ? { firstUsePrompt: FIRST_USE_PROMPT } : {})
    };
  }

  const results: HostExecutionOutcome[] = [];

  for (const host of selectedHosts) {
    try {
      const bundleDir = resolveHostBundleDir(
        host,
        host === 'codex' ? options.codexBundleDir : options.antigravityBundleDir
      );

      if (host === 'codex') {
        const codexMode = scope === 'personal' ? 'personal' : 'repo';
        const baseModeArgs = ['--mode', codexMode, ...(codexMode === 'repo' ? ['--target-dir', targetDir] : [])];
        const marketArgs = explicitMarketplaceName ? ['--marketplace-name', explicitMarketplaceName] : [];

        if (action === 'install' || action === 'upgrade') {
          const actionArgs = [
            action,
            ...baseModeArgs,
            ...marketArgs,
            ...(options.withAgents ?? true ? ['--with-agents'] : []),
            ...(options.force ? ['--force'] : [])
          ];
          const run = runBundledCli(bundleDir, actionArgs);
          if (run.status !== 0 || !run.parsed) {
            throw new Error((run.stderr || run.stdout || `Codex ${action} failed`).trim());
          }
          const docRun = runBundledCli(bundleDir, ['doctor', ...baseModeArgs, ...marketArgs]);
          const doc = docRun.parsed as DoctorReportSummary | undefined;
          const ok = docRun.status === 0 && doc?.status === 'available';
          const resolvedMarket =
            typeof run.parsed.marketplaceName === 'string'
              ? run.parsed.marketplaceName
              : doc?.marketplaceName ?? fallbackMarketplaceName;
          results.push({
            host,
            ok,
            action,
            scope,
            result: run.parsed,
            doctor: doc,
            nextSteps: buildCodexNextSteps(scope, targetDir, resolvedMarket, Boolean(env.hosts.codex.binaryPath), action),
            ...(!ok
              ? {
                  error:
                    (doc?.issues && doc.issues.length > 0 ? doc.issues.join('; ') : run.stderr || docRun.stderr).trim()
                }
              : {})
          });
        } else if (action === 'uninstall') {
          const actionArgs = [
            'uninstall',
            ...baseModeArgs,
            ...marketArgs,
            ...(options.withAgents ?? true ? ['--with-agents'] : []),
            ...(options.force ? ['--force'] : [])
          ];
          const run = runBundledCli(bundleDir, actionArgs);
          if (run.status !== 0 || !run.parsed) {
            throw new Error((run.stderr || run.stdout || 'Codex uninstall failed').trim());
          }
          const resolvedMarket =
            typeof run.parsed.marketplaceName === 'string'
              ? run.parsed.marketplaceName
              : fallbackMarketplaceName;
          results.push({
            host,
            ok: true,
            action,
            scope,
            result: run.parsed,
            nextSteps: env.hosts.codex.binaryPath
              ? [
                  `Remove Codex active cache and enabled setting: codex plugin remove ${quoteShellArg(`secondnature@${resolvedMarket}`)}`
                ]
              : ['Restart or refresh the ChatGPT / Codex desktop app to refresh the local plugin list.']
          });
        } else {
          const docRun = runBundledCli(bundleDir, ['doctor', ...baseModeArgs, ...marketArgs]);
          const doc = docRun.parsed as DoctorReportSummary | undefined;
          const ok = docRun.status === 0 && doc?.status === 'available';
          results.push({
            host,
            ok,
            action,
            scope,
            doctor: doc,
            nextSteps: ok
              ? buildCodexNextSteps(
                  scope,
                  targetDir,
                  doc?.marketplaceName ?? fallbackMarketplaceName,
                  Boolean(env.hosts.codex.binaryPath),
                  'doctor'
                )
              : ['Run "npx @secondnature/cli install --host codex" to install or repair the Codex plugin.'],
            ...(!ok
              ? {
                  error:
                    (doc?.issues && doc.issues.length > 0 ? doc.issues.join('; ') : docRun.stderr || 'Doctor failed').trim()
                }
              : {})
          });
        }
      } else {
        const agyMode = scope === 'personal' ? 'global' : 'workspace';
        const baseModeArgs = ['--mode', agyMode, ...(agyMode === 'workspace' ? ['--target-dir', targetDir] : [])];
        const agyValidationArgs = options.noAgyValidate
          ? ['--no-agy-validate']
          : options.agyBinary
            ? ['--agy-bin', options.agyBinary]
            : [];

        if (action === 'install' || action === 'upgrade') {
          const run = runBundledCli(bundleDir, [action, ...baseModeArgs, ...agyValidationArgs]);
          if (run.status !== 0 || !run.parsed) {
            throw new Error((run.stderr || run.stdout || `Antigravity ${action} failed`).trim());
          }
          const docRun = runBundledCli(bundleDir, ['doctor', ...baseModeArgs, ...agyValidationArgs]);
          const doc = docRun.parsed as DoctorReportSummary | undefined;
          const ok = docRun.status === 0 && doc?.status === 'available';
          const link =
            typeof run.parsed.customizationLink === 'string'
              ? run.parsed.customizationLink
              : '[Secondnature](customization://secondnature)';
          results.push({
            host,
            ok,
            action,
            scope,
            result: run.parsed,
            doctor: doc,
            nextSteps: buildAntigravityNextSteps(link),
            ...(!ok
              ? {
                  error:
                    (doc?.issues && doc.issues.length > 0 ? doc.issues.join('; ') : run.stderr || docRun.stderr).trim()
                }
              : {})
          });
        } else if (action === 'uninstall') {
          const run = runBundledCli(bundleDir, ['uninstall', ...baseModeArgs]);
          if (run.status !== 0 || !run.parsed) {
            throw new Error((run.stderr || run.stdout || 'Antigravity uninstall failed').trim());
          }
          results.push({
            host,
            ok: true,
            action,
            scope,
            result: run.parsed,
            nextSteps: [
              'Existing unrelated plugins, ~/.gemini/config/config.json, SECONDNATURE.md, and private project records were preserved.'
            ]
          });
        } else {
          const docRun = runBundledCli(bundleDir, ['doctor', ...baseModeArgs, ...agyValidationArgs]);
          const doc = docRun.parsed as DoctorReportSummary | undefined;
          const ok = docRun.status === 0 && doc?.status === 'available';
          const link = doc?.customizationLink ?? '[Secondnature](customization://secondnature)';
          results.push({
            host,
            ok,
            action,
            scope,
            doctor: doc,
            nextSteps: ok
              ? buildAntigravityNextSteps(link)
              : ['Run "npx @secondnature/cli install --host antigravity" to install or repair the Antigravity plugin.'],
            ...(!ok
              ? {
                  error:
                    (doc?.issues && doc.issues.length > 0 ? doc.issues.join('; ') : docRun.stderr || 'Doctor failed').trim()
                }
              : {})
          });
        }
      }
    } catch (error) {
      results.push({
        host,
        ok: false,
        action,
        scope,
        nextSteps: [],
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return {
    action,
    ok: results.length > 0 && results.every((r) => r.ok),
    scope,
    selectedHosts,
    environment: env,
    results,
    ...(action === 'install' ? { firstUsePrompt: FIRST_USE_PROMPT } : {})
  };
}
