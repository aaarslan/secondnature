import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  DEFAULT_STRUCTURAL_LIMITS,
  DELIVERY_RECEIPT_APP_URI,
  MCP_APP_MIME_TYPE,
  PROPOSAL_REVIEW_APP_URI,
  SERVER_VERSION,
  deliveryReceipt,
  getProjectPaths,
  loadMcpAppHtml,
  loadProjectState,
  planFinalize,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  recordResearch,
  saveProjectState,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  verifyDelivery
} from '../src/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const CLI_PATH = path.resolve(import.meta.dirname, '../../dist/cli.js');

const EXPECTED_TOOL_ANNOTATIONS: Record<
  string,
  { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
> = {
  sn_delivery_receipt: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  sn_project_status: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  sn_plan_submit: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  sn_project_init: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  sn_record_research: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  sn_record_review: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  sn_record_tests: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  sn_record_visual_qa: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  sn_ticket_claim: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  sn_plan_finalize: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  sn_project_control: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  sn_project_reset: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  sn_proposal_approve: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  sn_proposal_create: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  sn_ticket_transition: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  sn_ticket_upsert: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  sn_update_brief: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  sn_verify_delivery: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
};

function readVersion(relPath: string): string {
  return (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8')) as { version: string }).version;
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
}

function commitAll(dir: string, message: string): void {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir });
}

