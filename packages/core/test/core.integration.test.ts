import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  captureGitBaseline,
  getProjectPaths,
  loadProjectState,
  planFinalize,
  planSubmit,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  recordResearch,
  runHygieneScan,
  saveProjectState,
  scanFileForComments,
  SecondnatureError,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  updateBrief,
  verifyDelivery
} from '../src/index.js';

function makeTempDirs(): { workspace: string; dataRoot: string; cleanup: () => void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-core-test-'));
  const workspace = path.join(base, 'workspace');
  const dataRoot = path.join(base, 'data');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  return {
    workspace,
    dataRoot,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true })
  };
}

function parseToolResponse(result: Record<string, unknown>): {
  isError: boolean;
  data: Record<string, unknown>;
} {
  const items = Array.isArray(result.content) ? result.content : [];
  const first = items[0] as { type?: string; text?: string } | undefined;
  assert.ok(first && first.type === 'text' && typeof first.text === 'string');
  return {
    isError: Boolean(result.isError),
    data: JSON.parse(first.text) as Record<string, unknown>
  };
}

function assertErrorCode(fn: () => unknown, expectedCode: string): void {
  try {
    fn();
    assert.fail(`Expected SecondnatureError(${expectedCode}) but call succeeded.`);
  } catch (error) {
    assert.ok(error instanceof SecondnatureError, `Expected SecondnatureError, got ${String(error)}`);
    assert.equal(error.code, expectedCode);
  }
}

