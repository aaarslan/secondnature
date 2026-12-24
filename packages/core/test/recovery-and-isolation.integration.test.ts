import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DeliveryReceipt,
  deliveryReceipt,
  getProjectPaths,
  loadProjectState,
  planFinalize,
  planSubmit,
  projectControl,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  saveProjectState,
  SecondnatureError,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  updateBrief,
  verifyDelivery,
  withProjectLock
} from '../src/index.js';
import { assertErrorCode, makeTempDirs, PASS_RUBRIC, runGit } from './fixtures.js';

function setupVerifiedFocusedRun(
  workspace: string,
  dataRoot: string,
  options: {
    strictCriterionCoverage?: boolean;
    acceptanceCriteria?: string[];
    hasUi?: boolean;
    previewFile?: string;
    skipTests?: boolean;
  } = {}
) {
  const hasUi = options.hasUi ?? false;
  const sourcePath = path.join(workspace, 'app.js');
  const previewPath = options.previewFile ?? path.join(dataRoot, 'preview.html');
  if (hasUi) {
    fs.mkdirSync(path.dirname(previewPath), { recursive: true });
    fs.writeFileSync(previewPath, '<!doctype html><html><body><main>Preview</main></body></html>\n');
  }
  const init = projectInit({
    workspacePath: workspace,
    dataRoot,
    originalRequest: 'Implement feature cleanly',
    workflowMode: 'focused',
    hasUi,
    strictCriterionCoverage: options.strictCriterionCoverage,
    initialRequirements: [
      {
        id: 'R1',
        text: 'Return greeting',
        acceptanceCriteria: options.acceptanceCriteria ?? ['Returns hello']
      }
    ]
  });
  const planArgs = {
    workspacePath: workspace,
    dataRoot,
    action: 'record_review' as const,
    reviewerWorkerId: 'planner_1',
    decision: 'single_plan' as const,
    selectedTitle: 'Simple module',
    selectedArchitecture: 'Single JS module',
    rationale: 'Minimal surface'
  };
  planFinalize(planArgs);
  ticketUpsert({
    workspacePath: workspace,
    dataRoot,
    tickets: [
      {
        id: 'T1',
        title: 'Module',
        description: 'Implement app.js',
        discipline: 'backend',
        requirementIds: ['R1'],
        ownedPaths: ['app.js'],
        acceptanceCriteria: options.acceptanceCriteria ?? ['Returns hello']
      }
    ]
  });
  const proposal = proposalCreate({
    workspacePath: workspace,
    dataRoot,
    scopeSummary: 'Simple greeting',
    exclusions: [],
    risks: [],
    preview: {
      kind: hasUi ? 'interactive_ui' : 'nonvisual_demo',
      location: hasUi ? previewPath : 'inline://chat',
      summary: 'Demo',
      journeys: ['Greet'],
      simulationsLabeled: true,
      isolatedFromProduction: true
    }
  });
  const proposalHash = proposal.proposalHash as string;
  proposalApprove({ workspacePath: workspace, dataRoot, proposalHash, approved: true });
  const specialistClaim = ticketClaim({
    workspacePath: workspace,
    dataRoot,
    ticketId: 'T1',
    workerId: 'author_1',
    role: 'specialist'
  });
  fs.writeFileSync(sourcePath, 'export function greet() { return "hello"; }\n');
  ticketTransition({
    workspacePath: workspace,
    dataRoot,
    ticketId: 'T1',
    leaseId: (specialistClaim.lease as { leaseId: string }).leaseId,
    workerId: 'author_1',
    targetStatus: 'IN_QA'
  });
  const qaClaim = ticketClaim({
    workspacePath: workspace,
    dataRoot,
    ticketId: 'T1',
    workerId: 'qa_1',
    role: 'qa'
  });
  ticketTransition({
    workspacePath: workspace,
    dataRoot,
    ticketId: 'T1',
    leaseId: (qaClaim.lease as { leaseId: string }).leaseId,
    workerId: 'qa_1',
    targetStatus: 'ACCEPTED'
  });
  const intClaim = ticketClaim({
    workspacePath: workspace,
    dataRoot,
    ticketId: 'T1',
    workerId: 'int_1',
    role: 'integrator'
  });
  ticketTransition({
    workspacePath: workspace,
    dataRoot,
    ticketId: 'T1',
    leaseId: (intClaim.lease as { leaseId: string }).leaseId,
    workerId: 'int_1',
    targetStatus: 'INTEGRATED'
  });
  const manifest = verifyDelivery({
    workspacePath: workspace,
    dataRoot,
    action: 'record_manifest',
    manifest: { revisionId: 'rev-1', changedFiles: ['app.js'], environment: 'local' }
  });
  const manifestToken = manifest.manifestToken as string;
  const criteria = (options.acceptanceCriteria ?? ['Returns hello']).map((criterion) => ({
    requirementId: 'R1',
    criterion
  }));
  if (!options.skipTests) {
    verifyDelivery({
      workspacePath: workspace,
      dataRoot,
      action: 'record_tests',
      tests: {
        testerWorkerId: 'tester_1',
        manifestToken,
        revisionId: 'rev-1',
        summary: 'Checks passed',
        suites: [
          {
            name: 'Greet suite',
            kind: 'integration',
            requirementIds: ['R1'],
            ...(criteria.length > 0 ? { criteria } : {}),
            passed: true,
            details: 'Returned hello'
          }
        ]
      }
    });
  }
  for (const [reviewType, reviewerWorkerId] of [
    ['maintainer', 'rev_m'],
    ['edge_cases', 'rev_e']
  ] as const) {
    verifyDelivery({
      workspacePath: workspace,
      dataRoot,
      action: 'record_review',
      review: {
        reviewType,
        reviewerWorkerId,
        manifestToken,
        revisionId: 'rev-1',
        verdict: 'approve',
        productFidelityChecked: true,
        engineeringEconomyChecked: true,
        usabilityChecked: true,
        findings: []
      }
    });
  }
  return { init, planArgs, proposalHash, manifestToken, sourcePath, previewPath };
}

