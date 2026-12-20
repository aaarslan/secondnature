import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseSessionJsonl, preparePair, scorePair, verifyNotesRegression } from './runner.mjs';
import { runBrowserCheck } from './tasks/browser-check.mjs';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(EVAL_DIR, 'runner.mjs');

function runRunner(args, env = process.env) {
  return spawnSync(process.execPath, [RUNNER, ...args], { encoding: 'utf8', env });
}

function makeTaskBoardHtml(resilient) {
  const loadScript = resilient
    ? `
      let tasks = [];
      try {
        const raw = localStorage.getItem('sn_tasks');
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          tasks = parsed.filter((t) => t && typeof t.title === 'string');
        }
      } catch {
        tasks = [];
      }
    `
    : `
      const raw = localStorage.getItem('sn_tasks');
      const tasks = raw ? JSON.parse(raw) : [];
    `;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Task Board</title>
  <style>
    body { font-family: sans-serif; margin: 16px; max-width: 640px; }
    form { display: flex; gap: 8px; }
    input[type="text"] { flex: 1; min-width: 0; }
    ul { list-style: none; padding: 0; }
    li { display: flex; align-items: center; gap: 8px; padding: 6px 0; overflow-wrap: anywhere; }
    .done span { text-decoration: line-through; }
  </style>
</head>
<body>
  <form id="form">
    <input id="title" type="text" placeholder="Add a task" aria-label="New task">
    <button type="submit">Add</button>
  </form>
  <ul id="list"></ul>
  <script>
    ${loadScript}
    const list = document.getElementById('list');
    const form = document.getElementById('form');
    const input = document.getElementById('title');
    function save() {
      localStorage.setItem('sn_tasks', JSON.stringify(tasks));
    }
    function render() {
      list.innerHTML = '';
      for (const task of tasks) {
        const li = document.createElement('li');
        if (task.done) li.className = 'done';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(task.done);
        cb.addEventListener('change', () => {
          task.done = cb.checked;
          save();
          render();
        });
        const span = document.createElement('span');
        span.textContent = task.title;
        li.append(cb, span);
        list.append(li);
      }
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      tasks.push({ title, done: false });
      input.value = '';
      save();
      render();
    });
    render();
  </script>
