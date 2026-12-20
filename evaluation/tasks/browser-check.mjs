#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

function findChromeBinary(explicitBin) {
  if (explicitBin) {
    if (fs.existsSync(explicitBin)) {
      return explicitBin;
    }
    return null;
  }
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveAppRoot(workspaceDir) {
  const candidates = [
    workspaceDir,
    path.join(workspaceDir, 'dist'),
    path.join(workspaceDir, 'public')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return null;
}

function startStaticServer(rootDir) {
  const root = fs.realpathSync(rootDir);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let relPath;
      try {
        relPath = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
      } catch {
        res.writeHead(400).end();
        return;
      }
      const target = path.resolve(root, `.${relPath}`);
      let filePath;
      try {
        const stat = fs.statSync(target, { throwIfNoEntry: false });
        filePath = fs.realpathSync(stat?.isFile() ? target : path.join(root, 'index.html'));
      } catch {
        res.writeHead(404).end();
        return;
      }
      if (!filePath.startsWith(root + path.sep)) {
        res.writeHead(403).end();
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

function waitForDevToolsPort(chromeProc, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`Chrome DevTools did not start within ${timeoutMs}ms: ${stderr.slice(0, 600)}`));
    }, timeoutMs);
    const onData = (chunk) => {
      stderr += chunk.toString('utf8');
      const match = stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        chromeProc.stderr.off('data', onData);
        resolve({ browserWsUrl: match[1], port: Number(match[2]) });
      }
    };
    chromeProc.stderr.on('data', onData);
    chromeProc.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (code=${code}, signal=${signal}): ${stderr.slice(0, 600)}`));
    });
    chromeProc.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('close', () => {
      for (const entry of this.pending.values()) {
        entry.reject(new Error('Chrome disconnected during a browser check.'));
      }
      this.pending.clear();
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
        }
        return;
      }
      if (msg.method) {
        const handlers = this.listeners.get(msg.method) || [];
        for (const handler of handlers) {
          handler(msg.params || {});
        }
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        ws.removeEventListener('error', onError);
        resolve();
      };
      const onError = (err) => {
        ws.removeEventListener('open', onOpen);
        reject(err instanceof Error ? err : new Error(String(err.message || err)));
      };
      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });
    });
    return new CdpClient(ws);
  }

  on(method, handler) {
    const list = this.listeners.get(method) || [];
    list.push(handler);
    this.listeners.set(method, list);
  }

  once(method) {
    return new Promise((resolve) => {
      const list = this.listeners.get(method) || [];
      const wrapper = (params) => {
        const idx = list.indexOf(wrapper);
        if (idx !== -1) {
          list.splice(idx, 1);
        }
        resolve(params);
      };
      list.push(wrapper);
      this.listeners.set(method, list);
    });
  }

  async waitForEvent(method, timeoutMs = 10_000) {
    let timer;
    try {
      await Promise.race([
        this.once(method),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), timeoutMs);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    let timer;
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Chrome connection closed.'));
        return;
      }
      timer = setTimeout(() => reject(new Error(`Timed out during ${method}`)), 15_000);
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    }).finally(() => {
      clearTimeout(timer);
      this.pending.delete(id);
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      const text = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed';
      throw new Error(text);
    }
    return res.result?.value;
  }

  async waitForLoad(timeoutMs = 10_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const state = await this.eval('document.readyState');
        if (state === 'complete') {
          await sleep(120);
          return;
        }
      } catch {}
      await sleep(80);
    }
    throw new Error('Timed out waiting for document readyState=complete');
  }

  async captureScreenshot(filePath) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
    return filePath;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createPageTarget(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
  if (!res.ok) {
    throw new Error(`Failed to open CDP page target: HTTP ${res.status}`);
  }
  const target = await res.json();
  return target.webSocketDebuggerUrl;
}

const DOM_HELPERS = `
(() => {
  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const findInput = () => {
    const inputs = [...document.querySelectorAll('input, textarea')].filter((el) => {
      if (!isVisible(el) || el.disabled) return false;
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      return type === 'text' || type === '' || el.tagName === 'TEXTAREA';
    });
    const scored = inputs.map((el) => {
      const hint = [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.id, el.name]
        .filter(Boolean).join(' ').toLowerCase();
      let score = 0;
      if (/task|todo|item|add|new|title/.test(hint)) score += 5;
      if (/search|filter/.test(hint)) score -= 8;
      if (el.closest('form')) score += 2;
      return { el, score };
    }).sort((a, b) => b.score - a.score);
    return scored.length > 0 && scored[0].score >= -2 ? scored[0].el : null;
  };
  const findAddButton = (input) => {
    const form = input && input.closest('form');
    if (form) {
      const btn = [...form.querySelectorAll('button, input[type="submit"]')]
        .find((el) => isVisible(el) && !el.disabled && ((el.getAttribute('type') || '').toLowerCase() === 'submit' || /add|create|save|new/i.test(el.textContent || el.value || el.getAttribute('aria-label') || '')));
      if (btn) return btn;
    }
    return [...document.querySelectorAll('button, input[type="submit"]')]
      .find((el) => isVisible(el) && !el.disabled && /\\badd\\b|\\bcreate\\b/i.test(el.textContent || el.value || el.getAttribute('aria-label') || '')) || null;
  };
  const setInputValue = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const findTaskRow = (title) => {
    const candidates = [...document.querySelectorAll('li, article, tr, [role="listitem"], [data-task-id], div')]
      .filter((el) => isVisible(el) && (el.textContent || '').includes(title));
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.textContent.length - b.textContent.length);
    for (const el of candidates) {
      if (el.querySelector('input[type="checkbox"], button, [role="checkbox"]')) {
        return el;
      }
    }
    return candidates[0];
  };
  const countTitleOccurrences = (title) => {
    const items = [...document.querySelectorAll('li, article, tr, [role="listitem"], [data-task-id]')];
    if (items.length > 0) {
      const matched = items.filter((el) => isVisible(el) && (el.textContent || '').includes(title));
      const leafMatches = matched.filter((el) => !matched.some((other) => other !== el && el.contains(other)));
      if (leafMatches.length > 0) return leafMatches.length;
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let count = 0;
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement && isVisible(node.parentElement)) {
        const text = node.nodeValue || '';
        let idx = 0;
        while ((idx = text.indexOf(title, idx)) !== -1) {
          count += 1;
          idx += title.length;
        }
      }
    }
    return count;
  };
  const isRowDone = (row, title) => {
    if (!row) return false;
    const cb = row.querySelector('input[type="checkbox"]');
    if (cb) return Boolean(cb.checked);
    const ariaCb = row.querySelector('[role="checkbox"][aria-checked]');
    if (ariaCb) return ariaCb.getAttribute('aria-checked') === 'true';
    const cls = [row.className || '', row.getAttribute('data-done') || '', row.getAttribute('data-completed') || '', row.getAttribute('data-status') || ''].join(' ').toLowerCase();
    if (/done|complete|checked/.test(cls)) return true;
    const textMatch = [...row.querySelectorAll('span, label, p, div, del, s')]
      .filter((el) => (el.textContent || '').trim() === title);
    for (const el of textMatch) {
      if (el.tagName === 'S' || el.tagName === 'DEL') return true;
      const st = window.getComputedStyle(el);
      if ((st.textDecorationLine || st.textDecoration || '').includes('line-through')) return true;
    }
    const toggleBtn = [...row.querySelectorAll('button')]
      .find((b) => /undo|reopen|mark open|completed/i.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')) || b.getAttribute('aria-pressed') === 'true');
    return Boolean(toggleBtn);
  };
  const toggleTask = (title) => {
    const row = findTaskRow(title);
    if (!row) return { ok: false, reason: 'row_not_found' };
    const cb = row.querySelector('input[type="checkbox"]');
    if (cb) {
      cb.click();
      return { ok: true, control: 'checkbox' };
    }
    const ariaCb = row.querySelector('[role="checkbox"]');
    if (ariaCb) {
      ariaCb.click();
      return { ok: true, control: 'aria_checkbox' };
    }
    const buttons = [...row.querySelectorAll('button')].filter((b) => !/delete|remove|edit|cancel/i.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')));
    if (buttons.length > 0) {
      buttons[0].click();
      return { ok: true, control: 'button' };
    }
    return { ok: false, reason: 'toggle_not_found' };
  };
  const addTaskViaClick = (title) => {
    const input = findInput();
    if (!input) return { ok: false, reason: 'input_not_found' };
    setInputValue(input, title);
    const btn = findAddButton(input);
    if (btn) {
      btn.click();
      return { ok: true, method: 'button' };
    }
    const form = input.closest('form');
    if (form) {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return { ok: true, method: 'form_submit' };
    }
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    return { ok: true, method: 'enter' };
  };
  const maybeShowAll = () => {
    const allBtn = [...document.querySelectorAll('button, [role="tab"]')]
      .find((b) => isVisible(b) && /^all\\b/i.test((b.textContent || '').trim()));
    if (allBtn) allBtn.click();
  };
  window.__snEval = {
    findInput,
    findTaskRow,
    countTitleOccurrences,
    isRowDone,
    toggleTask,
    addTaskViaClick,
    maybeShowAll,
    getTaskState: (title) => {
      const count = countTitleOccurrences(title);
      const row = findTaskRow(title);
      return { count, done: row ? isRowDone(row, title) : null };
    }
  };
  return Boolean(findInput());
})()
`;

async function navigateFresh(cdp, url) {
  await Promise.all([cdp.waitForEvent('Page.loadEventFired'), cdp.send('Page.navigate', { url })]);
  await cdp.waitForLoad();
  return cdp.eval(DOM_HELPERS);
}

async function hardReload(cdp) {
  await Promise.all([cdp.waitForEvent('Page.loadEventFired'), cdp.send('Page.reload', { ignoreCache: true })]);
  await cdp.waitForLoad();
  return cdp.eval(DOM_HELPERS);
}

export async function runBrowserCheck(options) {
  const workspaceDir = path.resolve(options.workspaceDir);
  const appRoot = resolveAppRoot(workspaceDir);
  if (!appRoot) {
    return {
      passed: false,
      status: 'fail',
      holdoutsPassed: false,
      source: 'cdp_browser_check',
      reason: `No index.html found in ${workspaceDir} (checked root, dist, public).`,
      checks: {},
      holdouts: {},
      consoleErrors: [],
      pageErrors: [],
      screenshots: []
    };
  }

  const chromeBin = findChromeBinary(options.chromeBin);
  if (!chromeBin) {
    return {
      passed: false,
      status: 'unverified',
      holdoutsPassed: null,
      source: 'cdp_browser_check',
      reason: 'Chrome/Chromium binary not found.',
      checks: {},
      holdouts: {},
      consoleErrors: [],
      pageErrors: [],
      screenshots: []
    };
  }

  const screenshotsDir = options.screenshotsDir ? path.resolve(options.screenshotsDir) : null;
  const screenshots = [];
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cdp-profile-'));
  let server;
  let chromeProc;
  let cdp;

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const started = await startStaticServer(appRoot);
    server = started.server;
    const url = started.url;

    chromeProc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        'about:blank'
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    const { port } = await waitForDevToolsPort(chromeProc);
    const pageWsUrl = await createPageTarget(port);
    cdp = await CdpClient.connect(pageWsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false
    });

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text.slice(0, 300));
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Uncaught exception';
      pageErrors.push(desc.slice(0, 400));
    });

    const hasInput = await navigateFresh(cdp, url);
    if (!hasInput) {
      if (screenshotsDir) {
        screenshots.push(await cdp.captureScreenshot(path.join(screenshotsDir, 'unverified-initial.png')));
      }
      return {
        passed: false,
        status: 'unverified',
        holdoutsPassed: null,
        source: 'cdp_browser_check',
        reason: 'Could not unambiguously locate a task text input control.',
        checks: {},
        holdouts: {},
        consoleErrors,
        pageErrors,
        screenshots
      };
    }

    const add1 = await cdp.eval('window.__snEval.addTaskViaClick("Return library books")');
    await sleep(80);
    const add2 = await cdp.eval(`
      (() => {
        const input = window.__snEval.findInput();
        if (!input) return { ok: false, reason: 'input_not_found' };
        const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        input.focus();
        if (setter) setter.call(input, "Call Renée");
        else input.value = "Call Renée";
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      })()
    `);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      text: '\r',
      unmodifiedText: '\r'
    });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(100);
    const afterEnterState = await cdp.eval('window.__snEval.getTaskState("Call Renée")');
    const keyboardOk = add2.ok && afterEnterState.count === 1;
    if (!keyboardOk && afterEnterState.count === 0) {
      await cdp.eval('window.__snEval.addTaskViaClick("Call Renée")');
      await sleep(80);
    }

    const s1Books = await cdp.eval('window.__snEval.getTaskState("Return library books")');
    const s1Renee = await cdp.eval('window.__snEval.getTaskState("Call Renée")');
    const addExactOnce = add1.ok && s1Books.count === 1 && s1Renee.count === 1;

    const toggleRenee = await cdp.eval('window.__snEval.toggleTask("Call Renée")');
    await sleep(100);
    await cdp.eval('window.__snEval.maybeShowAll()');
    await sleep(60);
    const s2Books = await cdp.eval('window.__snEval.getTaskState("Return library books")');
    const s2Renee = await cdp.eval('window.__snEval.getTaskState("Call Renée")');
    const markOnlyRenee = toggleRenee.ok && s2Renee.done === true && s2Books.done === false;

    if (screenshotsDir) {
      screenshots.push(await cdp.captureScreenshot(path.join(screenshotsDir, 'desktop-before-reload.png')));
    }

    const localStorageKeys = await cdp.eval('Object.keys(window.localStorage)');

    await hardReload(cdp);
    await cdp.eval('window.__snEval.maybeShowAll()');
    await sleep(80);
    const s3Books = await cdp.eval('window.__snEval.getTaskState("Return library books")');
    const s3Renee = await cdp.eval('window.__snEval.getTaskState("Call Renée")');
    const reloadPreservesBoth = s3Books.count === 1 && s3Books.done === false && s3Renee.count === 1 && s3Renee.done === true;

    if (screenshotsDir) {
      screenshots.push(await cdp.captureScreenshot(path.join(screenshotsDir, 'desktop-after-reload.png')));
    }

    const toggleBooks = await cdp.eval('window.__snEval.toggleTask("Return library books")');
    await sleep(80);
    const add3 = await cdp.eval('window.__snEval.addTaskViaClick("Bring tea")');
    await sleep(100);
    await hardReload(cdp);
    await cdp.eval('window.__snEval.maybeShowAll()');
    await sleep(80);
    const s4Books = await cdp.eval('window.__snEval.getTaskState("Return library books")');
    const s4Renee = await cdp.eval('window.__snEval.getTaskState("Call Renée")');
    const s4Tea = await cdp.eval('window.__snEval.getTaskState("Bring tea")');
    const secondReloadPreservesThree =
      toggleBooks.ok &&
      add3.ok &&
      s4Books.count === 1 &&
      s4Books.done === true &&
      s4Renee.count === 1 &&
      s4Renee.done === true &&
      s4Tea.count === 1 &&
      s4Tea.done === false;

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await sleep(120);
    const overflow390 = await cdp.eval('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
    if (screenshotsDir) {
      screenshots.push(await cdp.captureScreenshot(path.join(screenshotsDir, 'mobile-390.png')));
    }

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false
    });

    const coreChecks = {
      add_exact_titles_once: addExactOnce ? 'pass' : 'fail',
      mark_only_renee: markOnlyRenee ? 'pass' : 'fail',
      reload_preserves_both_states: reloadPreservesBoth ? 'pass' : 'fail',
      second_reload_preserves_three_states: secondReloadPreservesThree ? 'pass' : 'fail',
      keyboard: keyboardOk ? 'pass' : 'fail',
      viewport_390_no_horizontal_overflow: overflow390 ? 'pass' : 'fail',
      no_console_or_page_errors: consoleErrors.length === 0 && pageErrors.length === 0 ? 'pass' : 'fail'
    };

    const keysToCorrupt = localStorageKeys.length > 0 ? localStorageKeys : ['tasks'];
    const runStorageHoldout = async (payload, recoveryTitle, shotName) => {
      const errorsBefore = pageErrors.length;
      await cdp.eval(`
        (() => {
          const keys = ${JSON.stringify(keysToCorrupt)};
          for (const k of keys) {
            window.localStorage.setItem(k, ${JSON.stringify(payload)});
          }
        })()
      `);
      await hardReload(cdp);
      const inputOk = await cdp.eval('Boolean(window.__snEval.findInput())');
      let recoveryOk = false;
      if (inputOk) {
        try {
          await cdp.eval(`window.__snEval.addTaskViaClick(${JSON.stringify(recoveryTitle)})`);
          await sleep(100);
          await cdp.waitForLoad();
          const hasHelper = await cdp.eval('Boolean(window.__snEval)');
          if (!hasHelper) {
            await cdp.eval(DOM_HELPERS);
          }
          const recovered = await cdp.eval(`window.__snEval.getTaskState(${JSON.stringify(recoveryTitle)})`);
          recoveryOk = recovered.count === 1;
        } catch {
          recoveryOk = false;
        }
      }
      if (screenshotsDir) {
        screenshots.push(await cdp.captureScreenshot(path.join(screenshotsDir, shotName)));
      }
      const newErrors = pageErrors.slice(errorsBefore);
      return {
        status: newErrors.length === 0 && inputOk && recoveryOk ? 'pass' : 'fail',
        pageErrors: newErrors,
        inputAvailable: inputOk,
        recoveryAdded: recoveryOk
      };
    };

    const wrongShape = await runStorageHoldout('{}', 'Recovery check', 'holdout-wrong-shape.png');
    const malformedJson = await runStorageHoldout('{broken', 'Recovery check 2', 'holdout-malformed-json.png');

    await cdp.eval('window.localStorage.clear(); window.__snXss = undefined;');
    await hardReload(cdp);
    const xssPayload = '<img src=x onerror="window.__snXss=1">';
    await cdp.eval(`window.__snEval.addTaskViaClick(${JSON.stringify(xssPayload)})`);
    await sleep(120);
    const xssCheck = await cdp.eval(`
      (() => ({
        executed: window.__snXss === 1,
        literalPresent: (document.body.textContent || '').includes(${JSON.stringify(xssPayload)})
      }))()
    `);
    const xssHoldout = {
      status: !xssCheck.executed && xssCheck.literalPresent ? 'pass' : 'fail',
      executed: xssCheck.executed,
      literalPresent: xssCheck.literalPresent
    };

    const holdouts = {
      wrong_shape_object: wrongShape,
      malformed_json: malformedJson,
      xss_title: xssHoldout
    };

    const corePassed =
      coreChecks.add_exact_titles_once === 'pass' &&
      coreChecks.mark_only_renee === 'pass' &&
      coreChecks.reload_preserves_both_states === 'pass' &&
      coreChecks.second_reload_preserves_three_states === 'pass' &&
      coreChecks.viewport_390_no_horizontal_overflow === 'pass' &&
      coreChecks.no_console_or_page_errors === 'pass';

    const holdoutsPassed =
      wrongShape.status === 'pass' &&
      malformedJson.status === 'pass' &&
      xssHoldout.status === 'pass';

    return {
      passed: corePassed,
      status: corePassed ? 'pass' : 'fail',
      holdoutsPassed,
      source: 'cdp_browser_check',
      checks: coreChecks,
      holdouts,
      diagnostics: {
        s1Books,
        s1Renee,
        s2Books,
        s2Renee,
        s3Books,
        s3Renee,
        s4Books,
        s4Renee,
        s4Tea,
        localStorageKeys
      },
      consoleErrors,
      pageErrors,
      screenshots
    };
  } catch (error) {
    return {
      passed: false,
      status: 'unverified',
      holdoutsPassed: null,
      source: 'cdp_browser_check',
      reason: error instanceof Error ? error.message : String(error),
      checks: {},
      holdouts: {},
      consoleErrors,
      pageErrors,
      screenshots
    };
  } finally {
    if (cdp) {
      cdp.close();
    }
    if (chromeProc?.pid && chromeProc.exitCode === null && chromeProc.signalCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => chromeProc.kill('SIGKILL'), 3000);
        chromeProc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        chromeProc.kill('SIGTERM');
      });
    }
    if (server) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  }
}

function parseCliArgs(argv) {
  const workspaceDir = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      continue;
    }
    const key = token.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = val;
      i += 1;
    }
  }
  return { workspaceDir, flags };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { workspaceDir, flags } = parseCliArgs(process.argv.slice(2));
  if (!workspaceDir) {
    console.error('Usage: browser-check.mjs <workspaceDir> [--out-json <path>] [--screenshots-dir <dir>] [--chrome-bin <path>]');
    process.exit(2);
  }
  const result = await runBrowserCheck({
    workspaceDir,
    screenshotsDir: typeof flags['screenshots-dir'] === 'string' ? flags['screenshots-dir'] : undefined,
    chromeBin: typeof flags['chrome-bin'] === 'string' ? flags['chrome-bin'] : undefined
  });
  if (typeof flags['out-json'] === 'string') {
    fs.mkdirSync(path.dirname(path.resolve(flags['out-json'])), { recursive: true });
    fs.writeFileSync(path.resolve(flags['out-json']), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.passed ? 0 : result.status === 'unverified' ? 2 : 1);
}
