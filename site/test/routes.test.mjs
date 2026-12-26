import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const production = 'https://secondnature.dev';
const publicRoot = new URL('../public/', import.meta.url);
const routes = readdirSync(publicRoot)
  .filter((name) => name.endsWith('.html') && name !== '404.html')
  .map((name) => name === 'index.html' ? '/' : '/' + name.slice(0, -5));
const missing = '/missing/page';
let preview;
let server;

before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL('../serve.mjs', import.meta.url))], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const lines = createInterface({ input: server.stdout });
  const [message] = await once(lines, 'line', { signal: AbortSignal.timeout(8000) });
  lines.close();
  preview = message.match(/http:\/\/127\.0\.0\.1:[1-9]\d*/)?.[0];
  assert.ok(preview, message);
});

after(async () => {
  if (server.exitCode === null && server.signalCode === null) {
    const closed = once(server, 'close');
    server.kill();
    await closed;
  }
});

async function request(route, status = 200, options = {}) {
  const response = await fetch(preview + route, { redirect: 'manual', ...options });
  assert.equal(response.status, status, `${route} returned ${response.status}`);
  return response;
}

test('sitemap and robots advertise every public page at its canonical URL', async () => {
  const robots = await (await request('/robots.txt')).text();
  assert.ok(robots.includes(`Sitemap: ${production}/sitemap.xml`));
  const sitemap = await request('/sitemap.xml');
  assert.match(sitemap.headers.get('content-type'), /^application\/xml/);
  const locations = Array.from((await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g), ([, url]) => url);
  assert.deepEqual(locations.sort(), routes.map((route) => production + route).sort());
});

for (const route of [...routes, missing]) {
  test(`${route} serves the intended HTML with the exact inline theme hash and strict styles`, async () => {
    const response = await request(route, route === missing ? 404 : 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const html = await response.text();
    if (route === missing) {
      assert.equal(html, readFileSync(new URL('404.html', publicRoot), 'utf8'));
    } else {
      const canonical = html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/)?.[1];
      assert.equal(canonical, production + route);
    }

    const scripts = Array.from(html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi));
    assert.equal(scripts.length, 1);
    const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
    const csp = response.headers.get('content-security-policy').split(';').map((rule) => rule.trim());
    assert.ok(csp.includes(`script-src 'self' 'sha256-${hash}'`), 'Inline script must match the served CSP');
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("style-src 'self'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.doesNotMatch(html, /<style\b|\sstyle\s*=|\son(?:click|load|error)\s*=/i);
  });
}

test('local links, fragments, scripts, images, stylesheets and CSS assets resolve over HTTP', async () => {
  const targets = new Map();
  const failures = new Set();

  function addReference(source, value) {
    const url = new URL(value.replaceAll('&amp;', '&'), production + source);
    if (url.origin !== production) {
      return;
    }
    const route = url.pathname + url.search;
    if (!targets.has(route)) {
      targets.set(route, new Set());
    }
    if (url.hash) {
      targets.get(route).add(decodeURIComponent(url.hash.slice(1)));
    }
  }

  for (const route of [...routes, missing]) {
    const html = await (await request(route, route === missing ? 404 : 200)).text();
    for (const [, value] of html.matchAll(/\s(?:href|src|poster)=["']([^"']+)["']/gi)) {
      addReference(route, value);
    }
    for (const [, value] of html.matchAll(/\ssrcset=["']([^"']+)["']/gi)) {
      for (const candidate of value.split(',')) {
        addReference(route, candidate.trim().split(/\s+/)[0]);
      }
    }
  }

  for (const [route, fragments] of targets) {
    const response = await fetch(preview + route, { redirect: 'manual' });
    if (response.status !== (route === missing ? 404 : 200)) {
      failures.add(`${route} returned ${response.status}`);
    }
    if (route.endsWith('.css')) {
      assert.match(response.headers.get('content-type'), /^text\/css/, route);
      for (const [, value] of (await response.text()).matchAll(/url\(\s*["']?([^"'\s)]+)/gi)) {
        addReference(route, value);
      }
    } else if (fragments.size) {
      const ids = new Set(Array.from((await response.text()).matchAll(/\sid=["']([^"']+)["']/g), ([, id]) => id));
      for (const id of fragments) {
        if (!ids.has(id)) {
          failures.add(`${route}#${id} missing`);
        }
      }
    } else {
      const body = await response.arrayBuffer();
      assert.ok(body.byteLength > 0, route);
    }
  }
  assert.deepEqual([...failures], []);
});

test('local images support partial reads, suffix reads and out-of-range requests', async () => {
  const assets = new URL('assets/', publicRoot);
  for (const format of ['webp', 'png']) {
    const files = readdirSync(assets).filter((file) => file.endsWith('.' + format));
    assert.ok(files.length, format);
    for (const file of files) {
      const route = '/assets/' + file;
      const original = readFileSync(new URL(file, assets));
      const head = await request(route, 200, { method: 'HEAD' });
      assert.equal(head.headers.get('content-type'), 'image/' + format);
      assert.equal(head.headers.get('content-length'), String(original.length));
      assert.equal(head.headers.get('accept-ranges'), 'bytes');
      for (const [range, start, end] of [['64-127', 64, 127], ['-32', original.length - 32, original.length - 1]]) {
        const slice = await request(route, 206, { headers: { Range: 'bytes=' + range } });
        assert.equal(slice.headers.get('content-range'), `bytes ${start}-${end}/${original.length}`);
        assert.deepEqual(Buffer.from(await slice.arrayBuffer()), original.subarray(start, end + 1));
      }
      const invalid = await request(route, 416, { headers: { Range: `bytes=${original.length}-` } });
      assert.equal(invalid.headers.get('content-range'), `bytes */${original.length}`);
    }
  }
});

test('homepage copy uses lowercase full workflow and code block containers guard horizontal overflow', () => {
  const home = readFileSync(new URL('index.html', publicRoot), 'utf8');
  assert.match(home, /Follow a sample task board through the full workflow, from the first request to the final checks\./);
  assert.doesNotMatch(home, /through the Full workflow/);

  const support = readFileSync(new URL('support.html', publicRoot), 'utf8');
  for (const [preTag] of support.matchAll(/<pre\b[^>]*>/g)) {
    assert.match(preTag, /\brole="region"/);
    assert.match(preTag, /\btabindex="0"/);
  }
  const supportIds = new Set(Array.from(support.matchAll(/\sid="([^"]+)"/g), ([, id]) => id));
  for (const [, target] of support.matchAll(/commandfor="([^"]+)"/g)) {
    assert.ok(supportIds.has(target), target);
  }

  const styles = readFileSync(new URL('styles.css', publicRoot), 'utf8');
  assert.match(styles, /pre\s*\{[^}]*overflow-x:\s*auto;/s);
  assert.match(styles, /pre\s*>\s*code\s*\{[^}]*inline-size:\s*max-content;[^}]*padding:\s*16px 18px;/s);
  assert.match(styles, /\.doc-article\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s);
  assert.match(styles, /\.faq-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s);
  assert.match(styles, /\.faq-list details\s*\{[^}]*min-width:\s*0;/s);
});
