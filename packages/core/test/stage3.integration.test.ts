import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  DELIVERY_RECEIPT_APP_URI,
  MCP_APP_MIME_TYPE,
  PROPOSAL_REVIEW_APP_URI,
  captureGitBaseline,
  getProjectPaths,
  loadProjectState,
  planFinalize,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  recordResearch,
  runAntiRewardHackingAudit,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  verifyDelivery
} from '../src/index.js';

const CLI_PATH = path.resolve(import.meta.dirname, '../../dist/cli.js');
const MAX_APP_HTML_BYTES = 512 * 1024;

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
}

function commitAll(dir: string, message: string): void {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir });
}

describe('stage 3 MCP 2025-11-25, SEP-1865 MCP Apps, and worktreePath isolation', () => {
  it('negotiates 2025-11-25, exposes 5 resources and UI metadata, returns structuredContent, and respects HTML override dir', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s3-mcp-'));
    const ws = path.join(temp, 'ws');
    const dataRoot = path.join(temp, 'data');
    const pluginRoot = path.join(temp, 'plugin');
    const overrideDir = path.join(temp, 'app-overrides');
    const refsDir = path.join(pluginRoot, 'skills', 'secondnature', 'references');
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(path.join(refsDir, 'rubrics'), { recursive: true });
    fs.mkdirSync(path.join(refsDir, 'templates'), { recursive: true });
    fs.writeFileSync(path.join(refsDir, 'rubrics', 'visual-ux-rubric.md'), '# Rubric\n');
    fs.writeFileSync(path.join(refsDir, 'templates', 'preview-shell.html'), '<!doctype html><html><body>shell</body></html>\n');
    fs.writeFileSync(path.join(refsDir, 'templates', 'SECONDNATURE.md'), '# SECONDNATURE.md\n');
    fs.mkdirSync(overrideDir, { recursive: true });
    fs.writeFileSync(path.join(overrideDir, 'proposal-review.html'), '<!doctype html><html><body>override-proposal</body></html>\n');

    const rpcInput = [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'sn-s3-probe', version: '0.2.0' }
        }
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} })
    ].join('\n') + '\n';

    const probe = spawnSync(process.execPath, [CLI_PATH, '--data-dir', dataRoot], {
      input: rpcInput,
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_ROOT: pluginRoot }
    });
    assert.equal(probe.status, 0, probe.stderr);
    const responses = new Map<number, Record<string, unknown>>();
    for (const line of (probe.stdout ?? '').split(/\r?\n/).filter(Boolean)) {
      const parsed = JSON.parse(line) as { id?: number; result?: Record<string, unknown> };
      if (typeof parsed.id === 'number' && parsed.result) {
        responses.set(parsed.id, parsed.result);
      }
    }
    assert.equal(responses.get(1)?.protocolVersion, '2025-11-25');

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_PATH, '--data-dir', dataRoot],
      env: { ...process.env, PLUGIN_ROOT: pluginRoot },
      stderr: 'pipe'
    });
    const client = new Client({ name: 'sn-s3-client', version: '0.2.0' });

    const overrideTransport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_PATH, '--data-dir', dataRoot],
      env: { ...process.env, PLUGIN_ROOT: pluginRoot, SECONDNATURE_APP_HTML_DIR: overrideDir },
      stderr: 'pipe'
    });
    const overrideClient = new Client({ name: 'sn-s3-override-client', version: '0.2.0' });

    try {
      await client.connect(transport);
      const toolsRes = await client.listTools();
      assert.equal(toolsRes.tools.length, 18);
      for (const tool of toolsRes.tools) {
        const schemaBytes = Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8');
        assert.ok(schemaBytes < 4096, `${tool.name} schema ${schemaBytes}B >= 4096B`);
      }
      const proposalTool = toolsRes.tools.find((t) => t.name === 'sn_proposal_create');
      const receiptTool = toolsRes.tools.find((t) => t.name === 'sn_delivery_receipt');
      assert.equal((proposalTool?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri, PROPOSAL_REVIEW_APP_URI);
      assert.equal((receiptTool?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri, DELIVERY_RECEIPT_APP_URI);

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
        const metaEntry = resList.resources.find((r) => r.uri === appUri) as {
          mimeType?: string;
          _meta?: { ui?: { prefersBorder?: boolean }; 'com.google.antigravity/ui'?: { scrollable?: boolean } };
        } | undefined;
        assert.equal(metaEntry?.mimeType, MCP_APP_MIME_TYPE);
        assert.equal(metaEntry?._meta?.ui?.prefersBorder, true);
        assert.equal(metaEntry?._meta?.['com.google.antigravity/ui']?.scrollable, false);

        const readRes = await client.readResource({ uri: appUri });
        const content = readRes.contents[0] as {
          mimeType?: string;
          text?: string;
          _meta?: { ui?: { prefersBorder?: boolean }; 'com.google.antigravity/ui'?: { scrollable?: boolean } };
        };
        assert.equal(content.mimeType, MCP_APP_MIME_TYPE);
        assert.equal(content._meta?.ui?.prefersBorder, true);
        assert.equal(content._meta?.['com.google.antigravity/ui']?.scrollable, false);
        const html = content.text ?? '';
        const bytes = Buffer.byteLength(html, 'utf8');
        assert.ok(bytes > 1000 && bytes < MAX_APP_HTML_BYTES, `${appUri} size=${bytes}`);
        assert.equal(/<script[^>]+src=["']https?:/i.test(html), false);
        assert.equal(/<link[^>]+href=["']https?:/i.test(html), false);
      }

      projectInit({
        workspacePath: ws,
        dataRoot,
        originalRequest: 'Add clean math helper',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Adds numbers', acceptanceCriteria: ['add(2,3) === 5'] }]
      });
      recordResearch({
        workspacePath: ws,
        dataRoot,
        topic: 'Scope',
        conclusion: 'Single helper file',
        localEvidence: ['empty workspace']
      });
      planFinalize({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        selectedTitle: 'Single helper',
        selectedArchitecture: 'One module math.mjs',
        rationale: 'Minimal scope'
      });
      ticketUpsert({
        workspacePath: ws,
        dataRoot,
        tickets: [
          {
            id: 'T1',
            title: 'Implement add',
            description: 'Add math helper',
            discipline: 'backend',
            requirementIds: ['R1'],
            ownedPaths: ['math.mjs'],
            acceptanceCriteria: ['add(2,3) === 5']
          }
        ]
      });

      const propCall = (await client.callTool({
        name: 'sn_proposal_create',
        arguments: {
          workspacePath: ws,
          scopeSummary: 'Implement add(a, b) in math.mjs',
          exclusions: ['No CLI'],
          risks: ['None'],
          preview: {
            kind: 'nonvisual_demo',
            location: 'inline://chat',
            summary: 'add(2, 3) => 5; invalid => throws TypeError',
            journeys: ['Valid sum', 'Invalid input recovery'],
            simulationsLabeled: true,
            isolatedFromProduction: true
          }
        }
      })) as { structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      assert.ok(propCall.structuredContent);
      assert.equal(propCall.structuredContent.scopeSummary, 'Implement add(a, b) in math.mjs');
      assert.equal(Array.isArray(propCall.structuredContent.requirements), true);
      assert.equal((propCall.structuredContent.requirements as unknown[]).length, 1);
      assert.equal(Array.isArray(propCall.structuredContent.tickets), true);
      assert.equal((propCall.structuredContent.tickets as unknown[]).length, 1);

      const receiptCall = (await client.callTool({
        name: 'sn_delivery_receipt',
        arguments: {
          workspacePath: ws,
          format: 'markdown'
        }
      })) as { structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      const textBody = JSON.parse(receiptCall.content[0]?.text ?? '{}') as Record<string, unknown>;
      assert.equal(typeof textBody.markdown, 'string');
      assert.equal('receipt' in textBody, false);
      assert.ok(receiptCall.structuredContent);
      assert.equal(typeof receiptCall.structuredContent.receipt, 'object');
      assert.equal('markdown' in receiptCall.structuredContent, false);
      assert.equal(receiptCall.structuredContent.workspacePath, ws);

      await overrideClient.connect(overrideTransport);
      const overrideRead = await overrideClient.readResource({ uri: PROPOSAL_REVIEW_APP_URI });
      const overrideContent = overrideRead.contents[0] as { text?: string };
      assert.equal(overrideContent.text, '<!doctype html><html><body>override-proposal</body></html>\n');
    } finally {
      await overrideClient.close();
      await client.close();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('tracks isolated git worktreePath leases, scans worktree hygiene on IN_QA, clears on INTEGRATED, and rejects unsafe paths', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s3-wt-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      const wtDir = path.join(temp, 'wt-t1');
      fs.mkdirSync(ws, { recursive: true });
      initGitRepo(ws);
      fs.writeFileSync(path.join(ws, 'README.md'), '# Repo\n');
      commitAll(ws, 'init');
      execFileSync('git', ['-C', ws, 'worktree', 'add', '-q', '-b', 'feat/t1', wtDir, 'HEAD']);

      projectInit({
        workspacePath: ws,
        dataRoot,
        originalRequest: 'Add feature in branch worktree',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Exports greet()', acceptanceCriteria: ['Returns greeting'] }]
      });
      recordResearch({
        workspacePath: ws,
        dataRoot,
        topic: 'Branch setup',
        conclusion: 'Using git worktree',
        localEvidence: ['git worktree add']
      });
      planFinalize({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        selectedTitle: 'Single module',
        selectedArchitecture: 'greet.mjs',
        rationale: 'Small'
      });
      ticketUpsert({
        workspacePath: ws,
        dataRoot,
        tickets: [
          {
            id: 'T1',
            title: 'Implement greet',
            description: 'Export greet function',
            discipline: 'backend',
            requirementIds: ['R1'],
            ownedPaths: ['greet.mjs'],
            acceptanceCriteria: ['Returns greeting']
          }
        ]
      });
      const prop = proposalCreate({
        workspacePath: ws,
        dataRoot,
        scopeSummary: 'Add greet.mjs',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://chat',
          summary: 'greet("Ada") => "Hello, Ada"',
          journeys: ['Greeting'],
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

      assert.throws(
        () =>
          ticketClaim({
            workspacePath: ws,
            dataRoot,
            ticketId: 'T1',
            workerId: 's1',
            role: 'specialist',
            worktreePath: path.join(temp, 'does-not-exist')
          }),
        (err: unknown) => (err as { code?: string }).code === 'INVALID_WORKTREE_PATH'
      );

      const paths = getProjectPaths(ws, dataRoot);
      fs.mkdirSync(paths.projectDir, { recursive: true });
      assert.throws(
        () =>
          ticketClaim({
            workspacePath: ws,
            dataRoot,
            ticketId: 'T1',
            workerId: 's1',
            role: 'specialist',
            worktreePath: paths.projectDir
          }),
        (err: unknown) => (err as { code?: string }).code === 'UNSAFE_WORKTREE_PATH'
      );

      const claimRes = ticketClaim({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        workerId: 's1',
        role: 'specialist',
        worktreePath: wtDir
      });
      const lease = claimRes.lease as { leaseId: string; worktreePath?: string; branchName?: string };
      assert.equal(lease.worktreePath, fs.realpathSync(wtDir));
      assert.equal(lease.branchName, 'feat/t1');

      const statusRes = projectStatus({ workspacePath: ws, dataRoot }) as {
        status: {
          activeWorkerLeases: Array<{ worktreePath?: string; branchName?: string; recoveryAction: string }>;
        };
      };
      assert.equal(statusRes.status.activeWorkerLeases.length, 1);
      assert.equal(statusRes.status.activeWorkerLeases[0]?.worktreePath, fs.realpathSync(wtDir));
      assert.equal(statusRes.status.activeWorkerLeases[0]?.branchName, 'feat/t1');
      assert.ok(statusRes.status.activeWorkerLeases[0]?.recoveryAction.includes('Merge branch edits'));

      fs.writeFileSync(path.join(wtDir, 'greet.mjs'), '// stray\nexport const greet = (n) => `Hello, ${n}`;\n');
      const dirtyQa = ticketTransition({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        leaseId: lease.leaseId,
        workerId: 's1',
        targetStatus: 'IN_QA'
      }) as { scannedPath?: string; lastBranchName?: string; hygienePreview?: { commentViolations: unknown[] } };
      assert.equal(dirtyQa.scannedPath, fs.realpathSync(wtDir));
      assert.equal(dirtyQa.lastBranchName, 'feat/t1');
      assert.ok((dirtyQa.hygienePreview?.commentViolations.length ?? 0) >= 1);
      assert.equal(fs.existsSync(path.join(ws, 'greet.mjs')), false);

      fs.writeFileSync(path.join(wtDir, 'greet.mjs'), 'export const greet = (n) => `Hello, ${n}`;\n');
      commitAll(wtDir, 'feat: clean greet');
      execFileSync('git', ['-C', ws, 'merge', '--ff-only', '-q', 'feat/t1']);

      const intClaim = ticketClaim({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        workerId: 'orchestrator',
        role: 'integrator'
      });
      const intLease = intClaim.lease as { leaseId: string };
      const intDone = ticketTransition({
        workspacePath: ws,
        dataRoot,
        ticketId: 'T1',
        leaseId: intLease.leaseId,
        workerId: 'orchestrator',
        targetStatus: 'INTEGRATED'
      });
      assert.equal(intDone.status, 'INTEGRATED');

      const finalState = loadProjectState(paths);
      const t1 = finalState?.tickets.find((t) => t.id === 'T1');
      assert.equal(t1?.lastWorktreePath, undefined);
      assert.equal(t1?.lastBranchName, undefined);

      assert.equal(
        verifyDelivery({
          workspacePath: ws,
          dataRoot,
          action: 'record_manifest',
          manifest: {
            revisionId: 'rev-wt',
            changedFiles: ['greet.mjs'],
            environment: 'node22'
          }
        }).revisionId,
        'rev-wt'
      );
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('ignores unreadable or broken GIT_CONFIG_GLOBAL in baseline capture and diff audit', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s3-gitconfig-'));
    const ws = path.join(temp, 'ws');
    const brokenConfig = path.join(temp, 'broken.gitconfig');
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
    const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(
      brokenConfig,
      '[include]\n  path = /nonexistent-dir-sn-test/missing.gitconfig\n[bad syntax\n',
      'utf8'
    );
    try {
      initGitRepo(ws);
      fs.writeFileSync(path.join(ws, 'app.mjs'), 'export const value = 1;\n', 'utf8');
      commitAll(ws, 'init');

      process.env.GIT_CONFIG_GLOBAL = brokenConfig;
      delete process.env.GIT_CONFIG_NOSYSTEM;

      const indexPath = path.join(ws, '.git', 'index');
      const originalIndex = fs.readFileSync(indexPath);
      fs.utimesSync(path.join(ws, 'app.mjs'), 1, 1);
      const baseline = captureGitBaseline(ws);
      assert.deepEqual(fs.readFileSync(indexPath), originalIndex);
      assert.equal(baseline.isGitRepo, true);
      assert.ok(baseline.headCommit);

      fs.writeFileSync(path.join(ws, 'skip.test.mjs'), 'import { it } from "node:test";\nit.skip("x", () => {});\n', 'utf8');
      const report = runAntiRewardHackingAudit(ws, baseline, 'standalone', {
        changedFiles: ['skip.test.mjs']
      });
      assert.equal(report.passed, false);
      assert.ok(report.blockingCount >= 1);
    } finally {
      if (prevGlobal === undefined) {
        delete process.env.GIT_CONFIG_GLOBAL;
      } else {
        process.env.GIT_CONFIG_GLOBAL = prevGlobal;
      }
      if (prevNoSystem === undefined) {
        delete process.env.GIT_CONFIG_NOSYSTEM;
      } else {
        process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
      }
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
