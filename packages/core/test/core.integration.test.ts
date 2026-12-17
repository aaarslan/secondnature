import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  mergeStructuralLimits,
  parseSecondnatureMarkdown,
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
        '- Max correction attempts per issue: 2',
        '- Max project reopens: 6'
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
      const transitionTool = listed.tools.find((t) => t.name === 'sn_ticket_transition');
      const transitionProps = (transitionTool?.inputSchema as { properties?: Record<string, unknown> })?.properties;
      assert.ok(
        transitionProps &&
          'issueId' in transitionProps &&
          'reopenScope' in transitionProps &&
          'invalidateGates' in transitionProps
      );
      const initTool = listed.tools.find((t) => t.name === 'sn_project_init');
      const initProps = (initTool?.inputSchema as { properties?: Record<string, unknown> })?.properties;
      assert.ok(initProps && 'startNewRun' in initProps);
      const statusTool = listed.tools.find((t) => t.name === 'sn_project_status');
      const statusProps = (statusTool?.inputSchema as { properties?: Record<string, unknown> })?.properties;
      assert.ok(statusProps && 'unblockTicketId' in statusProps && 'humanApprovalNote' in statusProps);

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
      const initStatus = initRes.data.status as {
        config: { structuralLimits: { maxProjectReopens: number } };
        tickets: { totalProjectReopens: number; totalQaRejections: number; maxProjectReopens: number };
        recordPaths: { brief: string; decisions: string; plan: string; tasks: string; previewsDir: string };
        deliveryManifestChangedFiles: string[];
      };
      assert.equal(initStatus.config.structuralLimits.maxProjectReopens, 6);
      assert.equal(initStatus.tickets.totalProjectReopens, 0);
      assert.equal(initStatus.tickets.totalQaRejections, 0);
      assert.equal(initStatus.tickets.maxProjectReopens, 6);
      assert.ok(initStatus.recordPaths.previewsDir.endsWith(`${path.sep}previews`));
      assert.ok(fs.existsSync(initStatus.recordPaths.previewsDir));
      assert.deepEqual(initStatus.deliveryManifestChangedFiles, []);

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
      assert.equal(planB.data.sealed, true);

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

      const unisolatedProposal = await call('sn_proposal_create', {
        workspacePath: workspace,
        scopeSummary: 'Should reject workspace preview',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: path.join(workspace, 'src', 'preview.html'),
          summary: 'Inside workspace tree',
          journeys: ['Add bookmark'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      assert.equal(unisolatedProposal.isError, true);
      assert.equal((unisolatedProposal.data.error as { code: string }).code, 'PREVIEW_NOT_ISOLATED');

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

      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'bookmark-manager'), 'bookmark-manager-binary\n');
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

      const postManifestStatus = await call('sn_project_status', {
        workspacePath: workspace
      });
      assert.equal(postManifestStatus.isError, false);
      const postStatusObj = postManifestStatus.data.status as {
        deliveryManifestChangedFiles: string[];
        recordPaths: { brief: string; decisions: string; plan: string; tasks: string; previewsDir: string };
      };
      assert.deepEqual(postStatusObj.deliveryManifestChangedFiles, ['src/store/bookmarks.ts', 'src/ui/app.ts']);
      assert.equal(postStatusObj.recordPaths.brief, paths.briefPath);
      assert.equal(postStatusObj.recordPaths.previewsDir, paths.previewsDir);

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

  it('enforces per-issue retry accounting, identical-failure stops, and project-wide reopen safety caps', () => {
    const parsedDefault = parseSecondnatureMarkdown(
      ['# SECONDNATURE.md', '## Structural Limits', '- Max project reopens: 8'].join('\n')
    );
    assert.equal(parsedDefault.structuralLimits.maxProjectReopens, 8);
    const parsedAlias = parseSecondnatureMarkdown(
      ['# SECONDNATURE.md', '- Project reopen cap: 99'].join('\n')
    );
    assert.equal(parsedAlias.structuralLimits.maxProjectReopens, 15);
    const mergedLimits = mergeStructuralLimits(parsedDefault.structuralLimits, {
      maxProjectReopens: 20
    });
    assert.equal(mergedLimits.maxProjectReopens, 15);

    const bootstrapProject = (
      workspace: string,
      dataRoot: string,
      tickets: Array<{
        id: string;
        title: string;
        description: string;
        discipline: string;
        ownedPaths: string[];
        acceptanceCriteria: string[];
      }>
    ): void => {
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build parser and interactive view',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Deliver reliable behavior' }],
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
        tickets: tickets.map((t) => ({
          ...t,
          requirementIds: ['REQ-01']
        })),
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Build',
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
    };

    const projectA = makeTempDirs();
    try {
      bootstrapProject(projectA.workspace, projectA.dataRoot, [
        {
          id: 'T-1',
          title: 'Parser',
          description: 'CSV parser',
          discipline: 'backend',
          ownedPaths: ['src/parser.ts'],
          acceptanceCriteria: ['Handles quoted commas']
        },
        {
          id: 'T-2',
          title: 'Serializer',
          description: 'CSV serializer',
          discipline: 'backend',
          ownedPaths: ['src/serializer.ts'],
          acceptanceCriteria: ['Escapes embedded quotes']
        }
      ]);

      const attempt1 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot: projectA.dataRoot
      });
      ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        leaseId: (attempt1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot: projectA.dataRoot
      });

      const qa1 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        workerId: 'qa_1',
        role: 'qa',
        dataRoot: projectA.dataRoot
      });
      const rej1 = ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        leaseId: (qa1.lease as { leaseId: string }).leaseId,
        workerId: 'qa_1',
        targetStatus: 'REJECTED',
        summary: 'Quoted comma breaks row split',
        evidence: 'Input "a,b",c returned 3 fields',
        failureSignature: 'quoted_comma_split',
        dataRoot: projectA.dataRoot
      });
      assert.equal(rej1.status, 'REJECTED');
      assert.equal(rej1.issueKey, 'quoted_comma_split');
      assert.equal(rej1.perIssueAttempts, 1);
      assert.equal(rej1.attemptCount, 1);
      assert.equal(rej1.totalProjectReopens, 0);
      assert.equal(rej1.totalQaRejections, 1);
      assert.equal(rej1.maxProjectReopens, 3);
      assert.equal(rej1.escalated, false);
      assert.equal(rej1.stopReason, null);

      const attempt2 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        workerId: 'dev_2',
        role: 'specialist',
        dataRoot: projectA.dataRoot
      });
      ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        leaseId: (attempt2.lease as { leaseId: string }).leaseId,
        workerId: 'dev_2',
        targetStatus: 'IN_QA',
        dataRoot: projectA.dataRoot
      });

      const qa2 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        workerId: 'qa_2',
        role: 'qa',
        dataRoot: projectA.dataRoot
      });
      const rej2 = ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        leaseId: (qa2.lease as { leaseId: string }).leaseId,
        workerId: 'qa_2',
        targetStatus: 'REJECTED',
        summary: 'Quoted comma breaks row split',
        evidence: 'Input "a,b",c returned 3 fields',
        failureSignature: 'quoted_comma_split',
        dataRoot: projectA.dataRoot
      });
      assert.equal(rej2.status, 'ESCALATED');
      assert.equal(rej2.perIssueAttempts, 2);
      assert.equal(rej2.totalProjectReopens, 0);
      assert.equal(rej2.totalQaRejections, 2);
      assert.equal(rej2.escalated, true);
      assert.equal(rej2.stopReason, 'repeated_identical_failure');
      assert.equal(rej2.reason, 'repeated_identical_failure');

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: projectA.workspace,
            ticketId: 'T-1',
            workerId: 'dev_3',
            role: 'specialist',
            dataRoot: projectA.dataRoot
          }),
        'TICKET_ESCALATED'
      );

      projectStatus({
        workspacePath: projectA.workspace,
        pausePhase: 'STOPPED_LIMIT',
        dataRoot: projectA.dataRoot
      });
      assertErrorCode(
        () =>
          projectStatus({
            workspacePath: projectA.workspace,
            unblockTicketId: 'T-1',
            humanApprovalNote: '   ',
            dataRoot: projectA.dataRoot
          }),
        'HUMAN_APPROVAL_REQUIRED'
      );
      assertErrorCode(
        () =>
          projectStatus({
            workspacePath: projectA.workspace,
            unblockTicketId: 'T-2',
            humanApprovalNote: 'Not escalated yet',
            dataRoot: projectA.dataRoot
          }),
        'TICKET_NOT_ESCALATED'
      );
      const unblockedRes = projectStatus({
        workspacePath: projectA.workspace,
        unblockTicketId: 'T-1',
        humanApprovalNote: 'Human verified parser approach; allow a fresh retry cycle.',
        dataRoot: projectA.dataRoot
      });
      assert.equal(unblockedRes.unblockedTicketId, 'T-1');
      assert.equal((unblockedRes.status as { phase: string }).phase, 'IMPLEMENTING');
      const projectAPaths = getProjectPaths(projectA.workspace, projectA.dataRoot);
      assert.ok(
        fs
          .readFileSync(projectAPaths.decisionsPath, 'utf8')
          .includes('Human verified parser approach; allow a fresh retry cycle.')
      );

      const postUnblockClaim = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        workerId: 'dev_3',
        role: 'specialist',
        dataRoot: projectA.dataRoot
      });
      ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        leaseId: (postUnblockClaim.lease as { leaseId: string }).leaseId,
        workerId: 'dev_3',
        targetStatus: 'IN_QA',
        dataRoot: projectA.dataRoot
      });
      const postUnblockQa = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        workerId: 'qa_3',
        role: 'qa',
        dataRoot: projectA.dataRoot
      });
      const postUnblockAccept = ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-1',
        leaseId: (postUnblockQa.lease as { leaseId: string }).leaseId,
        workerId: 'qa_3',
        targetStatus: 'ACCEPTED',
        dataRoot: projectA.dataRoot
      });
      assert.equal(postUnblockAccept.status, 'ACCEPTED');

      const t2Init = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        workerId: 'dev_t2_0',
        role: 'specialist',
        dataRoot: projectA.dataRoot
      });
      ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        leaseId: (t2Init.lease as { leaseId: string }).leaseId,
        workerId: 'dev_t2_0',
        targetStatus: 'IN_QA',
        dataRoot: projectA.dataRoot
      });
      const t2Qa1 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        workerId: 'qa_t2_1',
        role: 'qa',
        dataRoot: projectA.dataRoot
      });
      const t2Rej1 = ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        leaseId: (t2Qa1.lease as { leaseId: string }).leaseId,
        workerId: 'qa_t2_1',
        targetStatus: 'REJECTED',
        summary: 'Missing quote escaping',
        evidence: 'Double quotes unescaped in column 2',
        issueId: 'Issue-CSV-Serializer',
        failureSignature: 'serializer_quote_bug',
        dataRoot: projectA.dataRoot
      });
      assert.equal(t2Rej1.status, 'REJECTED');
      assert.equal(t2Rej1.issueKey, 'issue-csv-serializer');
      assert.equal(t2Rej1.perIssueAttempts, 1);
      assert.equal(t2Rej1.attemptCount, 1);
      assert.equal(t2Rej1.totalProjectReopens, 0);
      assert.equal(t2Rej1.totalQaRejections, 3);
      assert.equal(t2Rej1.escalated, false);

      const t2Fix1 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        workerId: 'dev_t2_1',
        role: 'specialist',
        dataRoot: projectA.dataRoot
      });
      ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        leaseId: (t2Fix1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_t2_1',
        targetStatus: 'IN_QA',
        dataRoot: projectA.dataRoot
      });
      const t2Qa2 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        workerId: 'qa_t2_2',
        role: 'qa',
        dataRoot: projectA.dataRoot
      });
      const t2Rej2 = ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        leaseId: (t2Qa2.lease as { leaseId: string }).leaseId,
        workerId: 'qa_t2_2',
        targetStatus: 'REJECTED',
        summary: 'Escaped quotes work, but trailing CRLF stripped',
        evidence: 'CRLF row endings collapsed to LF',
        issueId: 'issue-csv-serializer',
        failureSignature: 'serializer_quote_bug',
        dataRoot: projectA.dataRoot
      });
      assert.equal(t2Rej2.status, 'REJECTED');
      assert.equal(t2Rej2.issueKey, 'issue-csv-serializer');
      assert.equal(t2Rej2.perIssueAttempts, 2);
      assert.equal(t2Rej2.attemptCount, 2);
      assert.equal(t2Rej2.totalProjectReopens, 0);
      assert.equal(t2Rej2.totalQaRejections, 4);
      assert.equal(t2Rej2.escalated, false);

      const t2Fix2 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        workerId: 'dev_t2_2',
        role: 'specialist',
        dataRoot: projectA.dataRoot
      });
      ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        leaseId: (t2Fix2.lease as { leaseId: string }).leaseId,
        workerId: 'dev_t2_2',
        targetStatus: 'IN_QA',
        dataRoot: projectA.dataRoot
      });
      const t2Qa3 = ticketClaim({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        workerId: 'qa_t2_3',
        role: 'qa',
        dataRoot: projectA.dataRoot
      });
      const t2Rej3 = ticketTransition({
        workspacePath: projectA.workspace,
        ticketId: 'T-2',
        leaseId: (t2Qa3.lease as { leaseId: string }).leaseId,
        workerId: 'qa_t2_3',
        targetStatus: 'REJECTED',
        summary: 'Empty trailing field dropped',
        evidence: 'Row "a," serialized as "a"',
        issueId: 'issue-csv-serializer',
        failureSignature: 'empty_trailing_field',
        dataRoot: projectA.dataRoot
      });
      assert.equal(t2Rej3.status, 'ESCALATED');
      assert.equal(t2Rej3.issueKey, 'issue-csv-serializer');
      assert.equal(t2Rej3.perIssueAttempts, 3);
      assert.equal(t2Rej3.attemptCount, 3);
      assert.equal(t2Rej3.totalProjectReopens, 0);
      assert.equal(t2Rej3.totalQaRejections, 5);
      assert.equal(t2Rej3.escalated, true);
      assert.equal(t2Rej3.stopReason, 'max_correction_attempts_reached');
      assert.equal(t2Rej3.reason, 'max_correction_attempts_reached');
      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: projectA.workspace,
            ticketId: 'T-2',
            workerId: 'dev_t2_3',
            role: 'specialist',
            dataRoot: projectA.dataRoot
          }),
        'TICKET_ESCALATED'
      );
    } finally {
      projectA.cleanup();
    }

    const projectB = makeTempDirs();
    try {
      bootstrapProject(projectB.workspace, projectB.dataRoot, [
        {
          id: 'T-UI',
          title: 'Bookmark UI',
          description: 'Interactive bookmark interface',
          discipline: 'ui',
          ownedPaths: ['src/ui.ts'],
          acceptanceCriteria: ['Renders cleanly without crashes and meets WCAG AA']
        }
      ]);

      const runUiPass = (devId: string, qaId: string, intId: string): void => {
        const claim = ticketClaim({
          workspacePath: projectB.workspace,
          ticketId: 'T-UI',
          workerId: devId,
          role: 'specialist',
          dataRoot: projectB.dataRoot
        });
        ticketTransition({
          workspacePath: projectB.workspace,
          ticketId: 'T-UI',
          leaseId: (claim.lease as { leaseId: string }).leaseId,
          workerId: devId,
          targetStatus: 'IN_QA',
          dataRoot: projectB.dataRoot
        });
        const qa = ticketClaim({
          workspacePath: projectB.workspace,
          ticketId: 'T-UI',
          workerId: qaId,
          role: 'qa',
          dataRoot: projectB.dataRoot
        });
        ticketTransition({
          workspacePath: projectB.workspace,
          ticketId: 'T-UI',
          leaseId: (qa.lease as { leaseId: string }).leaseId,
          workerId: qaId,
          targetStatus: 'ACCEPTED',
          dataRoot: projectB.dataRoot
        });
        const integ = ticketClaim({
          workspacePath: projectB.workspace,
          ticketId: 'T-UI',
          workerId: intId,
          role: 'integrator',
          dataRoot: projectB.dataRoot
        });
        ticketTransition({
          workspacePath: projectB.workspace,
          ticketId: 'T-UI',
          leaseId: (integ.lease as { leaseId: string }).leaseId,
          workerId: intId,
          targetStatus: 'INTEGRATED',
          dataRoot: projectB.dataRoot
        });
      };

      runUiPass('dev_ui_0', 'qa_ui_0', 'int_ui_0');
      const reopenCrash = ticketTransition({
        workspacePath: projectB.workspace,
        ticketId: 'T-UI',
        workerId: 'e2e_1',
        targetStatus: 'REOPENED',
        summary: 'Live E2E crash on malformed URL',
        evidence: 'TypeError in row render',
        issueId: 'issue-crash',
        failureSignature: 'e2e_url_crash',
        dataRoot: projectB.dataRoot
      });
      assert.equal(reopenCrash.status, 'REOPENED');
      assert.equal(reopenCrash.issueKey, 'issue-crash');
      assert.equal(reopenCrash.perIssueAttempts, 1);
      assert.equal(reopenCrash.attemptCount, 1);
      assert.equal(reopenCrash.totalProjectReopens, 1);
      assert.equal(reopenCrash.maxProjectReopens, 3);
      assert.equal(reopenCrash.escalated, false);

      runUiPass('dev_ui_1', 'qa_ui_1', 'int_ui_1');
      const reopenContrast = ticketTransition({
        workspacePath: projectB.workspace,
        ticketId: 'T-UI',
        workerId: 'visual_1',
        targetStatus: 'REOPENED',
        summary: 'Search input border contrast below 3:1',
        evidence: 'Measured 2.1:1 on light surface',
        issueId: 'issue-contrast',
        failureSignature: 'visual_contrast_polish',
        dataRoot: projectB.dataRoot
      });
      assert.equal(reopenContrast.status, 'REOPENED');
      assert.equal(reopenContrast.issueKey, 'issue-contrast');
      assert.equal(reopenContrast.perIssueAttempts, 1);
      assert.equal(reopenContrast.attemptCount, 2);
      assert.equal(reopenContrast.totalProjectReopens, 2);
      assert.equal(reopenContrast.escalated, false);

      runUiPass('dev_ui_2', 'qa_ui_2', 'int_ui_2');
      const reopenContrastSecond = ticketTransition({
        workspacePath: projectB.workspace,
        ticketId: 'T-UI',
        workerId: 'visual_2',
        targetStatus: 'REOPENED',
        summary: 'Secondary tag pill contrast below 4.5:1 on hover',
        evidence: 'Measured 3.8:1 on hover pill',
        issueId: 'issue-contrast',
        failureSignature: 'visual_contrast_hover_pill',
        dataRoot: projectB.dataRoot
      });
      assert.equal(reopenContrastSecond.status, 'REOPENED');
      assert.equal(reopenContrastSecond.issueKey, 'issue-contrast');
      assert.equal(reopenContrastSecond.perIssueAttempts, 2);
      assert.equal(reopenContrastSecond.attemptCount, 3);
      assert.equal(reopenContrastSecond.totalProjectReopens, 3);
      assert.equal(reopenContrastSecond.escalated, false);

      const midStatus = projectStatus({
        workspacePath: projectB.workspace,
        dataRoot: projectB.dataRoot
      }).status as {
        config: { structuralLimits: { maxProjectReopens: number } };
        tickets: { totalProjectReopens: number; maxProjectReopens: number };
      };
      assert.equal(midStatus.config.structuralLimits.maxProjectReopens, 3);
      assert.equal(midStatus.tickets.totalProjectReopens, 3);
      assert.equal(midStatus.tickets.maxProjectReopens, 3);

      runUiPass('dev_ui_3', 'qa_ui_3', 'int_ui_3');
      const reopen4 = ticketTransition({
        workspacePath: projectB.workspace,
        ticketId: 'T-UI',
        workerId: 'review_1',
        targetStatus: 'REOPENED',
        summary: 'Empty filter banner overlaps sticky header',
        evidence: 'Sticky header overlapped empty filter state by 8px',
        issueId: 'issue-sticky-overlap',
        failureSignature: 'empty_banner_sticky_overlap',
        dataRoot: projectB.dataRoot
      });
      assert.equal(reopen4.status, 'ESCALATED');
      assert.equal(reopen4.issueKey, 'issue-sticky-overlap');
      assert.equal(reopen4.perIssueAttempts, 1);
      assert.equal(reopen4.attemptCount, 4);
      assert.equal(reopen4.totalProjectReopens, 4);
      assert.equal(reopen4.maxProjectReopens, 3);
      assert.equal(reopen4.escalated, true);
      assert.equal(reopen4.stopReason, 'max_project_reopens_reached');
      assert.equal(reopen4.reason, 'max_project_reopens_reached');

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: projectB.workspace,
            ticketId: 'T-UI',
            workerId: 'dev_ui_4',
            role: 'specialist',
            dataRoot: projectB.dataRoot
          }),
        'TICKET_ESCALATED'
      );
    } finally {
      projectB.cleanup();
    }

    const legacyProject = makeTempDirs();
    try {
      bootstrapProject(legacyProject.workspace, legacyProject.dataRoot, [
        {
          id: 'T-LEGACY',
          title: 'Legacy ticket',
          description: 'Simulate pre-upgrade tasks.json',
          discipline: 'backend',
          ownedPaths: ['src/legacy.ts'],
          acceptanceCriteria: ['Works']
        }
      ]);
      const c = ticketClaim({
        workspacePath: legacyProject.workspace,
        ticketId: 'T-LEGACY',
        workerId: 'dev_l1',
        role: 'specialist',
        dataRoot: legacyProject.dataRoot
      });
      ticketTransition({
        workspacePath: legacyProject.workspace,
        ticketId: 'T-LEGACY',
        leaseId: (c.lease as { leaseId: string }).leaseId,
        workerId: 'dev_l1',
        targetStatus: 'IN_QA',
        dataRoot: legacyProject.dataRoot
      });
      const q = ticketClaim({
        workspacePath: legacyProject.workspace,
        ticketId: 'T-LEGACY',
        workerId: 'qa_l1',
        role: 'qa',
        dataRoot: legacyProject.dataRoot
      });
      ticketTransition({
        workspacePath: legacyProject.workspace,
        ticketId: 'T-LEGACY',
        leaseId: (q.lease as { leaseId: string }).leaseId,
        workerId: 'qa_l1',
        targetStatus: 'ACCEPTED',
        dataRoot: legacyProject.dataRoot
      });

      const paths = getProjectPaths(legacyProject.workspace, legacyProject.dataRoot);
      const rawJson = JSON.parse(fs.readFileSync(paths.tasksPath, 'utf8')) as Record<string, unknown>;
      delete rawJson.totalProjectReopens;
      const rawConfig = rawJson.config as { structuralLimits: Record<string, unknown> };
      delete rawConfig.structuralLimits.maxProjectReopens;
      const rawTickets = rawJson.tickets as Array<Record<string, unknown>>;
      delete rawTickets[0]?.issueAttempts;
      fs.writeFileSync(paths.tasksPath, JSON.stringify(rawJson, null, 2));

      const legacyStatus = projectStatus({
        workspacePath: legacyProject.workspace,
        dataRoot: legacyProject.dataRoot
      }).status as {
        tickets: { totalProjectReopens: number; maxProjectReopens: number };
      };
      assert.equal(legacyStatus.tickets.totalProjectReopens, 0);
      assert.equal(legacyStatus.tickets.maxProjectReopens, 3);

      const legacyReopen = ticketTransition({
        workspacePath: legacyProject.workspace,
        ticketId: 'T-LEGACY',
        workerId: 'reviewer_l1',
        targetStatus: 'REOPENED',
        summary: 'Legacy reopen check',
        evidence: 'Verified defaults on upgraded state',
        issueId: 'issue-legacy',
        failureSignature: 'legacy_sig_1',
        dataRoot: legacyProject.dataRoot
      });
      assert.equal(legacyReopen.status, 'REOPENED');
      assert.equal(legacyReopen.perIssueAttempts, 1);
      assert.equal(legacyReopen.totalProjectReopens, 1);
      assert.equal(legacyReopen.maxProjectReopens, 3);
    } finally {
      legacyProject.cleanup();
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

  it('supports seamless standalone-to-full_build upgrades and atomic startNewRun archiving', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const researchInit = projectInit({
        workspacePath: workspace,
        originalRequest: 'Research local-first encryption libraries for desktop apps.',
        assignmentType: 'research',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Compare audited encryption options' }],
        dataRoot
      });
      assert.equal(researchInit.existing, false);
      const researchStatus = researchInit.status as {
        assignmentType: string;
        hasUi: boolean;
        recordPaths: { previewsDir: string };
      };
      assert.equal(researchStatus.assignmentType, 'research');
      assert.equal(researchStatus.hasUi, false);
      assert.ok(fs.existsSync(researchStatus.recordPaths.previewsDir));

      recordResearch({
        workspacePath: workspace,
        topic: 'WebCrypto AES-GCM',
        conclusion: 'WebCrypto AES-GCM is built-in and needs zero native dependencies.',
        sources: [{ url: 'https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto' }],
        dataRoot
      });

      const upgraded = projectInit({
        workspacePath: workspace,
        originalRequest: 'Build an encrypted local vault app with search UI.',
        assignmentType: 'full_build',
        hasUi: true,
        initialRequirements: [{ text: 'Encrypt entries locally with WebCrypto AES-GCM' }],
        dataRoot
      });
      assert.equal(upgraded.existing, true);
      assert.equal(upgraded.upgraded, true);
      assert.deepEqual(upgraded.upgradedFrom, { assignmentType: 'research', hasUi: false });
      const upgradedStatus = upgraded.status as {
        assignmentType: string;
        hasUi: boolean;
        originalRequest: string;
        researchCount: number;
        decisionsCount: number;
        requirementsCount: number;
      };
      assert.equal(upgradedStatus.assignmentType, 'full_build');
      assert.equal(upgradedStatus.hasUi, true);
      assert.equal(upgradedStatus.originalRequest, 'Build an encrypted local vault app with search UI.');
      assert.equal(upgradedStatus.researchCount, 1);
      assert.equal(upgradedStatus.decisionsCount, 1);
      assert.equal(upgradedStatus.requirementsCount, 2);

      const paths = getProjectPaths(workspace, dataRoot);
      const decisionsDoc = fs.readFileSync(paths.decisionsPath, 'utf8');
      assert.ok(decisionsDoc.includes('WebCrypto AES-GCM'));
      assert.ok(decisionsDoc.includes('Research local-first encryption libraries for desktop apps.'));

      const state = loadProjectState(paths);
      assert.ok(state);
      state.phase = 'VERIFIED';
      saveProjectState(paths, state);
      fs.writeFileSync(path.join(paths.previewsDir, 'vault-preview.html'), '<!doctype html><html></html>');

      const completedHint = projectInit({
        workspacePath: workspace,
        originalRequest: 'Now build a brand-new habit tracker in this workspace.',
        assignmentType: 'full_build',
        hasUi: true,
        dataRoot
      });
      assert.equal(completedHint.existing, true);
      assert.equal(completedHint.completedPriorRun, true);
      assert.ok(typeof completedHint.hint === 'string' && completedHint.hint.includes('startNewRun: true'));
      assert.equal(
        (completedHint.status as { originalRequest: string }).originalRequest,
        'Build an encrypted local vault app with search UI.'
      );

      const freshRun = projectInit({
        workspacePath: workspace,
        originalRequest: 'Now build a brand-new habit tracker in this workspace.',
        assignmentType: 'full_build',
        hasUi: true,
        startNewRun: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Track daily streaks' }],
        dataRoot
      });
      assert.equal(freshRun.existing, false);
      const archivedPath = freshRun.archivedPreviousRunPath as string;
      assert.ok(typeof archivedPath === 'string' && archivedPath.startsWith(paths.runsDir));
      assert.ok(fs.existsSync(path.join(archivedPath, 'brief.md')));
      assert.ok(fs.existsSync(path.join(archivedPath, 'decisions.md')));
      assert.ok(fs.existsSync(path.join(archivedPath, 'plan.md')));
      assert.ok(fs.existsSync(path.join(archivedPath, 'tasks.json')));
      assert.ok(fs.existsSync(path.join(archivedPath, 'previews', 'vault-preview.html')));
      assert.ok(!fs.existsSync(path.join(paths.previewsDir, 'vault-preview.html')));

      const freshStatus = freshRun.status as {
        phase: string;
        originalRequest: string;
        researchCount: number;
        decisionsCount: number;
        requirementsCount: number;
      };
      assert.equal(freshStatus.phase, 'REQUESTED');
      assert.equal(freshStatus.originalRequest, 'Now build a brand-new habit tracker in this workspace.');
      assert.equal(freshStatus.researchCount, 0);
      assert.equal(freshStatus.decisionsCount, 0);
      assert.equal(freshStatus.requirementsCount, 1);
    } finally {
      cleanup();
    }
  });

  it('releases sibling integrator leases automatically when an integrator reopens a ticket', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build two independent modules',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Deliver modules A and B' }],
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
            title: 'Module A',
            description: 'First module',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/a.ts'],
            acceptanceCriteria: ['Works']
          },
          {
            id: 'T-2',
            title: 'Module B',
            description: 'Second module',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/b.ts'],
            acceptanceCriteria: ['Works']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Two modules',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline',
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

      for (const tid of ['T-1', 'T-2']) {
        const sc = ticketClaim({
          workspacePath: workspace,
          ticketId: tid,
          workerId: `dev_${tid}`,
          role: 'specialist',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId: tid,
          leaseId: (sc.lease as { leaseId: string }).leaseId,
          workerId: `dev_${tid}`,
          targetStatus: 'IN_QA',
          dataRoot
        });
        const qc = ticketClaim({
          workspacePath: workspace,
          ticketId: tid,
          workerId: `qa_${tid}`,
          role: 'qa',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId: tid,
          leaseId: (qc.lease as { leaseId: string }).leaseId,
          workerId: `qa_${tid}`,
          targetStatus: 'ACCEPTED',
          dataRoot
        });
      }

      const ic1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'integrator_batch',
        role: 'integrator',
        dataRoot
      });
      const ic2 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'integrator_batch',
        role: 'integrator',
        dataRoot
      });
      const lease1 = (ic1.lease as { leaseId: string }).leaseId;
      const lease2 = (ic2.lease as { leaseId: string }).leaseId;

      const reopenRes = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: lease1,
        workerId: 'integrator_batch',
        targetStatus: 'REOPENED',
        summary: 'Module A export mismatches Module B import',
        evidence: 'TypeScript build failed on missing export',
        issueId: 'integration-export',
        failureSignature: 'missing_export_a',
        dataRoot
      });
      assert.equal(reopenRes.status, 'REOPENED');
      assert.deepEqual(reopenRes.releasedSiblingLeases, [{ ticketId: 'T-2', leaseId: lease2 }]);

      const reClaimT2 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'integrator_next',
        role: 'integrator',
        dataRoot
      });
      assert.ok((reClaimT2.lease as { leaseId: string }).leaseId);
    } finally {
      cleanup();
    }
  });

  it('registers read-only MCP reference resources when PLUGIN_ROOT is set', async () => {
    const { dataRoot, cleanup } = makeTempDirs();
    const pluginRoot = path.join(dataRoot, 'plugin-root');
    const refsDir = path.join(pluginRoot, 'skills', 'secondnature', 'references');
    fs.mkdirSync(path.join(refsDir, 'rubrics'), { recursive: true });
    fs.mkdirSync(path.join(refsDir, 'templates'), { recursive: true });
    const rubricText = '# Visual Rubric\n7 dimensions.\n';
    const previewHtml = '<!doctype html><html><body>preview-shell</body></html>\n';
    const configMd = '# SECONDNATURE.md\n- Independent plans: always require\n';
    fs.writeFileSync(path.join(refsDir, 'rubrics', 'visual-ux-rubric.md'), rubricText);
    fs.writeFileSync(path.join(refsDir, 'templates', 'preview-shell.html'), previewHtml);
    fs.writeFileSync(path.join(refsDir, 'templates', 'SECONDNATURE.md'), configMd);

    const cliPath = path.resolve(import.meta.dirname, '../../dist/cli.js');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, '--data-dir', dataRoot],
      env: { ...process.env, PLUGIN_ROOT: pluginRoot },
      stderr: 'pipe'
    });
    const client = new Client({ name: 'sn-resource-client', version: '0.1.0' });

    try {
      await client.connect(transport);
      const listed = await client.listResources();
      const uris = listed.resources.map((r) => r.uri).sort();
      assert.deepEqual(uris, [
        'secondnature://references/preview-shell',
        'secondnature://references/secondnature-config',
        'secondnature://references/visual-ux-rubric'
      ]);

      const readRubric = await client.readResource({ uri: 'secondnature://references/visual-ux-rubric' });
      const firstRubric = readRubric.contents[0] as { text?: string; mimeType?: string } | undefined;
      assert.equal(firstRubric?.mimeType, 'text/markdown');
      assert.equal(firstRubric?.text, rubricText);

      const readPreview = await client.readResource({ uri: 'secondnature://references/preview-shell' });
      const firstPreview = readPreview.contents[0] as { text?: string; mimeType?: string } | undefined;
      assert.equal(firstPreview?.mimeType, 'text/html');
      assert.equal(firstPreview?.text, previewHtml);

      const readConfig = await client.readResource({ uri: 'secondnature://references/secondnature-config' });
      const firstConfig = readConfig.contents[0] as { text?: string; mimeType?: string } | undefined;
      assert.equal(firstConfig?.mimeType, 'text/markdown');
      assert.equal(firstConfig?.text, configMd);
    } finally {
      await client.close();
      cleanup();
    }
  });

  it('uses diff-only scanning on pre-existing tracked files, respects 0-commit baselines, and avoids syntax false positives', () => {
    const { workspace, cleanup } = makeTempDirs();
    try {
      const cssFile = path.join(workspace, 'styles.css');
      fs.writeFileSync(
        cssFile,
        [
          '.hero { background-image: url(https://cdn.example.com/bg.png); }',
          '.card { background-image: url(//cdn.example.com/card.png); }',
          '/* stray css comment */'
        ].join('\n')
      );
      const cssViolations = scanFileForComments(cssFile, 'styles.css');
      assert.equal(cssViolations.length, 1);
      assert.equal(cssViolations[0]?.line, 3);

      const tsxFile = path.join(workspace, 'Page.tsx');
      fs.writeFileSync(
        tsxFile,
        [
          'export function Page() {',
          '  return (',
          '    <section>',
          '      <p>https://example.com/docs</p>',
          '      <p>http://example.org</p>',
          '      <div>ok</div> // stray jsx comment',
          '    </section>',
          '  );',
          '}'
        ].join('\n')
      );
      const tsxViolations = scanFileForComments(tsxFile, 'Page.tsx');
      assert.equal(tsxViolations.length, 1);
      assert.equal(tsxViolations[0]?.line, 6);

      const shFile = path.join(workspace, 'deploy.sh');
      fs.writeFileSync(
        shFile,
        [
          '#!/usr/bin/env bash',
          'arr=(one two)',
          'echo $#',
          'echo ${#arr[@]}',
          'echo https://example.com#anchor',
          '# stray shell comment',
          'echo done # trailing shell comment'
        ].join('\n')
      );
      const shViolations = scanFileForComments(shFile, 'deploy.sh');
      assert.deepEqual(
        shViolations.map((v) => v.line),
        [6, 7]
      );

      const ymlFile = path.join(workspace, 'config.yaml');
      fs.writeFileSync(
        ymlFile,
        [
          'docs: https://example.com#section',
          'title: "color #fff"',
          '  # stray yaml comment'
        ].join('\n')
      );
      const ymlViolations = scanFileForComments(ymlFile, 'config.yaml');
      assert.deepEqual(
        ymlViolations.map((v) => v.line),
        [3]
      );

      const htmlFile = path.join(workspace, 'app.html');
      fs.writeFileSync(
        htmlFile,
        [
          '<!doctype html>',
          '<html>',
          '<head>',
          '  <!-- stray html comment -->',
          '  <style>',
          '    body { background: url(https://example.com/bg.png); }',
          '    /* stray inline css comment */',
          '  </style>',
          '</head>',
          '<body>',
          '  <script type="application/json">{"url":"https://example.com"}</script>',
          '  <script>',
          '    const endpoint = "https://example.com/api";',
          '    // stray inline js comment',
          '  </script>',
          '</body>',
          '</html>'
        ].join('\n')
      );
      const htmlViolations = scanFileForComments(htmlFile, 'app.html');
      assert.deepEqual(
        htmlViolations.map((v) => v.line),
        [4, 7, 14]
      );

      const gitRepo = makeTempDirs();
      try {
        const runGit = (args: string[]): void => {
          execFileSync('git', args, {
            cwd: gitRepo.workspace,
            stdio: 'ignore',
            env: {
              ...process.env,
              GIT_AUTHOR_NAME: 'Test',
              GIT_AUTHOR_EMAIL: 'test@example.com',
              GIT_COMMITTER_NAME: 'Test',
              GIT_COMMITTER_EMAIL: 'test@example.com'
            }
          });
        };

        runGit(['init']);
        fs.mkdirSync(path.join(gitRepo.workspace, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'legacy.ts'),
          ['// legacy comment 1', '// legacy comment 2', 'export const a = 1;'].join('\n') + '\n'
        );

        const zeroCommitBaseline = captureGitBaseline(gitRepo.workspace);
        assert.equal(zeroCommitBaseline.isGitRepo, true);
        assert.equal(zeroCommitBaseline.headCommit, undefined);

        fs.writeFileSync(path.join(gitRepo.workspace, 'src', 'clean-new.ts'), 'export const b = 2;\n');
        const zeroCommitClean = runHygieneScan(
          gitRepo.workspace,
          zeroCommitBaseline,
          'none',
          512,
          ['src'],
          true
        );
        assert.equal(zeroCommitClean.passed, true);
        assert.deepEqual(zeroCommitClean.commentViolations, []);

        runGit(['add', 'src/legacy.ts']);
        runGit(['commit', '-m', 'Initial commit']);
        fs.unlinkSync(path.join(gitRepo.workspace, 'src', 'clean-new.ts'));

        const committedBaseline = captureGitBaseline(gitRepo.workspace);
        assert.ok(committedBaseline.headCommit);

        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'legacy.ts'),
          ['// legacy comment 1', '// legacy comment 2', 'export const a = 1;', 'export const c = 3;'].join('\n') +
            '\n'
        );
        const cleanEditReport = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/legacy.ts'],
          true
        );
        assert.equal(cleanEditReport.passed, true);
        assert.deepEqual(cleanEditReport.commentViolations, []);

        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'legacy.ts'),
          [
            '// legacy comment 1',
            '// legacy comment 2',
            'export const a = 1;',
            'export const c = 3;',
            '// newly added comment'
          ].join('\n') + '\n'
        );
        const dirtyUnstaged = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/legacy.ts'],
          true
        );
        assert.equal(dirtyUnstaged.passed, false);
        assert.deepEqual(
          dirtyUnstaged.commentViolations.map((v) => v.line),
          [5]
        );

        runGit(['add', 'src/legacy.ts']);
        const dirtyStaged = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/legacy.ts'],
          true
        );
        assert.equal(dirtyStaged.passed, false);
        assert.deepEqual(
          dirtyStaged.commentViolations.map((v) => v.line),
          [5]
        );

        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'brand-new.ts'),
          ['// brand new comment', 'export const d = 4;'].join('\n') + '\n'
        );
        const brandNewReport = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/brand-new.ts'],
          true
        );
        assert.equal(brandNewReport.passed, false);
        assert.deepEqual(
          brandNewReport.commentViolations.map((v) => v.line),
          [1]
        );
      } finally {
        gitRepo.cleanup();
      }
    } finally {
      cleanup();
    }
  });

  it('parses SECONDNATURE.md boolean policy negations accurately', () => {
    const negated = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Do not skip independent plans',
        '- Never skip interactive preview'
      ].join('\n')
    );
    assert.equal(negated.requireIndependentPlans, true);
    assert.equal(negated.requireVisualPreview, true);

    const keyNegated = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Skip independent plans: false',
        '- Disable visual preview: no'
      ].join('\n')
    );
    assert.equal(keyNegated.requireIndependentPlans, true);
    assert.equal(keyNegated.requireVisualPreview, true);

    const skipped = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Skip independent plans',
        '- Interactive preview: not required'
      ].join('\n')
    );
    assert.equal(skipped.requireIndependentPlans, false);
    assert.equal(skipped.requireVisualPreview, false);

    const doNotRequire = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Do not require independent plans',
        '- Disable visual preview: true'
      ].join('\n')
    );
    assert.equal(doNotRequire.requireIndependentPlans, false);
    assert.equal(doNotRequire.requireVisualPreview, false);
  });

  it('keeps FINAL_REVIEW on blocking review verdicts and supports batched verification waves', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const previewFile = path.join(dataRoot, 'preview-wave.html');
      fs.writeFileSync(previewFile, '<!doctype html><html><body><h1>Wave Preview</h1></body></html>');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build a clean timer web app',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Render and control countdown timer' }],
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
        rationale: 'Simple',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Timer UI',
            description: 'Timer interface and state',
            discipline: 'ui',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/timer.ts'],
            acceptanceCriteria: ['Counts down cleanly']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Timer UI',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Interactive timer prototype',
          journeys: ['Start timer'],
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
      fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'src', 'timer.ts'), 'export const initialSeconds = 60;\n');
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
      const i1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'int_1',
        role: 'integrator',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (i1.lease as { leaseId: string }).leaseId,
        workerId: 'int_1',
        targetStatus: 'INTEGRATED',
        dataRoot
      });

      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'timer.js'), 'export const timerBuilt = true;\n');
      const rev1 = 'rev-wave-001';
      const manifestRes = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev1,
          changedFiles: ['src/timer.ts'],
          artifactPaths: ['dist/timer.js'],
          environment: 'local'
        },
        dataRoot
      });
      assert.equal(manifestRes.phase, 'TESTING');

      const earlyVisual = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_early',
          revisionId: rev1,
          surface: 'Desktop browser',
          applicable: true,
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: false,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          },
          findings: ['Muted button contrast below 4.5:1']
        },
        dataRoot
      });
      assert.equal(earlyVisual.passed, false);
      assert.equal(earlyVisual.phase, 'TESTING');

      const testsRes = verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          revisionId: rev1,
          summary: 'Timer suite passed',
          suites: [
            {
              name: 'Timer E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01'],
              passed: true,
              details: 'Start, pause, reset verified'
            }
          ]
        },
        dataRoot
      });
      assert.equal(testsRes.phase, 'FINAL_REVIEW');

      const maintainerApprove = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer',
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      assert.equal(maintainerApprove.phase, 'FINAL_REVIEW');

      const edgeBlock = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge',
          revisionId: rev1,
          verdict: 'block',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [
            {
              severity: 'blocking',
              summary: 'Negative duration input crashes interval loop',
              evidence: 'Passed -5 seconds and threw RangeError',
              resolved: false
            }
          ]
        },
        dataRoot
      });
      assert.equal(edgeBlock.bothReviewsRecorded, true);
      assert.equal(edgeBlock.phase, 'FINAL_REVIEW');

      const maintainerReApproveWhileEdgeBlocked = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer',
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      assert.equal(maintainerReApproveWhileEdgeBlocked.bothReviewsRecorded, true);
      assert.equal(maintainerReApproveWhileEdgeBlocked.phase, 'FINAL_REVIEW');

      const batchedVisualPass = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_wave',
          revisionId: rev1,
          surface: 'Desktop browser',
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
        },
        dataRoot
      });
      assert.equal(batchedVisualPass.passed, true);
      assert.equal(batchedVisualPass.phase, 'FINAL_REVIEW');

      const edgeApprove = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge',
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      assert.equal(edgeApprove.bothReviewsRecorded, true);
      assert.equal(edgeApprove.phase, 'FINAL_REVIEW');

      const evalRes = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(evalRes.verdict, 'VERIFIED');
      assert.equal(evalRes.phase, 'VERIFIED');
      assert.deepEqual(evalRes.unmetConditions, []);
      assert.equal(evalRes.targetedReopen, null);
    } finally {
      cleanup();
    }
  });

  it('supports scoped targeted re-verification while enforcing mandatory manifest, tests, and invalidated gate re-runs', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const previewFile = path.join(dataRoot, 'preview-targeted.html');
      fs.writeFileSync(previewFile, '<!doctype html><html><body><h1>Targeted Preview</h1></body></html>');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build a markdown note organizer with polished UI',
        hasUi: true,
        initialRequirements: [
          { id: 'REQ-01', text: 'Store notes locally' },
          { id: 'REQ-02', text: 'Provide accessible note editor UI' }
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
            title: 'Note store',
            description: 'Persistence',
            discipline: 'data',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/store.ts'],
            acceptanceCriteria: ['Saves notes']
          },
          {
            id: 'T-2',
            title: 'Note editor UI',
            description: 'UI layer',
            discipline: 'ui',
            requirementIds: ['REQ-02'],
            dependencies: ['T-1'],
            ownedPaths: ['src/editor.ts'],
            acceptanceCriteria: ['Accessible editor']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Notes app',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Note editor preview',
          journeys: ['Create note', 'Edit note'],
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

      const completeTicket = (ticketId: string, suffix: string, filePath: string, code: string): void => {
        const sc = ticketClaim({
          workspacePath: workspace,
          ticketId,
          workerId: `dev_${ticketId}_${suffix}`,
          role: 'specialist',
          dataRoot
        });
        fs.mkdirSync(path.dirname(path.join(workspace, filePath)), { recursive: true });
        fs.writeFileSync(path.join(workspace, filePath), code);
        ticketTransition({
          workspacePath: workspace,
          ticketId,
          leaseId: (sc.lease as { leaseId: string }).leaseId,
          workerId: `dev_${ticketId}_${suffix}`,
          targetStatus: 'IN_QA',
          dataRoot
        });
        const qc = ticketClaim({
          workspacePath: workspace,
          ticketId,
          workerId: `qa_${ticketId}_${suffix}`,
          role: 'qa',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId,
          leaseId: (qc.lease as { leaseId: string }).leaseId,
          workerId: `qa_${ticketId}_${suffix}`,
          targetStatus: 'ACCEPTED',
          dataRoot
        });
        const ic = ticketClaim({
          workspacePath: workspace,
          ticketId,
          workerId: `int_${ticketId}_${suffix}`,
          role: 'integrator',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId,
          leaseId: (ic.lease as { leaseId: string }).leaseId,
          workerId: `int_${ticketId}_${suffix}`,
          targetStatus: 'INTEGRATED',
          dataRoot
        });
      };

      completeTicket('T-1', '1', 'src/store.ts', 'export const storeVersion = 1;\n');
      completeTicket('T-2', '1', 'src/editor.ts', 'export const editorTheme = "light";\n');

      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'notes.js'), 'export const notesBuilt = 1;\n');
      const rev1 = 'rev-targeted-001';
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev1,
          changedFiles: ['src/store.ts', 'src/editor.ts'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          revisionId: rev1,
          summary: 'All note suites passed',
          suites: [
            {
              name: 'Notes E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Persistence and editor verified'
            }
          ]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer_1',
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge_1',
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      const failedVisual = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_1',
          revisionId: rev1,
          surface: 'Desktop browser',
          applicable: true,
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: false,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          },
          findings: ['Editor toolbar label contrast measured 3.1:1']
        },
        dataRoot
      });
      assert.equal(failedVisual.passed, false);

      const targetedReopen = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'visual_1',
        targetStatus: 'REOPENED',
        summary: 'Increase toolbar label contrast above 4.5:1',
        evidence: 'Measured 3.1:1 contrast on light background',
        issueId: 'visual-contrast',
        failureSignature: 'toolbar_contrast_low',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });
      assert.equal(targetedReopen.status, 'REOPENED');
      assert.equal(targetedReopen.reopenScope, 'targeted');
      assert.deepEqual(targetedReopen.targetedReopen, {
        priorRevisionId: rev1,
        invalidatedGates: ['visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      const midStatus = projectStatus({
        workspacePath: workspace,
        dataRoot
      }).status as {
        verification: {
          deliveryRevision: string | null;
          testsRecorded: boolean;
          maintainerReviewRecorded: boolean;
          edgeCasesReviewRecorded: boolean;
          visualQaPassed: boolean;
          targetedReopen: {
            priorRevisionId: string | null;
            invalidatedGates: string[];
            reopenedTicketIds: string[];
          } | null;
        };
      };
      assert.equal(midStatus.verification.deliveryRevision, null);
      assert.equal(midStatus.verification.testsRecorded, false);
      assert.equal(midStatus.verification.maintainerReviewRecorded, true);
      assert.equal(midStatus.verification.edgeCasesReviewRecorded, true);
      assert.equal(midStatus.verification.visualQaPassed, false);
      assert.deepEqual(midStatus.verification.targetedReopen, {
        priorRevisionId: rev1,
        invalidatedGates: ['visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      completeTicket('T-2', '2', 'src/editor.ts', 'export const editorTheme = "high-contrast";\n');

      const rev2 = 'rev-targeted-002';
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev2,
          changedFiles: ['src/editor.ts'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });

      const missingTestsEval = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(missingTestsEval.verdict, 'OPEN');
      assert.ok(
        (missingTestsEval.unmetConditions as string[]).some((c) => c.includes('End-of-phase high-value tests'))
      );

      const testsRev2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_2',
          revisionId: rev2,
          summary: 'Re-verified all note suites on rev-targeted-002',
          suites: [
            {
              name: 'Notes E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Persistence and high-contrast editor verified'
            }
          ]
        },
        dataRoot
      });
      assert.equal(testsRev2.phase, 'VISUAL_QA');

      const missingVisualEval = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(missingVisualEval.verdict, 'OPEN');
      assert.equal(missingVisualEval.phase, 'UNVERIFIED');
      assert.ok(
        (missingVisualEval.unmetConditions as string[]).some((c) => c.includes('UNVERIFIED_VISUAL'))
      );
      assert.equal((missingVisualEval.unmetConditions as string[]).length, 1);
      assert.deepEqual(missingVisualEval.targetedReopen, {
        priorRevisionId: rev1,
        invalidatedGates: ['visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      const passedVisualRev2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_2',
          revisionId: rev2,
          surface: 'Desktop browser',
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
        },
        dataRoot
      });
      assert.equal(passedVisualRev2.passed, true);

      const verifiedEval = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(verifiedEval.verdict, 'VERIFIED');
      assert.equal(verifiedEval.phase, 'VERIFIED');
      assert.deepEqual(verifiedEval.unmetConditions, []);
      assert.deepEqual(verifiedEval.targetedReopen, {
        priorRevisionId: rev1,
        invalidatedGates: ['visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      const amendRes = updateBrief({
        workspacePath: workspace,
        mode: 'amend',
        requirements: [{ id: 'REQ-02', text: 'Add collaborative editing' }],
        amendment: {
          summary: 'Require collaborative editing',
          verbatimText: 'Add collaborative editing to the editor.',
          affectedRequirementIds: ['REQ-02']
        },
        dataRoot
      });
      assert.equal(amendRes.phase, 'CHANGE_REVIEW');
      const postAmendStatus = projectStatus({
        workspacePath: workspace,
        dataRoot
      }).status as {
        verification: { targetedReopen: unknown };
      };
      assert.equal(postAmendStatus.verification.targetedReopen, null);

      const prop2 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Notes app with collaboration',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Updated note editor preview',
          journeys: ['Create note', 'Edit note'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: true,
        dataRoot
      });
      completeTicket('T-2', '3', 'src/editor.ts', 'export const editorTheme = "collab";\n');

      const rev3 = 'rev-targeted-003';
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev3,
          changedFiles: ['src/editor.ts'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_3',
          revisionId: rev3,
          summary: 'Collab tests passed',
          suites: [
            {
              name: 'Notes E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Collab verified'
            }
          ]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer_3',
          revisionId: rev3,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge_3',
          revisionId: rev3,
          verdict: 'block',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [
            {
              severity: 'blocking',
              summary: 'Merge conflict overwrites local edits',
              evidence: 'Concurrent save dropped second edit',
              resolved: false
            }
          ]
        },
        dataRoot
      });

      const autoInvalidated = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'rev_edge_3',
        targetStatus: 'REOPENED',
        summary: 'Preserve local edits on merge conflict',
        evidence: 'Concurrent save dropped second edit',
        issueId: 'merge-conflict',
        failureSignature: 'collab_merge_overwrite',
        reopenScope: 'targeted',
        dataRoot
      });
      assert.deepEqual(autoInvalidated.targetedReopen, {
        priorRevisionId: rev3,
        invalidatedGates: ['edge_cases', 'visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      const chainedUnion = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'rev_edge_3',
        targetStatus: 'REOPENED',
        summary: 'Add version vector to note store',
        evidence: 'Store lacked revision counter for conflict detection',
        issueId: 'store-version-vector',
        failureSignature: 'missing_store_rev_counter',
        reopenScope: 'targeted',
        invalidateGates: ['maintainer'],
        dataRoot
      });
      assert.deepEqual(chainedUnion.targetedReopen, {
        priorRevisionId: rev3,
        invalidatedGates: ['maintainer', 'edge_cases', 'visual_qa'],
        reopenedTicketIds: ['T-2', 'T-1']
      });

      completeTicket('T-1', '4', 'src/store.ts', 'export const storeVersion = 2;\n');
      const fullReset = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'rev_maintainer_3',
        targetStatus: 'REOPENED',
        summary: 'Full architectural reset check',
        evidence: 'Switching back to full reopen clears targetedReopen',
        issueId: 'full-reset-check',
        failureSignature: 'full_reset_sig',
        reopenScope: 'full',
        dataRoot
      });
      assert.equal(fullReset.reopenScope, 'full');
      assert.equal(fullReset.targetedReopen, null);
    } finally {
      cleanup();
    }
  });

  it('enforces approval withdrawal revocation, live preview tampering detection, and scope-drift invalidation', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build an addition calculator',
        assignmentType: 'full_build',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Add two numbers', acceptanceCriteria: ['1 + 2 = 3'] }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'Plan A',
        summary: 'Pure function',
        architecture: 'pure function',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'Plan B',
        summary: 'Module',
        architecture: 'module',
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
        selectedTitle: 'Plan A',
        selectedArchitecture: 'pure function',
        rationale: 'Minimal state',
        criteriaAssessment: { simplicity: 'clean' },
        dataRoot
      });

      const baseTicket = {
        id: 'T-1',
        title: 'Implement calculator',
        description: 'Add two numbers',
        discipline: 'logic',
        requirementIds: ['REQ-01'],
        ownedPaths: ['calculator.cjs'],
        acceptanceCriteria: ['1 + 2 = 3']
      };
      ticketUpsert({ workspacePath: workspace, tickets: [baseTicket], dataRoot });

      const missingPreviewPath = path.join(dataRoot, 'missing-preview.html');
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: workspace,
            scopeSummary: 'Calculator',
            exclusions: [],
            risks: [],
            preview: {
              kind: 'interactive_ui',
              location: missingPreviewPath,
              summary: 'Missing file',
              journeys: ['add'],
              simulationsLabeled: true,
              isolatedFromProduction: true
            },
            dataRoot
          }),
        'PREVIEW_NOT_FOUND'
      );

      const previewPath = path.join(dataRoot, 'calc-preview.html');
      fs.writeFileSync(previewPath, '<button>1 + 2 = 3</button>\n');
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: workspace,
            scopeSummary: 'Calculator',
            exclusions: [],
            risks: [],
            preview: {
              kind: 'interactive_ui',
              location: previewPath,
              summary: 'Calculator preview',
              journeys: ['add'],
              simulationsLabeled: true,
              isolatedFromProduction: true,
              contentHash: 'f'.repeat(64)
            },
            dataRoot
          }),
        'STALE_PREVIEW'
      );

      const prop1 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Calculator',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewPath,
          summary: 'Calculator preview',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });

      fs.writeFileSync(previewPath, '<button>1 - 2 = -1</button>\n');
      assertErrorCode(
        () =>
          proposalApprove({
            workspacePath: workspace,
            proposalHash: prop1.proposalHash as string,
            approved: true,
            dataRoot
          }),
        'PREVIEW_CHANGED'
      );

      const prop2 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Calculator v2',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewPath,
          summary: 'Updated calculator preview',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      const approved = proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: true,
        dataRoot
      });
      assert.equal(approved.approved, true);

      const claimed = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });
      const activeLeaseId = (claimed.lease as { leaseId: string }).leaseId;

      const withdrawn = proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: false,
        approvalNote: 'Hold implementation',
        dataRoot
      });
      assert.equal(withdrawn.approved, false);
      assert.equal(withdrawn.withdrawn, true);
      assert.equal(withdrawn.phase, 'AWAITING_APPROVAL');
      assert.deepEqual(withdrawn.releasedLeases, [activeLeaseId]);

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-1',
            workerId: 'dev_2',
            role: 'specialist',
            dataRoot
          }),
        'APPROVAL_REQUIRED'
      );
      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: workspace,
            ticketId: 'T-1',
            leaseId: activeLeaseId,
            workerId: 'dev_1',
            targetStatus: 'IN_QA',
            dataRoot
          }),
        'APPROVAL_REQUIRED'
      );

      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: true,
        dataRoot
      });

      const editedScope = ticketUpsert({
        workspacePath: workspace,
        tickets: [{ ...baseTicket, ownedPaths: ['other.cjs'] }],
        dataRoot
      });
      assert.equal(editedScope.proposalInvalidated, true);
      assert.equal(editedScope.invalidatedProposalRevision, 2);
      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-1',
            workerId: 'dev_3',
            role: 'specialist',
            dataRoot
          }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );

      const prop3 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Calculator v3',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewPath,
          summary: 'Calculator preview v3',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      const clarifyDrift = updateBrief({
        workspacePath: workspace,
        mode: 'clarify',
        requirements: [{ id: 'REQ-01', text: 'Add and multiply numbers', acceptanceCriteria: ['1 + 2 = 3'] }],
        dataRoot
      });
      assert.equal(clarifyDrift.invalidatedProposalRevision, 3);
      assertErrorCode(
        () =>
          proposalApprove({
            workspacePath: workspace,
            proposalHash: prop3.proposalHash as string,
            approved: true,
            dataRoot
          }),
        'PROPOSAL_INVALIDATED'
      );
    } finally {
      cleanup();
    }
  });

  it('binds delivery verification to live workspace and artifact digests and supports strict, adaptive, and custom profiles', () => {
    const defaultCfg = parseSecondnatureMarkdown('# SECONDNATURE.md\n');
    assert.equal(defaultCfg.profile, 'strict');
    assert.equal(defaultCfg.commentPolicy, 'none');
    assert.equal(defaultCfg.testingTiming, 'end_of_initial_phase');

    const adaptiveCfg = parseSecondnatureMarkdown(
      ['# SECONDNATURE.md', '## Code Craft', '- Engineering profile: adaptive'].join('\n')
    );
    assert.equal(adaptiveCfg.profile, 'adaptive');
    assert.equal(adaptiveCfg.commentPolicy, 'allowed');
    assert.equal(adaptiveCfg.testingTiming, 'continuous');

    const customCfg = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '## Code Craft',
        '- Engineering profile: adaptive',
        '- Comments in generated code: minimal'
      ].join('\n')
    );
    assert.equal(customCfg.profile, 'custom');
    assert.equal(customCfg.commentPolicy, 'minimal');
    assert.equal(customCfg.testingTiming, 'continuous');

    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
          { cwd: workspace, encoding: 'utf8' }
        ).trim();

      git('init', '-q');
      fs.writeFileSync(path.join(workspace, '.gitignore'), 'dist/\n');
      git('add', '.gitignore');
      git('commit', '-qm', 'Baseline');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build addition helper',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Return sum of two numbers', acceptanceCriteria: ['1 + 2 = 3'] }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'Pure function',
        architecture: 'pure function',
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
        summary: 'Class',
        architecture: 'class',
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
        selectedArchitecture: 'pure function',
        rationale: 'Direct',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Add helper',
            description: 'Add two numbers',
            discipline: 'logic',
            requirementIds: ['REQ-01'],
            ownedPaths: ['calc.cjs'],
            acceptanceCriteria: ['1 + 2 = 3']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Addition helper',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline-demo',
          summary: '1 + 2 = 3',
          journeys: ['add'],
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

      const sp = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'dev_1', role: 'specialist', dataRoot });
      fs.writeFileSync(path.join(workspace, 'calc.cjs'), 'module.exports = (a, b) => a + b;\n');
      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'bundle.cjs'), 'module.exports = (a, b) => a + b;\n');
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (sp.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const qa = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'qa_1', role: 'qa', dataRoot });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (qa.lease as { leaseId: string }).leaseId,
        workerId: 'qa_1',
        targetStatus: 'ACCEPTED',
        dataRoot
      });
      const integ = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'int_1', role: 'integrator', dataRoot });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (integ.lease as { leaseId: string }).leaseId,
        workerId: 'int_1',
        targetStatus: 'INTEGRATED',
        dataRoot
      });

      git('add', 'calc.cjs');
      git('commit', '-qm', 'Add calc');
      const head1 = git('rev-parse', 'HEAD');

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            action: 'record_manifest',
            manifest: {
              revisionId: head1,
              gitHead: '0'.repeat(40),
              changedFiles: ['calc.cjs'],
              artifactPaths: ['dist/bundle.cjs'],
              environment: 'local'
            },
            dataRoot
          }),
        'GIT_HEAD_MISMATCH'
      );

      const manifestRes = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: head1,
          gitHead: head1,
          changedFiles: ['calc.cjs'],
          artifactPaths: ['dist/bundle.cjs'],
          environment: 'local'
        },
        dataRoot
      });
      assert.equal(typeof manifestRes.workspaceDigest, 'string');
      assert.equal(manifestRes.dirty, false);

      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          revisionId: head1,
          summary: 'Checked 1 + 2 = 3',
          suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_m',
          revisionId: head1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_e',
          revisionId: head1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });

      const verified = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(verified.verdict, 'VERIFIED');
      assert.equal((verified.currentWorkspace as { matchesManifest: boolean }).matchesManifest, true);
      assert.equal((verified.lastVerifiedDelivery as { revisionId: string }).revisionId, head1);

      fs.writeFileSync(path.join(workspace, 'dist', 'bundle.cjs'), 'module.exports = (a, b) => a - b;\n');
      const artifactDrift = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(artifactDrift.verdict, 'OPEN');
      assert.ok(
        (artifactDrift.unmetConditions as string[]).some((c) => c.includes('Declared delivery artifacts changed'))
      );
      assert.equal((artifactDrift.lastVerifiedDelivery as { revisionId: string }).revisionId, head1);

      fs.writeFileSync(path.join(workspace, 'dist', 'bundle.cjs'), 'module.exports = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(workspace, 'extra.cjs'), 'module.exports = 42;\n');
      const untrackedDrift = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(untrackedDrift.verdict, 'OPEN');
      assert.equal((untrackedDrift.currentWorkspace as { dirty: boolean }).dirty, true);
      fs.unlinkSync(path.join(workspace, 'extra.cjs'));

      fs.writeFileSync(path.join(workspace, 'calc.cjs'), 'module.exports = (a, b) => a - b;\n');
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            action: 'record_tests',
            tests: {
              testerWorkerId: 'tester_1',
              revisionId: head1,
              summary: 'Stale test record',
              suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }]
            },
            dataRoot
          }),
        'WORKSPACE_DRIFT'
      );

      git('commit', '-qam', 'Break calc after verification');
      const commitDrift = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(commitDrift.verdict, 'OPEN');
      assert.ok((commitDrift.unmetConditions as string[]).some((c) => c.includes('Git HEAD moved')));
      const driftedStatus = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        verification: { workspaceMatchesManifest: boolean; lastVerifiedDelivery: { revisionId: string } | null };
      };
      assert.equal(driftedStatus.verification.workspaceMatchesManifest, false);
      assert.equal(driftedStatus.verification.lastVerifiedDelivery?.revisionId, head1);
    } finally {
      cleanup();
    }
  });

  it('enforces external workflow storage across explicit, env, CLI, symlink alias, and nested Git worktree paths without mutating legacy records', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ext-storage-'));
    try {
      const repoRoot = path.join(tempRoot, 'repo');
      const nestedPkg = path.join(repoRoot, 'packages', 'calc');
      const siblingPkg = path.join(repoRoot, 'packages', 'shared');
      const externalData = path.join(tempRoot, 'external-data');
      fs.mkdirSync(nestedPkg, { recursive: true });
      fs.mkdirSync(siblingPkg, { recursive: true });
      fs.mkdirSync(externalData, { recursive: true });

      const git = (cwd: string, ...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
          { cwd, encoding: 'utf8' }
        ).trim();
      git(repoRoot, 'init', '-q');
      git(repoRoot, 'commit', '-qm', 'Baseline', '--allow-empty');

      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'In-workspace state should fail',
            assignmentType: 'review',
            dataRoot: path.join(nestedPkg, '.secondnature')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(nestedPkg, '.secondnature')), false);

      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Containing git worktree state should fail',
            assignmentType: 'review',
            dataRoot: path.join(repoRoot, '.secondnature')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(repoRoot, '.secondnature')), false);

      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Sibling package inside git worktree should fail',
            assignmentType: 'review',
            dataRoot: path.join(siblingPkg, 'state')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(siblingPkg, 'state')), false);

      const symlinkToFutureInRepo = path.join(tempRoot, 'sneaky-link');
      fs.symlinkSync(path.join(repoRoot, 'future-hidden-dir'), symlinkToFutureInRepo);
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Symlink to non-existing in-repo descendant should fail',
            assignmentType: 'review',
            dataRoot: path.join(symlinkToFutureInRepo, 'nested')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(repoRoot, 'future-hidden-dir')), false);

      const legacyDir = path.join(repoRoot, '.legacy-sn');
      fs.mkdirSync(legacyDir, { recursive: true });
      const legacyNote = path.join(legacyDir, 'keep-me.txt');
      fs.writeFileSync(legacyNote, 'legacy-record-content');
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Legacy in-repo state must not be deleted',
            assignmentType: 'review',
            dataRoot: legacyDir
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.readFileSync(legacyNote, 'utf8'), 'legacy-record-content');

      const prevEnvData = process.env.SECONDNATURE_DATA_DIR;
      const prevPluginData = process.env.PLUGIN_DATA;
      try {
        process.env.SECONDNATURE_DATA_DIR = path.join(repoRoot, '.env-state');
        delete process.env.PLUGIN_DATA;
        assertErrorCode(
          () =>
            projectInit({
              workspacePath: nestedPkg,
              originalRequest: 'Env override inside repo must fail',
              assignmentType: 'review'
            }),
          'UNSAFE_DATA_ROOT'
        );
        assert.equal(fs.existsSync(path.join(repoRoot, '.env-state')), false);

        delete process.env.SECONDNATURE_DATA_DIR;
        process.env.PLUGIN_DATA = path.join(repoRoot, '.plugin-state');
        assertErrorCode(
          () =>
            projectInit({
              workspacePath: nestedPkg,
              originalRequest: 'PLUGIN_DATA inside repo must fail',
              assignmentType: 'review'
            }),
          'UNSAFE_DATA_ROOT'
        );
        assert.equal(fs.existsSync(path.join(repoRoot, '.plugin-state')), false);
      } finally {
        if (prevEnvData === undefined) {
          delete process.env.SECONDNATURE_DATA_DIR;
        } else {
          process.env.SECONDNATURE_DATA_DIR = prevEnvData;
        }
        if (prevPluginData === undefined) {
          delete process.env.PLUGIN_DATA;
        } else {
          process.env.PLUGIN_DATA = prevPluginData;
        }
      }

      const cliPath = path.resolve(import.meta.dirname, '../../dist/cli.js');
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [cliPath, '--data-dir', path.join(repoRoot, '.cli-state')],
        stderr: 'pipe'
      });
      const client = new Client({ name: 'unsafe-storage-test', version: '0.1.2' });
      try {
        await client.connect(transport);
        const rawRes = (await client.callTool({
          name: 'sn_project_init',
          arguments: {
            workspacePath: nestedPkg,
            originalRequest: 'CLI --data-dir inside repo must fail',
            assignmentType: 'review'
          }
        })) as Record<string, unknown>;
        const parsed = parseToolResponse(rawRes);
        assert.equal(parsed.isError, true);
        assert.equal((parsed.data.error as { code: string }).code, 'UNSAFE_DATA_ROOT');
        assert.equal(fs.existsSync(path.join(repoRoot, '.cli-state')), false);
      } finally {
        await client.close();
      }

      const recovered = projectInit({
        workspacePath: nestedPkg,
        originalRequest: 'External storage succeeds',
        assignmentType: 'review',
        dataRoot: externalData
      });
      assert.equal(recovered.existing, false);
      assert.equal(git(repoRoot, 'ls-files', '--others', '--exclude-standard'), '.legacy-sn/keep-me.txt');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('verifies nested workspaces, linked worktrees, artifact readability, visual QA rules, replacement proposals, single-use targeted carryover, pause/resume overrides, and live drift status', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v012-matrix-'));
    const gitExec = (cwd: string, ...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
        { cwd, encoding: 'utf8' }
      ).trim();

    const bootstrapVerifiedBuild = (
      workspacePath: string,
      dataRoot: string,
      opts: { hasUi: boolean; limitOverrides?: { maxConcurrentWorkers?: number }; artifactPaths?: string[]; previewLocation?: string; twoTickets?: boolean }
    ) => {
      const previewFile = opts.previewLocation ?? path.join(dataRoot, opts.hasUi ? 'preview.html' : 'preview.txt');
      if (!/^https?:\/\//i.test(previewFile) && !fs.existsSync(previewFile)) {
        fs.mkdirSync(path.dirname(previewFile), { recursive: true });
        fs.writeFileSync(previewFile, opts.hasUi ? '<button>1 + 2 = 3</button>' : '1 + 2 = 3');
      }
      projectInit({
        workspacePath,
        originalRequest: 'Build an addition calculator',
        assignmentType: 'full_build',
        hasUi: opts.hasUi,
        limitOverrides: opts.limitOverrides,
        initialRequirements: [{ id: 'REQ-01', text: 'Add 1 and 2 to return 3', acceptanceCriteria: ['1+2=3'] }],
        dataRoot
      });
      planSubmit({
        workspacePath,
        slot: 'A',
        workerId: 'pa',
        title: 'Plan A',
        summary: 'Pure',
        architecture: 'Pure function',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath,
        slot: 'B',
        workerId: 'pb',
        title: 'Plan B',
        summary: 'Class',
        architecture: 'Class wrapper',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'Plan A',
        selectedArchitecture: 'Pure function',
        rationale: 'Direct',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      const tickets = [
        {
          id: 'T-1',
          title: 'Calculator',
          description: 'Add two numbers',
          discipline: 'logic',
          requirementIds: ['REQ-01'],
          ownedPaths: ['calculator.cjs'],
          acceptanceCriteria: ['1+2=3']
        }
      ];
      if (opts.twoTickets) {
        tickets.push({
          id: 'T-2',
          title: 'Helper',
          description: 'Helper module',
          discipline: 'logic',
          requirementIds: ['REQ-01'],
          ownedPaths: ['helper.cjs'],
          acceptanceCriteria: ['exports helper']
        });
      }
      ticketUpsert({ workspacePath, tickets, dataRoot });
      const prop = proposalCreate({
        workspacePath,
        scopeSummary: 'Calculator build',
        exclusions: [],
        risks: [],
        preview: {
          kind: opts.hasUi ? 'interactive_ui' : 'nonvisual_demo',
          location: previewFile,
          summary: 'Calculator preview',
          journeys: ['add 1 and 2'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath, proposalHash: prop.proposalHash as string, approved: true, dataRoot });
      return { prop, previewFile };
    };

    try {
      const repoRoot = path.join(tempRoot, 'nested-repo');
      const calcDir = path.join(repoRoot, 'calculator');
      const nestedData = path.join(tempRoot, 'nested-data');
      fs.mkdirSync(calcDir, { recursive: true });
      fs.mkdirSync(nestedData, { recursive: true });
      gitExec(repoRoot, 'init', '-q');
      fs.writeFileSync(path.join(calcDir, 'constants.json'), '{"offset":1}\n');
      gitExec(repoRoot, 'add', '.');
      gitExec(repoRoot, 'commit', '-qm', 'Baseline');
      fs.writeFileSync(path.join(calcDir, 'constants.json'), '{"offset":0}\n');

      bootstrapVerifiedBuild(calcDir, nestedData, { hasUi: false });
      const c1 = ticketClaim({ workspacePath: calcDir, ticketId: 'T-1', workerId: 'dev_1', role: 'specialist', dataRoot: nestedData });
      fs.writeFileSync(
        path.join(calcDir, 'calculator.cjs'),
        "module.exports = (a, b) => a + b + require('./constants.json').offset;\n"
      );
      ticketTransition({
        workspacePath: calcDir,
        ticketId: 'T-1',
        leaseId: (c1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot: nestedData
      });
      const q1 = ticketClaim({ workspacePath: calcDir, ticketId: 'T-1', workerId: 'qa_1', role: 'qa', dataRoot: nestedData });
      ticketTransition({
        workspacePath: calcDir,
        ticketId: 'T-1',
        leaseId: (q1.lease as { leaseId: string }).leaseId,
        workerId: 'qa_1',
        targetStatus: 'ACCEPTED',
        dataRoot: nestedData
      });
      const i1 = ticketClaim({ workspacePath: calcDir, ticketId: 'T-1', workerId: 'int_1', role: 'integrator', dataRoot: nestedData });
      ticketTransition({
        workspacePath: calcDir,
        ticketId: 'T-1',
        leaseId: (i1.lease as { leaseId: string }).leaseId,
        workerId: 'int_1',
        targetStatus: 'INTEGRATED',
        dataRoot: nestedData
      });
      gitExec(calcDir, 'add', 'calculator.cjs');
      gitExec(calcDir, 'commit', '-qm', 'Add calculator');
      const revNested = gitExec(calcDir, 'rev-parse', 'HEAD');

      const outDir = path.join(tempRoot, 'dist-out');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'app.js'), 'exports.v = 1;\n');
      const brokenLink = path.join(tempRoot, 'broken-artifact.zip');
      fs.symlinkSync(path.join(tempRoot, 'nonexistent-target.zip'), brokenLink);

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: calcDir,
            action: 'record_manifest',
            manifest: {
              revisionId: revNested,
              gitHead: revNested,
              changedFiles: ['calculator.cjs'],
              artifactPaths: [path.join(tempRoot, 'never-created.zip')],
              environment: 'local'
            },
            dataRoot: nestedData
          }),
        'INVALID_DELIVERY_ARTIFACT'
      );

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: calcDir,
            action: 'record_manifest',
            manifest: {
              revisionId: revNested,
              gitHead: revNested,
              changedFiles: ['calculator.cjs'],
              artifactPaths: [brokenLink],
              environment: 'local'
            },
            dataRoot: nestedData
          }),
        'INVALID_DELIVERY_ARTIFACT'
      );

      verifyDelivery({
        workspacePath: calcDir,
        action: 'record_manifest',
        manifest: {
          revisionId: revNested,
          gitHead: revNested,
          changedFiles: ['calculator.cjs'],
          artifactPaths: [outDir],
          environment: 'local'
        },
        dataRoot: nestedData
      });
      verifyDelivery({
        workspacePath: calcDir,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          revisionId: revNested,
          summary: 'Checked 1+2=3',
          suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }]
        },
        dataRoot: nestedData
      });
      verifyDelivery({
        workspacePath: calcDir,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_m',
          revisionId: revNested,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot: nestedData
      });
      verifyDelivery({
        workspacePath: calcDir,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_e',
          revisionId: revNested,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot: nestedData
      });
      assert.equal(
        verifyDelivery({ workspacePath: calcDir, action: 'evaluate', dataRoot: nestedData }).verdict,
        'VERIFIED'
      );

      fs.writeFileSync(path.join(calcDir, 'constants.json'), '{"offset":-4}\n');
      const liveDriftStatus = projectStatus({ workspacePath: calcDir, dataRoot: nestedData }).status as {
        phase: string;
        tickets: { byStatus: Record<string, number> };
        verification: {
          currentlyVerified: boolean;
          workspaceMatchesManifest: boolean;
          driftDetected: boolean;
          lastVerifiedDelivery: { revisionId: string } | null;
        };
      };
      assert.equal(liveDriftStatus.phase, 'UNVERIFIED');
      assert.equal(liveDriftStatus.tickets.byStatus.VERIFIED ?? 0, 0);
      assert.equal(liveDriftStatus.tickets.byStatus.INTEGRATED, 1);
      assert.equal(liveDriftStatus.verification.currentlyVerified, false);
      assert.equal(liveDriftStatus.verification.workspaceMatchesManifest, false);
      assert.equal(liveDriftStatus.verification.driftDetected, true);
      assert.equal(liveDriftStatus.verification.lastVerifiedDelivery?.revisionId, revNested);

      const nestedDriftEval = verifyDelivery({ workspacePath: calcDir, action: 'evaluate', dataRoot: nestedData });
      assert.equal(nestedDriftEval.verdict, 'OPEN');
      assert.equal(
        (nestedDriftEval.currentWorkspace as { matchesManifest: boolean }).matchesManifest,
        false
      );

      fs.writeFileSync(path.join(calcDir, 'constants.json'), '{"offset":0}\n');
      fs.writeFileSync(path.join(outDir, 'app.js'), 'exports.v = 2;\n');
      assert.equal(
        verifyDelivery({ workspacePath: calcDir, action: 'evaluate', dataRoot: nestedData }).verdict,
        'OPEN'
      );
      fs.writeFileSync(path.join(outDir, 'app.js'), 'exports.v = 1;\n');
      assert.equal(
        verifyDelivery({ workspacePath: calcDir, action: 'evaluate', dataRoot: nestedData }).verdict,
        'VERIFIED'
      );

      const worktreeDir = path.join(tempRoot, 'linked-wt');
      gitExec(repoRoot, 'worktree', 'add', '-q', '-b', 'wt-branch', worktreeDir);
      const wtCalc = path.join(worktreeDir, 'calculator');
      const wtData = path.join(tempRoot, 'wt-data');
      fs.mkdirSync(wtData, { recursive: true });
      fs.writeFileSync(path.join(wtCalc, 'constants.json'), '{"offset":0}\n');
      bootstrapVerifiedBuild(wtCalc, wtData, { hasUi: false });
      const wtc = ticketClaim({ workspacePath: wtCalc, ticketId: 'T-1', workerId: 'wt_dev', role: 'specialist', dataRoot: wtData });
      ticketTransition({ workspacePath: wtCalc, ticketId: 'T-1', leaseId: (wtc.lease as { leaseId: string }).leaseId, workerId: 'wt_dev', targetStatus: 'IN_QA', dataRoot: wtData });
      const wtq = ticketClaim({ workspacePath: wtCalc, ticketId: 'T-1', workerId: 'wt_qa', role: 'qa', dataRoot: wtData });
      ticketTransition({ workspacePath: wtCalc, ticketId: 'T-1', leaseId: (wtq.lease as { leaseId: string }).leaseId, workerId: 'wt_qa', targetStatus: 'ACCEPTED', dataRoot: wtData });
      const wti = ticketClaim({ workspacePath: wtCalc, ticketId: 'T-1', workerId: 'wt_int', role: 'integrator', dataRoot: wtData });
      ticketTransition({ workspacePath: wtCalc, ticketId: 'T-1', leaseId: (wti.lease as { leaseId: string }).leaseId, workerId: 'wt_int', targetStatus: 'INTEGRATED', dataRoot: wtData });
      const wtRev = gitExec(wtCalc, 'rev-parse', 'HEAD');
      verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_manifest',
        manifest: { revisionId: wtRev, gitHead: wtRev, changedFiles: ['calculator.cjs'], artifactPaths: [], environment: 'wt' },
        dataRoot: wtData
      });
      verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_tests',
        tests: { testerWorkerId: 'wt_tester', revisionId: wtRev, summary: 'ok', suites: [{ name: 'wt', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] },
        dataRoot: wtData
      });
      verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'wt_m', revisionId: wtRev, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: wtData
      });
      verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'wt_e', revisionId: wtRev, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: wtData
      });
      assert.equal(verifyDelivery({ workspacePath: wtCalc, action: 'evaluate', dataRoot: wtData }).verdict, 'VERIFIED');
      fs.writeFileSync(path.join(wtCalc, 'constants.json'), '{"offset":-9}\n');
      assert.equal(verifyDelivery({ workspacePath: wtCalc, action: 'evaluate', dataRoot: wtData }).verdict, 'OPEN');

      const uiDir = path.join(tempRoot, 'ui-repo');
      const uiData = path.join(tempRoot, 'ui-data');
      fs.mkdirSync(uiDir, { recursive: true });
      fs.mkdirSync(uiData, { recursive: true });
      gitExec(uiDir, 'init', '-q');
      gitExec(uiDir, 'commit', '-qm', 'Init', '--allow-empty');
      const { previewFile } = bootstrapVerifiedBuild(uiDir, uiData, { hasUi: true });

      const uc = ticketClaim({ workspacePath: uiDir, ticketId: 'T-1', workerId: 'ui_builder', role: 'specialist', dataRoot: uiData });
      fs.writeFileSync(path.join(uiDir, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
      fs.writeFileSync(previewFile, '<button>TAMPERED MID-FLIGHT</button>');
      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: uiDir,
            ticketId: 'T-1',
            leaseId: (uc.lease as { leaseId: string }).leaseId,
            workerId: 'ui_builder',
            targetStatus: 'IN_QA',
            dataRoot: uiData
          }),
        'PREVIEW_CHANGED'
      );
      fs.writeFileSync(previewFile, '<button>1 + 2 = 3</button>');
      ticketTransition({
        workspacePath: uiDir,
        ticketId: 'T-1',
        leaseId: (uc.lease as { leaseId: string }).leaseId,
        workerId: 'ui_builder',
        targetStatus: 'IN_QA',
        dataRoot: uiData
      });
      const uq = ticketClaim({ workspacePath: uiDir, ticketId: 'T-1', workerId: 'ui_qa', role: 'qa', dataRoot: uiData });
      ticketTransition({ workspacePath: uiDir, ticketId: 'T-1', leaseId: (uq.lease as { leaseId: string }).leaseId, workerId: 'ui_qa', targetStatus: 'ACCEPTED', dataRoot: uiData });
      const uiInt = ticketClaim({ workspacePath: uiDir, ticketId: 'T-1', workerId: 'ui_int', role: 'integrator', dataRoot: uiData });
      ticketTransition({ workspacePath: uiDir, ticketId: 'T-1', leaseId: (uiInt.lease as { leaseId: string }).leaseId, workerId: 'ui_int', targetStatus: 'INTEGRATED', dataRoot: uiData });
      gitExec(uiDir, 'add', '.');
      gitExec(uiDir, 'commit', '-qm', 'UI build 1');
      const uiRev1 = gitExec(uiDir, 'rev-parse', 'HEAD');

      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_manifest',
        manifest: { revisionId: uiRev1, gitHead: uiRev1, changedFiles: ['calculator.cjs'], artifactPaths: [], environment: 'local' },
        dataRoot: uiData
      });
      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_tests',
        tests: { testerWorkerId: 'ui_tester', revisionId: uiRev1, summary: 'ok', suites: [{ name: 'ui', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] },
        dataRoot: uiData
      });
      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'ui_m', revisionId: uiRev1, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: uiData
      });
      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'ui_e', revisionId: uiRev1, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: uiData
      });

      const allFalseRubric = {
        previewFidelity: false,
        visualHierarchyLayout: false,
        typographyContrast: false,
        realisticContentEdgeLengths: false,
        completeUiStates: false,
        responsiveKeyboardAccess: false,
        responsivenessPlatformFit: false
      };
      const allTrueRubric = {
        previewFidelity: true,
        visualHierarchyLayout: true,
        typographyContrast: true,
        realisticContentEdgeLengths: true,
        completeUiStates: true,
        responsiveKeyboardAccess: true,
        responsivenessPlatformFit: true
      };

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: uiDir,
            action: 'record_visual_qa',
            visualQa: { reviewerWorkerId: 'ui_vis', revisionId: uiRev1, surface: 'webapp', applicable: false, rubric: allFalseRubric, findings: [] },
            dataRoot: uiData
          }),
        'VISUAL_QA_REQUIRED_FOR_UI'
      );
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: uiDir,
            action: 'record_visual_qa',
            visualQa: { reviewerWorkerId: 'ui_builder', revisionId: uiRev1, surface: 'webapp', applicable: true, rubric: allTrueRubric, findings: [] },
            dataRoot: uiData
          }),
        'VISUAL_REVIEWER_NOT_INDEPENDENT'
      );
      const unverifiedSurfaceRes = verifyDelivery({
        workspacePath: uiDir,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'ui_vis', revisionId: uiRev1, surface: 'UNVERIFIED_VISUAL', applicable: true, rubric: allTrueRubric, findings: [] },
        dataRoot: uiData
      });
      assert.equal(unverifiedSurfaceRes.passed, false);
      assert.equal(verifyDelivery({ workspacePath: uiDir, action: 'evaluate', dataRoot: uiData }).verdict, 'OPEN');

      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'ui_vis', revisionId: uiRev1, surface: 'Desktop browser', applicable: true, rubric: allTrueRubric, findings: [] },
        dataRoot: uiData
      });
      assert.equal(verifyDelivery({ workspacePath: uiDir, action: 'evaluate', dataRoot: uiData }).verdict, 'VERIFIED');

      fs.writeFileSync(previewFile, '<button>Revised Layout</button>');
      const urlProp = proposalCreate({
        workspacePath: uiDir,
        scopeSummary: 'URL preview check',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: 'https://example.invalid/preview',
          summary: 'Remote preview',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot: uiData
      });
      assert.equal(urlProp.previewVerificationMode, 'url_metadata_only');
      assert.ok(String(urlProp.previewVerificationNote).includes('does not fetch'));

      const prop2 = proposalCreate({
        workspacePath: uiDir,
        scopeSummary: 'Revised local layout',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'New local layout',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot: uiData
      });
      assert.equal(prop2.previewVerificationMode, 'file_bytes');
      proposalApprove({ workspacePath: uiDir, proposalHash: prop2.proposalHash as string, approved: true, dataRoot: uiData });
      assert.equal(verifyDelivery({ workspacePath: uiDir, action: 'evaluate', dataRoot: uiData }).verdict, 'OPEN');

      const limDir = path.join(tempRoot, 'limit-repo');
      const limData = path.join(tempRoot, 'limit-data');
      fs.mkdirSync(limDir, { recursive: true });
      fs.mkdirSync(limData, { recursive: true });
      gitExec(limDir, 'init', '-q');
      gitExec(limDir, 'commit', '-qm', 'Init', '--allow-empty');
      fs.writeFileSync(path.join(limDir, 'SECONDNATURE.md'), '# SECONDNATURE.md\n\n## Structural Limits\n- Max concurrent workers: 1\n');
      bootstrapVerifiedBuild(limDir, limData, { hasUi: false, twoTickets: true });

      const limClaim1 = ticketClaim({ workspacePath: limDir, ticketId: 'T-1', workerId: 'w1', role: 'specialist', dataRoot: limData });
      assertErrorCode(
        () => ticketClaim({ workspacePath: limDir, ticketId: 'T-2', workerId: 'w2', role: 'specialist', dataRoot: limData }),
        'CONCURRENCY_LIMIT_EXCEEDED'
      );
      projectStatus({ workspacePath: limDir, pausePhase: 'PAUSED_USER', dataRoot: limData });
      const resumedSame = projectStatus({ workspacePath: limDir, resume: true, dataRoot: limData }).status as {
        config: { structuralLimits: { maxConcurrentWorkers: number } };
        proposal: { approved: boolean };
      };
      assert.equal(resumedSame.config.structuralLimits.maxConcurrentWorkers, 1);
      assert.equal(resumedSame.proposal.approved, true);
      assertErrorCode(
        () => ticketClaim({ workspacePath: limDir, ticketId: 'T-2', workerId: 'w2', role: 'specialist', dataRoot: limData }),
        'CONCURRENCY_LIMIT_EXCEEDED'
      );

      projectStatus({ workspacePath: limDir, pausePhase: 'PAUSED_USER', dataRoot: limData });
      fs.writeFileSync(path.join(limDir, 'SECONDNATURE.md'), '# SECONDNATURE.md\n\n## Structural Limits\n- Max concurrent workers: 3\n');
      const resumedRelaxed = projectStatus({ workspacePath: limDir, resume: true, dataRoot: limData }).status as {
        phase: string;
        config: { structuralLimits: { maxConcurrentWorkers: number } };
        proposal: { approved: boolean; invalidatedReason: string | null };
      };
      assert.equal(resumedRelaxed.phase, 'CHANGE_REVIEW');
      assert.equal(resumedRelaxed.proposal.approved, false);
      assert.ok(resumedRelaxed.proposal.invalidatedReason);
      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: limDir,
            ticketId: 'T-1',
            leaseId: (limClaim1.lease as { leaseId: string }).leaseId,
            workerId: 'w1',
            targetStatus: 'IN_QA',
            dataRoot: limData
          }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );

      const reProp = proposalCreate({
        workspacePath: limDir,
        scopeSummary: 'Approved 3-worker limit',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: path.join(limData, 'preview.txt'),
          summary: 'Preview',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot: limData
      });
      proposalApprove({ workspacePath: limDir, proposalHash: reProp.proposalHash as string, approved: true, dataRoot: limData });
      ticketClaim({ workspacePath: limDir, ticketId: 'T-1', workerId: 'w1', role: 'specialist', dataRoot: limData });
      const secondAfterReapproval = ticketClaim({ workspacePath: limDir, ticketId: 'T-2', workerId: 'w2', role: 'specialist', dataRoot: limData });
      assert.equal((secondAfterReapproval.ticket as { status: string }).status, 'IN_PROGRESS');

      const tgDir = path.join(tempRoot, 'targeted-c-repo');
      const tgData = path.join(tempRoot, 'targeted-c-data');
      fs.mkdirSync(tgDir, { recursive: true });
      fs.mkdirSync(tgData, { recursive: true });
      gitExec(tgDir, 'init', '-q');
      gitExec(tgDir, 'commit', '-qm', 'Init', '--allow-empty');
      bootstrapVerifiedBuild(tgDir, tgData, { hasUi: false });
      const runCycle = (code: string, workerSuffix: string) => {
        const sc = ticketClaim({ workspacePath: tgDir, ticketId: 'T-1', workerId: `dev_${workerSuffix}`, role: 'specialist', dataRoot: tgData });
        fs.writeFileSync(path.join(tgDir, 'calculator.cjs'), code);
        ticketTransition({ workspacePath: tgDir, ticketId: 'T-1', leaseId: (sc.lease as { leaseId: string }).leaseId, workerId: `dev_${workerSuffix}`, targetStatus: 'IN_QA', dataRoot: tgData });
        const qc = ticketClaim({ workspacePath: tgDir, ticketId: 'T-1', workerId: `qa_${workerSuffix}`, role: 'qa', dataRoot: tgData });
        ticketTransition({ workspacePath: tgDir, ticketId: 'T-1', leaseId: (qc.lease as { leaseId: string }).leaseId, workerId: `qa_${workerSuffix}`, targetStatus: 'ACCEPTED', dataRoot: tgData });
        const ic = ticketClaim({ workspacePath: tgDir, ticketId: 'T-1', workerId: `int_${workerSuffix}`, role: 'integrator', dataRoot: tgData });
        ticketTransition({ workspacePath: tgDir, ticketId: 'T-1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${workerSuffix}`, targetStatus: 'INTEGRATED', dataRoot: tgData });
      };
      runCycle('module.exports = (a, b) => a + b;\n', '1');
      gitExec(tgDir, 'add', '.');
      gitExec(tgDir, 'commit', '-qm', 'Commit A');
      const revA = gitExec(tgDir, 'rev-parse', 'HEAD');
      verifyDelivery({ workspacePath: tgDir, action: 'record_manifest', manifest: { revisionId: revA, gitHead: revA, changedFiles: ['calculator.cjs'], artifactPaths: [], environment: 'local' }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_tests', tests: { testerWorkerId: 't_a', revisionId: revA, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'm_a', revisionId: revA, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'e_a', revisionId: revA, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: tgData });
      assert.equal(verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData }).verdict, 'VERIFIED');

      ticketTransition({
        workspacePath: tgDir,
        ticketId: 'T-1',
        workerId: 'int_1',
        targetStatus: 'REOPENED',
        summary: 'Rename parameters',
        evidence: 'Clarity tweak',
        reopenScope: 'targeted',
        invalidateGates: ['maintainer'],
        dataRoot: tgData
      });
      runCycle('module.exports = (x, y) => x + y;\n', '2');
      gitExec(tgDir, 'add', '.');
      gitExec(tgDir, 'commit', '-qm', 'Commit B');
      const revB = gitExec(tgDir, 'rev-parse', 'HEAD');
      verifyDelivery({ workspacePath: tgDir, action: 'record_manifest', manifest: { revisionId: revB, gitHead: revB, changedFiles: ['calculator.cjs'], artifactPaths: [], environment: 'local' }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_tests', tests: { testerWorkerId: 't_b', revisionId: revB, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'm_b', revisionId: revB, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: tgData });
      assert.equal(verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData }).verdict, 'VERIFIED');
      assert.equal(verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData }).verdict, 'VERIFIED');

      fs.writeFileSync(path.join(tgDir, 'other.cjs'), 'exports.extra = 1;\n');
      gitExec(tgDir, 'add', '.');
      gitExec(tgDir, 'commit', '-qm', 'Commit C');
      const revC = gitExec(tgDir, 'rev-parse', 'HEAD');
      verifyDelivery({ workspacePath: tgDir, action: 'record_manifest', manifest: { revisionId: revC, gitHead: revC, changedFiles: ['calculator.cjs', 'other.cjs'], artifactPaths: [], environment: 'local' }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_tests', tests: { testerWorkerId: 't_c', revisionId: revC, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'm_c', revisionId: revC, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: tgData });
      const evalC = verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData });
      assert.equal(evalC.verdict, 'OPEN');
      assert.ok((evalC.unmetConditions as string[]).some((msg) => msg.includes('edge_cases')));

      const tgPaths = getProjectPaths(tgDir, tgData);
      const legacyState = loadProjectState(tgPaths);
      assert.ok(legacyState && legacyState.deliveryManifest);
      delete legacyState.deliveryManifest.proposalHash;
      legacyState.phase = 'VERIFIED';
      saveProjectState(tgPaths, legacyState);
      const legacyStatus = projectStatus({ workspacePath: tgDir, dataRoot: tgData }).status as {
        phase: string;
        verification: { currentlyVerified: boolean; lastVerifiedDelivery: { revisionId: string } | null };
      };
      assert.equal(legacyStatus.phase, 'UNVERIFIED');
      assert.equal(legacyStatus.verification.currentlyVerified, false);
      assert.equal(legacyStatus.verification.lastVerifiedDelivery?.revisionId, revB);
      const legacyEval = verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData });
      assert.equal(legacyEval.verdict, 'OPEN');
      assert.ok((legacyEval.unmetConditions as string[]).some((msg) => msg.includes('missing proposal binding')));

      const badGitDir = path.join(tempRoot, 'corrupt-git');
      const badGitData = path.join(tempRoot, 'corrupt-git-data');
      fs.mkdirSync(badGitDir, { recursive: true });
      fs.mkdirSync(badGitData, { recursive: true });
      gitExec(badGitDir, 'init', '-q');
      gitExec(badGitDir, 'commit', '-qm', 'Base', '--allow-empty');
      bootstrapVerifiedBuild(badGitDir, badGitData, { hasUi: false });
      const bgc = ticketClaim({ workspacePath: badGitDir, ticketId: 'T-1', workerId: 'bg_dev', role: 'specialist', dataRoot: badGitData });
      fs.writeFileSync(path.join(badGitDir, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(badGitDir, 'obsolete.cjs'), 'module.exports = 0;\n');
      gitExec(badGitDir, 'add', '.');
      gitExec(badGitDir, 'commit', '-qm', 'Add files');
      fs.unlinkSync(path.join(badGitDir, 'obsolete.cjs'));
      gitExec(badGitDir, 'add', '-A');
      gitExec(badGitDir, 'commit', '-qm', 'Delete obsolete file');
      ticketTransition({ workspacePath: badGitDir, ticketId: 'T-1', leaseId: (bgc.lease as { leaseId: string }).leaseId, workerId: 'bg_dev', targetStatus: 'IN_QA', dataRoot: badGitData });
      const bgq = ticketClaim({ workspacePath: badGitDir, ticketId: 'T-1', workerId: 'bg_qa', role: 'qa', dataRoot: badGitData });
      ticketTransition({ workspacePath: badGitDir, ticketId: 'T-1', leaseId: (bgq.lease as { leaseId: string }).leaseId, workerId: 'bg_qa', targetStatus: 'ACCEPTED', dataRoot: badGitData });
      const bgi = ticketClaim({ workspacePath: badGitDir, ticketId: 'T-1', workerId: 'bg_int', role: 'integrator', dataRoot: badGitData });
      ticketTransition({ workspacePath: badGitDir, ticketId: 'T-1', leaseId: (bgi.lease as { leaseId: string }).leaseId, workerId: 'bg_int', targetStatus: 'INTEGRATED', dataRoot: badGitData });
      const delHead = gitExec(badGitDir, 'rev-parse', 'HEAD');
      verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_manifest',
        manifest: { revisionId: delHead, gitHead: delHead, changedFiles: ['calculator.cjs', 'obsolete.cjs'], artifactPaths: [], environment: 'local' },
        dataRoot: badGitData
      });
      verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_tests',
        tests: { testerWorkerId: 'bg_t', revisionId: delHead, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] },
        dataRoot: badGitData
      });
      verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'bg_m', revisionId: delHead, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: badGitData
      });
      verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'bg_e', revisionId: delHead, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: badGitData
      });
      assert.equal(verifyDelivery({ workspacePath: badGitDir, action: 'evaluate', dataRoot: badGitData }).verdict, 'VERIFIED');

      fs.writeFileSync(path.join(badGitDir, '.git', 'HEAD'), 'corrupt-head-pointer\n');
      const corruptEval = verifyDelivery({ workspacePath: badGitDir, action: 'evaluate', dataRoot: badGitData });
      assert.equal(corruptEval.verdict, 'OPEN');
      assert.ok((corruptEval.unmetConditions as string[]).some((msg) => msg.includes('Unable to verify live workspace snapshot')));
      const corruptStatus = projectStatus({ workspacePath: badGitDir, dataRoot: badGitData }).status as {
        phase: string;
        verification: { currentlyVerified: boolean; snapshotError: string | null };
      };
      assert.equal(corruptStatus.phase, 'UNVERIFIED');
      assert.equal(corruptStatus.verification.currentlyVerified, false);
      assert.ok(corruptStatus.verification.snapshotError);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('blocks hygieneFiles narrowing, resume phase escalation, and post-approval craft policy weakening', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v012-adv-'));
    const gitExec = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Secondnature Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Secondnature Test',
          GIT_COMMITTER_EMAIL: 'test@example.com'
        }
      }).trim();
    try {
      const repoDir = path.join(tempRoot, 'repo');
      const dataRoot = path.join(tempRoot, 'data');
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(dataRoot, { recursive: true });
      gitExec(repoDir, 'init', '-q');
      fs.writeFileSync(path.join(repoDir, 'legacy.cjs'), '// pre-existing untouched comment\nmodule.exports = 1;\n');
      gitExec(repoDir, 'add', '.');
      gitExec(repoDir, 'commit', '-qm', 'Baseline');

      const previewFile = path.join(dataRoot, 'preview.txt');
      fs.writeFileSync(previewFile, '1 + 2 = 3');
      projectInit({
        workspacePath: repoDir,
        originalRequest: 'Build an addition calculator',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Add 1 and 2 to return 3', acceptanceCriteria: ['1+2=3'] }],
        dataRoot
      });
      planSubmit({
        workspacePath: repoDir,
        slot: 'A',
        workerId: 'pa',
        title: 'Plan A',
        summary: 'Pure',
        architecture: 'Pure function',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: repoDir,
        slot: 'B',
        workerId: 'pb',
        title: 'Plan B',
        summary: 'Class',
        architecture: 'Class wrapper',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: repoDir,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'Plan A',
        selectedArchitecture: 'Pure function',
        rationale: 'Direct',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: repoDir,
        tickets: [
          {
            id: 'T-1',
            title: 'Calculator',
            description: 'Add two numbers',
            discipline: 'logic',
            requirementIds: ['REQ-01'],
            ownedPaths: ['calculator.cjs'],
            acceptanceCriteria: ['1+2=3']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: repoDir,
        scopeSummary: 'Calculator build',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: previewFile,
          summary: 'Calculator preview',
          journeys: ['add 1 and 2'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: repoDir,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const claim = ticketClaim({
        workspacePath: repoDir,
        ticketId: 'T-1',
        workerId: 'adv_dev',
        role: 'specialist',
        dataRoot
      });
      fs.writeFileSync(path.join(repoDir, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
      ticketTransition({
        workspacePath: repoDir,
        ticketId: 'T-1',
        leaseId: (claim.lease as { leaseId: string }).leaseId,
        workerId: 'adv_dev',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const qaClaim = ticketClaim({
        workspacePath: repoDir,
        ticketId: 'T-1',
        workerId: 'adv_qa',
        role: 'qa',
        dataRoot
      });
      ticketTransition({
        workspacePath: repoDir,
        ticketId: 'T-1',
        leaseId: (qaClaim.lease as { leaseId: string }).leaseId,
        workerId: 'adv_qa',
        targetStatus: 'ACCEPTED',
        dataRoot
      });
      const intClaim = ticketClaim({
        workspacePath: repoDir,
        ticketId: 'T-1',
        workerId: 'adv_int',
        role: 'integrator',
        dataRoot
      });
      ticketTransition({
        workspacePath: repoDir,
        ticketId: 'T-1',
        leaseId: (intClaim.lease as { leaseId: string }).leaseId,
        workerId: 'adv_int',
        targetStatus: 'INTEGRATED',
        dataRoot
      });

      fs.writeFileSync(path.join(repoDir, 'dirty.cjs'), '// sneaky comment\nmodule.exports = 2;\n');
      gitExec(repoDir, 'add', '.');
      gitExec(repoDir, 'commit', '-qm', 'Add clean and commented files');
      const dirtyHead = gitExec(repoDir, 'rev-parse', 'HEAD');

      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: {
          revisionId: dirtyHead,
          gitHead: dirtyHead,
          changedFiles: ['calculator.cjs'],
          artifactPaths: [],
          environment: 'local'
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'adv_tester',
          revisionId: dirtyHead,
          summary: 'ok',
          suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'adv_m',
          revisionId: dirtyHead,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'adv_e',
          revisionId: dirtyHead,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });

      const resumeBeforeEval = projectStatus({ workspacePath: repoDir, resume: true, dataRoot }).status as {
        phase: string;
      };
      assert.notEqual(resumeBeforeEval.phase, 'VERIFIED');

      const narrowedEval = verifyDelivery({
        workspacePath: repoDir,
        action: 'evaluate',
        hygieneFiles: ['calculator.cjs'],
        dataRoot
      });
      assert.equal(narrowedEval.verdict, 'OPEN');
      assert.ok(
        (narrowedEval.unmetConditions as string[]).some((msg) => msg.includes('Stray code comments detected'))
      );
      const violations = (narrowedEval.hygieneReport as { commentViolations: Array<{ file: string }> })
        .commentViolations;
      assert.ok(violations.some((v) => v.file === 'dirty.cjs'));
      assert.ok(!violations.some((v) => v.file === 'legacy.cjs'));

      const emptyHygieneEval = verifyDelivery({
        workspacePath: repoDir,
        action: 'evaluate',
        hygieneFiles: [],
        dataRoot
      });
      assert.equal(emptyHygieneEval.verdict, 'OPEN');

      const resumeAfterFailedEval = projectStatus({ workspacePath: repoDir, resume: true, dataRoot }).status as {
        phase: string;
      };
      assert.notEqual(resumeAfterFailedEval.phase, 'VERIFIED');

      fs.writeFileSync(path.join(repoDir, 'dirty.cjs'), 'module.exports = 2;\n');
      gitExec(repoDir, 'add', '.');
      gitExec(repoDir, 'commit', '-qm', 'Remove stray comment');
      const cleanHead = gitExec(repoDir, 'rev-parse', 'HEAD');
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: {
          revisionId: cleanHead,
          gitHead: cleanHead,
          changedFiles: ['calculator.cjs', 'dirty.cjs'],
          artifactPaths: [],
          environment: 'local'
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'adv_tester_2',
          revisionId: cleanHead,
          summary: 'ok',
          suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'adv_m_2',
          revisionId: cleanHead,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'adv_e_2',
          revisionId: cleanHead,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      const verifiedEval = verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot });
      assert.equal(verifiedEval.verdict, 'VERIFIED');

      projectStatus({ workspacePath: repoDir, pausePhase: 'PAUSED_USER', dataRoot });
      const resumedClean = projectStatus({ workspacePath: repoDir, resume: true, dataRoot }).status as {
        phase: string;
      };
      assert.equal(resumedClean.phase, 'VERIFIED');

      fs.writeFileSync(
        path.join(repoDir, 'SECONDNATURE.md'),
        '# Policy\n\n- Engineering profile: adaptive\n'
      );
      const resumedTampered = projectStatus({ workspacePath: repoDir, resume: true, dataRoot }).status as {
        phase: string;
        proposal: { approved: boolean; invalidatedReason: string | null };
      };
      assert.equal(resumedTampered.phase, 'CHANGE_REVIEW');
      assert.equal(resumedTampered.proposal.approved, false);
      assert.ok(resumedTampered.proposal.invalidatedReason?.includes('craft policy'));
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
