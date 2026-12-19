import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  captureGitBaseline,
  collectChangedDiffDetails,
  createSecondnatureServer,
  getProjectPaths,
  loadProjectState,
  planFinalize,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  recordResearch,
  resolveRealOrNormalized,
  runHygieneScan,
  runStandaloneDiffHygieneScan,
  SecondnatureError,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  verifyDelivery
} from '../src/index.js';

function initGitRepo(dir: string): void {
  childProcess.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  childProcess.execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  childProcess.execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
}

function commitAll(dir: string, message: string): void {
  childProcess.execFileSync('git', ['add', '-A'], { cwd: dir });
  childProcess.execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir });
}

function makeTempDirs(prefix: string): { root: string; ws: string; dataRoot: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const ws = path.join(root, 'ws');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  return {
    root,
    ws,
    dataRoot,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
}

function setupFocusedBuild(ws: string, dataRoot: string, ownedPaths: string[]) {
  projectInit({
    workspacePath: ws,
    dataRoot,
    originalRequest: 'Performance regression test build',
    workflowMode: 'focused',
    hasUi: false,
    initialRequirements: [{ id: 'R1', text: 'Deliver feature cleanly', acceptanceCriteria: ['Matches contract'] }]
  });
  planFinalize({
    workspacePath: ws,
    dataRoot,
    action: 'record_review',
    reviewerWorkerId: 'planner_1',
    decision: 'single_plan',
    selectedTitle: 'Focused plan',
    selectedArchitecture: 'Single module',
    rationale: 'Minimal surface'
  });
  ticketUpsert({
    workspacePath: ws,
    dataRoot,
    tickets: [
      {
        id: 'T1',
        title: 'Task 1',
        description: 'Implement change',
        discipline: 'core',
        requirementIds: ['R1'],
        ownedPaths,
        acceptanceCriteria: ['Matches contract']
      }
    ]
  });
  const proposal = proposalCreate({
    workspacePath: ws,
    dataRoot,
    scopeSummary: 'Focused test',
    exclusions: [],
    risks: [],
    preview: {
      kind: 'nonvisual_demo',
      location: 'inline://demo',
      summary: 'Demo',
      journeys: ['Run'],
      simulationsLabeled: true,
      isolatedFromProduction: true
    }
  });
  proposalApprove({
    workspacePath: ws,
    dataRoot,
    proposalHash: proposal.proposalHash as string,
    approved: true
  });
}

describe('core runtime performance optimizations', () => {
  it('batches unified=0 diffs accurately across spaces, b/ path segments, baseline comments, and untracked files', () => {
    const { ws, cleanup } = makeTempDirs('sn-perf-diff-');
    try {
      const trickyRel = 'src/my b/helper.ts';
      const trackedRel = 'src/tracked.ts';
      const untouchedRel = 'src/untouched.ts';
      const untrackedRel = 'src/new-file.ts';

      fs.mkdirSync(path.join(ws, 'src/my b'), { recursive: true });
      fs.writeFileSync(path.join(ws, trickyRel), 'export const helper = 1;\n');
      fs.writeFileSync(path.join(ws, trackedRel), '// legacy baseline\nexport const value = 1;\n');
      fs.writeFileSync(path.join(ws, untouchedRel), '// untouched baseline\nexport const stay = true;\n');
      initGitRepo(ws);
      commitAll(ws, 'baseline');

      const baseline = captureGitBaseline(ws);

      fs.writeFileSync(path.join(ws, trickyRel), 'export const helper = 2;\n// added in tricky\n');
      fs.writeFileSync(
        path.join(ws, trackedRel),
        '// legacy baseline\nexport const value = 2;\n// added in tracked\n'
      );
      fs.writeFileSync(path.join(ws, untrackedRel), 'export const fresh = true;\n// added in untracked\n');

      const buildHygiene = runHygieneScan(ws, baseline, 'none', 100, undefined, true);
      assert.equal(buildHygiene.passed, false);
      assert.equal(buildHygiene.commentViolations.length, 3);
      const buildFiles = buildHygiene.commentViolations.map((v) => `${v.file}:${v.line}`).sort();
      assert.deepEqual(buildFiles, [
        'src/my b/helper.ts:2',
        'src/new-file.ts:2',
        'src/tracked.ts:3'
      ]);

      const standaloneHygiene = runStandaloneDiffHygieneScan(ws, baseline, 'none', 100, undefined);
      assert.equal(standaloneHygiene.passed, false);
      assert.equal(standaloneHygiene.commentViolations.length, 3);
      const standaloneFiles = standaloneHygiene.commentViolations.map((v) => `${v.file}:${v.line}`).sort();
      assert.deepEqual(standaloneFiles, [
        'src/my b/helper.ts:2',
        'src/new-file.ts:2',
        'src/tracked.ts:3'
      ]);

      const diffDetails = collectChangedDiffDetails(ws, baseline, 'build', undefined);
      const changedMap = new Map(diffDetails.changedFiles.map((f) => [f.relPath, f]));
      assert.equal(changedMap.has(untouchedRel), false);
      assert.deepEqual(
        changedMap.get(trickyRel)?.addedLines,
        [
          { line: 1, text: 'export const helper = 2;' },
          { line: 2, text: '// added in tricky' }
        ]
      );
      assert.deepEqual(
        changedMap.get(trackedRel)?.addedLines,
        [
          { line: 2, text: 'export const value = 2;' },
          { line: 3, text: '// added in tracked' }
        ]
      );
      assert.deepEqual(
        changedMap.get(untrackedRel)?.addedLines,
        [
          { line: 1, text: 'export const fresh = true;' },
          { line: 2, text: '// added in untracked' },
          { line: 3, text: '' }
        ]
      );
    } finally {
      cleanup();
    }
  });

  it('ignores untouched pre-existing dirty and deleted test files in build scope while flagging new skips', () => {
    const { ws, dataRoot, cleanup } = makeTempDirs('sn-perf-dirty-');
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/app.js'), 'export const add = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(ws, 'test/dirty.test.js'), 'export const ok = true;\n');
      fs.writeFileSync(path.join(ws, 'test/gone.test.js'), 'export const gone = true;\n');
      initGitRepo(ws);
      commitAll(ws, 'baseline');

      fs.writeFileSync(path.join(ws, 'test/dirty.test.js'), "it.skip('preexisting', () => {});\n");
      fs.rmSync(path.join(ws, 'test/gone.test.js'));

      setupFocusedBuild(ws, dataRoot, ['src/app.js', 'test/new.test.js']);

      const initStatus = projectStatus({ workspacePath: ws, dataRoot }).status as {
        hygiene?: { antiRewardHacking?: { passed: boolean; findings: unknown[] } };
      };
      assert.equal(initStatus.hygiene?.antiRewardHacking?.passed ?? true, true);

      const sp = ticketClaim({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        workerId: 'author_1',
        role: 'specialist'
      });
      fs.writeFileSync(path.join(ws, 'src/app.js'), 'export const add = (a, b) => a + b + 0;\n');
      ticketTransition({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        leaseId: (sp.lease as { leaseId: string }).leaseId,
        workerId: 'author_1',
        targetStatus: 'IN_QA'
      });
      const ic = ticketClaim({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        workerId: 'int_1',
        role: 'integrator'
      });
      ticketTransition({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        leaseId: (ic.lease as { leaseId: string }).leaseId,
        workerId: 'int_1',
        targetStatus: 'INTEGRATED'
      });

      const mfClean = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_manifest',
        manifest: { revisionId: 'r1', changedFiles: ['src/app.js'], environment: 'node' }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: mfClean.manifestToken as string,
          revisionId: 'r1',
          summary: 'ok',
          suites: [{ name: 's1', kind: 'e2e', requirementIds: ['R1'], passed: true, details: 'ok' }]
        }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        review: {
          reviewType: 'combined',
          reviewerWorkerId: 'rev_1',
          manifestToken: mfClean.manifestToken as string,
          revisionId: 'r1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });
      const cleanEval = verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' });
      assert.equal(cleanEval.verdict, 'VERIFIED');

      fs.writeFileSync(path.join(ws, 'test/new.test.js'), "it.skip('introduced', () => {});\n");
      const mfSkip = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_manifest',
        manifest: { revisionId: 'r2', changedFiles: ['src/app.js', 'test/new.test.js'], environment: 'node' }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: mfSkip.manifestToken as string,
          revisionId: 'r2',
          summary: 'ok',
          suites: [{ name: 's1', kind: 'e2e', requirementIds: ['R1'], passed: true, details: 'ok' }]
        }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        review: {
          reviewType: 'combined',
          reviewerWorkerId: 'rev_1',
          manifestToken: mfSkip.manifestToken as string,
          revisionId: 'r2',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });
      const skipEval = verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' });
      assert.equal(skipEval.verdict, 'OPEN');
      const unmet = (skipEval.unmetConditions as string[]).join(' ');
      assert.match(unmet, /SKIPPED_OR_FOCUSED_TEST/);
      assert.doesNotMatch(unmet, /DELETED_TEST_FILE/);
      assert.doesNotMatch(unmet, /dirty\.test\.js/);
    } finally {
      cleanup();
    }
  });

  it('keeps git subprocess count O(1) across 25 modified tracked files and deduplicates markdown receipt calls', async () => {
    const { ws, dataRoot, cleanup } = makeTempDirs('sn-perf-o1-');
    const origExec = childProcess.execFileSync;
    let gitCalls = 0;
    const measureGit = async <T>(fn: () => T | Promise<T>): Promise<{ value: T; calls: number }> => {
      gitCalls = 0;
      const value = await fn();
      return { value, calls: gitCalls };
    };
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      for (let i = 0; i < 25; i += 1) {
        fs.writeFileSync(path.join(ws, `src/mod-${i}.ts`), `export const n${i} = ${i};\n`);
      }
      initGitRepo(ws);
      commitAll(ws, 'baseline');
      for (let i = 0; i < 25; i += 1) {
        fs.writeFileSync(path.join(ws, `src/mod-${i}.ts`), `export const n${i} = ${i + 100};\n`);
      }

      const wrappedExec = function (
        this: unknown,
        file: string,
        args?: readonly string[],
        options?: unknown
      ) {
        if (file === 'git') {
          gitCalls += 1;
        }
        return (origExec as (...params: unknown[]) => unknown).call(this, file, args, options);
      };
      childProcess.execFileSync = wrappedExec as typeof childProcess.execFileSync;
      syncBuiltinESMExports();

      const initRes = await measureGit(() =>
        projectInit({
          workspacePath: ws,
          dataRoot,
          originalRequest: 'O(1) git scaling',
          workflowMode: 'focused',
          hasUi: false,
          initialRequirements: [{ id: 'R1', text: 'Scale', acceptanceCriteria: ['Fast'] }]
        })
      );
      assert.ok(initRes.calls <= 12, `Expected projectInit git calls <= 12, got ${initRes.calls}`);

      const statusRes = await measureGit(() => projectStatus({ workspacePath: ws, dataRoot }));
      assert.ok(statusRes.calls <= 12, `Expected projectStatus git calls <= 12, got ${statusRes.calls}`);

      planFinalize({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'planner_1',
        decision: 'single_plan',
        selectedTitle: 'Plan',
        selectedArchitecture: 'Simple',
        rationale: 'Fast'
      });
      ticketUpsert({
        workspacePath: ws,
        dataRoot,
        tickets: [
          {
            id: 'T1',
            title: 'Update mods',
            description: 'Update modules',
            discipline: 'core',
            requirementIds: ['R1'],
            ownedPaths: ['src'],
            acceptanceCriteria: ['Fast']
          }
        ]
      });
      const prop = proposalCreate({
        workspacePath: ws,
        dataRoot,
        scopeSummary: 'Update',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://demo',
          summary: 'Demo',
          journeys: ['Run'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      proposalApprove({ workspacePath: ws, dataRoot, proposalHash: prop.proposalHash as string, approved: true });
      const sp = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'a1', role: 'specialist' });
      for (let i = 0; i < 25; i += 1) {
        fs.writeFileSync(path.join(ws, `src/mod-${i}.ts`), `export const n${i} = ${i + 200};\n`);
      }
      ticketTransition({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        leaseId: (sp.lease as { leaseId: string }).leaseId,
        workerId: 'a1',
        targetStatus: 'IN_QA'
      });
      const ic = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'i1', role: 'integrator' });
      ticketTransition({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        leaseId: (ic.lease as { leaseId: string }).leaseId,
        workerId: 'i1',
        targetStatus: 'INTEGRATED'
      });
      const mf = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_manifest',
        manifest: {
          revisionId: 'r1',
          changedFiles: Array.from({ length: 25 }, (_, i) => `src/mod-${i}.ts`),
          environment: 'node'
        }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 't1',
          manifestToken: mf.manifestToken as string,
          revisionId: 'r1',
          summary: 'ok',
          suites: [{ name: 's1', kind: 'e2e', requirementIds: ['R1'], passed: true, details: 'ok' }]
        }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        review: {
          reviewType: 'combined',
          reviewerWorkerId: 'r1',
          manifestToken: mf.manifestToken as string,
          revisionId: 'r1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });

      const evalRes = await measureGit(() => verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' }));
      assert.equal(evalRes.value.verdict, 'VERIFIED');
      assert.ok(evalRes.calls <= 16, `Expected evaluate git calls <= 16, got ${evalRes.calls}`);

      const server = createSecondnatureServer(dataRoot);
      const client = new Client({ name: 'perf-test', version: '1.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        const receiptRes = await measureGit(() =>
          client.callTool({
            name: 'sn_delivery_receipt',
            arguments: { workspacePath: ws, format: 'markdown' }
          })
        );
        assert.ok(receiptRes.calls <= 16, `Expected sn_delivery_receipt git calls <= 16, got ${receiptRes.calls}`);
        const textBlock = (receiptRes.value.content as Array<{ type: string; text: string }>)[0];
        const parsedText = JSON.parse(textBlock?.text ?? '{}') as Record<string, unknown>;
        assert.equal(parsedText.ok, true);
        assert.equal(parsedText.verdict, 'VERIFIED');
        assert.equal(typeof parsedText.markdown, 'string');
        assert.equal('receipt' in parsedText, false);
        const structured = receiptRes.value.structuredContent as Record<string, unknown>;
        assert.equal(structured.ok, true);
        assert.equal(structured.verdict, 'VERIFIED');
        assert.equal('markdown' in structured, false);
        assert.equal(typeof structured.receipt, 'object');
      } finally {
        await Promise.all([client.close(), server.close()]);
      }
    } finally {
      childProcess.execFileSync = origExec;
      syncBuiltinESMExports();
      cleanup();
    }
  });

  it('skips rewriting unchanged derived markdown files while updating changed ones and incrementing stateEpoch', () => {
    const { ws, dataRoot, cleanup } = makeTempDirs('sn-perf-fs-');
    try {
      fs.writeFileSync(path.join(ws, 'app.js'), 'export const x = 1;\n');
      const paths = getProjectPaths(ws, dataRoot);
      projectInit({
        workspacePath: ws,
        dataRoot,
        originalRequest: 'Derived view test',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Track derived writes', acceptanceCriteria: ['Skips unchanged'] }]
      });
      const initialEpoch = loadProjectState(paths)?.stateEpoch ?? 0;

      const backdate = new Date(Date.now() - 10_000);
      fs.utimesSync(paths.briefPath, backdate, backdate);
      fs.utimesSync(paths.decisionsPath, backdate, backdate);
      fs.utimesSync(paths.planPath, backdate, backdate);

      recordResearch({
        workspacePath: ws,
        dataRoot,
        topic: 'Caching',
        conclusion: 'Skip unchanged renders',
        localEvidence: ['app.js']
      });
      const afterResearchEpoch = loadProjectState(paths)?.stateEpoch ?? 0;
      assert.equal(afterResearchEpoch, initialEpoch + 1);
      assert.equal(fs.statSync(paths.briefPath).mtimeMs > backdate.getTime(), true);
      assert.equal(fs.statSync(paths.decisionsPath).mtimeMs > backdate.getTime(), true);
      assert.equal(Math.floor(fs.statSync(paths.planPath).mtimeMs), Math.floor(backdate.getTime()));

      fs.utimesSync(paths.briefPath, backdate, backdate);
      fs.utimesSync(paths.decisionsPath, backdate, backdate);
      fs.utimesSync(paths.planPath, backdate, backdate);

      planFinalize({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'planner_1',
        decision: 'single_plan',
        selectedTitle: 'Simple',
        selectedArchitecture: 'Single module',
        rationale: 'Clean'
      });
      assert.equal(fs.statSync(paths.planPath).mtimeMs > backdate.getTime(), true);
      assert.equal(Math.floor(fs.statSync(paths.decisionsPath).mtimeMs), Math.floor(backdate.getTime()));

      ticketUpsert({
        workspacePath: ws,
        dataRoot,
        tickets: [
          {
            id: 'T1',
            title: 'Task',
            description: 'Edit app.js',
            discipline: 'core',
            requirementIds: ['R1'],
            ownedPaths: ['app.js'],
            acceptanceCriteria: ['Skips unchanged']
          }
        ]
      });
      const proposal = proposalCreate({
        workspacePath: ws,
        dataRoot,
        scopeSummary: 'Scope',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://demo',
          summary: 'Demo',
          journeys: ['Run'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      proposalApprove({ workspacePath: ws, dataRoot, proposalHash: proposal.proposalHash as string, approved: true });

      const briefStatBefore = fs.statSync(paths.briefPath);
      const decisionsStatBefore = fs.statSync(paths.decisionsPath);
      const planStatBefore = fs.statSync(paths.planPath);
      fs.utimesSync(paths.briefPath, backdate, backdate);
      fs.utimesSync(paths.decisionsPath, backdate, backdate);
      fs.utimesSync(paths.planPath, backdate, backdate);
      const epochBeforeClaim = loadProjectState(paths)?.stateEpoch ?? 0;

      ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'author_1', role: 'specialist' });

      const epochAfterClaim = loadProjectState(paths)?.stateEpoch ?? 0;
      assert.equal(epochAfterClaim, epochBeforeClaim + 1);
      assert.equal(fs.statSync(paths.briefPath).ino, briefStatBefore.ino);
      assert.equal(fs.statSync(paths.decisionsPath).ino, decisionsStatBefore.ino);
      assert.equal(fs.statSync(paths.planPath).ino, planStatBefore.ino);
      assert.equal(Math.floor(fs.statSync(paths.briefPath).mtimeMs), Math.floor(backdate.getTime()));
      assert.equal(Math.floor(fs.statSync(paths.decisionsPath).mtimeMs), Math.floor(backdate.getTime()));
      assert.equal(Math.floor(fs.statSync(paths.planPath).mtimeMs), Math.floor(backdate.getTime()));
    } finally {
      cleanup();
    }
  });

  it('preserves resolveRealOrNormalized fast-path parity across symlinks, missing paths, dangling links, and loops', () => {
    const { root, cleanup } = makeTempDirs('sn-perf-path-');
    try {
      const realDir = path.join(root, 'real-dir');
      fs.mkdirSync(realDir, { recursive: true });
      const realFile = path.join(realDir, 'file.txt');
      fs.writeFileSync(realFile, 'ok');
      const linkDir = path.join(root, 'link-dir');
      fs.symlinkSync(realDir, linkDir);
      const linkFile = path.join(root, 'link-file.txt');
      fs.symlinkSync(realFile, linkFile);
      const danglingTarget = path.join(root, 'nonexistent-target.txt');
      const danglingLink = path.join(root, 'dangling.txt');
      fs.symlinkSync(danglingTarget, danglingLink);
      const loopA = path.join(root, 'loop-a');
      const loopB = path.join(root, 'loop-b');
      fs.symlinkSync(loopB, loopA);
      fs.symlinkSync(loopA, loopB);

      const expectedRealFile = fs.realpathSync.native(realFile);
      const expectedRealDir = fs.realpathSync.native(realDir);
      assert.equal(resolveRealOrNormalized(realFile), expectedRealFile);
      assert.equal(resolveRealOrNormalized(linkFile), expectedRealFile);
      assert.equal(
        resolveRealOrNormalized(path.join(linkDir, 'missing', 'nested.ts')),
        path.join(expectedRealDir, 'missing', 'nested.ts')
      );
      assert.equal(resolveRealOrNormalized(danglingLink), resolveRealOrNormalized(danglingTarget));
      assert.throws(
        () => resolveRealOrNormalized(loopA),
        (err: unknown) => err instanceof SecondnatureError && err.code === 'SYMLINK_LOOP'
      );
    } finally {
      cleanup();
    }
  });
});