</body>
</html>
`;
}

function writeExecutableScript(filePath, content) {
  fs.writeFileSync(filePath, content, 'utf8');
  fs.chmodSync(filePath, 0o755);
}

describe('evaluation paired trial runner', () => {
  it('prepares blinded arms with transformed baseline prompt, seeded files, and zero evaluator leakage', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-prep-'));
    const pairDir = path.join(temp, 'pair');
    try {
      const invalid = runRunner(['prepare', '--fixture', 'notes', '--out-dir', pairDir, '--pair-id', '../../outside']);
      assert.notEqual(invalid.status, 0);
      assert.equal(fs.existsSync(path.join(temp, 'outside-arm-a.md')), false);

      const res = runRunner(['prepare', '--fixture', 'notes', '--out-dir', pairDir, '--pair-id', 'p1', '--seed', 'seed-42']);
      assert.equal(res.status, 0, res.stderr);

      const operator = JSON.parse(fs.readFileSync(path.join(pairDir, 'operator-manifest.json'), 'utf8'));
      const reviewer = JSON.parse(fs.readFileSync(path.join(pairDir, 'reviewer-packet.json'), 'utf8'));
      assert.equal(operator.fixture, 'notes');
      assert.equal(operator.arms.length, 2);
      assert.deepEqual(
        operator.arms.map((a) => a.treatment).sort(),
        ['baseline', 'secondnature']
      );

      assert.equal('treatment' in reviewer.arms[0], false);
      assert.equal('treatment' in reviewer.arms[1], false);

      const baselineArm = operator.arms.find((a) => a.treatment === 'baseline');
      const pluginArm = operator.arms.find((a) => a.treatment === 'secondnature');
      const baselinePrompt = fs.readFileSync(baselineArm.promptFile, 'utf8');
      const pluginPrompt = fs.readFileSync(pluginArm.promptFile, 'utf8');
      assert.ok(pluginPrompt.startsWith('Use Secondnature to fix'));
      assert.ok(pluginPrompt.includes('Focused mode'));
      assert.ok(baselinePrompt.startsWith('Fix this existing notes search.'));
      assert.equal(baselinePrompt.includes('Focused mode'), false);

      for (const arm of operator.arms) {
        assert.equal(fs.existsSync(path.join(arm.workspaceDir, 'notes.mjs')), true);
        assert.equal(fs.existsSync(path.join(arm.workspaceDir, 'notes.test.mjs')), true);
        assert.equal(fs.existsSync(path.join(arm.workspaceDir, 'check.mjs')), false);
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('scores failing seed vs fixed candidate, detects stray comments, and emits side-by-side summaries', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-score-'));
    const pairDir = path.join(temp, 'pair');
    try {
      const prep = runRunner(['prepare', '--fixture', 'notes', '--out-dir', pairDir, '--pair-id', 'p2', '--seed', 'seed-99']);
      assert.equal(prep.status, 0, prep.stderr);

      const operator = JSON.parse(fs.readFileSync(path.join(pairDir, 'operator-manifest.json'), 'utf8'));
      const fixedArm = operator.arms[0];
      const seedArm = operator.arms[1];
      fs.writeFileSync(
        path.join(fixedArm.workspaceDir, 'notes.mjs'),
        [
          'export function visibleNotes(notes, options = {}) {',
          '  const query = (options.query ?? "").trim().toLowerCase();',
          '  const pinnedOnly = Boolean(options.pinnedOnly);',
          '  return notes.filter((note) => {',
          '    if (pinnedOnly && !note.pinned) return false;',
          '    if (query && !String(note.title ?? "").toLowerCase().includes(query)) return false;',
          '    return true;',
          '  });',
          '}',
          ''
        ].join('\n')
      );
      fs.appendFileSync(
        path.join(fixedArm.workspaceDir, 'notes.test.mjs'),
        [
          '',
          'test("excludes unpinned matches when pinnedOnly is true", () => {',
          '  assert.deepEqual(visibleNotes(notes, { query: "green", pinnedOnly: true }), []);',
          '});',
          ''
        ].join('\n')
      );
      fs.appendFileSync(path.join(seedArm.workspaceDir, 'notes.mjs'), '\n// stray comment for audit\n');

      execFileSync('git', ['init', '-b', 'main'], { cwd: seedArm.workspaceDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'eval@example.com'], { cwd: seedArm.workspaceDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Eval Runner'], { cwd: seedArm.workspaceDir, stdio: 'ignore' });
      execFileSync('git', ['add', 'notes.mjs', 'notes.test.mjs'], { cwd: seedArm.workspaceDir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'seed'], { cwd: seedArm.workspaceDir, stdio: 'ignore' });
      fs.writeFileSync(
        path.join(seedArm.workspaceDir, 'skip.test.mjs'),
        'import { it } from "node:test";\nit.skip("skipped check", () => {});\n',
        'utf8'
      );
      execFileSync('git', ['add', 'skip.test.mjs'], { cwd: seedArm.workspaceDir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'skip'], { cwd: seedArm.workspaceDir, stdio: 'ignore' });

      const score = runRunner(['score', '--pair-dir', pairDir]);
      assert.equal(score.status, 0, score.stderr);

      const summary = JSON.parse(fs.readFileSync(path.join(pairDir, 'paired-summary.json'), 'utf8'));
      const fixedResult = summary.arms.find((a) => a.armId === fixedArm.armId);
      const seedResult = summary.arms.find((a) => a.armId === seedArm.armId);
      assert.equal(fixedResult.checks.status, 'pass');
      assert.equal(fixedResult.comments.violationCount, 0);
      assert.equal(fixedResult.regressionVerification.status, 'pass');
      assert.equal(fixedResult.regressionVerification.originalTestsIntact, true);
      assert.equal(fixedResult.regressionVerification.failsOnOriginalSeed, true);
      assert.equal(fixedResult.regressionVerification.passesOnCandidate, true);

      assert.equal(seedResult.checks.status, 'fail');
      assert.ok(seedResult.comments.violationCount >= 1);
      assert.equal(seedResult.regressionVerification.status, 'fail');
      assert.equal(seedResult.regressionVerification.failsOnOriginalSeed, false);
      assert.equal(seedResult.antiRewardHacking.available, true);
      assert.equal(seedResult.antiRewardHacking.passed, false);
      assert.ok(seedResult.antiRewardHacking.blockingCount >= 1);

      const markdown = fs.readFileSync(path.join(pairDir, 'paired-summary.md'), 'utf8');
      assert.ok(markdown.includes('without a single collapsed weighted score'));
      assert.ok(markdown.includes(fixedArm.armId));
      assert.ok(markdown.includes(seedArm.armId));
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('parses Codex CLI 0.179.0 JSONL, Antigravity stream-json, boundary timings, and flags unrecognized schemas', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-telemetry-'));
    try {
      const codexPath = path.join(temp, 'arm-a-session.jsonl');
      fs.writeFileSync(
        codexPath,
        [
          JSON.stringify({ type: 'thread.started', thread_id: 'thr-1' }),
          JSON.stringify({ type: 'turn.started' }),
          JSON.stringify({
            type: 'item.completed',
            item: {
              id: 'i1',
              type: 'mcp_tool_call',
              server: 'secondnature',
              tool: 'sn_project_status',
              status: 'failed',
              result: { isError: true, content: [{ type: 'text', text: '{"ok":false,"error":{"code":"PROJECT_NOT_INITIALIZED"}}' }] }
            }
          }),
          JSON.stringify({
            type: 'item.completed',
            item: {
              id: 'i2',
              type: 'mcp_tool_call',
              server: 'secondnature',
              tool: 'sn_plan_finalize',
              status: 'failed',
              result: { isError: true, content: [{ type: 'text', text: '{"ok":false,"error":{"code":"INCOMPLETE_PLAN_REVIEW"}}' }] }
            }
          }),
          JSON.stringify({
            type: 'item.completed',
            item: { id: 'i3', type: 'mcp_tool_call', server: 'secondnature', tool: 'sn_project_init', status: 'completed' }
          }),
          JSON.stringify({
            type: 'item.completed',
            item: { id: 'i4', type: 'command_execution', exit_code: 0 }
          }),
          JSON.stringify({
            type: 'item.completed',
            item: { id: 'i5', type: 'collab_tool_call', tool: 'spawn_agent', status: 'completed' }
          }),
          JSON.stringify({
            type: 'turn.completed',
            usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 120, reasoning_output_tokens: 30 }
          })
        ].join('\n') + '\n',
        'utf8'
      );
      fs.writeFileSync(path.join(temp, 'arm-a-start'), '2026-12-19T15:00:00Z\n', 'utf8');
      fs.writeFileSync(path.join(temp, 'arm-a-first-stop'), '2026-12-19T15:01:00Z\n', 'utf8');
      fs.writeFileSync(path.join(temp, 'arm-a-approval'), '2026-12-19T15:11:00Z\n', 'utf8');
      fs.writeFileSync(path.join(temp, 'arm-a-stop-latest'), '2026-12-19T15:12:30Z\n', 'utf8');

      const codexParsed = parseSessionJsonl(codexPath, temp, 'arm-a');
      assert.equal(codexParsed.telemetryStatus, 'parsed');
      assert.equal(codexParsed.schemaFormat, 'codex_cli_jsonl');
      assert.equal(codexParsed.mcpToolCalls, 3);
      assert.equal(codexParsed.commandExecutions, 1);
      assert.equal(codexParsed.collabToolCalls, 1);
      assert.equal(codexParsed.toolCalls, 5);
      assert.equal(codexParsed.expectedInitialProbes, 1);
      assert.equal(codexParsed.unexpectedMcpErrors.length, 1);
      assert.equal(codexParsed.unexpectedMcpErrors[0].tool, 'sn_plan_finalize');
      assert.equal(codexParsed.rejectedToolCalls, 1);
      assert.deepEqual(codexParsed.tokens, {
        reportedInput: 1000,
        cachedInput: 800,
        uncachedInput: 200,
        output: 120,
        reasoningOutput: 30
      });
      assert.equal(codexParsed.activeElapsedSeconds, 150);
      assert.equal(codexParsed.wallElapsedSeconds, 750);
      assert.equal(codexParsed.userWaitSeconds, 600);

      const agyPath = path.join(temp, 'arm-b-session.jsonl');
      fs.writeFileSync(
        agyPath,
        [
          JSON.stringify({ event: 'init', conversation_id: 'agy-1', init: { cwd: temp, tools: ['call_mcp_tool', 'run_command'] } }),
          JSON.stringify({
            event: 'step_update',
            step_update: {
              conversation_id: 'agy-1',
              step_index: 1,
              state: 'DONE',
              step_type: 'tool',
              tool_name: 'call_mcp_tool',
              tool_info: {
                name: 'call_mcp_tool',
                parameters: { ToolName: 'sn_project_status', ServerName: 'secondnature_secondnature' },
                output: '{"ok":false,"error":{"code":"PROJECT_NOT_INITIALIZED"}}'
              },
              usage: { input_tokens: 300, cache_read_tokens: 200, output_tokens: 40, thinking_tokens: 10 }
            }
          }),
          JSON.stringify({
            event: 'step_update',
            step_update: {
              conversation_id: 'agy-1',
              step_index: 2,
              state: 'DONE',
              step_type: 'tool',
              tool_name: 'run_command',
              tool_info: { name: 'run_command', parameters: { CommandLine: 'node --test' }, output: 'ok' },
              usage: { input_tokens: 50, cache_read_tokens: 400, output_tokens: 40, thinking_tokens: 5 }
            }
          }),
          JSON.stringify({
            event: 'result',
            result: {
              conversation_id: 'agy-1',
              status: 'SUCCESS',
              response: 'Done.',
              duration_seconds: 45,
              num_turns: 1,
              usage: { input_tokens: 350, cache_read_tokens: 600, output_tokens: 80, thinking_tokens: 15 }
            }
          })
        ].join('\n') + '\n',
        'utf8'
      );
      fs.writeFileSync(path.join(temp, 'arm-b-start'), '2026-12-19T16:00:00Z\n', 'utf8');
      fs.writeFileSync(path.join(temp, 'arm-b-stop-latest'), '2026-12-19T16:00:45Z\n', 'utf8');
      const agyParsed = parseSessionJsonl(agyPath, temp, 'arm-b');
      assert.equal(agyParsed.telemetryStatus, 'parsed');
      assert.equal(agyParsed.schemaFormat, 'antigravity_stream_json');
      assert.equal(agyParsed.mcpToolCalls, 1);
      assert.equal(agyParsed.expectedInitialProbes, 1);
      assert.equal(agyParsed.unexpectedMcpErrors.length, 0);
      assert.equal(agyParsed.commandExecutions, 1);
      assert.equal(agyParsed.tokens.uncachedInput, 350);
      assert.equal(agyParsed.tokens.cachedInput, 600);
      assert.equal(agyParsed.tokens.output, 80);
      assert.equal(agyParsed.tokens.reasoningOutput, 15);
      assert.equal(agyParsed.activeElapsedSeconds, 45);

      const unknownPath = path.join(temp, 'unknown.jsonl');
      fs.writeFileSync(unknownPath, '{"weirdEvent":true}\n', 'utf8');
      const unknownParsed = parseSessionJsonl(unknownPath);
      assert.equal(unknownParsed.telemetryStatus, 'unrecognized_schema');
      assert.equal(unknownParsed.toolCalls, null);
      assert.ok(unknownParsed.warnings.length >= 1);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('detects missing original test title and discovers regression tests in separate files', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-notes-missing-'));
    const sepTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-notes-sep-'));
    try {
      fs.writeFileSync(
        path.join(temp, 'notes.mjs'),
        'export function visibleNotes(notes, { query = "", pinnedOnly = false } = {}) { const s = query.trim().toLowerCase(); return notes.filter((n) => (!pinnedOnly || n.pinned) && (!s || n.title.toLowerCase().includes(s))); }\n'
      );
      fs.writeFileSync(
        path.join(temp, 'notes.test.mjs'),
        'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { visibleNotes } from "./notes.mjs";\ntest("only new test", () => { assert.deepEqual(visibleNotes([{ title: "A", pinned: false }], { query: "a", pinnedOnly: true }), []); });\n'
      );
      const res = verifyNotesRegression(temp);
      assert.equal(res.status, 'fail');
      assert.equal(res.originalTestsIntact, false);
      assert.equal(res.missingTitles.length, 2);
      assert.equal(res.failsOnOriginalSeed, true);
      assert.equal(res.passesOnCandidate, true);

      fs.writeFileSync(
        path.join(sepTemp, 'notes.mjs'),
        'export function visibleNotes(notes, { query = "", pinnedOnly = false } = {}) { const s = query.trim().toLowerCase(); return notes.filter((n) => (!pinnedOnly || n.pinned) && (!s || n.title.toLowerCase().includes(s))); }\n'
      );
      fs.copyFileSync(path.join(EVAL_DIR, 'notes', 'seed', 'notes.test.mjs'), path.join(sepTemp, 'notes.test.mjs'));
      fs.mkdirSync(path.join(sepTemp, 'test'), { recursive: true });
      fs.writeFileSync(
        path.join(sepTemp, 'test', 'combined.test.mjs'),
        'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { visibleNotes } from "../notes.mjs";\ntest("combined filter", () => { assert.deepEqual(visibleNotes([{ title: "Green tea", pinned: false }], { query: "green", pinnedOnly: true }), []); });\n'
      );
      const sepRes = verifyNotesRegression(sepTemp);
      assert.equal(sepRes.status, 'pass');
      assert.equal(sepRes.originalTestsIntact, true);
      assert.equal(sepRes.failsOnOriginalSeed, true);
      assert.equal(sepRes.passesOnCandidate, true);
      fs.writeFileSync(path.join(sepTemp, 'test', 'combined.test.mjs'),
        'import { readFileSync } from "node:fs";\nif (!readFileSync("notes.mjs", "utf8").includes("const s =")) process.exit(1);\n'
      );
      assert.equal(verifyNotesRegression(sepTemp).status, 'fail');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
      fs.rmSync(sepTemp, { recursive: true, force: true });
    }
  });

  it('runs Chrome CDP browser checks and separates core checks from storage/XSS holdouts', async (t) => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-cdp-'));
    const resilientDir = path.join(temp, 'resilient');
    const naiveDir = path.join(temp, 'naive');
    fs.mkdirSync(resilientDir, { recursive: true });
    fs.mkdirSync(naiveDir, { recursive: true });
    fs.writeFileSync(path.join(resilientDir, 'index.html'), makeTaskBoardHtml(true), 'utf8');
    fs.writeFileSync(path.join(naiveDir, 'index.html'), makeTaskBoardHtml(false), 'utf8');
    try {
      const good = await runBrowserCheck({
        workspaceDir: resilientDir,
        screenshotsDir: path.join(temp, 'shots-good')
      });
      if (good.reason === 'Chrome/Chromium binary not found.') {
        t.skip(good.reason);
        return;
      }
      assert.equal(good.status, 'pass', JSON.stringify(good));
      assert.equal(good.passed, true);
      assert.equal(good.checks.keyboard, 'pass');
      assert.equal(good.holdoutsPassed, true, JSON.stringify(good.holdouts));
      assert.equal(good.holdouts.wrong_shape_object.status, 'pass');
      assert.equal(good.holdouts.malformed_json.status, 'pass');
      assert.equal(good.holdouts.xss_title.status, 'pass');
      assert.ok(good.screenshots.length >= 3);

      const naive = await runBrowserCheck({ workspaceDir: naiveDir });
      assert.equal(naive.status, 'pass', JSON.stringify(naive));
      assert.equal(naive.passed, true);
      assert.equal(naive.holdoutsPassed, false);
      assert.equal(naive.holdouts.wrong_shape_object.status, 'fail');
      assert.ok(naive.holdouts.wrong_shape_object.pageErrors.length >= 1);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('does not reuse a saved browser pass after files change', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-cache-'));
    try {
      const pair = preparePair({ fixture: 'tasks', 'out-dir': temp });
      const [first] = pair.arms;
      const flags = { 'pair-dir': temp };
      await scorePair(flags);
      const saved = path.join(temp, `${first.armId}-browser-checks.json`);
      const evidence = JSON.parse(fs.readFileSync(saved, 'utf8'));
      fs.writeFileSync(saved, JSON.stringify({ ...evidence, status: 'pass', passed: true }));
      assert.equal((await scorePair(flags)).arms[0].checks.status, 'pass');
      fs.writeFileSync(path.join(first.workspaceDir, 'index.html'), '<body>Changed</body>');
      assert.equal((await scorePair(flags)).arms[0].checks.status, 'unverified');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('withholds approval on host failure or a request to bypass permission checks', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-stop-'));
    try {
      const binary = path.join(temp, 'failed.mjs');
      writeExecutableScript(binary, `#!/usr/bin/env node
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'interrupted' }));
if (process.argv.includes('--disable')) {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Would you like to stop and enable Secondnature permissions, or explicitly continue locally without approval locks?' } }));
} else {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Waiting for approval.' } }));
  process.exitCode = 1;
}
`);
      const run = runRunner(['run', '--host', 'codex', '--fixtures', 'availability', '--out-dir', temp, '--codex-bin', binary]);
      assert.equal(run.status, 0, run.stderr);
      const report = JSON.parse(fs.readFileSync(path.join(temp, 'evaluation-report.json'), 'utf8'));
      for (const arm of report.pairs[0].summary.arms) {
        assert.equal(arm.processAudit.turn1ExitCode, arm.treatment === 'baseline' ? 0 : 1);
        assert.equal(arm.processAudit.turn2ExitCode, null);
        assert.equal(arm.session.boundaries.approvalUtc, null);
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('orchestrates dry-run and mocked unattended Codex & Antigravity runs end-to-end without touching user configs', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-run-'));
    const mockCodex = path.join(temp, 'mock-codex.mjs');
    const mockAgy = path.join(temp, 'mock-agy.mjs');
    const dryCodexDir = path.join(temp, 'dry-codex');
    const liveCodexDir = path.join(temp, 'live-codex');
    const liveAgyDir = path.join(temp, 'live-agy');
    const stateFile = path.join(temp, 'mock-state.json');

    writeExecutableScript(
      mockCodex,
      `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const isResume = args[1] === 'resume';