describe('stage 4 v1.0.0 GA contract freeze and historical migrations', () => {
  it('locks all workspace versions, 18-tool annotations, 5 resources, and dual MCP protocol handshakes at the current release version', async () => {
    const expectedVersion = readVersion('package.json');
    assert.equal(expectedVersion, '1.0.0');
    const versionFiles = [
      'package.json',
      'packages/core/package.json',
      'packages/codex-plugin/package.json',
      'packages/antigravity-plugin/package.json',
      'packages/cli/package.json',
      'packages/methodology/manifest.json'
    ];
    for (const rel of versionFiles) {
      assert.equal(readVersion(rel), expectedVersion, `${rel} must match root version ${expectedVersion}`);
    }
    const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
    assert.equal(lock.version, expectedVersion);
    for (const workspace of ['', 'packages/core', 'packages/cli', 'packages/codex-plugin', 'packages/antigravity-plugin']) {
      assert.equal(lock.packages[workspace].version, expectedVersion, workspace);
      if (workspace.endsWith('-plugin')) {
        assert.equal(lock.packages[workspace].devDependencies['@secondnature/core'], expectedVersion);
      }
    }
    assert.equal(SERVER_VERSION, expectedVersion);

    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s4-contract-'));
    const dataRoot = path.join(temp, 'data');
    const pluginRoot = path.join(temp, 'plugin');
    const refsDir = path.join(pluginRoot, 'skills', 'secondnature', 'references');
    fs.mkdirSync(path.join(refsDir, 'rubrics'), { recursive: true });
    fs.mkdirSync(path.join(refsDir, 'templates'), { recursive: true });
    fs.writeFileSync(path.join(refsDir, 'rubrics', 'visual-ux-rubric.md'), '# Rubric\n');
    fs.writeFileSync(path.join(refsDir, 'templates', 'preview-shell.html'), '<!doctype html><html><body>shell</body></html>\n');
    fs.writeFileSync(path.join(refsDir, 'templates', 'SECONDNATURE.md'), '# SECONDNATURE.md\n');

    for (const proto of ['2025-11-25', '2024-11-05']) {
      const rpcInput: string = [
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: proto,
            capabilities: {},
            clientInfo: { name: 'sn-s4-probe', version: expectedVersion }
          }
        }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
      ].join('\n') + '\n';
      const proc = spawnSync(process.execPath, [CLI_PATH, '--data-dir', dataRoot], {
        input: rpcInput,
        encoding: 'utf8',
        env: { ...process.env, PLUGIN_ROOT: pluginRoot }
      });
      assert.equal(proc.status, 0, proc.stderr);
      const initLine = (proc.stdout ?? '').split(/\r?\n/).find((l) => l.includes('"id":1'));
      assert.ok(initLine);
      const initResp = JSON.parse(initLine) as { result: { protocolVersion: string; serverInfo: { name: string; version: string } } };
      assert.equal(initResp.result.protocolVersion, proto);
      assert.equal(initResp.result.serverInfo.name, 'secondnature-core');
      assert.equal(initResp.result.serverInfo.version, expectedVersion);
    }

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_PATH, '--data-dir', dataRoot],
      env: { ...process.env, PLUGIN_ROOT: pluginRoot },
      stderr: 'pipe'
    });
    const client = new Client({ name: 'sn-s4-freeze-client', version: expectedVersion });
    try {
      await client.connect(transport);
      const toolsRes = await client.listTools();
      const expectedNames = Object.keys(EXPECTED_TOOL_ANNOTATIONS).sort();
      assert.deepEqual(
        toolsRes.tools.map((t) => t.name).sort(),
        expectedNames
      );
      for (const tool of toolsRes.tools) {
        assert.deepEqual(
          {
            readOnlyHint: Boolean(tool.annotations?.readOnlyHint),
            destructiveHint: Boolean(tool.annotations?.destructiveHint),
            idempotentHint: Boolean(tool.annotations?.idempotentHint),
            openWorldHint: Boolean(tool.annotations?.openWorldHint)
          },
          EXPECTED_TOOL_ANNOTATIONS[tool.name],
          `Frozen annotation mismatch on ${tool.name}`
        );
        const schemaBytes = Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8');
        assert.ok(schemaBytes < 4096, `${tool.name} schema ${schemaBytes}B >= 4096B`);
      }
      assert.equal(
        (toolsRes.tools.find((t) => t.name === 'sn_proposal_create')?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri,
        PROPOSAL_REVIEW_APP_URI
      );
      assert.equal(
        (toolsRes.tools.find((t) => t.name === 'sn_delivery_receipt')?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri,
        DELIVERY_RECEIPT_APP_URI
      );

      const resList = await client.listResources();
      assert.deepEqual(
        resList.resources.map((r) => r.uri).sort(),
        [
          'secondnature://references/preview-shell',
          'secondnature://references/secondnature-config',
          'secondnature://references/visual-ux-rubric',
          DELIVERY_RECEIPT_APP_URI,
          PROPOSAL_REVIEW_APP_URI
        ]
      );
      for (const appUri of [PROPOSAL_REVIEW_APP_URI, DELIVERY_RECEIPT_APP_URI]) {
        const entry = resList.resources.find((r) => r.uri === appUri) as {
          mimeType?: string;
          _meta?: { ui?: { prefersBorder?: boolean }; 'com.google.antigravity/ui'?: { scrollable?: boolean } };
        } | undefined;
        assert.equal(entry?.mimeType, MCP_APP_MIME_TYPE);
        assert.equal(entry?._meta?.ui?.prefersBorder, true);
        assert.equal(entry?._meta?.['com.google.antigravity/ui']?.scrollable, false);
      }
    } finally {
      await client.close();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('migrates historical v0.1.4-era tasks.json cleanly without data loss', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s4-mig-014-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      fs.mkdirSync(ws, { recursive: true });
      initGitRepo(ws);
      fs.writeFileSync(path.join(ws, 'app.mjs'), 'export const ok = true;\n');
      commitAll(ws, 'init');

      const paths = getProjectPaths(ws, dataRoot);
      fs.mkdirSync(paths.projectDir, { recursive: true });
      const legacyState = {
        projectId: path.basename(paths.projectDir),
        workspacePath: fs.realpathSync(ws),
        assignmentType: 'full_build',
        hasUi: false,
        phase: 'PAUSED_USER',
        originalRequest: 'Legacy v0.1.4 project',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-06-02T00:00:00.000Z',
        config: {
          commentPolicy: 'none',
          testingTiming: 'end_of_initial_phase',
          requireIndependentPlans: true,
          requireVisualPreview: true,
          structuralLimits: {
            maxConcurrentWorkers: 3,
            maxDelegationDepth: 2,
            maxCorrectionAttempts: 2,
            maxDiskGrowthMb: 512,
            maxPreviewMb: 25,
            leaseTtlSeconds: 1800
          }
        },
        baseline: {
          isGitRepo: true,
          dirtyFiles: { 'app.mjs': 'abc123' },
          dirtyFileContents: { 'app.mjs': 'export const ok = true;\n' },
          diskUsageMb: 0.1,
          capturedAt: '2026-06-01T00:00:00.000Z'
        },
        requirements: [
          {
            id: 'R1',
            text: 'Exports ok boolean',
            status: 'active',
            revision: 1,
            acceptanceCriteria: ['ok === true'],
            createdAt: '2026-06-01T00:00:00.000Z',
            updatedAt: '2026-06-01T00:00:00.000Z'
          }
        ],
        openQuestions: [],
        amendments: [],
        research: [],
        decisions: [],
        sealedPlans: {},
        proposals: [],
        tickets: [
          {
            id: 'T1',
            title: 'Legacy ticket',
            description: 'Keep legacy metadata',
            discipline: 'backend',
            requirementIds: ['R1'],
            isTechnicalDependency: false,
            dependencies: [],
            ownedPaths: ['app.mjs'],
            interfaces: [],
            acceptanceCriteria: ['ok === true'],
            status: 'ACCEPTED',
            authorWorkerIds: ['spec-1'],
            lastQaWorkerId: 'qa-1',
            attemptCount: 0,
            failureFingerprints: [],
            findings: [],
            revisionInvalidated: false,
            createdAt: '2026-06-01T00:00:00.000Z',
            updatedAt: '2026-06-02T00:00:00.000Z'
          }
        ],
        finalReviews: {},
        totalWorkersClaimed: 2
      };
      fs.writeFileSync(paths.tasksPath, `${JSON.stringify(legacyState, null, 2)}\n`, 'utf8');

      const migrated = loadProjectState(paths);
      assert.ok(migrated);
      assert.equal(migrated.schemaVersion, 1);
      assert.equal(migrated.stateEpoch, 0);
      assert.equal(migrated.strictCriterionCoverage, false);
      assert.equal(migrated.workflowMode, 'full');
      assert.equal(migrated.manifestSequence, 0);
      assert.equal(migrated.totalProjectReopens, 0);
      assert.equal(migrated.totalQaRejections, 0);
      assert.equal(migrated.config.profile, 'strict');
      assert.equal(migrated.config.structuralLimits.maxProjectReopens, DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens);
      assert.equal(migrated.holdState?.reason, 'PAUSED_USER');
      assert.ok(migrated.runId?.startsWith('legacy_'));
      assert.deepEqual(migrated.tickets[0]?.issueAttempts, {});
      assert.deepEqual(migrated.tickets[0]?.integratorWorkerIds, []);
      assert.deepEqual(migrated.tickets[0]?.qaWorkerIds, ['qa-1']);

      const status = projectStatus({ workspacePath: ws, dataRoot }) as { status: { phase: string } };
      assert.equal(status.status.phase, 'PAUSED_USER');
      const receipt = deliveryReceipt({ workspacePath: ws, dataRoot, format: 'json' }) as { verdict: string };
      assert.equal(receipt.verdict, 'OPEN');

      saveProjectState(paths, migrated);
      const reloaded = loadProjectState(paths);
      assert.equal(reloaded?.stateEpoch, 1);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('migrates historical v0.2.0-era tasks.json cleanly to VERIFIED without false proposal drift', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s4-mig-020-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      fs.mkdirSync(ws, { recursive: true });
      initGitRepo(ws);
      fs.writeFileSync(path.join(ws, 'math.mjs'), 'export const add = (a, b) => a + b;\n');
      commitAll(ws, 'init');

      projectInit({
        workspacePath: ws,
        dataRoot,
        originalRequest: 'Add helper function',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Adds two integers', acceptanceCriteria: ['add(2, 3) === 5'] }]
      });
      recordResearch({
        workspacePath: ws,
        dataRoot,
        topic: 'Scope',
        conclusion: 'Single helper file',
        localEvidence: ['math.mjs']
      });
      planFinalize({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        selectedTitle: 'Single module',
        selectedArchitecture: 'math.mjs',
        rationale: 'Minimal'
      });
      ticketUpsert({
        workspacePath: ws,
        dataRoot,
        tickets: [
          {
            id: 'T1',
            title: 'Implement add',
            description: 'Export add',
            discipline: 'backend',
            requirementIds: ['R1'],
            ownedPaths: ['math.mjs'],
            acceptanceCriteria: ['add(2, 3) === 5']
          }
        ]
      });
      const prop = proposalCreate({
        workspacePath: ws,
        dataRoot,
        scopeSummary: 'Add math helper',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://chat',
          summary: 'add(2, 3) => 5',
          journeys: ['Sum two integers'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      proposalApprove({
        workspacePath: ws,
        dataRoot,
        proposalHash: prop.proposalHash as string,
        approved: true
      });

      const paths = getProjectPaths(ws, dataRoot);
      const rawDisk = JSON.parse(fs.readFileSync(paths.tasksPath, 'utf8')) as {
        proposals: Array<Record<string, unknown>>;
      };
      delete rawDisk.proposals[0]?.workflowMode;
      delete rawDisk.proposals[0]?.reviewTopology;
      delete rawDisk.proposals[0]?.ticketQaMode;
      fs.writeFileSync(paths.tasksPath, `${JSON.stringify(rawDisk, null, 2)}\n`, 'utf8');
      fs.rmSync(paths.visualQaDir, { recursive: true, force: true });
      fs.rmSync(paths.runsIndexPath, { force: true });

      const status = projectStatus({ workspacePath: ws, dataRoot }) as { status: { proposal: { approved: boolean } } };
      assert.equal(status.status.proposal.approved, true);

      const sClaim = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 's1', role: 'specialist' });
      const sLease = sClaim.lease as { leaseId: string };
      ticketTransition({ workspacePath: ws, dataRoot, ticketId: 'T1', leaseId: sLease.leaseId, workerId: 's1', targetStatus: 'IN_QA' });

      const iClaim = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'orchestrator', role: 'integrator' });
      const iLease = iClaim.lease as { leaseId: string };
      ticketTransition({ workspacePath: ws, dataRoot, ticketId: 'T1', leaseId: iLease.leaseId, workerId: 'orchestrator', targetStatus: 'INTEGRATED' });

      const manifest = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-mig-020', changedFiles: ['math.mjs'], environment: 'node22' }
      });
      const token = manifest.manifestToken as string;
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 't1',
          manifestToken: token,
          revisionId: 'rev-mig-020',
          summary: 'ok',
          suites: [
            {
              name: 'math-e2e',
              kind: 'e2e',
              requirementIds: ['R1'],
              criteria: [{ requirementId: 'R1', criterion: 'add(2, 3) === 5' }],
              passed: true,
              details: 'ok'
            }
          ]
        }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        review: {
          reviewType: 'combined',
          reviewerWorkerId: 'r1',
          manifestToken: token,
          revisionId: 'rev-mig-020',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });
      const evalRes = verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' });
      assert.equal(evalRes.verdict, 'VERIFIED');
      const rec = deliveryReceipt({ workspacePath: ws, dataRoot, format: 'json' }) as { verdict: string };
      assert.equal(rec.verdict, 'VERIFIED');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('rejects future schemaVersion without mutating disk and enforces frozen core error codes', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s4-errors-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      fs.mkdirSync(ws, { recursive: true });
      const expectCode = (fn: () => unknown, code: string): void => {
        assert.throws(fn, (err: unknown) => (err as { code?: string }).code === code, `Expected error code ${code}`);
      };

      expectCode(() => projectStatus({ workspacePath: ws, dataRoot }), 'PROJECT_NOT_INITIALIZED');
      expectCode(
        () => getProjectPaths(ws, path.join(ws, 'inside-data')),
        'UNSAFE_DATA_ROOT'
      );
      expectCode(
        () =>
          projectInit({
            workspacePath: ws,
            dataRoot,
            originalRequest: 'Use token sk-abcdefghijklmnopqrstuvwxyz1234567890'
          }),
        'SENSITIVE_INPUT_DETECTED'
      );

      const paths = getProjectPaths(ws, dataRoot);
      fs.mkdirSync(paths.projectDir, { recursive: true });
      const futureBytes = `${JSON.stringify({ schemaVersion: 2, projectId: 'future' }, null, 2)}\n`;
      fs.writeFileSync(paths.tasksPath, futureBytes, 'utf8');
      expectCode(() => loadProjectState(paths), 'UNSUPPORTED_SCHEMA_VERSION');
      assert.equal(fs.readFileSync(paths.tasksPath, 'utf8'), futureBytes);

      fs.unlinkSync(paths.tasksPath);
      projectInit({
        workspacePath: ws,
        dataRoot,
        originalRequest: 'Error contract probe',
        workflowMode: 'full',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Works', acceptanceCriteria: ['Returns ok'] }]
      });
      expectCode(
        () =>
          projectInit({
            workspacePath: ws,
            dataRoot,
            originalRequest: 'Attempt destructive restart',
            startNewRun: true,
            allowDestructiveMutation: false
          }),
        'USE_PROJECT_RESET'
      );
      const loaded = loadProjectState(paths);
      assert.ok(loaded);
      saveProjectState(paths, loaded);
      expectCode(() => saveProjectState(paths, { ...loaded, stateEpoch: 0 }), 'STATE_EPOCH_CONFLICT');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('embeds the exact server version in both MCP Apps', async () => {
    for (const id of ['proposal-review', 'delivery-receipt'] as const) {
      const html = await loadMcpAppHtml(id);
      assert.ok(html.includes(`name:"secondnature-${id}",version:"${SERVER_VERSION}"`));
      if (id === 'proposal-review') {
        assert.ok(html.includes('untrusted input'));
      } else {
        assert.ok(html.includes('Preview content hash'));
        assert.ok(html.includes('Preview metadata hash'));
      }
    }
  });

  it('checks single-file preview digests against bytes and binds approval and receipt to the canonical digest', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s4-preview-apps-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      fs.mkdirSync(ws, { recursive: true });
      projectInit({
        workspacePath: ws,
        dataRoot,
        originalRequest: 'Preview hash probe',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Works', acceptanceCriteria: ['Returns ok'] }]
      });
      recordResearch({
        workspacePath: ws,
        dataRoot,
        topic: 'Scope',
        conclusion: 'Single module',
        localEvidence: ['empty']
      });
      planFinalize({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        selectedTitle: 'Simple',
        selectedArchitecture: 'Single file',
        rationale: 'Minimal'
      });
      ticketUpsert({
        workspacePath: ws,
        dataRoot,
        tickets: [
          {
            id: 'T-01',
            title: 'Implement',
            description: 'Implement module',
            discipline: 'backend',
            requirementIds: ['R1'],
            ownedPaths: ['app.js'],
            acceptanceCriteria: ['Returns ok']
          }
        ]
      });

      const paths = getProjectPaths(ws, dataRoot);
      fs.mkdirSync(paths.previewsDir, { recursive: true });
      const wrongHash = '0'.repeat(64);
      const filename = process.platform === 'win32' ? 'demo.txt' : `demo:file:${wrongHash}:file:preview.txt`;
      const previewFile = path.join(paths.previewsDir, filename);
      const original = 'demo output ok\n';
      fs.writeFileSync(previewFile, original);
      const rawSha256 = crypto.createHash('sha256').update(original).digest('hex');
      const canonical = crypto.createHash('sha256').update(`${filename}:file:${rawSha256}`).digest('hex');
      const create = (contentHash: string) => proposalCreate({
        workspacePath: ws,
        dataRoot,
        scopeSummary: 'Demo',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: previewFile,
          summary: 'Demo',
          journeys: ['R1'],
          simulationsLabeled: true,
          isolatedFromProduction: true,
          contentHash
        }
      });
      assert.throws(() => create(wrongHash), { code: 'STALE_PREVIEW' });
      const created = create(rawSha256.toUpperCase());
      const approve = () => proposalApprove({
        workspacePath: ws,
        dataRoot,
        proposalHash: created.proposalHash as string,
        approved: true
      });
      fs.writeFileSync(previewFile, 'changed');
      assert.throws(() => create(rawSha256), { code: 'STALE_PREVIEW' });
      assert.throws(approve, { code: 'PREVIEW_CHANGED' });
      fs.writeFileSync(previewFile, original);
      approve();
      const receiptMd = deliveryReceipt({ workspacePath: ws, dataRoot, format: 'markdown' }) as { markdown: string };
      assert.ok(receiptMd.markdown.includes(`- Preview Content Hash: \`${canonical}\``));
      const metadata = loadProjectState(paths)?.proposals.at(-1)?.previewHash;
      assert.ok(metadata && metadata !== canonical);
      assert.ok(receiptMd.markdown.includes(`- Preview Metadata Hash: \`${metadata}\``));
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
