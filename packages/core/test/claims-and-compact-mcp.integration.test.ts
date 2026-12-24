import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  captureGitBaseline,
  collectChangedDiffDetails,
  createSecondnatureServer,
  type DeliveryReceipt,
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
  TicketClaimItem,
  ticketTransition,
  ticketUpsert,
  verifyDelivery,
  withProjectLock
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

function setupFocusedBuild(ws: string, dataRoot: string, ...ownership: string[][]) {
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
    tickets: ownership.map((ownedPaths, index) => ({
      id: `T${index + 1}`,
      title: `Task ${index + 1}`,
      description: 'Implement change',
      discipline: 'core',
      requirementIds: ['R1'],
      ownedPaths,
      acceptanceCriteria: ['Matches contract']
    }))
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

describe('atomic ticket claims', () => {
  it('commits one epoch for three independent leases and preserves per-ticket QA checks', () => {
    const { ws, dataRoot, cleanup } = makeTempDirs('sn-claim-batch-');
    try {
      setupFocusedBuild(ws, dataRoot, ['a.ts'], ['b.ts'], ['c.ts']);
      const project = { workspacePath: ws, dataRoot };
      const paths = getProjectPaths(ws, dataRoot);
      const before = loadProjectState(paths)!;
      const requests = ['T3', 'T1', 'T2'].map((ticketId) => ({
        ticketId, workerId: `author_${ticketId}`, role: 'specialist' as const
      }));
      const { claims } = ticketClaim({ ...project, claims: requests });
      const after = loadProjectState(paths)!;
      assert.equal(after.stateEpoch, (before.stateEpoch ?? 0) + 1);
      assert.equal(after.totalWorkersClaimed, before.totalWorkersClaimed + 3);
      assert.equal(new Set(claims.map(({ lease }) => lease.leaseId)).size, 3);
      assert.deepEqual(claims.map(({ ticket }) => ticket.id), ['T3', 'T1', 'T2']);
      for (const { lease, ticket, craftPolicy } of claims) {
        const stored = after.tickets.find((t) => t.id === ticket.id)!;
        assert.equal(stored.activeLease?.leaseId, lease.leaseId);
        assert.equal(stored.status, 'IN_PROGRESS');
        assert.equal(lease.workerId, `author_${ticket.id}`);
        assert.deepEqual(stored.authorWorkerIds, [lease.workerId]);
        assert.equal(craftPolicy.profile, before.config.profile);
        ticketTransition({
          ...project, ticketId: ticket.id, workerId: lease.workerId, leaseId: lease.leaseId, targetStatus: 'IN_QA'
        });
      }
      const snapshot = fs.readFileSync(paths.tasksPath);
      const reviews = requests.map(({ ticketId }) => ({ ticketId, workerId: `qa_${ticketId}`, role: 'qa' as const }));
      assert.throws(() => ticketClaim({
        ...project, claims: [reviews[0]!, reviews[1]!, { ...reviews[2]!, workerId: ' AUTHOR_T2 ' }]
      }), { code: 'SELF_REVIEW_FORBIDDEN' });
      assert.deepEqual(fs.readFileSync(paths.tasksPath), snapshot);
      const qa = ticketClaim({ ...project, claims: reviews });
      assert.deepEqual(qa.claims.map(({ lease }) => lease.workerId), reviews.map((r) => r.workerId));
      for (const { lease } of qa.claims) {
        const { ticketId, workerId, leaseId } = lease;
        ticketTransition({ ...project, ticketId, workerId, leaseId, targetStatus: 'ACCEPTED' });
      }
      const integration = ticketClaim({
        ...project,
        claims: requests.map(({ ticketId }) => ({ ticketId, workerId: 'integrator', role: 'integrator' }))
      });
      for (const { lease } of integration.claims) {
        const { ticketId, workerId, leaseId } = lease;
        ticketTransition({ ...project, ticketId, workerId, leaseId, targetStatus: 'INTEGRATED' });
      }
      assert.ok(loadProjectState(paths)!.tickets.every((t) => t.status === 'INTEGRATED' && !t.activeLease));
    } finally {
      cleanup();
    }
  });

  it('leaves no partial state for a rejected batch, including conflicts with earlier items and existing leases', () => {
    const { ws, dataRoot, cleanup } = makeTempDirs('sn-claim-rollback-');
    try {
      fs.mkdirSync(path.join(ws, 'owned'));
      fs.symlinkSync('owned', path.join(ws, 'alias'), 'dir');
      setupFocusedBuild(ws, dataRoot, ['owned'], ['b.ts'], ['alias/new.ts'], ['d.ts']);
      const project = { workspacePath: ws, dataRoot };
      const paths = getProjectPaths(ws, dataRoot);
      const item = (ticketId: string) => ({ ticketId, workerId: `author_${ticketId}`, role: 'specialist' as const });
      const rejected = (claims: TicketClaimItem[], code: string) => {
        const snapshot = fs.readFileSync(paths.tasksPath);
        assert.throws(() => ticketClaim({ ...project, claims }), { code });
        assert.deepEqual(fs.readFileSync(paths.tasksPath), snapshot);
        assert.equal(fs.existsSync(paths.lockPath), false);
      };
      rejected([], 'INVALID_TICKET_CLAIM');
      rejected([item('T1'), item('T1')], 'DUPLICATE_TICKET_ID');
      rejected([item('T1'), item('T2'), item('T3')], 'OWNERSHIP_CONFLICT');
      rejected([item('T1'), { ...item('T2'), worktreePath: dataRoot }], 'UNSAFE_WORKTREE_PATH');
      rejected([item('T1'), { ...item('T2'), parentLeaseId: 'missing' }], 'PARENT_LEASE_NOT_FOUND');
      rejected([item('T1'), { ...item('T2'), workerId: 'password=example' }], 'SENSITIVE_INPUT_DETECTED');
      const { lease } = ticketClaim({ ...project, ...item('T1') });
      rejected([item('T2'), item('T1')], 'TICKET_ALREADY_LEASED');
      rejected([item('T2'), item('T3')], 'OWNERSHIP_CONFLICT');
      rejected([item('T2'), item('T3'), item('T4')], 'CONCURRENCY_LIMIT_EXCEEDED');
      const { claims } = ticketClaim({
        ...project, claims: [{ ...item('T2'), parentLeaseId: lease.leaseId, worktreePath: ws }, item('T4')]
      });
      assert.equal(claims[0]?.lease.depth, 2);
      assert.equal(claims[0]?.lease.worktreePath, fs.realpathSync(ws));
      assert.equal(claims[1]?.lease.depth, 1);
      assert.equal(claims[1]?.lease.worktreePath, undefined);
    } finally {
      cleanup();
    }
  });

  it('locks checkout aliases against batch peers and existing leases without losing canonical ownership', t => {
    const { root, ws, dataRoot, cleanup } = makeTempDirs('sn-claim-checkouts-');
    t.after(cleanup);
    const checkout = path.join(root, 'checkout');
    const other = path.join(root, 'other');
    fs.mkdirSync(path.join(checkout, 'src'), { recursive: true });
    fs.mkdirSync(other);
    fs.symlinkSync('src', path.join(checkout, 'alias'), 'dir');
    fs.symlinkSync(path.join(checkout, 'src'), path.join(other, 'shared'), 'dir');
    setupFocusedBuild(ws, dataRoot, ['src'], ['alias/new.ts'], ['shared/new.ts'], ['src/new.ts']);
    const project = { workspacePath: ws, dataRoot };
    const paths = getProjectPaths(ws, dataRoot);
    const item = (ticketId: string, worktreePath: string) => ({
      ticketId, workerId: `worker_${ticketId}`, role: 'specialist' as const, worktreePath
    });
    const conflict = (claims: TicketClaimItem[]) => {
      const before = fs.readFileSync(paths.tasksPath);
      assert.throws(() => ticketClaim({ ...project, claims }), { code: 'OWNERSHIP_CONFLICT' });
      assert.deepEqual(fs.readFileSync(paths.tasksPath), before);
    };
    conflict([item('T1', checkout), item('T2', checkout)]);
    ticketClaim({ ...project, ...item('T1', checkout) });
    conflict([item('T2', other), item('T3', other)]);
    conflict([item('T4', other)]);
    assert.ok(ticketClaim({ ...project, ...item('T2', other), claims: undefined } as unknown as Parameters<typeof ticketClaim>[0]).lease);
  });

  it('allows disjoint cross-checkout claims when one symlink resolves to workspacePath and ignores undefined fields', t => {
    const { root, ws, dataRoot, cleanup } = makeTempDirs('sn-claim-rootlink-');
    t.after(cleanup);
    const checkout = path.join(root, 'checkout');
    const other = path.join(root, 'other');
    fs.mkdirSync(checkout);
    fs.mkdirSync(other);
    fs.symlinkSync(ws, path.join(checkout, 'rootlink'), 'dir');
    fs.writeFileSync(path.join(other, 'separate.ts'), 'export const ok = true;\n');
    setupFocusedBuild(ws, dataRoot, ['rootlink'], ['separate.ts']);
    const batchInput = {
      workspacePath: ws,
      dataRoot,
      claims: [
        { ticketId: 'T1', workerId: 'worker_1', role: 'specialist' as const, worktreePath: checkout },
        { ticketId: 'T2', workerId: 'worker_2', role: 'specialist' as const, worktreePath: other }
      ],
      parentLeaseId: undefined
    };
    const result = ticketClaim(batchInput);
    assert.equal(result.claims.length, 2);
  });

  it('checks the leased QA checkout unless explicitly overridden and rejects a missing checkout', t => {
    const { root, ws, dataRoot, cleanup } = makeTempDirs('sn-qa-checkout-');
    t.after(cleanup);
    const worktreePath = path.join(root, 'qa');
    fs.mkdirSync(worktreePath);
    setupFocusedBuild(ws, dataRoot, ['feature.ts']);
    const project = { workspacePath: ws, dataRoot, ticketId: 'T1' };
    const author = ticketClaim({ ...project, role: 'specialist', workerId: 'author' });
    ticketTransition({ ...project, workerId: 'author', leaseId: author.lease.leaseId, targetStatus: 'IN_QA' });
    const { lease } = ticketClaim({ ...project, role: 'qa', workerId: 'reviewer', worktreePath });
    const accept = { ...project, workerId: 'reviewer', leaseId: lease.leaseId, targetStatus: 'ACCEPTED' as const };
    fs.writeFileSync(path.join(worktreePath, 'feature.ts'), '// stray\n');
    assert.throws(() => ticketTransition(accept), { code: 'COMMENT_VIOLATIONS_PRESENT' });
    fs.renameSync(worktreePath, path.join(root, 'removed'));
    assert.throws(() => ticketTransition(accept), { code: 'INVALID_WORKTREE_PATH' });
    assert.equal(ticketTransition({ ...accept, worktreePath: ws }).status, 'ACCEPTED');
  });

  it('accepts exactly one request form over MCP and keeps the single-ticket response shape', async () => {
    const { ws, dataRoot, cleanup } = makeTempDirs('sn-claim-mcp-');
    const server = createSecondnatureServer(dataRoot);
    const client = new Client({ name: 'claim-test', version: '1.0.0' });
    try {
      setupFocusedBuild(ws, dataRoot, ['a.ts'], ['b.ts'], ['c.ts']);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const claim = (args: Record<string, unknown>) => client.callTool({
        name: 'sn_ticket_claim', arguments: { workspacePath: ws, ...args }
      });
      const item = { ticketId: 'T1', workerId: 'first', role: 'specialist' };
      const paths = getProjectPaths(ws, dataRoot);
      const snapshot = fs.readFileSync(paths.tasksPath);
      for (const invalid of [
        { ticketId: 'T1' }, { claims: [] }, { claims: [item, { ticketId: 'T2' }] },
        { ...item, claims: [item] }, { claims: [{ ...item, workspacePath: ws }] }
      ]) {
        assert.equal((await claim(invalid)).isError, true);
      }
      assert.deepEqual(fs.readFileSync(paths.tasksPath), snapshot);
      const single = await claim(item);
      const legacy = JSON.parse((single.content as Array<{ text: string }>)[0]!.text);
      assert.deepEqual(Object.keys(legacy).sort(), ['craftPolicy', 'lease', 'ok', 'ticket']);
      assert.equal(legacy.lease.workerId, 'first');
      const batch = await claim({ claims: [
        { ...item, ticketId: 'T3', workerId: 'third' }, { ...item, ticketId: 'T2', workerId: 'second' }
      ] });
      const result = JSON.parse((batch.content as Array<{ text: string }>)[0]!.text);
      assert.equal(result.ok, true);
      assert.equal(result.claims[0].lease.workerId, 'third');
      assert.equal(result.claims[1].ticket.id, 'T2');
    } finally {
      await Promise.all([client.close(), server.close()]);
      cleanup();
    }
  });
});

describe('compact MCP results', () => {
  async function connect(t: TestContext) {
    const { ws, dataRoot, cleanup } = makeTempDirs('sn-compact-');
    const paths = getProjectPaths(ws, dataRoot);
    const server = createSecondnatureServer(dataRoot);
    const client = new Client({ name: 'compact-test', version: '1.0.0' });
    t.after(async () => {
      await Promise.all([client.close(), server.close()]);
      cleanup();
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    async function call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: { workspacePath: ws, ...args } });
      const text = (result.content as Array<{ text: string }>)[0]!.text;
      assert.ok(!result.isError, text);
      return { data: JSON.parse(text), structured: result.structuredContent, bytes: Buffer.byteLength(text) };
    }
    return { ws, dataRoot, paths, client, call };
  }

  it('keeps full defaults and durable evidence while compacting both evaluation channels and detecting drift', async t => {
    const { ws, dataRoot, paths, call } = await connect(t);
    const files = Array.from({ length: 40 }, (_, i) => `file-${i}.txt`);
    setupFocusedBuild(ws, dataRoot, files);
    const project = { workspacePath: ws, dataRoot, ticketId: 'T1' };
    const author = ticketClaim({ ...project, workerId: 'dev', role: 'specialist' });
    for (const file of files) fs.writeFileSync(path.join(ws, file), file);
    ticketTransition({ ...project, workerId: 'dev', leaseId: author.lease.leaseId, targetStatus: 'IN_QA' });
    const integrator = ticketClaim({ ...project, workerId: 'int', role: 'integrator' });
    ticketTransition({ ...project, workerId: 'int', leaseId: integrator.lease.leaseId, targetStatus: 'INTEGRATED' });
    const recorded = await call('sn_verify_delivery', {
      compact: true, action: 'record_manifest',
      manifest: { revisionId: 'r1', changedFiles: files, artifactPaths: files, environment: 'local' }
    });
    assert.equal(recorded.data.changedFilesCount, files.length);
    assert.deepEqual(recorded.data.artifactPathsSample, files.slice(0, 5));
    const identity = { revisionId: 'r1', manifestToken: recorded.data.manifestToken };
    await call('sn_record_tests', {
      ...identity, testerWorkerId: 'tester', summary: 'Passed',
      suites: [{ name: 'roundtrip', kind: 'e2e', requirementIds: ['R1'], passed: true, details: 'OK' }]
    });
    await call('sn_record_review', {
      ...identity, reviewType: 'combined', reviewerWorkerId: 'reviewer', verdict: 'approve',
      productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: []
    });
    const full = await call('sn_verify_delivery', { action: 'evaluate' });
    const compact = await call('sn_verify_delivery', { action: 'evaluate', compact: true });
    assert.equal(full.data.verdict, 'VERIFIED');
    assert.equal(compact.data.verdict, full.data.verdict);
    assert.deepEqual(compact.structured, compact.data);
    assert.equal(compact.data.deliveryManifest.manifestToken, identity.manifestToken);
    assert.equal(compact.data.deliveryManifest.workspaceDigest, full.data.deliveryManifest.workspaceDigest);
    assert.equal(compact.data.deliveryManifest.artifactDigest, full.data.deliveryManifest.artifactDigest);
    assert.equal(compact.data.deliveryManifest.snapshotDiffBase, undefined);
    assert.equal(compact.data.deliveryManifest.artifactHashes, undefined);
    assert.ok(compact.bytes < full.bytes / 2);
    const manifest = loadProjectState(paths)!.deliveryManifest!;
    assert.deepEqual(manifest.snapshotDiffBase, full.data.deliveryManifest.snapshotDiffBase);
    assert.equal(Object.keys(manifest.snapshotDiffBase!.workspaceFileHashes!).length, files.length);
    assert.deepEqual(manifest.artifactHashes, full.data.deliveryManifest.artifactHashes);
    const saved = fs.readFileSync(paths.tasksPath);
    const markdown = fs.readFileSync(paths.receiptPath, 'utf8');
    const receipt = await call('sn_delivery_receipt', { compact: true });
    const legacy = await call('sn_delivery_receipt', { compact: false });
    const markdownOnly = await call('sn_delivery_receipt', { compact: true, format: 'markdown' });
    assert.match(markdownOnly.data.markdown, /VERIFIED/);
    assert.equal(markdownOnly.data.receipt, undefined);
    assert.equal(receipt.data.markdown, undefined);
    assert.match(legacy.data.markdown, /VERIFIED/);
    const app = receipt.structured as { receipt: DeliveryReceipt };
    assert.deepEqual(app.receipt.integrity.artifactHashes, manifest.artifactHashes);
    assert.deepEqual(app.receipt.requirements, legacy.data.receipt.requirements);
    assert.deepEqual(receipt.data.receipt.checks, app.receipt.checks.map(({ id, status, evidenceLevel }) => ({
      id, status, evidenceLevel
    })));
    assert.ok(receipt.bytes < legacy.bytes);
    fs.writeFileSync(path.join(ws, files[39]!), 'changed outside the sample');
    const status = await call('sn_project_status', { compact: true });
    assert.equal(status.data.status.verification.currentlyVerified, false);
    assert.equal(status.data.status.verification.driftDetected, true);
    assert.deepEqual(status.structured, status.data);
    const drift = await call('sn_delivery_receipt', { compact: true });
    assert.equal(drift.data.verdict, 'OPEN');
    assert.ok(drift.data.receipt.unmetConditions.length > 0);
    assert.deepEqual(fs.readFileSync(paths.tasksPath), saved);
    assert.equal(fs.readFileSync(paths.receiptPath, 'utf8'), markdown);
    const open = await call('sn_verify_delivery', { action: 'evaluate', compact: true });
    assert.equal(open.data.verdict, 'OPEN');
    assert.equal(open.data.currentWorkspace.matchesManifest, false);
    assert.ok(open.data.lastVerifiedDelivery.supersededAt);
    assert.deepEqual(open.data.unmetConditions, drift.data.receipt.unmetConditions);
  });

  it('preserves errors, privacy warnings, holds, recovery paths and standalone scope', async t => {
    const { ws, paths, client, call } = await connect(t);
    const args = { workspacePath: ws, action: 'evaluate' };
    const error = await client.callTool({ name: 'sn_verify_delivery', arguments: args });
    assert.equal(error.isError, true);
    assert.deepEqual(await client.callTool({ name: 'sn_verify_delivery', arguments: { ...args, compact: true } }), error);
    const input = { workspacePath: ws, originalRequest: 'Review PASSWORD=example', assignmentType: 'review', compact: true };
    const rejected = await client.callTool({ name: 'sn_project_init', arguments: input });
    assert.equal(rejected.isError, true);
    assert.match(JSON.stringify(rejected.content), /SENSITIVE_INPUT_DETECTED/);
    assert.equal(fs.existsSync(paths.tasksPath), false);
    const init = await call('sn_project_init', { ...input, sensitiveInputHandling: 'warn' });
    assert.ok(init.data.privacyWarning.detectedKinds.includes('api_key_assignment'));
    assert.equal(init.data.recordPaths.tasks, paths.tasksPath);
    assert.equal(init.data.status.originalRequest, undefined);
    const status = await call('sn_project_status');
    assert.equal(status.data.status.originalRequest, input.originalRequest);
    const control = await call('sn_project_control', { pausePhase: 'PAUSED_USER', compact: true });
    assert.equal(control.data.status.holdState.reason, 'PAUSED_USER');
    const receipt = await call('sn_delivery_receipt', { scope: 'standalone', compact: true });
    assert.equal(receipt.data.scope, 'standalone');
    assert.equal(receipt.data.verdict, 'REVIEW_OPEN');
    assert.equal(receipt.data.receipt.holdState.reason, 'PAUSED_USER');
    assert.ok(receipt.data.receipt.unmetConditions.length > 0);
    const evaluation = await call('sn_verify_delivery', { scope: 'standalone', action: 'evaluate', compact: true });
    assert.equal(evaluation.data.isolatedFromBuild, true);
    assert.equal(evaluation.data.verdict, 'REVIEW_OPEN');
    assert.deepEqual(evaluation.data.unmetConditions, receipt.data.receipt.unmetConditions);
    const reset = {
      originalRequest: 'Start a separate review', assignmentType: 'review', runRequestId: 'new-review', startNewRun: true
    };
    const blocked = await client.callTool({ name: 'sn_project_reset', arguments: { workspacePath: ws, ...reset, compact: true } });
    assert.equal(blocked.isError, true);
    assert.match(JSON.stringify(blocked.content), /PROJECT_PAUSED_OR_BLOCKED/);
    await call('sn_project_control', { resume: true, humanApprovalNote: 'Resume the test fixture' });
    const archived = await call('sn_project_reset', { ...reset, compact: true });
    const retried = await call('sn_project_reset', reset);
    assert.equal(retried.data.deduplicatedStartNewRun, true);
    assert.equal(retried.data.status.runId, archived.data.status.runId);
    assert.equal(archived.data.compact, true);
  });
});