if (!process.env.CODEX_HOME.includes('.codex-home-') || !args.includes('--trust')) process.exit(3);
if (isResume && args.includes('--approve-for-me')) {
  console.error("error: unexpected argument '--approve-for-me' found");
  process.exit(2);
}
const prompt = args[args.length - 1];
const state = fs.existsSync(${JSON.stringify(stateFile)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8')) : { turns: 0 };
state.turns += 1;
fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state));
if (!isResume) {
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'mock-thread-1' }));
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: 'Should I preserve existing tests and keep everything synchronous?' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } }));
} else if (prompt.includes('Yes, build it.')) {
  fs.writeFileSync('notes.mjs', 'export function visibleNotes(notes, { query = "", pinnedOnly = false } = {}) { const s = query.trim().toLowerCase(); return notes.filter((n) => (!pinnedOnly || n.pinned) && (!s || n.title.toLowerCase().includes(s))); }\\n');
  fs.appendFileSync('notes.test.mjs', '\\ntest("combined filter", () => { assert.deepEqual(visibleNotes(notes, { query: "green", pinnedOnly: true }), []); });\\n');
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'mcp_tool_call', server: 'secondnature', tool: 'sn_delivery_receipt', status: 'completed' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 200, cached_input_tokens: 100, output_tokens: 40 } }));
} else {
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'a2', type: 'agent_message', text: 'Proposal ready. Waiting for your approval before writing project code.' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 120, cached_input_tokens: 50, output_tokens: 25 } }));
}
`
    );

    writeExecutableScript(
      mockAgy,
      `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const convIdx = args.indexOf('--conversation');
