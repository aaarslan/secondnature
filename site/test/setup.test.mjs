import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { selectedOptions } from '../public/setup.js';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const releases = 'https://github.com/aaarslan/secondnature/releases';
const guide = readFileSync(new URL('../public/install.html', import.meta.url), 'utf8');
const choices = Array.from(guide.matchAll(/<input\b[^>]*type="radio"[^>]*>/g), ([input]) => ({
  name: input.match(/name="([^"]+)"/)[1],
  value: input.match(/value="([^"]+)"/)[1],
  defaultChecked: /\bchecked\b/.test(input)
}));

test('setup accepts only offered choices and keeps the default project for links from the homepage', () => {
  const defaults = { host: 'codex', platform: 'macos', project: 'tasks' };
  assert.deepEqual(Object.fromEntries(selectedOptions(choices, '')), defaults);
  assert.deepEqual(Object.fromEntries(selectedOptions(choices, '?host=all&platform=unknown&project=__proto__')), defaults);
  for (const host of ['codex', 'antigravity']) {
    for (const platform of ['macos', 'windows', 'linux']) {
      const options = selectedOptions(choices, `?platform=${platform}&host=${host}`);
      assert.deepEqual(Object.fromEntries(options), { ...defaults, host, platform });
    }
  }
});

test('every copyable install, check and maintenance command targets only the selected app', () => {
  const ids = Array.from(guide.matchAll(/\bid="([^"]+)"/g), ([, id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, target] of guide.matchAll(/commandfor="([^"]+)"/g)) {
    assert.ok(ids.includes(target), target);
  }
  const operations = {
    'cmd-install-page-npx': 'install',
    'cmd-retry-doctor': 'doctor',
    'cmd-install-page-doctor': 'doctor',
    'cmd-install-page-upgrade': 'upgrade',
    'cmd-install-page-uninstall': 'uninstall'
  };
  for (const [target, action] of Object.entries(operations)) {
    assert.ok(guide.includes(`commandfor="${target}"`));
    const command = guide.match(new RegExp(`<code id="${target}">([\\s\\S]+?)</code>`))[1];
    for (const host of ['codex', 'antigravity']) {
      for (const platform of ['macos', 'windows', 'linux']) {
        const selected = selectedOptions(choices, `?host=${host}&platform=${platform}`);
        const text = command.replace(/<span data-(host|platform)="([^"]+)">([^<]*)<\/span>/g, (_, name, id, value) =>
          id === selected.get(name) ? value : ''
        );
        const runner = platform === 'windows' ? 'npx.cmd' : 'npx';
        assert.equal(text.trim(), `${runner} @secondnature/cli@${version} ${action} --host ${host}`);
      }
    }
  }
});

test('homepage links the displayed version to the matching GitHub release', () => {
  const home = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const links = Array.from(home.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g));
  const release = links.find(([, href]) => href === `${releases}/tag/v${version}`);
  assert.equal(release?.[2].trim(), `v${version}`);
});

test('release labels, walkthroughs and installer references use the same workspace version', () => {
  for (const page of ['index', 'engineering', 'install', 'support']) {
    const html = readFileSync(new URL(`../public/${page}.html`, import.meta.url), 'utf8');
    const versions = Array.from(html.matchAll(/(?:\bv|@secondnature\/cli@)(\d+\.\d+\.\d+(?:-[\w-]+(?:\.\d+)?)?)/g), match => match[1]);
    assert.deepEqual(new Set(versions), new Set([version]), page);
  }
});

test('manual downloads, extraction and maintenance use the workspace release for each host', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const download = `${releases}/download/v${version}`;
  const downloads = new Set([`${download}/SHA256SUMS.txt`]);
  const archives = new Map();
  const commands = new Set();
  const scopes = { codex: ['personal', 'repo'], antigravity: ['global', 'workspace'] };
  for (const [host, modes] of Object.entries(scopes)) {
    const bundle = `secondnature-${host}-v${version}`;
    downloads.add(`${download}/${bundle}.zip`);
    archives.set(`${bundle}.zip`, `./${bundle}`);
    for (const mode of modes) {
      for (const action of ['install', 'doctor', 'upgrade']) {
        commands.add(`node ./${bundle}/cli/cli.js ${action} --mode ${mode}`);
      }
    }
  }
  for (const [name, source] of Object.entries({ guide, readme })) {
    const paths = Array.from(source.matchAll(/FILE="([^"]+)".*?\s+DIR="([^"]+)"/g), ([, file, dir]) => [file, dir]);
    assert.ok(source.includes(`${releases}/tag/v${version}`), `${name} release tag`);
    assert.deepEqual(new Set(source.match(/https:\/\/[^")\s]+\/releases\/download\/[^")\s]+/g)), downloads, name);
    assert.deepEqual(new Map(paths), archives, name);
    assert.deepEqual(new Set(source.match(/node \.\/secondnature-\S+ \w+ --mode \w+/g)), commands, name);
  }
});

test('each selected starter offers one prompt and the default matches the CLI', () => {
  const projects = choices.filter(({ name }) => name === 'project');
  assert.ok(projects.some(({ value }) => value === 'calculator'));
  const prompts = Array.from(guide.matchAll(/<span data-project="([^"]+)">([^<]+)<\/span>/g));
  for (const { value } of projects) {
    const selected = selectedOptions(choices, `?project=${value}`);
    assert.equal(selected.get('project'), value);
    const matching = prompts.filter(([, project]) => project === value);
    assert.equal(matching.length, 1);
    assert.match(matching[0][2], /^Use Secondnature to build .*preview/i);
  }
  const cli = readFileSync(new URL('../../packages/cli/src/commands.ts', import.meta.url), 'utf8');
  const prompt = prompts.find(([, project]) => project === selectedOptions(choices, '').get('project'))[2];
  assert.ok(cli.includes(prompt));
  assert.match(prompt, /personal task board.*after I refresh/);
});

