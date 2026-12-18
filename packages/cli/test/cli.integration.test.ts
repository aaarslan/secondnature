import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { detectEnvironment, parseUnifiedCliArgs } from '../src/index.js';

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

describe('@secondnature/cli unified installer', () => {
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
      assert.ok(installJson.firstUsePrompt?.includes('Secondnature'));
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
