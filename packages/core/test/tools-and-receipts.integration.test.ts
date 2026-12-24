import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { formatReceiptTests } from '../apps/receipt-tests.js';
import {
  DeliveryReceipt,
  deliveryReceipt,
  parseTestReceipt,
  planFinalize,
  planSubmit,
  projectInit,
  proposalApprove,
  proposalCreate,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  verifyDelivery
} from '../src/index.js';
import { CLI_PATH, commitAll, initGitRepo, PASS_RUBRIC, parseToolResponse } from './fixtures.js';

function nodeReport(reporter: 'tap' | 'junit', body: string): string {
  return execFileSync(process.execPath, [
    '--test-reporter=' + reporter, '--input-type=module', '-e',
    "import { describe, it, test } from 'node:test';\n" + body
  ], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
}

function setupFocusedSingleTicket(
  ws: string,
  dataRoot: string,
  options: { hasUi?: boolean; previewPath?: string } = {}
): { manifestToken: string; proposalHash: string; recordPaths: { previewsDir: string; visualQaDir: string } } {
  const initRes = projectInit({
    workspacePath: ws,
    dataRoot,
    originalRequest: 'Implement cohesive helper module',
    workflowMode: 'focused',
    hasUi: options.hasUi ?? false,
    initialRequirements: [
      { id: 'R1', text: 'Implement helper', acceptanceCriteria: ['Returns expected value'] }
    ]
  });
  const recordPaths = initRes.recordPaths as { previewsDir: string; visualQaDir: string };
  planFinalize({
    workspacePath: ws,
    dataRoot,
    action: 'record_review',
    reviewerWorkerId: 'planner_1',
    decision: 'single_plan',
    selectedTitle: 'Single plan',
    selectedArchitecture: 'Single module',
    rationale: 'Small cohesive fix'
  });
  ticketUpsert({
    workspacePath: ws,
    dataRoot,
    tickets: [
      {
        id: 'T1',
        title: 'Helper',
        description: 'Implement helper',
        discipline: 'backend',
        requirementIds: ['R1'],
        ownedPaths: ['src/helper.js'],
        acceptanceCriteria: ['Returns expected value']
      }
    ]
  });
  if (options.hasUi && options.previewPath) {
    fs.mkdirSync(path.dirname(options.previewPath), { recursive: true });
    fs.writeFileSync(options.previewPath, '<!doctype html><title>Preview</title><main>Demo</main>\n');
  }
  const prop = proposalCreate({
    workspacePath: ws,
    dataRoot,
    scopeSummary: 'Single ticket helper',
    exclusions: [],
    risks: [],
    preview: {
      kind: options.hasUi ? 'interactive_ui' : 'nonvisual_demo',
      location: options.hasUi && options.previewPath ? options.previewPath : 'inline://demo',
      summary: 'Helper preview',
      journeys: ['Happy path'],
      simulationsLabeled: true,
      isolatedFromProduction: true
    }
  });
  const proposalHash = prop.proposalHash as string;
  assert.equal(prop.reviewTopology, 'combined_single');
  assert.equal(prop.ticketQaMode, 'optional_single_ticket');
  proposalApprove({ workspacePath: ws, dataRoot, proposalHash, approved: true });
  const spec = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'dev_1', role: 'specialist' });
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src/helper.js'), 'export function value() { return 42; }\n');
  ticketTransition({
    workspacePath: ws,
    dataRoot,
    ticketId: 'T1',
    leaseId: (spec.lease as { leaseId: string }).leaseId,
    workerId: 'dev_1',
    targetStatus: 'IN_QA',
    summary: 'Implemented helper'
  });
  const integ = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'int_1', role: 'integrator' });
  ticketTransition({
    workspacePath: ws,
    dataRoot,
    ticketId: 'T1',
    leaseId: (integ.lease as { leaseId: string }).leaseId,
    workerId: 'int_1',
    targetStatus: 'INTEGRATED',
    summary: 'Integrated single ticket directly from IN_QA'
  });
  const manifest = verifyDelivery({
    workspacePath: ws,
    dataRoot,
    action: 'record_manifest',
    manifest: { revisionId: 'rev-1', changedFiles: ['src/helper.js'], environment: 'node' }
  });
  return { manifestToken: manifest.manifestToken as string, proposalHash, recordPaths };
}

