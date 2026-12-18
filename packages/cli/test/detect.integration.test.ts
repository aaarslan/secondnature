import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, TestContext } from 'node:test';
import { resolveSelectedHosts } from '../src/commands.js';
import { detectEnvironment } from '../src/detect.js';

function workspace(t: TestContext) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-detect-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const detect = (targetDir = homeDir) => detectEnvironment({ homeDir, targetDir, envPath: '', checkMacApps: false });
  function install(root: string, record: Record<string, string>, folder = '.agents') {
    const plugin = path.join(root, folder, 'plugins', 'secondnature');
    fs.mkdirSync(plugin, { recursive: true });
    const marker = path.join(plugin, '.secondnature-install.json');
    fs.writeFileSync(marker, JSON.stringify({ pluginName: 'secondnature', version: '0.2.0', ...record }));
    return marker;
  }
  return { homeDir, detect, install };
}

it('uses the owner of the shared plugin path when the current folder is home', t => {
  const { homeDir, detect, install } = workspace(t);
  install(homeDir, { host: 'codex', mode: 'personal' });
  const personal = detect();
  assert.deepEqual(personal.detectedHosts, ['codex']);
  assert.equal(personal.hosts.codex.personalPluginInstalled, true);
  assert.equal(personal.hosts.antigravity.projectPluginInstalled, false);
  assert.deepEqual(resolveSelectedHosts('auto', personal, 'install', 'personal'), ['codex']);

  install(homeDir, { host: 'antigravity', mode: 'workspace' });
  const project = detect();
  assert.deepEqual(project.detectedHosts, ['antigravity']);
  assert.equal(project.hosts.codex.personalPluginInstalled, false);
  assert.equal(project.hosts.antigravity.projectPluginInstalled, true);
});

it('routes legacy Codex repo upgrades and recognizes coexisting project installs', t => {
  const { homeDir, detect, install } = workspace(t);
  const project = path.join(homeDir, 'my project');
  install(project, { mode: 'repo', marketplaceName: 'team', version: '0.1.1' });
  const legacy = detect(project);
  assert.deepEqual(resolveSelectedHosts('auto', legacy, 'upgrade', 'project'), ['codex']);
  assert.equal(legacy.hosts.codex.projectPluginInstalled, true);
  assert.equal(legacy.hosts.antigravity.projectPluginInstalled, false);

  install(project, { host: 'codex', mode: 'repo' }, '.codex');
  install(project, { host: 'antigravity', mode: 'workspace' });
  assert.deepEqual(resolveSelectedHosts('auto', detect(project), 'uninstall', 'project'), ['codex', 'antigravity']);
});

it('does not assign a corrupt or conflicting project record to either host', t => {
  const { homeDir, detect, install } = workspace(t);
  const project = path.join(homeDir, 'app');
  const marker = install(project, { host: 'codex', mode: 'workspace' });
  assert.deepEqual(detect(project).detectedHosts, []);
  fs.writeFileSync(marker, '{');
  assert.deepEqual(detect(project).detectedHosts, []);
  assert.equal(fs.readFileSync(marker, 'utf8'), '{');
});