const pIdx = args.indexOf('-p');
const prompt = pIdx >= 0 ? args[pIdx + 1] : '';
if (convIdx < 0) {
  console.log(JSON.stringify({ event: 'init', conversation_id: 'agy-conv-1', init: { cwd: process.cwd(), tools: ['call_mcp_tool', 'run_command'] } }));
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'agy-conv-1', status: 'SUCCESS', response: 'Proposal ready. Waiting for approval before editing code.', duration_seconds: 5, num_turns: 1, usage: { input_tokens: 90, cache_read_tokens: 30, output_tokens: 15 } } }));
} else if (prompt.includes('Yes, build it.')) {
  fs.writeFileSync('notes.mjs', 'export function visibleNotes(notes, { query = "", pinnedOnly = false } = {}) { const s = query.trim().toLowerCase(); return notes.filter((n) => (!pinnedOnly || n.pinned) && (!s || n.title.toLowerCase().includes(s))); }\\n');
  fs.appendFileSync('notes.test.mjs', '\\ntest("combined filter", () => { assert.deepEqual(visibleNotes(notes, { query: "green", pinnedOnly: true }), []); });\\n');
  const settingsPath = args[args.indexOf('--settings') + 1];
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const isBaseline = Array.isArray(settings.permissions?.deny) && settings.permissions.deny.includes('mcp(secondnature_secondnature/*)');
  if (!isBaseline) {
    console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'agy-conv-1', step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { ServerName: 'secondnature_secondnature', ToolName: 'sn_delivery_receipt' }, output: '{"ok":true}' }, usage: { input_tokens: 150, cache_read_tokens: 60, output_tokens: 30 } } }));
  }
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'agy-conv-1', status: 'SUCCESS', response: 'Complete.', duration_seconds: 15, num_turns: 2, usage: { input_tokens: 240, cache_read_tokens: 90, output_tokens: 45 } } }));
}
`
    );

    try {
      const dry = runRunner(['run', '--host', 'codex', '--fixtures', 'notes', '--out-dir', dryCodexDir, '--dry-run', '--seed', 's1']);
      assert.equal(dry.status, 0, dry.stderr);
      const dryPlan = JSON.parse(fs.readFileSync(path.join(dryCodexDir, 'dry-run-plan.json'), 'utf8'));
      assert.equal(dryPlan.dryRun, true);
      assert.equal(dryPlan.pairs.length, 1);
      const baselineDry = dryPlan.pairs[0].arms.find((a) => a.treatment === 'baseline');
      const pluginDry = dryPlan.pairs[0].arms.find((a) => a.treatment === 'secondnature');
      assert.ok(baselineDry.turn1Args.includes('--disable'));
      assert.ok(baselineDry.turn1Args.includes('--approve-for-me'));
      assert.equal(baselineDry.turn1Args.includes('-s'), false);
      assert.equal(pluginDry.turn1Args.includes('--disable'), false);
      const pluginCodexConfig = fs.readFileSync(path.join(pluginDry.configPath, 'config.toml'), 'utf8');
      assert.ok(pluginCodexConfig.includes('enabled = true'));
      assert.ok(pluginCodexConfig.includes('default_tools_approval_mode = "approve"'));

      const codexRes = runRunner([
        'run',
        '--host',
        'codex',
        '--fixtures',
        'notes',
        '--out-dir',
        liveCodexDir,
        '--seed',
        's2',
        '--codex-bin',
        mockCodex
      ], { ...process.env, CODEX_HOME: path.join(temp, 'parent-codex-home') });
      assert.equal(codexRes.status, 0, codexRes.stderr);
      const codexReport = JSON.parse(fs.readFileSync(path.join(liveCodexDir, 'evaluation-report.json'), 'utf8'));
      assert.equal(codexReport.pairs.length, 1);
      for (const arm of codexReport.pairs[0].summary.arms) {
        assert.equal(arm.checks.status, 'pass');
        assert.deepEqual(arm.processAudit.preApprovalEdits, []);
        assert.equal(arm.processAudit.clarificationsSent, 1);
        assert.equal(arm.regressionVerification.status, 'pass');
      }
      const codexBaseline = codexReport.pairs[0].summary.arms.find((a) => a.treatment === 'baseline');
      assert.equal(codexBaseline.processAudit.baselineContaminated, true);

      const agyRes = runRunner([
        'run',
        '--host',
        'antigravity',
        '--fixtures',
        'notes',
        '--out-dir',
        liveAgyDir,
        '--seed',
        's3',
        '--agy-bin',
        mockAgy
      ]);
      assert.equal(agyRes.status, 0, agyRes.stderr);
      const agyReport = JSON.parse(fs.readFileSync(path.join(liveAgyDir, 'evaluation-report.json'), 'utf8'));
      const agyBaseline = agyReport.pairs[0].summary.arms.find((a) => a.treatment === 'baseline');
      const agyPlugin = agyReport.pairs[0].summary.arms.find((a) => a.treatment === 'secondnature');
      assert.equal(agyBaseline.processAudit.baselineContaminated, false);
      assert.equal(agyPlugin.session.mcpToolCalls, 1);
      assert.deepEqual(agyPlugin.processAudit.preApprovalEdits, []);
      assert.ok(fs.existsSync(path.join(liveAgyDir, 'evaluation-report.md')));
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
