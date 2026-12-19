import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(EVAL_DIR, 'runner.mjs');

function runRunner(args) {
  return spawnSync(process.execPath, [RUNNER, ...args], { encoding: 'utf8' });
}

describe('evaluation paired trial runner', () => {
  it('prepares blinded arms with transformed baseline prompt, seeded files, and zero evaluator leakage', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-eval-prep-'));
    const pairDir = path.join(temp, 'pair');
    try {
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
      assert.equal(seedResult.checks.status, 'fail');
      assert.ok(seedResult.comments.violationCount >= 1);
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
});