describe('core MCP tool contracts, review topology, test receipts, and browser facts', () => {
  it('exposes 18 honest MCP tools with <4KB schemas and enforces additivity on destructiveHint=false tools', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s2-mcp-'));
    const ws = path.join(temp, 'ws');
    const dataRoot = path.join(temp, 'data');
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_PATH, '--data-dir', dataRoot],
      stderr: 'pipe'
    });
    const client = new Client({ name: 'sn-s2-client', version: '0.2.0' });
    const call = async (name: string, args: Record<string, unknown>) =>
      parseToolResponse((await client.callTool({ name, arguments: args })) as unknown as Record<string, unknown>);

    try {
      await client.connect(transport);
      const listed = await client.listTools();
      assert.equal(listed.tools.length, 18);
      assert.ok(listed.tools.length < 20);
      for (const tool of listed.tools) {
        assert.ok(Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8') < 4096, tool.name);
      }
      const roCount = listed.tools.filter((t) => t.annotations?.readOnlyHint === true).length;
      const addCount = listed.tools.filter((t) => t.annotations?.readOnlyHint === false && t.annotations?.destructiveHint === false).length;
      const destCount = listed.tools.filter((t) => t.annotations?.destructiveHint === true).length;
      assert.deepEqual({ roCount, addCount, destCount }, { roCount: 2, addCount: 7, destCount: 9 });

      const initRes = await call('sn_project_init', {
        workspacePath: ws,
        originalRequest: 'Build search service',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Search docs', acceptanceCriteria: ['Matches tokens'] }],
        initialResearch: {
          topic: 'Repo layout',
          conclusion: 'Empty workspace',
          localEvidence: ['README.md']
        },
        initialDecisions: [
          {
            question: 'Storage format',
            recommendation: 'JSON',
            chosen: 'JSON',
            consequences: 'Simple local persistence',
            decidedBy: 'engineering'
          }
        ]
      });
      assert.equal(initRes.isError, false);
      const status = initRes.data.status as { researchCount: number; decisionsCount: number; briefHash: string };
      assert.equal(status.researchCount, 1);
      assert.equal(status.decisionsCount, 1);

      const badBriefNew = await call('sn_update_brief', {
        workspacePath: ws,
        mode: 'clarify',
        requirements: [{ id: 'R2', acceptanceCriteria: ['Missing text'] }]
      });
      assert.equal(badBriefNew.isError, true);
      assert.equal((badBriefNew.data.error as { code: string }).code, 'MISSING_REQUIREMENT_TEXT');

      const patchBrief = await call('sn_update_brief', {
        workspacePath: ws,
        mode: 'clarify',
        requirements: [{ id: 'R1', acceptanceCriteria: ['Matches tokens case-insensitively'] }]
      });
      assert.equal(patchBrief.isError, false);

      const localRes = await call('sn_record_research', {
        workspacePath: ws,
        topic: 'Local check',
        conclusion: 'No dependencies installed',
        localEvidence: ['package.json']
      });
      assert.equal(localRes.isError, false);

      const planA1 = await call('sn_plan_submit', {
        workspacePath: ws,
        slot: 'A',
        workerId: 'planner_a',
        title: 'Simple',
        summary: 'Minimal design',
        architecture: 'Single module',
        tradeOffs: 'Less modularity',
        risks: 'None major',
        dependencies: 'none'
      });
      assert.equal(planA1.isError, false);

      const planADedup = await call('sn_plan_submit', {
        workspacePath: ws,
        slot: 'A',
        workerId: 'planner_a',
        title: 'Simple',
        summary: 'Minimal design',
        architecture: 'Single module',
        tradeOffs: ['Less modularity'],
        risks: ['None major'],
        dependencies: ['none']
      });
      assert.equal(planADedup.isError, false);
      assert.equal(planADedup.data.deduplicated, true);

      const planAOverwrite = await call('sn_plan_submit', {
        workspacePath: ws,
        slot: 'A',
        workerId: 'planner_a',
        title: 'Different',
        summary: 'Overwriting slot',
        architecture: 'Two modules',
        tradeOffs: ['Extra file'],
        risks: ['Churn'],
        dependencies: []
      });
      assert.equal(planAOverwrite.isError, true);
      assert.equal((planAOverwrite.data.error as { code: string }).code, 'PLAN_SLOT_ALREADY_SUBMITTED');

      await call('sn_plan_finalize', {
        workspacePath: ws,
        action: 'record_review',
        reviewerWorkerId: 'critic_1',
        decision: 'single_plan',
        selectedTitle: 'Simple',
        selectedArchitecture: 'Single module',
        rationale: 'Sufficient for focused task'
      });
      await call('sn_ticket_upsert', {
        workspacePath: ws,
        tickets: [
          {
            id: 'T1',
            title: 'Search',
            description: 'Implement search',
            discipline: 'backend',
            requirementIds: ['R1'],
            ownedPaths: ['src/search.js'],
            acceptanceCriteria: ['Matches tokens case-insensitively']
          }
        ]
      });
      const prop = await call('sn_proposal_create', {
        workspacePath: ws,
        scopeSummary: 'Search module',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://demo',
          summary: 'CLI search output',
          journeys: ['Query'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      assert.equal(prop.isError, false);

      const forbiddenUpgrade = await call('sn_project_init', {
        workspacePath: ws,
        originalRequest: 'Build search service',
        workflowMode: 'full',
        hasUi: false
      });
      assert.equal(forbiddenUpgrade.isError, true);
      assert.equal((forbiddenUpgrade.data.error as { code: string }).code, 'USE_PROJECT_RESET');

      const forbiddenResearch = await call('sn_record_research', {
        workspacePath: ws,
        scope: 'build',
        topic: 'Invalidating note',
        conclusion: 'Would invalidate proposal',
        localEvidence: ['src/search.js']
      });
      assert.equal(forbiddenResearch.isError, true);
      assert.equal((forbiddenResearch.data.error as { code: string }).code, 'PROPOSAL_INVALIDATION_FORBIDDEN');

      await call('sn_proposal_approve', {
        workspacePath: ws,
        proposalHash: prop.data.proposalHash as string,
        approved: true
      });
      const claimSpec = await call('sn_ticket_claim', {
        workspacePath: ws,
        ticketId: 'T1',
        workerId: 'dev_1',
        role: 'specialist'
      });
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/search.js'), 'export const search = (items, q) => items.filter((i) => i.toLowerCase().includes(q.toLowerCase()));\n');
      await call('sn_ticket_transition', {
        workspacePath: ws,
        ticketId: 'T1',
        leaseId: (claimSpec.data.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        summary: 'Implemented search'
      });
      const claimInt = await call('sn_ticket_claim', {
        workspacePath: ws,
        ticketId: 'T1',
        workerId: 'int_1',
        role: 'integrator'
      });
      assert.equal(claimInt.isError, false);
      await call('sn_ticket_transition', {
        workspacePath: ws,
        ticketId: 'T1',
        leaseId: (claimInt.data.lease as { leaseId: string }).leaseId,
        workerId: 'int_1',
        targetStatus: 'INTEGRATED',
        summary: 'Integrated'
      });
      const manifest = await call('sn_verify_delivery', {
        workspacePath: ws,
        action: 'record_manifest',
        manifest: { revisionId: 'r1', changedFiles: ['src/search.js'], environment: 'node' }
      });
      const token = manifest.data.manifestToken as string;

      const test1 = await call('sn_record_tests', {
        workspacePath: ws,
        testerWorkerId: 'tester_1',
        manifestToken: token,
        revisionId: 'r1',
        summary: 'All passed',
        suites: [
          {
            name: 'Search suite',
            kind: 'e2e',
            requirementIds: ['R1'],
            criteria: [{ requirementId: 'R1', criterion: 'Matches tokens case-insensitively' }],
            passed: true,
            details: 'ok'
          }
        ]
      });
      assert.equal(test1.isError, false);
      const testDup = await call('sn_record_tests', {
        workspacePath: ws,
        testerWorkerId: 'tester_1',
        manifestToken: token,
        revisionId: 'r1',
        summary: 'Overwrite attempt',
        suites: [{ name: 'Search suite', kind: 'e2e', requirementIds: ['R1'], passed: true, details: 'ok' }]
      });
      assert.equal(testDup.isError, true);
      assert.equal((testDup.data.error as { code: string }).code, 'EVIDENCE_ALREADY_RECORDED');

      const rev1 = await call('sn_record_review', {
        workspacePath: ws,
        reviewType: 'combined',
        reviewerWorkerId: 'rev_1',
        manifestToken: token,
        revisionId: 'r1',
        verdict: 'approve',
        maintainerVerdict: 'approve',
        edgeCasesVerdict: 'approve',
        productFidelityChecked: true,
        engineeringEconomyChecked: true,
        usabilityChecked: true,
        findings: []
      });
      assert.equal(rev1.isError, false);
      const revDup = await call('sn_record_review', {
        workspacePath: ws,
        reviewType: 'combined',
        reviewerWorkerId: 'rev_1',
        manifestToken: token,
        revisionId: 'r1',
        verdict: 'approve',
        productFidelityChecked: true,
        engineeringEconomyChecked: true,
        usabilityChecked: true,
        findings: []
      });
      assert.equal(revDup.isError, true);
      assert.equal((revDup.data.error as { code: string }).code, 'EVIDENCE_ALREADY_RECORDED');

      const vis1 = await call('sn_record_visual_qa', {
        workspacePath: ws,
        reviewerWorkerId: 'vis_1',
        manifestToken: token,
        revisionId: 'r1',
        surface: 'non_ui_product',
        applicable: false,
        rubric: PASS_RUBRIC,
        findings: []
      });
      assert.equal(vis1.isError, false);
      const visDup = await call('sn_record_visual_qa', {
        workspacePath: ws,
        reviewerWorkerId: 'vis_1',
        manifestToken: token,
        revisionId: 'r1',
        surface: 'non_ui_product',
        applicable: false,
        rubric: PASS_RUBRIC,
        findings: []
      });
      assert.equal(visDup.isError, true);
      assert.equal((visDup.data.error as { code: string }).code, 'EVIDENCE_ALREADY_RECORDED');

      const resetRes = await call('sn_project_reset', {
        workspacePath: ws,
        originalRequest: 'Fresh second run',
        workflowMode: 'full',
        hasUi: false,
        startNewRun: true,
        initialRequirements: [{ id: 'R1', text: 'Fresh requirement' }]
      });
      assert.equal(resetRes.isError, false);
      assert.equal(resetRes.data.existing, false);
    } finally {
      await client.close();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('gates Ticket QA on multi-ticket builds, allows 1-ticket QA bypass with hygiene check, and enforces focused vs full review topologies', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s2-topology-'));
    try {
      const wsFocused = path.join(temp, 'focused');
      const dataFocused = path.join(temp, 'data-focused');
      fs.mkdirSync(wsFocused, { recursive: true });
      const { manifestToken } = setupFocusedSingleTicket(wsFocused, dataFocused);

      verifyDelivery({
        workspacePath: wsFocused,
        dataRoot: dataFocused,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_f',
          manifestToken,
          revisionId: 'rev-1',
          summary: 'Helper passed',
          suites: [
            {
              name: 'helper',
              kind: 'e2e',
              requirementIds: ['R1'],
              criteria: [{ requirementId: 'R1', criterion: 'Returns expected value' }],
              passed: true,
              details: 'Returns 42'
            }
          ]
        }
      });
      assert.throws(
        () =>
          verifyDelivery({
            workspacePath: wsFocused,
            dataRoot: dataFocused,
            action: 'record_review',
            review: {
              reviewType: 'combined',
              reviewerWorkerId: 'dev_1',
              manifestToken,
              revisionId: 'rev-1',
              verdict: 'approve',
              productFidelityChecked: true,
              engineeringEconomyChecked: true,
              usabilityChecked: true,
              findings: []
            }
          }),
        { code: 'REVIEWER_NOT_INDEPENDENT' }
      );
      assert.throws(
        () =>
          verifyDelivery({
            workspacePath: wsFocused,
            dataRoot: dataFocused,
            action: 'record_review',
            review: {
              reviewType: 'combined',
              reviewerWorkerId: 'tester_f',
              manifestToken,
              revisionId: 'rev-1',
              verdict: 'approve',
              productFidelityChecked: true,
              engineeringEconomyChecked: true,
              usabilityChecked: true,
              findings: []
            }
          }),
        { code: 'REVIEWS_NOT_DISTINCT' }
      );
      verifyDelivery({
        workspacePath: wsFocused,
        dataRoot: dataFocused,
        action: 'record_review',
        review: {
          reviewType: 'combined',
          reviewerWorkerId: 'dual_rev_1',
          manifestToken,
          revisionId: 'rev-1',
          verdict: 'approve',
          maintainerVerdict: 'approve',
          edgeCasesVerdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [
            {
              severity: 'non_blocking',
              lens: 'edge_cases',
              summary: 'Minor note',
              evidence: 'No runtime failure',
              refutationAttempted: true,
              empiricalCheck: 'Checked boundary inputs',
              resolved: false
            }
          ]
        }
      });
      const evalFocused = verifyDelivery({ workspacePath: wsFocused, dataRoot: dataFocused, action: 'evaluate' });
      assert.equal(evalFocused.verdict, 'VERIFIED');
      const receiptFocused = deliveryReceipt({ workspacePath: wsFocused, dataRoot: dataFocused }).receipt as DeliveryReceipt;
      assert.equal(receiptFocused.reviewTopology, 'combined_single');
      assert.equal(receiptFocused.ticketQaMode, 'optional_single_ticket');
      assert.equal(receiptFocused.summary.reviewsRequired, 1);
      assert.equal(receiptFocused.summary.reviewsApproved, 1);
      assert.equal(receiptFocused.summary.distinctReviewersCount, 1);

      const wsCommented = path.join(temp, 'commented');
      const dataCommented = path.join(temp, 'data-commented');
      fs.mkdirSync(wsCommented, { recursive: true });
      projectInit({
        workspacePath: wsCommented,
        dataRoot: dataCommented,
        originalRequest: 'One ticket with stray comment',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Write helper' }]
      });
      planFinalize({
        workspacePath: wsCommented,
        dataRoot: dataCommented,
        action: 'record_review',
        reviewerWorkerId: 'p1',
        decision: 'single_plan',
        selectedTitle: 'Plan',
        selectedArchitecture: 'One file',
        rationale: 'ok'
      });
      ticketUpsert({
        workspacePath: wsCommented,
        dataRoot: dataCommented,
        tickets: [{ id: 'T1', title: 'Helper', description: 'Helper', discipline: 'core', requirementIds: ['R1'], ownedPaths: ['src/h.js'], acceptanceCriteria: ['ok'] }]
      });
      const propC = proposalCreate({
        workspacePath: wsCommented,
        dataRoot: dataCommented,
        scopeSummary: 'One ticket',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: 'inline://c', summary: 'demo', journeys: ['run'], simulationsLabeled: true, isolatedFromProduction: true }
      });
      proposalApprove({ workspacePath: wsCommented, dataRoot: dataCommented, proposalHash: propC.proposalHash as string, approved: true });
      const spC = ticketClaim({ workspacePath: wsCommented, dataRoot: dataCommented, ticketId: 'T1', workerId: 'd1', role: 'specialist' });
      fs.mkdirSync(path.join(wsCommented, 'src'), { recursive: true });
      fs.writeFileSync(path.join(wsCommented, 'src/h.js'), '// stray note\nexport const x = 1;\n');
      ticketTransition({ workspacePath: wsCommented, dataRoot: dataCommented, ticketId: 'T1', leaseId: (spC.lease as { leaseId: string }).leaseId, workerId: 'd1', targetStatus: 'IN_QA' });
      const intC = ticketClaim({ workspacePath: wsCommented, dataRoot: dataCommented, ticketId: 'T1', workerId: 'i1', role: 'integrator' });
      assert.throws(
        () => ticketTransition({ workspacePath: wsCommented, dataRoot: dataCommented, ticketId: 'T1', leaseId: (intC.lease as { leaseId: string }).leaseId, workerId: 'i1', targetStatus: 'INTEGRATED' }),
        { code: 'COMMENT_VIOLATIONS_PRESENT' }
      );

      const wsFull = path.join(temp, 'full');
      const dataFull = path.join(temp, 'data-full');
      fs.mkdirSync(wsFull, { recursive: true });
      projectInit({
        workspacePath: wsFull,
        dataRoot: dataFull,
        originalRequest: 'Two-ticket full build',
        workflowMode: 'full',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Part A' }, { id: 'R2', text: 'Part B' }]
      });
      planSubmit({ workspacePath: wsFull, dataRoot: dataFull, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [] });
      planSubmit({ workspacePath: wsFull, dataRoot: dataFull, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [] });
      planFinalize({ workspacePath: wsFull, dataRoot: dataFull, action: 'record_review', reviewerWorkerId: 'pc', decision: 'select_A', selectedTitle: 'A', selectedArchitecture: 'A', rationale: 'simple', criteriaAssessment: { simplicity: 'high' } });
      ticketUpsert({
        workspacePath: wsFull,
        dataRoot: dataFull,
        tickets: [
          { id: 'T1', title: 'A', description: 'A', discipline: 'core', requirementIds: ['R1'], ownedPaths: ['src/a.js'], acceptanceCriteria: ['a'] },
          { id: 'T2', title: 'B', description: 'B', discipline: 'core', requirementIds: ['R2'], ownedPaths: ['src/b.js'], acceptanceCriteria: ['b'] }
        ]
      });
      const propF = proposalCreate({
        workspacePath: wsFull,
        dataRoot: dataFull,
        scopeSummary: 'Full two ticket',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: 'inline://f', summary: 'demo', journeys: ['run'], simulationsLabeled: true, isolatedFromProduction: true }
      });
      assert.equal(propF.reviewTopology, 'dual_parallel');
      assert.equal(propF.ticketQaMode, 'required_multi_ticket');
      proposalApprove({ workspacePath: wsFull, dataRoot: dataFull, proposalHash: propF.proposalHash as string, approved: true });
      const s1 = ticketClaim({ workspacePath: wsFull, dataRoot: dataFull, ticketId: 'T1', workerId: 'd1', role: 'specialist' });
      fs.mkdirSync(path.join(wsFull, 'src'), { recursive: true });
      fs.writeFileSync(path.join(wsFull, 'src/a.js'), 'export const a = 1;\n');
      ticketTransition({ workspacePath: wsFull, dataRoot: dataFull, ticketId: 'T1', leaseId: (s1.lease as { leaseId: string }).leaseId, workerId: 'd1', targetStatus: 'IN_QA' });
      assert.throws(
        () => ticketClaim({ workspacePath: wsFull, dataRoot: dataFull, ticketId: 'T1', workerId: 'i1', role: 'integrator' }),
        { code: 'TICKET_NOT_ACCEPTED' }
      );
      const s2 = ticketClaim({ workspacePath: wsFull, dataRoot: dataFull, ticketId: 'T2', workerId: 'd2', role: 'specialist' });
      fs.writeFileSync(path.join(wsFull, 'src/b.js'), 'export const b = 2;\n');
      ticketTransition({ workspacePath: wsFull, dataRoot: dataFull, ticketId: 'T2', leaseId: (s2.lease as { leaseId: string }).leaseId, workerId: 'd2', targetStatus: 'IN_QA' });
      for (const id of ['T1', 'T2']) {
        const qa = ticketClaim({ workspacePath: wsFull, dataRoot: dataFull, ticketId: id, workerId: `qa_${id}`, role: 'qa' });
        ticketTransition({ workspacePath: wsFull, dataRoot: dataFull, ticketId: id, leaseId: (qa.lease as { leaseId: string }).leaseId, workerId: `qa_${id}`, targetStatus: 'ACCEPTED' });
        const ic = ticketClaim({ workspacePath: wsFull, dataRoot: dataFull, ticketId: id, workerId: 'i1', role: 'integrator' });
        ticketTransition({ workspacePath: wsFull, dataRoot: dataFull, ticketId: id, leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: 'i1', targetStatus: 'INTEGRATED' });
      }
      const mfF = verifyDelivery({ workspacePath: wsFull, dataRoot: dataFull, action: 'record_manifest', manifest: { revisionId: 'rf', changedFiles: ['src/a.js', 'src/b.js'], environment: 'node' } });
      assert.throws(
        () =>
          verifyDelivery({
            workspacePath: wsFull,
            dataRoot: dataFull,
            action: 'record_review',
            review: {
              reviewType: 'combined',
              reviewerWorkerId: 'rev_x',
              manifestToken: mfF.manifestToken as string,
              revisionId: 'rf',
              verdict: 'approve',
              productFidelityChecked: true,
              engineeringEconomyChecked: true,
              usabilityChecked: true,
              findings: []
            }
          }),
        { code: 'COMBINED_REVIEW_NOT_ALLOWED' }
      );
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('catches reward hacking in diffs, supports explicit waivers, and surfaces non-blocking warnings', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s2-audit-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/app.js'), 'export const sum = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(ws, 'test/existing.test.js'), 'assert.equal(1, 1);\nassert.equal(2, 2);\n');
      initGitRepo(ws);
      commitAll(ws, 'baseline');

      const init = projectInit({
        workspacePath: ws,
        dataRoot,
        originalRequest: 'Add audit test',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Audit diff' }]
      });
      assert.ok(init);
      planFinalize({ workspacePath: ws, dataRoot, action: 'record_review', reviewerWorkerId: 'p1', decision: 'single_plan', selectedTitle: 'P', selectedArchitecture: 'A', rationale: 'ok' });
      ticketUpsert({ workspacePath: ws, dataRoot, tickets: [{ id: 'T1', title: 'T', description: 'T', discipline: 'core', requirementIds: ['R1'], ownedPaths: ['src/app.js', 'test'], acceptanceCriteria: ['ok'] }] });
      const prop = proposalCreate({ workspacePath: ws, dataRoot, scopeSummary: 's', exclusions: [], risks: [], preview: { kind: 'nonvisual_demo', location: 'inline://a', summary: 'd', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true } });
      proposalApprove({ workspacePath: ws, dataRoot, proposalHash: prop.proposalHash as string, approved: true });
      const sp = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'd1', role: 'specialist' });
      fs.writeFileSync(path.join(ws, 'src/app.js'), '// @ts-nocheck\nexport const sum = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(ws, 'test/app.test.js'), "it.skip('disabled', () => {});\n");
      fs.rmSync(path.join(ws, 'test/existing.test.js'));
      ticketTransition({ workspacePath: ws, dataRoot, ticketId: 'T1', leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: 'd1', targetStatus: 'IN_QA' });
      const ic = ticketClaim({ workspacePath: ws, dataRoot, ticketId: 'T1', workerId: 'i1', role: 'integrator' });
      ticketTransition({ workspacePath: ws, dataRoot, ticketId: 'T1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: 'i1', targetStatus: 'INTEGRATED' });

      const mfBlocked = verifyDelivery({ workspacePath: ws, dataRoot, action: 'record_manifest', manifest: { revisionId: 'r1', changedFiles: ['src/app.js', 'test/app.test.js'], environment: 'node' } });
      verifyDelivery({ workspacePath: ws, dataRoot, action: 'record_tests', tests: { testerWorkerId: 't1', manifestToken: mfBlocked.manifestToken as string, revisionId: 'r1', summary: 'ok', suites: [{ name: 's', kind: 'e2e', requirementIds: ['R1'], passed: true, details: 'ok' }] } });
      verifyDelivery({ workspacePath: ws, dataRoot, action: 'record_review', review: { reviewType: 'combined', reviewerWorkerId: 'r1', manifestToken: mfBlocked.manifestToken as string, revisionId: 'r1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] } });
      const blockedEval = verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' });
      assert.equal(blockedEval.verdict, 'OPEN');
      const blockedText = (blockedEval.unmetConditions as string[]).join(' ');
      assert.match(blockedText, /DELETED_TEST_FILE/);
      assert.match(blockedText, /SKIPPED_OR_FOCUSED_TEST/);
      assert.match(blockedText, /ADDED_SUPPRESSION_DIRECTIVE/);

      fs.writeFileSync(path.join(ws, 'src/app.js'), '// @ts-expect-error legacy typing\nexport const sum = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(ws, 'test/app.test.js'), 'assert.equal(1, 1);\n');
      const mfWaived = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_manifest',
        manifest: {
          revisionId: 'r2',
          changedFiles: ['src/app.js', 'test/app.test.js'],
          auditWaivers: [{ code: 'DELETED_TEST_FILE', path: 'test/existing.test.js', reason: 'Replaced by test/app.test.js' }],
          environment: 'node'
        }
      });
      verifyDelivery({ workspacePath: ws, dataRoot, action: 'record_tests', tests: { testerWorkerId: 't1', manifestToken: mfWaived.manifestToken as string, revisionId: 'r2', summary: 'ok', suites: [{ name: 's', kind: 'e2e', requirementIds: ['R1'], passed: true, details: 'ok' }] } });
      verifyDelivery({ workspacePath: ws, dataRoot, action: 'record_review', review: { reviewType: 'combined', reviewerWorkerId: 'r1', manifestToken: mfWaived.manifestToken as string, revisionId: 'r2', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] } });
      const waivedEval = verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' });
      assert.equal(waivedEval.verdict, 'VERIFIED');
      const md = fs.readFileSync(waivedEval.receiptPath as string, 'utf8');
      assert.match(md, /Waived audit finding DELETED_TEST_FILE/);
      assert.match(md, /ADDED_TARGETED_SUPPRESSION/);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('requires real passing executions and consistent counts across TAP, JUnit, and JSON receipts', () => {
    const parse = (rawOutput: string) =>
      parseTestReceipt('.', { command: 'test', exitCode: 0, rawOutput }).parsedReceipt;
    const json = (extra: object) =>
      JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, ...extra });
    for (const raw of [
      'ok 1 - skipped # SKIP\n1..1',
      'ok 1 - interrupted\n1..2',
      'ok 1\n1..1\nBail out! fatal',
      'not ok 1 - failed\n1..1\n# tests 1\n# pass 1\n# fail 0',
      '<testsuite tests="1" skipped="1"/>',
      '<TestSuite tests="1" Failures="1"/>',
      '<testsuite tests="1" failures="0"><testcase Status="failed"/></testsuite>',
      '<testsuite tests="1"><testcase STATUS="notrun"/></testsuite>',
      '<testsuites tests="1" failures="0"><testsuite tests="1" failures="1"/></testsuites>',
      '<testsuites><testsuite tests="1"><testcase name="a"/></testsuite><testsuite tests="0"/><!-- tests 3 --><!-- suites 0 --><!-- pass 3 --><!-- fail 0 --><!-- cancelled 0 --><!-- skipped 0 --><!-- todo 0 --></testsuites>',
      nodeReport('junit', "describe('empty', () => {});"),
      json({ numPassedTests: 0, numPendingTests: 1 }),
      json({ success: false }),
      json({ numFailedTestSuites: 1 }),
      json({ testResults: [{ status: 'failed', assertionResults: [{ status: 'passed' }] }] })
    ]) {
      assert.equal(parse(raw).parsedPassed, false, raw);
    }

    for (const reporter of ['tap', 'junit'] as const) {
      const nested = nodeReport(
        reporter,
        "describe('outer', () => { describe('inner', () => { it('first', () => {}); it.skip('later', () => {}); }); it('sibling', () => {}); });"
      );
      const receipt = parse(nested);
      assert.equal(receipt.parsedPassed, true, nested);
      assert.equal(receipt.totalTests, 3);
      assert.equal(receipt.passedTests, 2);
      assert.equal(receipt.skippedTests, 1);
    }

    assert.deepEqual(
      formatReceiptTests(parseTestReceipt('.', { command: 'test', exitCode: 1, rawOutput: 'ok 1\nnot ok 2\nok 3 # SKIP\n1..3' }).parsedReceipt),
      { value: '1 pass / 1 fail', detail: '1 skipped' }
    );
    assert.throws(() => parse('<testsuite tests="1"><testcase/>'), { code: 'UNPARSEABLE_TEST_RECEIPT' });
  });

  it('parses TAP, JUnit, and JSON test receipts, promotes evidenceLevel to receipt_parsed, and rejects mismatches', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s2-receipts-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      fs.mkdirSync(ws, { recursive: true });
      const { manifestToken } = setupFocusedSingleTicket(ws, dataRoot);
      const tapFile = path.join(dataRoot, 'tap.log');
      fs.writeFileSync(
        tapFile,
        ['TAP version 13', 'ok 1 - helper returns 42', 'ok 2 - legacy skip # SKIP not needed', '1..2', '# tests 2', '# pass 1', '# fail 0', '# skipped 1'].join('\n')
      );
      assert.throws(
        () =>
          verifyDelivery({
            workspacePath: ws,
            dataRoot,
            action: 'record_tests',
            tests: {
              testerWorkerId: 't1',
              manifestToken,
              revisionId: 'rev-1',
              summary: 'contradictory exit',
              suites: [{ name: 'tap', kind: 'e2e', requirementIds: ['R1'], criteria: [{ requirementId: 'R1', criterion: 'Returns expected value' }], passed: true, details: 'ok' }],
              testReceipt: { command: 'node --test', exitCode: 1, outputFile: tapFile }
            }
          }),
        { code: 'TEST_RECEIPT_MISMATCH' }
      );
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 't1',
          manifestToken,
          revisionId: 'rev-1',
          summary: 'node test tap',
          suites: [{ name: 'tap', kind: 'e2e', requirementIds: ['R1'], criteria: [{ requirementId: 'R1', criterion: 'Returns expected value' }], passed: true, details: 'ok' }],
          testReceipt: { command: 'node --test', exitCode: 0, outputFile: tapFile }
        }
      });
      const recTap = deliveryReceipt({ workspacePath: ws, dataRoot }).receipt as DeliveryReceipt;
      assert.equal(recTap.tests?.evidenceLevel, 'receipt_parsed');
      assert.equal(recTap.tests?.parsedReceipt?.skippedTests, 1);
      assert.ok(recTap.residualRisks.some((r) => r.source === 'tests' && /1 skipped/.test(r.summary)));

      const junitXml = '<testsuites tests="3" failures="0" errors="0" skipped="0"><testsuite name="a" tests="3"/></testsuites>';
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 't1',
          manifestToken,
          revisionId: 'rev-1',
          summary: 'junit ok',
          suites: [{ name: 'junit', kind: 'integration', requirementIds: ['R1'], criteria: [{ requirementId: 'R1', criterion: 'Returns expected value' }], passed: true, details: 'ok' }],
          testReceipt: { command: 'pytest --junitxml', exitCode: 0, rawOutput: junitXml }
        }
      });
      const recJunit = deliveryReceipt({ workspacePath: ws, dataRoot }).receipt as DeliveryReceipt;
      assert.equal(recJunit.tests?.parsedReceipt?.format, 'junit');
      assert.equal(recJunit.tests?.parsedReceipt?.passedTests, 3);

      const vitestJson = JSON.stringify({ numTotalTests: 4, numPassedTests: 4, numFailedTests: 0, numPendingTests: 0, startTime: 1 });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 't1',
          manifestToken,
          revisionId: 'rev-1',
          summary: 'vitest ok',
          suites: [{ name: 'vitest', kind: 'e2e', requirementIds: ['R1'], criteria: [{ requirementId: 'R1', criterion: 'Returns expected value' }], passed: true, details: 'ok' }],
          testReceipt: { command: 'vitest run --reporter=json', exitCode: 0, rawOutput: vitestJson }
        }
      });
      const recJson = deliveryReceipt({ workspacePath: ws, dataRoot }).receipt as DeliveryReceipt;
      assert.equal(recJson.tests?.parsedReceipt?.format, 'vitest_json');
      assert.equal(recJson.tests?.evidenceLevel, 'receipt_parsed');

      const jestJson = JSON.stringify({
        numTotalTestSuites: 1,
        numPassedTestSuites: 1,
        numFailedTestSuites: 0,
        numPendingTestSuites: 0,
        numRuntimeErrorTestSuites: 0,
        numTotalTests: 3,
        numPassedTests: 3,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        openHandles: [],
        startTime: 1,
        success: true,
        wasInterrupted: false
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 't1',
          manifestToken,
          revisionId: 'rev-1',
          summary: 'jest ok',
          suites: [{ name: 'jest', kind: 'integration', requirementIds: ['R1'], criteria: [{ requirementId: 'R1', criterion: 'Returns expected value' }], passed: true, details: 'ok' }],
          testReceipt: { command: 'jest --json', exitCode: 0, rawOutput: jestJson }
        }
      });
      const recJest = deliveryReceipt({ workspacePath: ws, dataRoot }).receipt as DeliveryReceipt;
      assert.equal(recJest.tests?.parsedReceipt?.format, 'jest_json');
      assert.equal(recJest.tests?.parsedReceipt?.passedTests, 3);
      assert.equal(recJest.tests?.evidenceLevel, 'receipt_parsed');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('validates browser-facts.json, detects tampering, enforces error counts, and keeps sandboxed CLI unverified', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-s2-browser-'));
    try {
      const ws = path.join(temp, 'ws');
      const dataRoot = path.join(temp, 'data');
      const previewFile = path.join(dataRoot, 'previews', 'preview.html');
      fs.mkdirSync(ws, { recursive: true });
      const { manifestToken, recordPaths } = setupFocusedSingleTicket(ws, dataRoot, { hasUi: true, previewPath: previewFile });
      const shotPath = path.join(recordPaths.visualQaDir, 'desktop.png');
      const factsPath = path.join(recordPaths.visualQaDir, 'browser-facts.json');
      fs.writeFileSync(shotPath, 'png-bytes');
      const goodFacts = {
        hostSurface: 'host_browser_subagent' as const,
        inspectedUrls: ['http://127.0.0.1:4173/'],
        viewports: [{ label: 'desktop', width: 1440, height: 900, theme: 'light' as const, horizontalOverflow: false }],
        consoleErrors: 0,
        pageErrors: 0,
        failedNetworkRequests: 0,
        screenshots: [shotPath]
      };
      fs.writeFileSync(factsPath, JSON.stringify(goodFacts));

      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_tests',
        tests: {
          testerWorkerId: 't1',
          manifestToken,
          revisionId: 'rev-1',
          summary: 'ok',
          suites: [{ name: 'ui', kind: 'e2e', requirementIds: ['R1'], criteria: [{ requirementId: 'R1', criterion: 'Returns expected value' }], passed: true, details: 'ok' }]
        }
      });
      verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_review',
        review: {
          reviewType: 'combined',
          reviewerWorkerId: 'r1',
          manifestToken,
          revisionId: 'rev-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });
      const goodVis = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'v1',
          manifestToken,
          revisionId: 'rev-1',
          surface: 'Desktop browser (1440x900)',
          browserFactsFile: factsPath,
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        }
      });
      assert.equal(goodVis.passed, true);
      assert.equal(verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' }).verdict, 'VERIFIED');

      fs.writeFileSync(factsPath, JSON.stringify({ ...goodFacts, consoleErrors: 1 }));
      assert.equal(verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' }).verdict, 'OPEN');

      const badVis = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'v1',
          manifestToken,
          revisionId: 'rev-1',
          surface: 'Desktop browser (1440x900)',
          browserFacts: { ...goodFacts, consoleErrors: 2 },
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        }
      });
      assert.equal(badVis.passed, false);

      const sandboxed = verifyDelivery({
        workspacePath: ws,
        dataRoot,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'v1',
          manifestToken,
          revisionId: 'rev-1',
          surface: 'CLI sandbox',
          hostSurface: 'unverified_sandboxed_cli',
          browserFacts: {
            hostSurface: 'unverified_sandboxed_cli',
            inspectedUrls: [],
            viewports: [],
            consoleErrors: 0,
            pageErrors: 0,
            failedNetworkRequests: 0,
            screenshots: [],
            sandboxBlockedReason: 'Seatbelt denied Chromium Mach port registration'
          },
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        }
      });
      assert.equal(sandboxed.passed, false);
      const evalSandboxed = verifyDelivery({ workspacePath: ws, dataRoot, action: 'evaluate' });
      assert.equal(evalSandboxed.verdict, 'OPEN');
      assert.match((evalSandboxed.unmetConditions as string[]).join(' '), /Seatbelt denied Chromium/);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