describe('core crash recovery, isolation, and criterion coverage', () => {
  it('protects live locks from age eviction, preserves successor locks, enforces stateEpoch, and rejects future schemas', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-lock-');
    try {
      projectInit({ workspacePath: workspace, dataRoot, originalRequest: 'Lock hardening' });
      const paths = getProjectPaths(workspace, dataRoot);
      const oldDate = new Date(Date.now() - 120_000);
      fs.writeFileSync(
        paths.lockPath,
        JSON.stringify({
          ownerToken: 'live-owner',
          pid: process.pid,
          hostname: os.hostname(),
          acquiredAt: oldDate.toISOString(),
          heartbeatAt: oldDate.toISOString()
        })
      );
      fs.utimesSync(paths.lockPath, oldDate, oldDate);

      let sawTimeout = false;
      try {
        withProjectLock(paths, () => 'should-not-run');
      } catch (error) {
        sawTimeout = error instanceof SecondnatureError && error.code === 'LOCK_TIMEOUT';
      }
      assert.equal(sawTimeout, true);
      assert.equal(fs.existsSync(paths.lockPath), true);
      const surviving = JSON.parse(fs.readFileSync(paths.lockPath, 'utf8')) as { ownerToken: string };
      assert.equal(surviving.ownerToken, 'live-owner');

      fs.unlinkSync(paths.lockPath);
      const staleState = loadProjectState(paths);
      const freshState = loadProjectState(paths);
      assert.ok(staleState && freshState);
      freshState.openQuestions.push('fresh');
      saveProjectState(paths, freshState);
      staleState.openQuestions.push('stale');
      assert.throws(
        () => saveProjectState(paths, staleState),
        (err: unknown) => err instanceof SecondnatureError && err.code === 'STATE_EPOCH_CONFLICT'
      );

      const futureRaw = JSON.stringify({ ...JSON.parse(fs.readFileSync(paths.tasksPath, 'utf8')), schemaVersion: 99 });
      fs.writeFileSync(paths.tasksPath, futureRaw);
      assert.throws(
        () => loadProjectState(paths),
        (err: unknown) => err instanceof SecondnatureError && err.code === 'UNSUPPORTED_SCHEMA_VERSION'
      );
      assert.equal(fs.readFileSync(paths.tasksPath, 'utf8'), futureRaw);
    } finally {
      cleanup();
    }
  });

  it('keeps successor lock intact if replaced mid-critical-section', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-owner-');
    try {
      projectInit({ workspacePath: workspace, dataRoot, originalRequest: 'Owner unlock test' });
      const paths = getProjectPaths(workspace, dataRoot);
      const replacement = JSON.stringify({
        ownerToken: 'successor-token',
        pid: process.pid,
        hostname: os.hostname(),
        acquiredAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString()
      });
      withProjectLock(paths, () => {
        fs.writeFileSync(paths.lockPath, replacement);
      });
      assert.equal(fs.existsSync(paths.lockPath), true);
      assert.equal(fs.readFileSync(paths.lockPath, 'utf8'), replacement);
      fs.unlinkSync(paths.lockPath);
    } finally {
      cleanup();
    }
  });

  it('closes lock file descriptor before unlinking when lock metadata write fails', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-lock-init-fail-');
    const origWriteSync = fs.writeSync;
    const origCloseSync = fs.closeSync;
    const origUnlinkSync = fs.unlinkSync;
    try {
      const paths = getProjectPaths(workspace, dataRoot);
      fs.mkdirSync(paths.projectDir, { recursive: true });
      const events: string[] = [];
      let lockFd: number | undefined;
      fs.writeSync = ((fd: number, ...rest: unknown[]) => {
        if (lockFd === undefined) {
          lockFd = fd;
          throw new Error('simulated ENOSPC');
        }
        return (origWriteSync as (...args: unknown[]) => number)(fd, ...rest);
      }) as typeof fs.writeSync;
      fs.closeSync = ((fd: number) => {
        if (fd === lockFd) {
          events.push('close');
        }
        return origCloseSync(fd);
      }) as typeof fs.closeSync;
      fs.unlinkSync = ((target: fs.PathLike) => {
        if (String(target) === paths.lockPath) {
          events.push('unlink');
        }
        return origUnlinkSync(target);
      }) as typeof fs.unlinkSync;
      syncBuiltinESMExports();

      assert.throws(() => withProjectLock(paths, () => 'never'), /simulated ENOSPC/);
      assert.deepEqual(events, ['close', 'unlink']);
      assert.equal(fs.existsSync(paths.lockPath), false);
    } finally {
      fs.writeSync = origWriteSync;
      fs.closeSync = origCloseSync;
      fs.unlinkSync = origUnlinkSync;
      syncBuiltinESMExports();
      cleanup();
    }
  });

  it('prevents stale startNewRun retries from archiving a newer run and validates expectedCurrentRunId', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-runreq-');
    try {
      const startA = projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Run A',
        runRequestId: 'req-a',
        startNewRun: true
      });
      const runAId = (startA.status as { runId: string }).runId;

      const retryA = projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Run A',
        runRequestId: 'req-a',
        startNewRun: true
      });
      assert.equal(retryA.deduplicatedStartNewRun, true);
      assert.equal((retryA.status as { runId: string }).runId, runAId);

      const startB = projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Run B',
        runRequestId: 'req-b',
        expectedCurrentRunId: runAId,
        startNewRun: true
      });
      const runBId = (startB.status as { runId: string }).runId;
      assert.notEqual(runBId, runAId);

      const lateRetryA = projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Run A',
        runRequestId: 'req-a',
        startNewRun: true
      });
      assert.equal(lateRetryA.deduplicatedStartNewRun, true);
      assert.equal(lateRetryA.staleRunRequest, true);
      assert.equal(lateRetryA.matchedRunId, runAId);
      assert.equal(lateRetryA.activeRunId, runBId);
      assert.equal((lateRetryA.status as { runId: string }).runId, runBId);

      assert.throws(
        () =>
          projectInit({
            workspacePath: workspace,
            dataRoot,
            originalRequest: 'Run A tampered',
            runRequestId: 'req-a',
            startNewRun: true
          }),
        (err: unknown) => err instanceof SecondnatureError && err.code === 'RUN_REQUEST_ID_CONFLICT'
      );

      assert.throws(
        () =>
          projectInit({
            workspacePath: workspace,
            dataRoot,
            originalRequest: 'Run C',
            runRequestId: 'req-c',
            expectedCurrentRunId: runAId,
            startNewRun: true
          }),
        (err: unknown) => err instanceof SecondnatureError && err.code === 'STALE_CURRENT_RUN_ID'
      );

      const startC = projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Run C',
        runRequestId: 'req-c',
        expectedCurrentRunId: runBId,
        startNewRun: true
      });
      assert.notEqual((startC.status as { runId: string }).runId, runBId);
    } finally {
      cleanup();
    }
  });

  it('treats identical plan_finalize and proposal_approve replays on VERIFIED runs as no-ops while real changes still invalidate', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-replay-');
    try {
      const { planArgs, proposalHash } = setupVerifiedFocusedRun(workspace, dataRoot);
      const evalRes = verifyDelivery({ workspacePath: workspace, dataRoot, action: 'evaluate' });
      assert.equal(evalRes.verdict, 'VERIFIED');

      const replayPlan = planFinalize(planArgs);
      assert.equal(replayPlan.deduplicated, true);
      const afterPlan = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        phase: string;
        verification: { currentlyVerified: boolean };
      };
      assert.equal(afterPlan.phase, 'VERIFIED');
      assert.equal(afterPlan.verification.currentlyVerified, true);

      const replayApprove = proposalApprove({ workspacePath: workspace, dataRoot, proposalHash, approved: true });
      assert.equal(replayApprove.deduplicated, true);
      assert.equal(replayApprove.phase, 'VERIFIED');
      assert.equal(deliveryReceipt({ workspacePath: workspace, dataRoot }).verdict, 'VERIFIED');

      planFinalize({ ...planArgs, rationale: 'Material architecture change' });
      const afterRealChange = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        phase: string;
        verification: { currentlyVerified: boolean };
      };
      assert.equal(afterRealChange.verification.currentlyVerified, false);
      assert.notEqual(afterRealChange.phase, 'VERIFIED');
    } finally {
      cleanup();
    }
  });

  it('scans only changed diff lines in standalone review including pre-existing dirty diffs, committed diffs, and invalid baseRef', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-standalone-');
    try {
      runGit(workspace, 'init', '-b', 'main');
      const file = path.join(workspace, 'svc.js');
      fs.writeFileSync(file, '// legacy comment\nexport const value = 1;\n');
      runGit(workspace, 'add', 'svc.js');
      runGit(workspace, 'commit', '-m', 'initial');

      fs.writeFileSync(file, '// legacy comment\nexport const value = 2;\n// newly added comment\n');

      projectInit({
        workspacePath: workspace,
        dataRoot,
        assignmentType: 'review',
        hasUi: false,
        originalRequest: 'Review dirty diff'
      });

      const mf = verifyDelivery({
        workspacePath: workspace,
        dataRoot,
        scope: 'standalone',
        action: 'record_manifest',
        manifest: { revisionId: 'dirty-1', changedFiles: ['svc.js'], environment: 'local' }
      });
      const token = mf.manifestToken as string;
      for (const [reviewType, reviewerWorkerId] of [
        ['maintainer', 'rev_a'],
        ['edge_cases', 'rev_b']
      ] as const) {
        verifyDelivery({
          workspacePath: workspace,
          dataRoot,
          scope: 'standalone',
          action: 'record_review',
          review: {
            reviewType,
            reviewerWorkerId,
            manifestToken: token,
            revisionId: 'dirty-1',
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          }
        });
      }

      const dirtyEval = verifyDelivery({ workspacePath: workspace, dataRoot, scope: 'standalone', action: 'evaluate' });
      assert.equal(dirtyEval.verdict, 'REVIEW_OPEN');
      const dirtyHygiene = dirtyEval.hygieneReport as {
        scanStatus: string;
        scannedFiles: number;
        commentViolations: Array<{ line: number }>;
      };
      assert.equal(dirtyHygiene.scanStatus, 'scanned');
      assert.ok(dirtyHygiene.scannedFiles >= 1);
      assert.deepEqual(dirtyHygiene.commentViolations.map((v) => v.line), [3]);

      fs.writeFileSync(file, '// legacy comment\nexport const value = 2;\n');
      runGit(workspace, 'add', 'svc.js');
      runGit(workspace, 'commit', '-m', 'clean change');
      const cleanMf = verifyDelivery({
        workspacePath: workspace,
        dataRoot,
        scope: 'standalone',
        action: 'record_manifest',
        manifest: { revisionId: 'clean-1', changedFiles: ['svc.js'], environment: 'local' }
      });
      const cleanToken = cleanMf.manifestToken as string;
      for (const [reviewType, reviewerWorkerId] of [
        ['maintainer', 'rev_a'],
        ['edge_cases', 'rev_b']
      ] as const) {
        verifyDelivery({
          workspacePath: workspace,
          dataRoot,
          scope: 'standalone',
          action: 'record_review',
          review: {
            reviewType,
            reviewerWorkerId,
            manifestToken: cleanToken,
            revisionId: 'clean-1',
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          }
        });
      }
      const cleanEval = verifyDelivery({ workspacePath: workspace, dataRoot, scope: 'standalone', action: 'evaluate' });
      assert.equal(cleanEval.verdict, 'REVIEW_PASSED');
      assert.equal((cleanEval.hygieneReport as { scanStatus: string; scannedFiles: number }).scanStatus, 'scanned');
      assert.equal((cleanEval.hygieneReport as { scannedFiles: number }).scannedFiles, 1);

      const badRefMf = verifyDelivery({
        workspacePath: workspace,
        dataRoot,
        scope: 'standalone',
        action: 'record_manifest',
        manifest: { revisionId: 'bad-ref', baseRef: 'nonexistent-ref-xyz', changedFiles: ['svc.js'], environment: 'local' }
      });
      const badRefToken = badRefMf.manifestToken as string;
      for (const [reviewType, reviewerWorkerId] of [
        ['maintainer', 'rev_a'],
        ['edge_cases', 'rev_b']
      ] as const) {
        verifyDelivery({
          workspacePath: workspace,
          dataRoot,
          scope: 'standalone',
          action: 'record_review',
          review: {
            reviewType,
            reviewerWorkerId,
            manifestToken: badRefToken,
            revisionId: 'bad-ref',
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          }
        });
      }
      const badRefEval = verifyDelivery({ workspacePath: workspace, dataRoot, scope: 'standalone', action: 'evaluate' });
      assert.equal(badRefEval.verdict, 'REVIEW_OPEN');
      assert.equal((badRefEval.hygieneReport as { scanStatus: string }).scanStatus, 'diff_unavailable');
    } finally {
      cleanup();
    }
  });

  it('stores only line hashes for pre-first-commit repos and never persists plaintext source in active or archived tasks.json', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-linehash-');
    try {
      runGit(workspace, 'init', '-b', 'main');
      const marker = 'NEUTRAL_SOURCE_MARKER_981273';
      fs.writeFileSync(path.join(workspace, 'draft.js'), `// existing comment\nexport const token = "${marker}";\n`);
      runGit(workspace, 'add', 'draft.js');

      projectInit({ workspacePath: workspace, dataRoot, originalRequest: 'Zero-commit baseline' });
      const paths = getProjectPaths(workspace, dataRoot);
      const rawTasks = fs.readFileSync(paths.tasksPath, 'utf8');
      assert.equal(rawTasks.includes(marker), false);
      assert.equal(rawTasks.includes('dirtyFileContents'), false);
      assert.equal(rawTasks.includes('dirtyFileLineHashes'), true);

      const restarted = projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Second run',
        startNewRun: true
      });
      const archivedDir = restarted.archivedPreviousRunPath as string;
      const archivedTasks = fs.readFileSync(path.join(archivedDir, 'tasks.json'), 'utf8');
      assert.equal(archivedTasks.includes(marker), false);
      assert.equal(archivedTasks.includes('dirtyFileContents'), false);
    } finally {
      cleanup();
    }
  });

  it('reports truthful criterion coverage counts and enforces strictCriterionCoverage when enabled', () => {
    const legacy = makeTempDirs('sn-s1-crit-legacy-');
    const strict = makeTempDirs('sn-s1-crit-strict-');
    const zero = makeTempDirs('sn-s1-crit-zero-');
    try {
      const legacyRun = setupVerifiedFocusedRun(legacy.workspace, legacy.dataRoot, {
        strictCriterionCoverage: false,
        acceptanceCriteria: ['Returns hello', 'Uses UTF-8'],
        skipTests: true
      });
      verifyDelivery({
        workspacePath: legacy.workspace,
        dataRoot: legacy.dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: legacyRun.manifestToken,
          revisionId: 'rev-1',
          summary: 'Requirement-only',
          suites: [
            {
              name: 'Legacy suite',
              kind: 'integration',
              requirementIds: ['R1'],
              passed: true,
              details: 'Passed overall'
            }
          ]
        }
      });
      const legacyEval = verifyDelivery({ workspacePath: legacy.workspace, dataRoot: legacy.dataRoot, action: 'evaluate' });
      assert.equal(legacyEval.verdict, 'VERIFIED');
      const legacyReceipt = deliveryReceipt({ workspacePath: legacy.workspace, dataRoot: legacy.dataRoot }).receipt as DeliveryReceipt;
      assert.equal(legacyReceipt.summary.criteriaTotal, 2);
      assert.equal(legacyReceipt.summary.criteriaPassed, 0);
      assert.equal(legacyReceipt.summary.criteriaCoverageLabel, '0/2');
      assert.equal(legacyReceipt.summary.legacyRequirementOnlyRequirementsCount, 1);

      const strictRun = setupVerifiedFocusedRun(strict.workspace, strict.dataRoot, {
        strictCriterionCoverage: true,
        acceptanceCriteria: ['Returns hello', 'Uses UTF-8'],
        skipTests: true
      });
      const strictPartial = verifyDelivery({
        workspacePath: strict.workspace,
        dataRoot: strict.dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: strictRun.manifestToken,
          revisionId: 'rev-1',
          summary: 'Incomplete criteria',
          suites: [
            {
              name: 'Partial suite',
              kind: 'integration',
              requirementIds: ['R1'],
              criteria: [{ requirementId: 'R1', criterion: 'Returns hello' }],
              passed: true,
              details: 'Only first criterion'
            }
          ]
        }
      });
      assert.equal(strictPartial.passed, false);
      assert.equal(verifyDelivery({ workspacePath: strict.workspace, dataRoot: strict.dataRoot, action: 'evaluate' }).verdict, 'OPEN');
      const strictReceipt = deliveryReceipt({ workspacePath: strict.workspace, dataRoot: strict.dataRoot }).receipt as DeliveryReceipt;
      assert.equal(strictReceipt.summary.criteriaTotal, 2);
      assert.equal(strictReceipt.summary.criteriaPassed, 1);
      assert.equal(strictReceipt.summary.criteriaCoverageLabel, '1/2');
      assert.equal(strictReceipt.summary.legacyRequirementOnlyRequirementsCount, 0);

      verifyDelivery({
        workspacePath: strict.workspace,
        dataRoot: strict.dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: strictRun.manifestToken,
          revisionId: 'rev-1',
          summary: 'Complete criteria',
          suites: [
            {
              name: 'Complete suite',
              kind: 'integration',
              requirementIds: ['R1'],
              criteria: [
                { requirementId: 'R1', criterion: 'Returns hello' },
                { requirementId: 'R1', criterion: 'Uses UTF-8' }
              ],
              passed: true,
              details: 'Both criteria passed'
            }
          ]
        }
      });
      assert.equal(verifyDelivery({ workspacePath: strict.workspace, dataRoot: strict.dataRoot, action: 'evaluate' }).verdict, 'VERIFIED');

      setupVerifiedFocusedRun(zero.workspace, zero.dataRoot, {
        strictCriterionCoverage: true,
        acceptanceCriteria: []
      });
      const zeroReceipt = deliveryReceipt({ workspacePath: zero.workspace, dataRoot: zero.dataRoot }).receipt as DeliveryReceipt;
      assert.equal(zeroReceipt.summary.criteriaTotal, 0);
      assert.equal(zeroReceipt.summary.criteriaCoverageLabel, 'N/A');
    } finally {
      legacy.cleanup();
      strict.cleanup();
      zero.cleanup();
    }
  });

  it('isolates visualQaDir outside previewsDir and rejects visual QA evidence files inside previewsDir', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-visqa-');
    try {
      const paths = getProjectPaths(workspace, dataRoot);
      const previewFile = path.join(paths.previewsDir, 'preview.html');
      const { manifestToken } = setupVerifiedFocusedRun(workspace, dataRoot, { hasUi: true, previewFile });
      const status = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        recordPaths: { previewsDir: string; visualQaDir: string };
      };
      assert.equal(status.recordPaths.visualQaDir, paths.visualQaDir);
      assert.equal(fs.existsSync(paths.visualQaDir), true);
      assert.throws(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            dataRoot,
            action: 'record_visual_qa',
            visualQa: {
              reviewerWorkerId: 'vis_1',
              manifestToken,
              revisionId: 'rev-1',
              surface: 'Chrome desktop',
              applicable: true,
              rubric: {
                previewFidelity: true,
                visualHierarchyLayout: true,
                typographyContrast: true,
                realisticContentEdgeLengths: true,
                completeUiStates: true,
                responsiveKeyboardAccess: true,
                responsivenessPlatformFit: true
              },
              findings: [],
              evidenceFiles: [previewFile]
            }
          }),
        (err: unknown) => err instanceof SecondnatureError && err.code === 'EVIDENCE_INSIDE_PREVIEW_DIR'
      );
    } finally {
      cleanup();
    }
  });

  it('exposes activeWorkerLeases recovery guidance in sn_project_status', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-s1-leases-');
    try {
      projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Lease status clarity',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Work', acceptanceCriteria: ['Done'] }]
      });
      planFinalize({
        workspacePath: workspace,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'planner_1',
        decision: 'single_plan',
        selectedTitle: 'Plan',
        selectedArchitecture: 'Simple',
        rationale: 'Clean'
      });
      ticketUpsert({
        workspacePath: workspace,
        dataRoot,
        tickets: [
          {
            id: 'T1',
            title: 'Task',
            description: 'Do work',
            discipline: 'backend',
            requirementIds: ['R1'],
            ownedPaths: ['task.js'],
            acceptanceCriteria: ['Done']
          }
        ]
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        dataRoot,
        scopeSummary: 'Task',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://chat',
          summary: 'Demo',
          journeys: ['Run'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      proposalApprove({ workspacePath: workspace, dataRoot, proposalHash: prop.proposalHash as string, approved: true });
      const claim = ticketClaim({
        workspacePath: workspace,
        dataRoot,
        ticketId: 'T1',
        workerId: 'worker_1',
        role: 'specialist'
      });
      const leaseId = (claim.lease as { leaseId: string }).leaseId;

      const liveStatus = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        activeWorkerLeases: Array<{ leaseId: string; expired: boolean; recoveryAction: string }>;
      };
      assert.equal(liveStatus.activeWorkerLeases.length, 1);
      assert.equal(liveStatus.activeWorkerLeases[0]?.expired, false);
      assert.ok(liveStatus.activeWorkerLeases[0]?.recoveryAction.includes(leaseId));

      const paths = getProjectPaths(workspace, dataRoot);
      const state = loadProjectState(paths);
      assert.ok(state?.tickets[0]?.activeLease);
      state.tickets[0].activeLease.expiresAt = new Date(Date.now() - 60_000).toISOString();
      saveProjectState(paths, state);

      const expiredStatus = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        activeWorkerLeases: Array<{ expired: boolean; recoveryAction: string }>;
      };
      assert.equal(expiredStatus.activeWorkerLeases[0]?.expired, true);
      assert.ok(expiredStatus.activeWorkerLeases[0]?.recoveryAction.includes('reconcileExpiredLeases'));
    } finally {
      cleanup();
    }
  });

  it('enforces hold-state transitions, status flag conflicts, requirement reconciliation, and planning/verification guards', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-guards-');
    try {
      const previewPath = path.join(dataRoot, 'previews', 'ui.html');
      fs.mkdirSync(path.dirname(previewPath), { recursive: true });
      fs.writeFileSync(previewPath, '<!doctype html><html><body><main>UI</main></body></html>\n');
      fs.writeFileSync(path.join(workspace, 'app.ts'), 'export const ok = true;\n');

      projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Build UI app with strict guards',
        assignmentType: 'full_build',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Core UI', acceptanceCriteria: ['Renders'] }]
      });

      assertErrorCode(
        () => projectControl({ workspacePath: workspace, dataRoot, pausePhase: 'PAUSED_USER', resume: true }),
        'CONFLICTING_STATUS_OPTIONS'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: workspace, dataRoot, pausePhase: 'PAUSED_USER', unblockTicketId: 'T1' }),
        'CONFLICTING_STATUS_OPTIONS'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: workspace, dataRoot, pausePhase: 'PAUSED_USER', reconcileExpiredLeases: true }),
        'CONFLICTING_STATUS_OPTIONS'
      );

      projectControl({ workspacePath: workspace, dataRoot, pausePhase: 'BLOCKED_PERMISSION', humanApprovalNote: 'Timed out on MCP prompt' });
      assertErrorCode(
        () => projectControl({ workspacePath: workspace, dataRoot, pausePhase: 'PAUSED_USER' }),
        'HOLD_STATE_CONFLICT'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: workspace, dataRoot, resume: true }),
        'HUMAN_APPROVAL_REQUIRED'
      );
      projectControl({ workspacePath: workspace, dataRoot, resume: true, humanApprovalNote: 'Granted server approval' });

      const paths = getProjectPaths(workspace, dataRoot);
      const dupState = loadProjectState(paths);
      assert.ok(dupState);
      const nowIso = new Date().toISOString();
      dupState.requirements.push({
        id: 'REQ-01',
        text: 'Duplicate legacy requirement',
        status: 'active',
        revision: 1,
        source: 'original_request',
        acceptanceCriteria: [],
        createdAt: nowIso,
        updatedAt: nowIso
      });
      saveProjectState(paths, dupState);
      assertErrorCode(
        () => updateBrief({ workspacePath: workspace, dataRoot, mode: 'clarify', requirements: [{ id: 'REQ-01', text: 'Updated' }] }),
        'AMBIGUOUS_REQUIREMENT_IDS'
      );
      updateBrief({
        workspacePath: workspace,
        dataRoot,
        mode: 'clarify',
        reconcileDuplicateRequirementIds: [{ index: 1, newId: 'REQ-02' }]
      });

      assertErrorCode(
        () => planSubmit({ workspacePath: workspace, dataRoot, slot: 'A', workerId: '   ', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [] }),
        'INVALID_WORKER_ID'
      );
      assertErrorCode(
        () => planFinalize({ workspacePath: workspace, dataRoot, action: 'reaffirm', reviewerWorkerId: 'critic_1', rationale: 'No prior plan' }),
        'PLAN_REVIEW_REQUIRED'
      );

      planSubmit({ workspacePath: workspace, dataRoot, slot: 'A', workerId: 'planner_a', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [] });
      assertErrorCode(
        () => planFinalize({ workspacePath: workspace, dataRoot, action: 'unlock', reviewerWorkerId: 'critic_1' }),
        'PLANS_INCOMPLETE'
      );
      planSubmit({ workspacePath: workspace, dataRoot, slot: 'B', workerId: 'planner_b', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [] });
      assertErrorCode(
        () => planFinalize({ workspacePath: workspace, dataRoot, action: 'unlock', reviewerWorkerId: 'planner_a' }),
        'CRITIC_NOT_INDEPENDENT'
      );
      assertErrorCode(
        () => planFinalize({ workspacePath: workspace, dataRoot, action: 'record_review', reviewerWorkerId: 'critic_1', decision: 'select_A', selectedTitle: 'A', selectedArchitecture: '', rationale: 'Good' }),
        'INCOMPLETE_PLAN_REVIEW'
      );
      planFinalize({
        workspacePath: workspace,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'critic_1',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'Clean UI',
        rationale: 'Direct',
        criteriaAssessment: { simplicity: 'high' }
      });

      assertErrorCode(
        () => ticketUpsert({
          workspacePath: workspace,
          dataRoot,
          tickets: [{ id: 'T1', title: 'Escape', description: 'Bad', discipline: 'ui', requirementIds: ['REQ-01'], ownedPaths: ['../outside.ts'], acceptanceCriteria: ['Renders'] }]
        }),
        'PATH_OUTSIDE_WORKSPACE'
      );

      ticketUpsert({
        workspacePath: workspace,
        dataRoot,
        tickets: [{ id: 'T1', title: 'UI', description: 'Build UI', discipline: 'ui', requirementIds: ['REQ-01', 'REQ-02'], ownedPaths: ['app.ts'], acceptanceCriteria: ['Renders'] }]
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        dataRoot,
        scopeSummary: 'UI',
        exclusions: [],
        risks: [],
        preview: { kind: 'interactive_ui', location: previewPath, summary: 'Preview', journeys: ['View'], simulationsLabeled: true, isolatedFromProduction: true }
      });
      proposalApprove({ workspacePath: workspace, dataRoot, proposalHash: prop.proposalHash as string, approved: true });

      assertErrorCode(
        () => verifyDelivery({
          workspacePath: workspace,
          dataRoot,
          action: 'record_manifest',
          manifest: { revisionId: 'r0', changedFiles: ['app.ts'], environment: 'local' }
        }),
        'TICKETS_NOT_INTEGRATED'
      );

      const sp = ticketClaim({ workspacePath: workspace, dataRoot, ticketId: 'T1', workerId: 'dev_1', role: 'specialist' });
      ticketTransition({ workspacePath: workspace, dataRoot, ticketId: 'T1', leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: 'dev_1', targetStatus: 'IN_QA' });
      const ic = ticketClaim({ workspacePath: workspace, dataRoot, ticketId: 'T1', workerId: 'int_1', role: 'integrator' });
      ticketTransition({ workspacePath: workspace, dataRoot, ticketId: 'T1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: 'int_1', targetStatus: 'INTEGRATED' });

      const mf = verifyDelivery({
        workspacePath: workspace,
        dataRoot,
        action: 'record_manifest',
        manifest: { revisionId: 'r1', changedFiles: ['app.ts'], environment: 'local' }
      });
      const tok = mf.manifestToken as string;

      assertErrorCode(
        () => verifyDelivery({
          workspacePath: workspace,
          dataRoot,
          action: 'record_visual_qa',
          visualQa: {
            reviewerWorkerId: 'dev_1',
            manifestToken: tok,
            revisionId: 'r1',
            surface: 'Desktop',
            applicable: true,
            rubric: PASS_RUBRIC,
            findings: []
          }
        }),
        'VISUAL_REVIEWER_NOT_INDEPENDENT'
      );

      assertErrorCode(
        () => verifyDelivery({
          workspacePath: workspace,
          dataRoot,
          action: 'record_visual_qa',
          visualQa: {
            reviewerWorkerId: 'vis_1',
            manifestToken: tok,
            revisionId: 'r1',
            surface: 'N/A',
            applicable: false,
            rubric: PASS_RUBRIC,
            findings: []
          }
        }),
        'VISUAL_QA_REQUIRED_FOR_UI'
      );
    } finally {
      cleanup();
    }
  });
});