describe('secondnature-core integration & behavioral verification', () => {
  it('executes a full bookmark-manager lifecycle end-to-end over live stdio MCP transport', async () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    const cliPath = path.resolve(import.meta.dirname, '../../dist/cli.js');
    const previewFile = path.join(dataRoot, 'preview.html');
    fs.writeFileSync(previewFile, '<!doctype html><html><body><h1>Bookmark Manager Preview</h1></body></html>');
    fs.writeFileSync(
      path.join(workspace, 'SECONDNATURE.md'),
      [
        '# SECONDNATURE.md',
        '## Code Craft',
        '- Comments in generated code: none',
        '- Testing timing: end of initial implementation phase',
        '## Structural Limits',
        '- Max concurrent workers: 3',
        '- Max delegation depth: 2',
        '- Max correction attempts per issue: 2'
      ].join('\n')
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, '--data-dir', dataRoot],
      stderr: 'pipe'
    });
    const client = new Client({ name: 'sn-integration-client', version: '0.1.0' });

    try {
      await client.connect(transport);
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name).sort();
      assert.deepEqual(toolNames, [
        'sn_plan_finalize',
        'sn_plan_submit',
        'sn_project_init',
        'sn_project_status',
        'sn_proposal_approve',
        'sn_proposal_create',
        'sn_record_research',
        'sn_ticket_claim',
        'sn_ticket_transition',
        'sn_ticket_upsert',
        'sn_update_brief',
        'sn_verify_delivery'
      ]);

      const call = async (name: string, args: Record<string, unknown>) =>
        parseToolResponse(await client.callTool({ name, arguments: args }));

      const originalRequest = 'Build a beautiful, local-first bookmark manager with folders, tags, and search.';
      const initRes = await call('sn_project_init', {
        workspacePath: workspace,
        originalRequest,
        assignmentType: 'full_build',
        hasUi: true
      });
      assert.equal(initRes.isError, false);
      assert.equal(initRes.data.existing, false);

      const resFinding = await call('sn_record_research', {
        workspacePath: workspace,
        topic: 'Local-first storage',
        conclusion: 'SQLite or IndexedDB gives reliable local persistence with instant full-text search.',
        sources: [{ url: 'https://www.sqlite.org/fts5.html', title: 'SQLite FTS5' }]
      });
      assert.equal(resFinding.isError, false);

      const briefRes = await call('sn_update_brief', {
        workspacePath: workspace,
        mode: 'clarify',
        requirements: [
          {
            id: 'REQ-01',
            text: 'Create, organize, and persist bookmarks in folders with tags locally.',
            acceptanceCriteria: ['Bookmarks survive restart', 'Folder and tag filtering work']
          },
          {
            id: 'REQ-02',
            text: 'Provide instant search across titles, URLs, folders, and tags in a clean UI.',
            acceptanceCriteria: ['Search filters results immediately', 'Empty and error states render cleanly']
          }
        ],
        decisions: [
          {
            question: 'Where should bookmarks be stored?',
            recommendation: 'Local device storage with JSON/HTML export',
            chosen: 'Local device storage with export',
            alternatives: ['Cloud sync'],
            consequences: 'Fully private and offline-capable',
            decidedBy: 'user'
          }
        ]
      });
      assert.equal(briefRes.isError, false);

      const planA = await call('sn_plan_submit', {
        workspacePath: workspace,
        slot: 'A',
        workerId: 'planner_a',
        title: 'Simple Native-First Architecture',
        summary: 'Minimal local store with clean modular UI.',
        architecture: 'Single local SQLite store + lightweight reactive UI components.',
        tradeOffs: ['Minimal dependencies', 'Fast startup'],
        risks: ['Schema upgrades need versioned migrations'],
        dependencies: ['sqlite']
      });
      assert.equal(planA.isError, false);
      assert.equal(planA.data.sealed, true);

      const paths = getProjectPaths(workspace, dataRoot);
      const sealedPlanDoc = fs.readFileSync(paths.planPath, 'utf8');
      assert.ok(!sealedPlanDoc.includes('Single local SQLite store'));

      const duplicatePlanner = await call('sn_plan_submit', {
        workspacePath: workspace,
        slot: 'B',
        workerId: 'planner_a',
        title: 'Duplicate Worker Attempt',
        summary: 'Should be blocked.',
        architecture: 'Blocked.',
        tradeOffs: [],
        risks: [],
        dependencies: []
      });
      assert.equal(duplicatePlanner.isError, true);
      assert.equal((duplicatePlanner.data.error as { code: string }).code, 'PLANNER_NOT_INDEPENDENT');

      const planB = await call('sn_plan_submit', {
        workspacePath: workspace,
        slot: 'B',
        workerId: 'planner_b',
        title: 'Extensible Indexed Architecture',
        summary: 'Plugin-friendly tag/search engine with rich keyboard command bar.',
        architecture: 'Modular store + dedicated FTS index + command-palette UI.',
        tradeOffs: ['Better search UX', 'Slightly more structure'],
        risks: ['Index rebuild needed after import'],
        dependencies: ['sqlite']
      });
      assert.equal(planB.isError, false);
      assert.equal(planB.data.bothSubmitted, true);

      const unlockRes = await call('sn_plan_finalize', {
        workspacePath: workspace,
        action: 'unlock',
        reviewerWorkerId: 'critic_1'
      });
      assert.equal(unlockRes.isError, false);
      assert.ok(unlockRes.data.planA && unlockRes.data.planB);

      const finalizeRes = await call('sn_plan_finalize', {
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic_1',
        decision: 'combine',
        selectedTitle: 'Simple Local Store with Fast Search UI',
        selectedArchitecture: 'SQLite storage from Plan A combined with keyboard-first search UI from Plan B.',
        rationale: 'Keeps dependencies minimal while delivering standout daily usability.',
        criteriaAssessment: {
          intent: 'Meets all user goals',
          usability: 'Fast keyboard and visual filtering',
          reliability: 'Atomic local storage',
          security: 'No cloud exposure',
          maintainability: 'Small modular footprint',
          cost: 'Zero external services',
          testability: 'Clean boundaries for end-of-phase E2E tests'
        },
        tradeOffs: ['No cloud sync in v1']
      });
      assert.equal(finalizeRes.isError, false);

      const cycleAttempt = await call('sn_ticket_upsert', {
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-CYC-1',
            title: 'Cycle 1',
            description: 'Cycle',
            discipline: 'data',
            requirementIds: ['REQ-01'],
            dependencies: ['T-CYC-2'],
            ownedPaths: ['src/a.ts'],
            acceptanceCriteria: ['Works']
          },
          {
            id: 'T-CYC-2',
            title: 'Cycle 2',
            description: 'Cycle',
            discipline: 'ui',
            requirementIds: ['REQ-02'],
            dependencies: ['T-CYC-1'],
            ownedPaths: ['src/b.ts'],
            acceptanceCriteria: ['Works']
          }
        ]
      });
      assert.equal(cycleAttempt.isError, true);
      assert.equal((cycleAttempt.data.error as { code: string }).code, 'DEPENDENCY_CYCLE');

      const upsertRes = await call('sn_ticket_upsert', {
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Implement bookmark storage layer',
            description: 'Local bookmark, folder, and tag persistence.',
            discipline: 'data',
            requirementIds: ['REQ-01'],
            dependencies: [],
            ownedPaths: ['src/store'],
            interfaces: ['BookmarkStore'],
            acceptanceCriteria: ['CRUD bookmarks with folders and tags']
          },
          {
            id: 'T-2',
            title: 'Implement search and bookmark UI',
            description: 'Clean responsive UI wired to BookmarkStore.',
            discipline: 'ui',
            requirementIds: ['REQ-02'],
            dependencies: ['T-1'],
            ownedPaths: ['src/ui'],
            interfaces: ['BookmarkApp'],
            acceptanceCriteria: ['Instant search, empty state, keyboard navigation']
          }
        ]
      });
      assert.equal(upsertRes.isError, false);
      assert.deepEqual(upsertRes.data.readyTickets, ['T-1']);

      const preApprovalClaim = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_data_1',
        role: 'specialist'
      });
      assert.equal(preApprovalClaim.isError, true);
      assert.equal((preApprovalClaim.data.error as { code: string }).code, 'APPROVAL_REQUIRED');

      const proposalRes = await call('sn_proposal_create', {
        workspacePath: workspace,
        scopeSummary: 'Local-first bookmark manager with folders, tags, and instant search.',
        exclusions: ['Multi-device cloud sync'],
        risks: ['Browser import format variations'],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Interactive HTML prototype demonstrating folders, tags, search, and empty/error states.',
          journeys: ['Add bookmark', 'Filter by tag', 'Search', 'Empty state recovery'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      assert.equal(proposalRes.isError, false);
      const proposalHash = proposalRes.data.proposalHash as string;
      assert.ok(proposalHash.length === 64);

      const staleApproval = await call('sn_proposal_approve', {
        workspacePath: workspace,
        proposalHash: '0'.repeat(64),
        approved: true
      });
      assert.equal(staleApproval.isError, true);
      assert.equal((staleApproval.data.error as { code: string }).code, 'STALE_PROPOSAL_HASH');

      const approveRes = await call('sn_proposal_approve', {
        workspacePath: workspace,
        proposalHash,
        approved: true,
        approvalNote: 'Looks clean, build it.'
      });
      assert.equal(approveRes.isError, false);
      assert.equal(approveRes.data.phase, 'IMPLEMENTING');

      const claimT1 = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_data_1',
        role: 'specialist'
      });
      assert.equal(claimT1.isError, false);
      const leaseT1 = (claimT1.data.lease as { leaseId: string }).leaseId;

      fs.mkdirSync(path.join(workspace, 'src', 'store'), { recursive: true });
      fs.writeFileSync(
        path.join(workspace, 'src', 'store', 'bookmarks.ts'),
        'export interface Bookmark { id: string; url: string; title: string; tags: string[]; }\nexport const defaultUrl = "https://example.com";\n'
      );

      const submitT1 = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: leaseT1,
        workerId: 'dev_data_1',
        targetStatus: 'IN_QA'
      });
      assert.equal(submitT1.isError, false);

      const selfQaAttempt = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_data_1',
        role: 'qa'
      });
      assert.equal(selfQaAttempt.isError, true);
      assert.equal((selfQaAttempt.data.error as { code: string }).code, 'SELF_REVIEW_FORBIDDEN');

      const qaClaimT1 = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'qa_1',
        role: 'qa'
      });
      assert.equal(qaClaimT1.isError, false);
      const qaLeaseT1 = (qaClaimT1.data.lease as { leaseId: string }).leaseId;

      const qaAcceptT1 = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: qaLeaseT1,
        workerId: 'qa_1',
        targetStatus: 'ACCEPTED'
      });
      assert.equal(qaAcceptT1.isError, false);
      assert.deepEqual(qaAcceptT1.data.newlyReadyTickets, ['T-2']);

      const claimT2 = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'dev_ui_1',
        role: 'specialist'
      });
      assert.equal(claimT2.isError, false);
      const leaseT2 = (claimT2.data.lease as { leaseId: string }).leaseId;

      fs.mkdirSync(path.join(workspace, 'src', 'ui'), { recursive: true });
      fs.writeFileSync(
        path.join(workspace, 'src', 'ui', 'app.ts'),
        'export function renderSearch(query: string): string { return query.trim().toLowerCase(); }\n'
      );

      await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: leaseT2,
        workerId: 'dev_ui_1',
        targetStatus: 'IN_QA'
      });

      const qaClaimT2 = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'qa_2',
        role: 'qa'
      });
      const qaLeaseT2 = (qaClaimT2.data.lease as { leaseId: string }).leaseId;
      await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: qaLeaseT2,
        workerId: 'qa_2',
        targetStatus: 'ACCEPTED'
      });

      for (const tid of ['T-1', 'T-2']) {
        const ic = await call('sn_ticket_claim', {
          workspacePath: workspace,
          ticketId: tid,
          workerId: 'integrator_1',
          role: 'integrator'
        });
        const il = (ic.data.lease as { leaseId: string }).leaseId;
        await call('sn_ticket_transition', {
          workspacePath: workspace,
          ticketId: tid,
          leaseId: il,
          workerId: 'integrator_1',
          targetStatus: 'INTEGRATED'
        });
      }

      const rev = 'rev-delivery-001';
      await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev,
          changedFiles: ['src/store/bookmarks.ts', 'src/ui/app.ts'],
          artifactPaths: ['dist/bookmark-manager'],
          environment: 'macOS local desktop'
        }
      });

      const authorTesterAttempt = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'dev_data_1',
          revisionId: rev,
          summary: 'Should fail independence check',
          suites: [
            {
              name: 'E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Passed'
            }
          ]
        }
      });
      assert.equal(authorTesterAttempt.isError, true);
      assert.equal((authorTesterAttempt.data.error as { code: string }).code, 'TESTER_NOT_INDEPENDENT');

      const testsRes = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'e2e_tester_1',
          revisionId: rev,
          summary: 'End-of-phase E2E and persistence journeys passed.',
          suites: [
            {
              name: 'Bookmark persistence and search E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Verified create, tag, reload persistence, search, and error recovery.'
            }
          ]
        }
      });
      assert.equal(testsRes.isError, false);

      await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'reviewer_maintainer',
          revisionId: rev,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });

      const sameReviewerAttempt = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'reviewer_maintainer',
          revisionId: rev,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });
      assert.equal(sameReviewerAttempt.isError, true);
      assert.equal((sameReviewerAttempt.data.error as { code: string }).code, 'REVIEWS_NOT_DISTINCT');

      await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'reviewer_edge_cases',
          revisionId: rev,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        }
      });

      const preVisualEval = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'evaluate'
      });
      assert.equal(preVisualEval.isError, false);
      assert.equal(preVisualEval.data.verdict, 'OPEN');

      await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_qa_1',
          revisionId: rev,
          surface: 'Codex desktop browser',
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
          findings: []
        }
      });

      const finalEval = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'evaluate'
      });
      assert.equal(finalEval.isError, false);
      assert.equal(finalEval.data.verdict, 'VERIFIED');
      assert.deepEqual(finalEval.data.unmetConditions, []);

      assert.ok(fs.existsSync(paths.briefPath));
      assert.ok(fs.existsSync(paths.decisionsPath));
      assert.ok(fs.existsSync(paths.planPath));
      assert.ok(fs.existsSync(paths.tasksPath));
      assert.ok(fs.readFileSync(paths.briefPath, 'utf8').includes(originalRequest));
      assert.ok(!fs.existsSync(path.join(workspace, '.secondnature')));
    } finally {
      await client.close();
      cleanup();
    }
  });

  it('enforces disjoint ownership locks, concurrency caps, delegation depth, and duplicate repo detection', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build modular CLI',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Core CLI' }],
        limitOverrides: { maxConcurrentWorkers: 2, maxDelegationDepth: 2 },
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'UI shell',
            description: 'Shell',
            discipline: 'ui',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/ui'],
            acceptanceCriteria: ['ok']
          },
          {
            id: 'T-2',
            title: 'UI sidebar',
            description: 'Overlaps src/ui',
            discipline: 'ui',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/ui/sidebar.ts'],
            acceptanceCriteria: ['ok']
          },
          {
            id: 'T-3',
            title: 'Backend',
            description: 'Disjoint',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/api'],
            acceptanceCriteria: ['ok']
          },
          {
            id: 'T-4',
            title: 'Docs',
            description: 'Disjoint',
            discipline: 'docs',
            requirementIds: ['REQ-01'],
            ownedPaths: ['docs/guide.md'],
            acceptanceCriteria: ['ok']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'CLI',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline-demo',
          summary: 'CLI fixture',
          journeys: ['run'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const c1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'w1',
        role: 'specialist',
        dataRoot
      });
      const lease1 = (c1.lease as { leaseId: string }).leaseId;

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-2',
            workerId: 'w2',
            role: 'specialist',
            dataRoot
          }),
        'OWNERSHIP_CONFLICT'
      );

      const c3 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-3',
        workerId: 'w3',
        role: 'specialist',
        parentLeaseId: lease1,
        dataRoot
      });
      const lease3 = (c3.lease as { leaseId: string }).leaseId;

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-4',
            workerId: 'w4',
            role: 'specialist',
            dataRoot
          }),
        'CONCURRENCY_LIMIT_EXCEEDED'
      );

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-4',
            workerId: 'w4',
            role: 'specialist',
            parentLeaseId: lease3,
            dataRoot
          }),
        'DEPTH_LIMIT_EXCEEDED'
      );

      projectStatus({ workspacePath: workspace, releaseLeaseId: lease3, dataRoot });
      fs.mkdirSync(path.join(workspace, 'rogue-clone', '.git'), { recursive: true });

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-4',
            workerId: 'w4',
            role: 'specialist',
            dataRoot
          }),
        'DUPLICATE_REPO_DETECTED'
      );
    } finally {
      cleanup();
    }
  });

  it('stops repeated identical QA failures early and enforces max correction attempts across worker changes', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build parser',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Parse CSV safely' }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Parser',
            description: 'CSV parser',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/parser.ts'],
            acceptanceCriteria: ['Handles quoted commas']
          },
          {
            id: 'T-2',
            title: 'Serializer',
            description: 'CSV serializer',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/serializer.ts'],
            acceptanceCriteria: ['Escapes embedded quotes']
          },
          {
            id: 'T-3',
            title: 'Formatter',
            description: 'CSV formatter',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/formatter.ts'],
            acceptanceCriteria: ['Normalizes line endings']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Parser',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline',
          summary: 'Demo',
          journeys: ['parse'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const attempt1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (attempt1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot
      });

      const qa1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'qa_1',
        role: 'qa',
        dataRoot
      });
      const rej1 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (qa1.lease as { leaseId: string }).leaseId,
        workerId: 'qa_1',
        targetStatus: 'REJECTED',
        summary: 'Quoted comma breaks row split',
        evidence: 'Input "a,b",c returned 3 fields',
        failureSignature: 'quoted_comma_split',
        dataRoot
      });
      assert.equal(rej1.status, 'REJECTED');
      assert.equal(rej1.attemptCount, 1);

      const attempt2 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_2',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (attempt2.lease as { leaseId: string }).leaseId,
        workerId: 'dev_2',
        targetStatus: 'IN_QA',
        dataRoot
      });

      const qa2 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'qa_2',
        role: 'qa',
        dataRoot
      });
      const rej2 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (qa2.lease as { leaseId: string }).leaseId,
        workerId: 'qa_2',
        targetStatus: 'REJECTED',
        summary: 'Quoted comma still breaks row split',
        evidence: 'Same input still returns 3 fields',
        failureSignature: 'quoted_comma_split',
        dataRoot
      });
      assert.equal(rej2.status, 'ESCALATED');
      assert.equal(rej2.escalated, true);
      assert.equal(rej2.stopReason, 'repeated_identical_failure');

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-1',
            workerId: 'dev_3',
            role: 'specialist',
            dataRoot
          }),
        'TICKET_ESCALATED'
      );

      const t2Init = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'dev_t2_0',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: (t2Init.lease as { leaseId: string }).leaseId,
        workerId: 'dev_t2_0',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const t2Qa1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'qa_t2_1',
        role: 'qa',
        dataRoot
      });
      const t2Rej1 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: (t2Qa1.lease as { leaseId: string }).leaseId,
        workerId: 'qa_t2_1',
        targetStatus: 'REJECTED',
        summary: 'Missing quote escaping',
        evidence: 'Double quotes unescaped in column 2',
        failureSignature: 'missing_quote_escape',
        dataRoot
      });
      assert.equal(t2Rej1.status, 'REJECTED');
      assert.equal(t2Rej1.attemptCount, 1);
      assert.equal(t2Rej1.escalated, false);

      const t2Fix1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'dev_t2_1',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: (t2Fix1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_t2_1',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const t2Qa2 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'qa_t2_2',
        role: 'qa',
        dataRoot
      });
      const t2Rej2 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: (t2Qa2.lease as { leaseId: string }).leaseId,
        workerId: 'qa_t2_2',
        targetStatus: 'REJECTED',
        summary: 'Trailing CRLF stripped',
        evidence: 'CRLF row endings collapsed to LF',
        failureSignature: 'crlf_stripped',
        dataRoot
      });
      assert.equal(t2Rej2.status, 'REJECTED');
      assert.equal(t2Rej2.attemptCount, 2);
      assert.equal(t2Rej2.escalated, false);

      const t2Fix2 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'dev_t2_2',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: (t2Fix2.lease as { leaseId: string }).leaseId,
        workerId: 'dev_t2_2',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const t2Qa3 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'qa_t2_3',
        role: 'qa',
        dataRoot
      });
      const t2Rej3 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        leaseId: (t2Qa3.lease as { leaseId: string }).leaseId,
        workerId: 'qa_t2_3',
        targetStatus: 'REJECTED',
        summary: 'Empty trailing field dropped',
        evidence: 'Row "a," serialized as "a"',
        failureSignature: 'empty_trailing_field',
        dataRoot
      });
      assert.equal(t2Rej3.status, 'ESCALATED');
      assert.equal(t2Rej3.attemptCount, 3);
      assert.equal(t2Rej3.escalated, true);
      assert.equal(t2Rej3.stopReason, 'max_correction_attempts_reached');
      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-2',
            workerId: 'dev_t2_3',
            role: 'specialist',
            dataRoot
          }),
        'TICKET_ESCALATED'
      );

      const runT3Pass = (devId: string, qaId: string, intId: string): void => {
        const claim = ticketClaim({
          workspacePath: workspace,
          ticketId: 'T-3',
          workerId: devId,
          role: 'specialist',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId: 'T-3',
          leaseId: (claim.lease as { leaseId: string }).leaseId,
          workerId: devId,
          targetStatus: 'IN_QA',
          dataRoot
        });
        const qa = ticketClaim({
          workspacePath: workspace,
          ticketId: 'T-3',
          workerId: qaId,
          role: 'qa',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId: 'T-3',
          leaseId: (qa.lease as { leaseId: string }).leaseId,
          workerId: qaId,
          targetStatus: 'ACCEPTED',
          dataRoot
        });
        const integ = ticketClaim({
          workspacePath: workspace,
          ticketId: 'T-3',
          workerId: intId,
          role: 'integrator',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId: 'T-3',
          leaseId: (integ.lease as { leaseId: string }).leaseId,
          workerId: intId,
          targetStatus: 'INTEGRATED',
          dataRoot
        });
      };

      runT3Pass('dev_t3_0', 'qa_t3_0', 'int_t3_0');
      const reopen1 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-3',
        workerId: 'e2e_1',
        targetStatus: 'REOPENED',
        summary: 'Live E2E crash on malformed URL',
        evidence: 'TypeError in row render',
        failureSignature: 'e2e_url_crash',
        dataRoot
      });
      assert.equal(reopen1.status, 'REOPENED');
      assert.equal(reopen1.attemptCount, 1);
      assert.equal(reopen1.escalated, false);

      runT3Pass('dev_t3_1', 'qa_t3_1', 'int_t3_1');
      const reopen2 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-3',
        workerId: 'visual_1',
        targetStatus: 'REOPENED',
        summary: 'Search input border contrast below 3:1',
        evidence: 'Measured 2.1:1 on light surface',
        failureSignature: 'visual_contrast_polish',
        dataRoot
      });
      assert.equal(reopen2.status, 'REOPENED');
      assert.equal(reopen2.attemptCount, 2);
      assert.equal(reopen2.escalated, false);

      runT3Pass('dev_t3_2', 'qa_t3_2', 'int_t3_2');
      const reopen3 = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-3',
        workerId: 'review_1',
        targetStatus: 'REOPENED',
        summary: 'Third distinct defect after two correction attempts',
        evidence: 'Comma-separated tag split regression on edit',
        failureSignature: 'tag_split_edit',
        dataRoot
      });
      assert.equal(reopen3.status, 'ESCALATED');
      assert.equal(reopen3.attemptCount, 3);
      assert.equal(reopen3.escalated, true);
      assert.equal(reopen3.reason, 'max_correction_attempts_reached');
      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-3',
            workerId: 'dev_t3_3',
            role: 'specialist',
            dataRoot
          }),
        'TICKET_ESCALATED'
      );
    } finally {
      cleanup();
    }
  });

  it('invalidates affected tickets transitively and locks work on mid-build amendment', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const original = 'Build local notes app';
      projectInit({
        workspacePath: workspace,
        originalRequest: original,
        hasUi: false,
        initialRequirements: [
          { id: 'REQ-01', text: 'Store notes in JSON' },
          { id: 'REQ-02', text: 'Export notes to Markdown' }
        ],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Storage',
            description: 'Notes store',
            discipline: 'data',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/store.ts'],
            acceptanceCriteria: ['ok']
          },
          {
            id: 'T-2',
            title: 'Exporter',
            description: 'Depends on storage',
            discipline: 'backend',
            requirementIds: ['REQ-02'],
            dependencies: ['T-1'],
            ownedPaths: ['src/export.ts'],
            acceptanceCriteria: ['ok']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Notes',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline',
          summary: 'Demo',
          journeys: ['save'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const c1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (c1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const q1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'qa_1',
        role: 'qa',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (q1.lease as { leaseId: string }).leaseId,
        workerId: 'qa_1',
        targetStatus: 'ACCEPTED',
        dataRoot
      });

      const amendRes = updateBrief({
        workspacePath: workspace,
        mode: 'amend',
        requirements: [{ id: 'REQ-01', text: 'Store notes in encrypted SQLite instead of JSON' }],
        amendment: {
          summary: 'Switch persistence to encrypted SQLite',
          verbatimText: 'Actually use encrypted SQLite instead of plain JSON.',
          affectedRequirementIds: ['REQ-01']
        },
        dataRoot
      });

      assert.equal(amendRes.phase, 'CHANGE_REVIEW');
      assert.deepEqual((amendRes.affectedTicketIds as string[]).sort(), ['T-1', 'T-2']);
      assert.equal(amendRes.invalidatedProposalRevision, 1);

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-2',
            workerId: 'dev_2',
            role: 'specialist',
            dataRoot
          }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );

      const status = projectStatus({ workspacePath: workspace, dataRoot });
      assert.equal((status.status as { originalRequest: string }).originalRequest, original);
    } finally {
      cleanup();
    }
  });

  it('catches stray code comments while preserving URLs, regex literals, shebangs, and legal/technical directives', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const cleanFile = path.join(workspace, 'clean.ts');
      fs.writeFileSync(
        cleanFile,
        [
          '#!/usr/bin/env node',
          '// SPDX-License-Identifier: MIT',
          'const url = "https://example.com/a/*b*/";',
          'const re = /[/*]/g;',
          '// @ts-expect-error intentional check',
          'export const ok = url.length + re.source.length;'
        ].join('\n')
      );
      assert.deepEqual(scanFileForComments(cleanFile, 'clean.ts'), []);

      const dirtyFile = path.join(workspace, 'dirty.ts');
      fs.writeFileSync(
        dirtyFile,
        [
          '// Helper function to add numbers',
          'export function add(a: number, b: number): number {',
          '  /* return sum */',
          '  return a + b;',
          '}'
        ].join('\n')
      );
      const tsViolations = scanFileForComments(dirtyFile, 'dirty.ts');
      assert.equal(tsViolations.length, 2);
      assert.equal(tsViolations[0]?.line, 1);
      assert.equal(tsViolations[1]?.line, 3);

      const pyFile = path.join(workspace, 'script.py');
      fs.writeFileSync(
        pyFile,
        [
          '#!/usr/bin/env python3',
          'msg = "not # a comment"',
          '# real comment',
          'x = 1 # noqa'
        ].join('\n')
      );
      const pyViolations = scanFileForComments(pyFile, 'script.py');
      assert.equal(pyViolations.length, 1);
      assert.equal(pyViolations[0]?.line, 3);

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Comment gate check',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Clean code' }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Dirty module',
            description: 'Module with comment',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['dirty.ts'],
            acceptanceCriteria: ['No comments']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Clean code',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline',
          summary: 'Demo',
          journeys: ['run'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });
      const c1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (c1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const q1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'qa_1',
        role: 'qa',
        dataRoot
      });
      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: workspace,
            ticketId: 'T-1',
            leaseId: (q1.lease as { leaseId: string }).leaseId,
            workerId: 'qa_1',
            targetStatus: 'ACCEPTED',
            dataRoot
          }),
        'COMMENT_VIOLATIONS_PRESENT'
      );
    } finally {
      cleanup();
    }
  });

  it('reclaims dead-PID locks and requires explicit reconciliation for expired leases after crash', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Crash recovery test',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Recover safely' }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Task 1',
            description: 'Task',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/task.ts'],
            acceptanceCriteria: ['ok']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Recovery',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline',
          summary: 'Demo',
          journeys: ['recover'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });

      const paths = getProjectPaths(workspace, dataRoot);
      const state = loadProjectState(paths);
      assert.ok(state && state.tickets[0]?.activeLease);
      state.tickets[0].activeLease.expiresAt = new Date(Date.now() - 60000).toISOString();
      saveProjectState(paths, state);

      fs.writeFileSync(
        paths.lockPath,
        JSON.stringify({ pid: 999999999, acquiredAt: new Date(0).toISOString() })
      );

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-1',
            workerId: 'dev_2',
            role: 'specialist',
            dataRoot
          }),
        'EXPIRED_LEASE_NEEDS_RECONCILIATION'
      );

      const reconciled = projectStatus({
        workspacePath: workspace,
        reconcileExpiredLeases: true,
        dataRoot
      });
      assert.equal((reconciled.releasedLeases as string[]).length, 1);

      const reclaimed = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_2',
        role: 'specialist',
        dataRoot
      });
      assert.ok((reclaimed.lease as { leaseId: string }).leaseId);
    } finally {
      cleanup();
    }
  });

  it('keeps secondnature-core source and test code completely free of stray comments', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../../..');
    const baseline = captureGitBaseline(repoRoot);
    const report = runHygieneScan(repoRoot, baseline, 'none', 512, [
      'packages/core/src',
      'packages/core/test'
    ]);
    assert.equal(report.passed, true, JSON.stringify(report.commentViolations));
    assert.deepEqual(report.commentViolations, []);
    assert.ok(report.scannedFiles >= 9);
  });
});
