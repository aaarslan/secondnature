import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { detectEnvironment, parseUnifiedCliArgs, setupGuidance, UnifiedActionReport } from '../src/index.js';

const RUNNER = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const CLI_BIN = path.resolve(import.meta.dirname, '../../dist/cli.js');
const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

function runCliSubprocess(
  args: string[],
  envOverrides: Record<string, string>
): { status: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '',
    ...envOverrides
  };
  try {
    const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? ''
    };
  }
}

const { version: CLI_PKG_VERSION } = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'packages', 'cli', 'package.json'), 'utf8')
) as { version: string };

describe('@secondnature/cli unified installer', () => {
  it('preserves customized Codex templates when explicitly opting out of agents on a forced upgrade', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-preserve-'));
    const env = { HOME: home, USERPROFILE: home, PATH: path.dirname(process.execPath) };
    try {
      const install = runCliSubprocess(['install', '--host', 'codex'], env);
      assert.equal(install.status, 0, install.stdout + install.stderr);
      const agents = path.join(home, '.codex', 'agents');
      const template = fs.readdirSync(agents).find((name) => name.endsWith('.toml'));
      assert.ok(template);
      const file = path.join(agents, template);
      const original = fs.readFileSync(file, 'utf8');
      const edited = original.replace('description = "', 'description = "Custom ');
      assert.notEqual(edited, original);
      fs.writeFileSync(file, edited);

      const upgrade = runCliSubprocess(['upgrade', '--host', 'codex', '--no-agents', '--force', '--json'], env);
      assert.equal(upgrade.status, 0, upgrade.stdout + upgrade.stderr);
      const report: UnifiedActionReport = JSON.parse(upgrade.stdout);
      assert.deepEqual(report.results[0]?.result?.upgradedAgents, []);
      assert.equal(fs.readFileSync(file, 'utf8'), edited);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('only suggests removing the Codex cache when uninstall removed a plugin in the selected scope', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-empty-'));
    const project = path.join(home, 'project');
    const env = { HOME: home, USERPROFILE: home, PATH: home };
    const projectFlags = ['--scope', 'project', '--target-dir', project];
    try {
      fs.mkdirSync(project);
      fs.writeFileSync(path.join(home, process.platform === 'win32' ? 'codex.EXE' : 'codex'), '', { mode: 0o755 });
      const install = runCliSubprocess(['install', '--host', 'codex', ...projectFlags], env);
      assert.equal(install.status, 0, install.stdout + install.stderr);

      const empty = runCliSubprocess(['uninstall', '--host', 'codex', '--scope', 'personal', '--json'], env);
      assert.equal(empty.status, 0, empty.stdout + empty.stderr);
      const noChange: UnifiedActionReport = JSON.parse(empty.stdout);
      assert.equal(noChange.results[0]?.result?.removedPlugin, false);
      assert.doesNotMatch(empty.stdout, /plugin remove/);
      assert.match(noChange.results[0]?.nextSteps.join(' ') ?? '', /no .*plugin.*scope/i);

      const uninstall = runCliSubprocess(['uninstall', '--host', 'codex', ...projectFlags, '--json'], env);
      assert.equal(uninstall.status, 0, uninstall.stdout + uninstall.stderr);
      const removed: UnifiedActionReport = JSON.parse(uninstall.stdout);
      assert.equal(removed.results[0]?.result?.removedPlugin, true);
      assert.match(removed.results[0]?.nextSteps.join(' ') ?? '', /codex plugin remove secondnature@secondnature/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('prints PowerShell-compatible recovery commands for project folders on Windows', () => {
    const steps = setupGuidance({
      platform: 'win32',
      detectedHosts: [],
      nodeSupported: true,
      targetDir: String.raw`C:\My Work\Casey's tasks`
    }, 'install', { scope: 'project' });
    for (const host of ['codex', 'antigravity']) {
      assert.ok(steps.includes(String.raw`npx.cmd @secondnature/cli@${CLI_PKG_VERSION} install --host ${host} --scope project --target-dir 'C:\My Work\Casey''s tasks'`));
    }
  });

  it('guides users with no local host to the right app and keeps maintenance actions read-only', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-no-host-'));
    const permission = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission';
    const env = {
      HOME: home,
      PATH: '',
      NODE_OPTIONS: `${permission} --allow-fs-read="${path.join(REPO_ROOT, 'packages', 'cli')}"`
    };
    try {
      const detect = runCliSubprocess(['detect', '--target-dir', home], env);
      assert.equal(detect.status, 0, detect.stderr);
      assert.match(detect.stdout, /doctor --host codex --scope project --target-dir/);
      assert.match(detect.stdout, /doctor --host antigravity --scope project --target-dir/);

      const doctor = runCliSubprocess(['doctor'], env);
      assert.equal(doctor.status, 1, doctor.stderr);
      assert.match(doctor.stdout, /developers\.openai\.com\/codex\/quickstart/);
      assert.match(doctor.stdout, /antigravity\.google\/download/);
      assert.ok(doctor.stdout.includes(`${RUNNER} @secondnature/cli@${CLI_PKG_VERSION} doctor --host codex`));
      assert.ok(doctor.stdout.includes(`${RUNNER} @secondnature/cli@${CLI_PKG_VERSION} doctor --host antigravity`));
      assert.doesNotMatch(doctor.stdout, /cli install|first.use|plugin add/i);

      const install = runCliSubprocess(['install', '--scope', 'project', '--target-dir', home, '--json'], env);
      assert.equal(install.status, 1, install.stderr);
      const report: UnifiedActionReport = JSON.parse(install.stdout);
      assert.equal(report.firstUsePrompt, undefined);
      assert.ok(report.nextSteps?.some((step) => step.includes('install --host codex --scope project --target-dir')));
      assert.ok(report.nextSteps?.some((step) => step.includes('install --host antigravity --scope project --target-dir')));

      const remove = runCliSubprocess(['uninstall'], env);
      assert.equal(remove.status, 1, remove.stderr);
      assert.match(remove.stdout, /scope/i);
      assert.doesNotMatch(remove.stdout, /\binstall\b|plugin add|download|quickstart|first.use/i);
      assert.deepEqual(fs.readdirSync(home), []);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('reports missing installations with actionable checks and scope-preserving commands for both hosts', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-missing-'));
    const target = path.join(home, "Casey's tasks");
    fs.mkdirSync(target);
    try {
      const run = runCliSubprocess(
        ['doctor', '--host', 'all', '--scope', 'project', '--target-dir', target, '--marketplace-name', 'tasks', '--json'],
        { HOME: home, PATH: '' }
      );
      assert.equal(run.status, 1, run.stderr);
      const report: UnifiedActionReport = JSON.parse(run.stdout);
      assert.equal(report.results.length, 2);
      for (const outcome of report.results) {
        assert.equal(outcome.doctor?.status, 'unavailable');
        assert.match(outcome.error ?? '', /not installed/i);
        const command = outcome.nextSteps.find((step) => step.startsWith(`${RUNNER} `));
        assert.ok(command?.startsWith(`${RUNNER} @secondnature/cli@${CLI_PKG_VERSION} install --host ${outcome.host} --scope project --target-dir `));
        if (process.platform !== 'win32') {
          const args = execFileSync('/bin/sh', ['-c', `set -- ${command}\nprintf '%s\\n' "$@"`], { encoding: 'utf8' }).trim().split('\n');
          assert.deepEqual(args, [
            'npx', `@secondnature/cli@${CLI_PKG_VERSION}`, 'install', '--host', outcome.host,
            '--scope', 'project', '--target-dir', target,
            ...(outcome.host === 'codex' ? ['--marketplace-name', 'tasks'] : [])
          ]);
        }
      }
      assert.deepEqual(fs.readdirSync(target), []);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps unfinished recovery artifacts visible and withholds activation when a post-install check fails', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-recovery-'));
    const project = path.join(home, 'local tasks');
    const leftover = path.join(project, '.agents', 'plugins', '.secondnature-backup-interrupted');
    fs.mkdirSync(leftover, { recursive: true });
    try {
      const run = runCliSubprocess(
        ['install', '--host', 'all', '--scope', 'project', '--target-dir', project, '--no-agy-validate', '--json'],
        { HOME: home, PATH: path.dirname(process.execPath) }
      );
      assert.equal(run.status, 1, run.stderr);
      const report: UnifiedActionReport = JSON.parse(run.stdout);
      assert.equal(report.firstUsePrompt, undefined);
      assert.equal(report.results.length, 2);
      for (const outcome of report.results) {
        assert.ok(outcome.result?.pluginDir, outcome.error);
        assert.equal(outcome.ok, false);
        assert.equal(outcome.doctor?.status, 'issues');
        assert.match(outcome.error ?? '', /backup-interrupted/);
        const nextSteps = outcome.nextSteps.join('\n');
        assert.ok(nextSteps.includes(`${RUNNER} @secondnature/cli@${CLI_PKG_VERSION} doctor --host ${outcome.host} --scope project --target-dir '${project}'`));
        assert.doesNotMatch(nextSteps, /enable|toggle|plugin add|cli install|--force|--no-agy-validate/i);
      }
      assert.ok(fs.existsSync(leftover));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('detects hosts cleanly, rejects invalid flags, and runs install -> doctor -> upgrade -> uninstall for Codex and Antigravity without touching unrelated user config', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-test-'));
    const fakeHome = path.join(tempRoot, 'home');
    const fakeBin = path.join(tempRoot, 'bin');
    const projectDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config', 'plugins', 'unrelated-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, '.gemini', 'config', 'plugins', 'unrelated-plugin', 'plugin.json'),
      '{"name":"unrelated-plugin"}\n'
    );
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });

    try {
      assert.throws(() => parseUnifiedCliArgs(['install', '--unknown-flag']), /Unknown option/);
      assert.throws(() => parseUnifiedCliArgs(['install', '--scope', 'personal', '--mode', 'repo']), /Conflicting options/);
      assert.throws(() => parseUnifiedCliArgs(['install', '--with-agents', '--no-agents']), /Conflicting options/);

      const detected = detectEnvironment({
        homeDir: fakeHome,
        targetDir: projectDir,
        envPath: fakeBin,
        checkMacApps: false
      });
      assert.equal(detected.nodeSupported, true);
      assert.deepEqual(detected.detectedHosts, ['codex', 'antigravity']);

      const env = { HOME: fakeHome, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}` };

      const detectRun = runCliSubprocess(['detect', '--target-dir', projectDir, '--json'], env);
      assert.equal(detectRun.status, 0);
      const detectJson = JSON.parse(detectRun.stdout) as { detectedHosts: string[] };
      assert.ok(detectJson.detectedHosts.includes('codex'));
      assert.ok(detectJson.detectedHosts.includes('antigravity'));

      const installRun = runCliSubprocess(
        ['install', '--host', 'all', '--scope', 'personal', '--no-agy-validate', '--json'],
        env
      );
      assert.equal(installRun.status, 0, installRun.stdout + installRun.stderr);
      const installJson = JSON.parse(installRun.stdout) as {
        ok: boolean;
        results: Array<{ host: string; ok: boolean; doctor?: { status: string; checks: Array<{ name: string; passed: boolean }> } }>;
        firstUsePrompt?: string;
      };
      assert.equal(installJson.ok, true);
      assert.equal(installJson.results.length, 2);
      assert.match(installJson.firstUsePrompt ?? '', /personal task board.*after I refresh.*before you write project code/i);
      for (const item of installJson.results) {
        assert.equal(item.ok, true, `${item.host} install ok`);
        assert.equal(item.doctor?.status, 'available');
        const mcpCheck = item.doctor?.checks.find((c) => c.name === 'mcp-server-startup');
        assert.equal(mcpCheck?.passed, true, `${item.host} mcp-server-startup`);
      }

      const doctorRun = runCliSubprocess(
        ['doctor', '--host', 'all', '--scope', 'personal', '--no-agy-validate', '--json'],
        env
      );
      assert.equal(doctorRun.status, 0, doctorRun.stdout + doctorRun.stderr);
      const doctorJson = JSON.parse(doctorRun.stdout) as { ok: boolean };
      assert.equal(doctorJson.ok, true);

      const upgradeRun = runCliSubprocess(
        ['upgrade', '--host', 'all', '--scope', 'personal', '--no-agy-validate', '--json'],
        env
      );
      assert.equal(upgradeRun.status, 0, upgradeRun.stdout + upgradeRun.stderr);
      assert.equal((JSON.parse(upgradeRun.stdout) as { ok: boolean }).ok, true);

      const projectInstall = runCliSubprocess(
        ['install', '--host', 'all', '--scope', 'project', '--target-dir', projectDir, '--no-agy-validate', '--json'],
        env
      );
      assert.equal(projectInstall.status, 0, projectInstall.stdout + projectInstall.stderr);
      assert.equal((JSON.parse(projectInstall.stdout) as { ok: boolean }).ok, true);
      assert.ok(fs.existsSync(path.join(projectDir, '.codex', 'plugins', 'secondnature', 'plugin.json')));
      assert.ok(fs.existsSync(path.join(projectDir, '.agents', 'plugins', 'secondnature', 'plugin.json')));

      const uninstallProject = runCliSubprocess(
        ['uninstall', '--host', 'all', '--scope', 'project', '--target-dir', projectDir, '--json'],
        env
      );
      assert.equal(uninstallProject.status, 0, uninstallProject.stdout + uninstallProject.stderr);
      assert.equal(fs.existsSync(path.join(projectDir, '.codex', 'plugins', 'secondnature')), false);
      assert.equal(fs.existsSync(path.join(projectDir, '.agents', 'plugins', 'secondnature')), false);

      const uninstallPersonal = runCliSubprocess(
        ['uninstall', '--host', 'all', '--scope', 'personal', '--json'],
        env
      );
      assert.equal(uninstallPersonal.status, 0, uninstallPersonal.stdout + uninstallPersonal.stderr);
      assert.ok(
        fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'plugins', 'unrelated-plugin', 'plugin.json'))
      );
      assert.equal(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'config.json')), false);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('packs into a standalone zero-dependency npm tarball and executes install + doctor + uninstall completely outside the monorepo', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-pack-test-'));
    const packDir = path.join(tempRoot, 'pack');
    const extractDir = path.join(tempRoot, 'extracted');
    const fakeHome = path.join(tempRoot, 'home');
    fs.mkdirSync(packDir, { recursive: true });
    fs.mkdirSync(extractDir, { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config', 'plugins'), { recursive: true });

    try {
      const cliPkgDir = path.join(REPO_ROOT, 'packages', 'cli');
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'stage-cli.mjs'), '--skip-build'], {
        cwd: REPO_ROOT,
        stdio: 'pipe'
      });
      const tgzName = execFileSync('npm', ['pack', '--silent', '--pack-destination', packDir], {
        cwd: cliPkgDir,
        encoding: 'utf8'
      }).trim();
      const tgzPath = path.join(packDir, tgzName);
      assert.ok(fs.existsSync(tgzPath));

      execFileSync('tar', ['-xzf', tgzPath, '-C', extractDir], { stdio: 'pipe' });
      const unpackedPkgDir = path.join(extractDir, 'package');
      const unpackedPkgJson = JSON.parse(fs.readFileSync(path.join(unpackedPkgDir, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      assert.equal(Object.keys(unpackedPkgJson.dependencies ?? {}).length, 0);

      const unpackedBin = path.join(unpackedPkgDir, 'dist', 'cli.js');
      const env: NodeJS.ProcessEnv = { HOME: fakeHome, PATH: process.env.PATH ?? '' };

      const installOut = execFileSync(
        process.execPath,
        [unpackedBin, 'install', '--host', 'all', '--scope', 'personal', '--no-agy-validate', '--json'],
        { cwd: tempRoot, env, encoding: 'utf8' }
      );
      const installRes = JSON.parse(installOut) as {
        ok: boolean;
        results: Array<{ host: string; ok: boolean; doctor?: { status: string } }>;
      };
      assert.equal(installRes.ok, true);
      assert.equal(installRes.results.length, 2);
      assert.ok(installRes.results.every((r) => r.ok && r.doctor?.status === 'available'));

      const uninstallOut = execFileSync(
        process.execPath,
        [unpackedBin, 'uninstall', '--host', 'all', '--scope', 'personal', '--json'],
        { cwd: tempRoot, env, encoding: 'utf8' }
      );
      assert.equal((JSON.parse(uninstallOut) as { ok: boolean }).ok, true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('rejects ambiguous --target-dir without --scope project and reuses an existing custom Codex marketplace catalog', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-v015-safety-'));
    const home = path.join(tempRoot, 'home');
    const repo = path.join(tempRoot, 'repo');
    const catalogHome = path.join(tempRoot, 'catalog-home');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(path.join(catalogHome, '.agents', 'plugins'), { recursive: true });

    try {
      const homeEnv = { HOME: home, CODEX_HOME: path.join(home, '.codex') };
      const personalInstall = runCliSubprocess(['install', '--host', 'codex', '--json'], homeEnv);
      assert.equal(personalInstall.status, 0, personalInstall.stdout + personalInstall.stderr);
      const projectInstall = runCliSubprocess(
        ['install', '--host', 'codex', '--scope', 'project', '--target-dir', repo, '--json'],
        homeEnv
      );
      assert.equal(projectInstall.status, 0, projectInstall.stdout + projectInstall.stderr);

      const personalDir = path.join(home, '.agents', 'plugins', 'secondnature');
      const projectDir = path.join(repo, '.codex', 'plugins', 'secondnature');
      assert.ok(fs.existsSync(personalDir));
      assert.ok(fs.existsSync(projectDir));

      const ambiguousUninstall = runCliSubprocess(['uninstall', '--target-dir', repo], homeEnv);
      assert.equal(ambiguousUninstall.status, 1);
      assert.match(ambiguousUninstall.stderr, /Ambiguous scope/i);
      assert.ok(fs.existsSync(personalDir));
      assert.ok(fs.existsSync(projectDir));

      const conflictingScope = runCliSubprocess(
        ['install', '--host', 'codex', '--scope', 'personal', '--target-dir', repo],
        homeEnv
      );
      assert.equal(conflictingScope.status, 1);
      assert.match(conflictingScope.stderr, /Conflicting options/i);

      const catalogEnv = { HOME: catalogHome, CODEX_HOME: path.join(catalogHome, '.codex') };
      const catalogPath = path.join(catalogHome, '.agents', 'plugins', 'marketplace.json');
      fs.writeFileSync(
        catalogPath,
        `${JSON.stringify({ name: 'dev-tools', interface: { displayName: 'Dev tools' }, plugins: [{ name: 'other-plugin' }] }, null, 2)}\n`
      );

      const customCatalogInstall = runCliSubprocess(['install', '--host', 'codex', '--json'], catalogEnv);
      assert.equal(customCatalogInstall.status, 0, customCatalogInstall.stdout + customCatalogInstall.stderr);
      const parsed = JSON.parse(customCatalogInstall.stdout) as {
        ok: boolean;
        results: Array<{
          ok: boolean;
          result?: { marketplaceName?: string };
          doctor?: { status?: string; marketplaceName?: string };
          nextSteps: string[];
        }>;
      };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.results[0]?.result?.marketplaceName, 'dev-tools');
      assert.equal(parsed.results[0]?.doctor?.status, 'available');
      assert.ok(
        parsed.results[0]?.nextSteps.some((step) => step.includes('secondnature@dev-tools') || step.includes('desktop app'))
      );

      const catalogAfter = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
        name: string;
        plugins: Array<{ name: string }>;
      };
      assert.equal(catalogAfter.name, 'dev-tools');
      assert.ok(catalogAfter.plugins.some((p) => p.name === 'other-plugin'));
      assert.ok(catalogAfter.plugins.some((p) => p.name === 'secondnature'));

      const spacedRepo = path.join(tempRoot, 'test work');
      fs.mkdirSync(spacedRepo, { recursive: true });
      const spacedInstall = runCliSubprocess(
        ['install', '--host', 'codex', '--scope', 'project', '--target-dir', spacedRepo, '--json'],
        homeEnv
      );
      assert.equal(spacedInstall.status, 0, spacedInstall.stdout + spacedInstall.stderr);
      const spacedParsed = JSON.parse(spacedInstall.stdout) as {
        results: Array<{ nextSteps: string[] }>;
      };
      assert.ok(
        spacedParsed.results[0]?.nextSteps.some((step) => step.includes(`'${spacedRepo}'`))
      );

      fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
      fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'approval_policy = "never"\n', 'utf8');
      const permDocJson = runCliSubprocess(['doctor', '--host', 'codex', '--json'], homeEnv);
      assert.equal(permDocJson.status, 0, permDocJson.stdout + permDocJson.stderr);
      const permParsed = JSON.parse(permDocJson.stdout) as {
        results: Array<{
          doctor?: {
            status: string;
            runtimePermission?: { verifiedByDoctor: boolean; state: string };
            warnings?: string[];
          };
        }>;
      };
      assert.equal(permParsed.results[0]?.doctor?.status, 'available');
      assert.equal(permParsed.results[0]?.doctor?.runtimePermission?.verifiedByDoctor, false);
      assert.equal(permParsed.results[0]?.doctor?.runtimePermission?.state, 'blocked_by_config_never');
      assert.equal(permParsed.results[0]?.doctor?.warnings?.length, 1);

      const permDocText = runCliSubprocess(['doctor', '--host', 'codex'], homeEnv);
      assert.equal(permDocText.status, 0, permDocText.stdout + permDocText.stderr);
      assert.match(permDocText.stdout, /Permissions:/);
      assert.match(permDocText.stdout, /Warning:/);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('prints marketplace remove only when repo uninstall removes a dedicated manifest and reports cliVersion', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cli-mkt-cleanup-'));
    const fakeBin = path.join(tempRoot, 'bin');
    const dedicatedRepo = path.join(tempRoot, 'dedicated');
    const sharedRepo = path.join(tempRoot, 'shared');
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.mkdirSync(dedicatedRepo, { recursive: true });
    fs.mkdirSync(sharedRepo, { recursive: true });
    const fakeCodex = path.join(fakeBin, 'codex');
    fs.writeFileSync(fakeCodex, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const env = { HOME: tempRoot, USERPROFILE: tempRoot, PATH: `${fakeBin}:${path.dirname(process.execPath)}` };
    try {
      const installDedicated = runCliSubprocess(
        ['install', '--host', 'codex', '--scope', 'project', '--target-dir', dedicatedRepo, '--marketplace-name', 'sn-ded', '--json'],
        env
      );
      assert.equal(installDedicated.status, 0, installDedicated.stdout + installDedicated.stderr);
      const installReport = JSON.parse(installDedicated.stdout) as UnifiedActionReport;
      assert.equal(installReport.cliVersion, CLI_PKG_VERSION);

      const removeDedicated = runCliSubprocess(
        ['uninstall', '--host', 'codex', '--scope', 'project', '--target-dir', dedicatedRepo, '--marketplace-name', 'sn-ded', '--json'],
        env
      );
      assert.equal(removeDedicated.status, 0, removeDedicated.stdout + removeDedicated.stderr);
      const dedicatedSteps = (JSON.parse(removeDedicated.stdout) as UnifiedActionReport).results[0]?.nextSteps.join('\n') ?? '';
      assert.match(dedicatedSteps, /codex plugin remove secondnature@sn-ded/);
      assert.match(dedicatedSteps, /codex plugin marketplace remove sn-ded/);

      const sharedMarketplace = path.join(sharedRepo, '.agents', 'plugins', 'marketplace.json');
      fs.mkdirSync(path.dirname(sharedMarketplace), { recursive: true });
      fs.writeFileSync(
        sharedMarketplace,
        JSON.stringify({ name: 'sn-shared', plugins: [{ name: 'other-plugin', source: { source: 'local', path: './other' } }] }, null, 2)
      );
      const installShared = runCliSubprocess(
        ['install', '--host', 'codex', '--scope', 'project', '--target-dir', sharedRepo, '--marketplace-name', 'sn-shared', '--json'],
        env
      );
      assert.equal(installShared.status, 0, installShared.stdout + installShared.stderr);
      const removeShared = runCliSubprocess(
        ['uninstall', '--host', 'codex', '--scope', 'project', '--target-dir', sharedRepo, '--marketplace-name', 'sn-shared', '--json'],
        env
      );
      assert.equal(removeShared.status, 0, removeShared.stdout + removeShared.stderr);
      const sharedSteps = (JSON.parse(removeShared.stdout) as UnifiedActionReport).results[0]?.nextSteps.join('\n') ?? '';
      assert.match(sharedSteps, /codex plugin remove secondnature@sn-shared/);
      assert.doesNotMatch(sharedSteps, /codex plugin marketplace remove/);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('keeps packages/cli source and test files free of stray comments', () => {
    const cliPkg = path.join(REPO_ROOT, 'packages', 'cli');
    const files: string[] = [];
    for (const dir of ['src', 'test']) {
      const full = path.join(cliPkg, dir);
      for (const entry of fs.readdirSync(full)) {
        if (entry.endsWith('.ts')) {
          files.push(path.join(full, entry));
        }
      }
    }
    assert.ok(files.length >= 4);
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx += 1) {
        const trimmed = (lines[idx] ?? '').trim();
        if (idx === 0 && trimmed.startsWith('#!')) {
          continue;
        }
        assert.equal(
          trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('* '),
          false,
          `Stray comment in ${path.relative(REPO_ROOT, file)}:${idx + 1}`
        );
      }
    }
  });
});