test('expanded guides follow host changes, preserve manual tabs and reveal explicit command links', async (t) => {
  const nodes = new Map();
  const panels = new Map();
  const scrolled = [];
  const inputs = choices.map(choice => Object.assign(new EventTarget(), choice));
  const main = {
    querySelectorAll: selector => selector === 'input[type="radio"]' ? inputs : [],
    contains: node => nodes.has(node.id)
  };

  class FixtureElement extends EventTarget {
    constructor(parentElement, attributes = {}) {
      super();
      this.parentElement = parentElement;
      Object.assign(this, attributes);
      if (this.id) nodes.set(this.id, this);
    }
    matches(selector) {
      if (selector === '[role="tab"]') return this.role === 'tab';
      return selector === '[role="tabpanel"][hidden]' && this.role === 'tabpanel' && this.hidden;
    }
    getAttribute(key) { return this[key]; }
    setAttribute(key, value) { this[key] = value; }
    removeAttribute(key) { delete this[key]; }
    toggleAttribute(key, value) { this[key] = value; }
    scrollIntoView() { scrolled.push(this.id); }
    focus() { assert.fail('Guide updates must not move focus'); }
  }
  class Details extends FixtureElement {}

  function section(id, name) {
    const details = new Details(main, { id, open: false });
    const list = guide.split(`data-tabs="${name}"`)[1].split('</div>')[0];
    const tabs = [];
    for (const [, id, selected] of list.matchAll(/role="tab" id="([^"]+)" aria-selected="(true|false)"/g)) {
      tabs.push(new FixtureElement(details, { role: 'tab', id, 'aria-selected': selected }));
      panels.set(id, new FixtureElement(details, { role: 'tabpanel', 'aria-labelledby': id, hidden: selected === 'false' }));
    }
    return {
      querySelector(selector) {
        if (selector.endsWith('[role="tablist"]')) return { querySelectorAll: () => tabs };
        if (selector.endsWith('.tabpanels')) return { querySelectorAll: () => tabs.map(tab => panels.get(tab.id)) };
        return null;
      }
    };
  }

  const shells = [section('install', 'install-host'), section('maintenance', 'maintenance-scope')];
  const location = new URL('https://secondnature.dev/install?host=antigravity#install');
  const window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) });
  const document = Object.assign(new EventTarget(), {
    querySelector: selector => selector === '.setup' ? main : null,
    querySelectorAll: () => shells,
    getElementById: id => nodes.get(id)
  });
  const history = { replaceState: (_, __, url) => { location.href = url; } };
  const globals = { window, document, location, history, HTMLDetailsElement: Details, HTMLButtonElement: class {} };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) delete globalThis[key];
  });

  function choose(value) {
    inputs.find(input => input.value === value).dispatchEvent(new Event('change'));
  }
  function visible() {
    const selected = [...panels.keys()].filter(id => nodes.get(id).getAttribute('aria-selected') === 'true');
    assert.deepEqual(selected, [...panels.keys()].filter(id => !panels.get(id).hidden));
    return selected;
  }

  await import('../public/app.js');
  assert.equal(nodes.get('install').open, true);
  await import('../public/setup.js?expanded');
  assert.deepEqual(visible(), ['host-agy-tab', 'maint-agy-global-tab']);
  nodes.get('maintenance').open = true;
  choose('codex');
  assert.deepEqual(visible(), ['host-codex-tab', 'maint-codex-personal-tab']);
  location.href = 'https://secondnature.dev/install?host=antigravity#maintenance';
  window.dispatchEvent(new Event('popstate'));
  assert.deepEqual(visible(), ['host-agy-tab', 'maint-agy-global-tab']);

  location.hash = '#maint-agy-ws-tab';
  window.dispatchEvent(new Event('hashchange'));
  nodes.get('host-codex-tab').dispatchEvent(new Event('click'));
  choose('windows');
  choose('calculator');
  assert.deepEqual(visible(), ['host-codex-tab', 'maint-agy-ws-tab']);

  const id = 'cmd-maint-codex-repo-upgrade';
  new FixtureElement(panels.get('maint-codex-repo-tab'), { id });
  location.href = `https://secondnature.dev/install?host=codex#${id}`;
  window.dispatchEvent(new Event('popstate'));
  assert.deepEqual(visible(), ['host-codex-tab', 'maint-codex-repo-tab']);
  assert.deepEqual(scrolled, ['host-codex-tab']);
});

test('engineering demo announces step changes, moves focus at boundaries, and repo coexistence names match', () => {
  const engineering = readFileSync(new URL('../public/engineering.html', import.meta.url), 'utf8');
  const appScript = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(engineering, /data-step-counter[^>]*aria-live="polite"/);
  assert.match(appScript, /activateTab\(tabs\[nextIndex\],\s*\{\s*focus:\s*nextIndex === 0\s*\}\)/);
  assert.match(appScript, /activateTab\(tabs\[nextIndex\],\s*\{\s*focus:\s*nextIndex === tabs\.length - 1\s*\}\)/);
  assert.match(guide, /secondnature@secondnature-repo/);
});