describe('core runtime git safety and diff hygiene', () => {
  it('rechecks new ancestor markers and redirected worktrees before locking or claiming', () => {
    for (const redirect of [false, true]) {
      const { root, ws, dataRoot, cleanup } = makeTempDirs('sn-live-roots-');
      try {
        if (redirect) {
          initGitRepo(ws);
        }
        setupFocusedBuild(ws, dataRoot, ['a.ts'], ['b.ts']);
        const paths = getProjectPaths(ws, dataRoot);
        const project = { workspacePath: ws, dataRoot };
        ticketClaim({ ...project, ticketId: 'T1', role: 'specialist', workerId: 'first' });
        const snapshot = fs.readFileSync(paths.tasksPath);
        if (redirect) {
          childProcess.execFileSync('git', ['config', 'core.worktree', root], { cwd: ws });
        } else {
          initGitRepo(root);
        }
        const unsafe = { code: 'UNSAFE_DATA_ROOT' };
        assert.throws(() => withProjectLock(paths, () => assert.fail('acquired unsafe lock')), unsafe);
        assert.throws(() => ticketClaim({
          ...project, claims: [{ ticketId: 'T2', role: 'specialist', workerId: 'second' }]
        }), unsafe);
        assert.equal(fs.existsSync(paths.lockPath), false);
        assert.deepEqual(fs.readFileSync(paths.tasksPath), snapshot);
      } finally {
        cleanup();
      }
    }
  });

  it('protects the common Git directory of a linked checkout and honors explicit Git paths', () => {
    const { root, ws, dataRoot, cleanup } = makeTempDirs('sn-linked-roots-');
    const previous = process.env.GIT_DIR;
    try {
      initGitRepo(ws);
      childProcess.execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'base'], { cwd: ws });
      const checkout = path.join(root, 'checkout');
      childProcess.execFileSync('git', ['worktree', 'add', '-q', '--detach', checkout], { cwd: ws });
      const common = path.join(ws, '.git');
      const records = path.join(common, 'records');
      assert.throws(() => getProjectPaths(checkout, records), { code: 'UNSAFE_DATA_ROOT' });
      getProjectPaths(dataRoot, records);
      process.env.GIT_DIR = common;
      assert.throws(() => getProjectPaths(dataRoot, records), { code: 'UNSAFE_DATA_ROOT' });
      assert.equal(fs.existsSync(records), false);
    } finally {
      if (previous === undefined) {
        delete process.env.GIT_DIR;
      } else {
        process.env.GIT_DIR = previous;
      }
      cleanup();
    }
  });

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
});
