import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { computeLivePreviewHash, resolvePreviewLocationCandidate } from '../src/engine-state.js';
import {
  captureGitBaseline,
  deliveryReceipt,
  getProjectPaths,
  loadProjectState,
  mergeStructuralLimits,
  parseSecondnatureMarkdown,
  planFinalize,
  planSubmit,
  projectControl,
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
        'sn_delivery_receipt',
        'sn_plan_finalize',
        'sn_plan_submit',
        'sn_project_control',
        'sn_project_init',
        'sn_project_reset',
        'sn_project_status',
        'sn_proposal_approve',
        'sn_proposal_create',
        'sn_record_research',
        'sn_record_review',
        'sn_record_tests',
        'sn_record_visual_qa',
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
      assert.ok(initProps && !('startNewRun' in initProps) && 'initialResearch' in initProps && 'initialDecisions' in initProps);
      const resetTool = listed.tools.find((t) => t.name === 'sn_project_reset');
      const resetProps = (resetTool?.inputSchema as { properties?: Record<string, unknown> })?.properties;
      assert.ok(resetProps && 'startNewRun' in resetProps);
      const statusTool = listed.tools.find((t) => t.name === 'sn_project_status');
      const statusProps = (statusTool?.inputSchema as { properties?: Record<string, unknown> })?.properties;
      assert.ok(statusProps && 'workspacePath' in statusProps && !('unblockTicketId' in statusProps));
      assert.equal(statusTool?.annotations?.readOnlyHint, true);
      const controlTool = listed.tools.find((t) => t.name === 'sn_project_control');
      const controlProps = (controlTool?.inputSchema as { properties?: Record<string, unknown> })?.properties;
      assert.ok(controlProps && 'unblockTicketId' in controlProps && 'humanApprovalNote' in controlProps);
      const receiptTool = listed.tools.find((t) => t.name === 'sn_delivery_receipt');
      assert.equal(receiptTool?.annotations?.readOnlyHint, true);

      const call = async (name: string, args: Record<string, unknown>) =>
        parseToolResponse(await client.callTool({ name, arguments: args }));

      const originalRequest = 'Build a beautiful, local-first bookmark manager with folders, tags, and search.';
      const invalidCriteria = [{ id: 'REQ-01', text: 'Save bookmarks', acceptanceCriteria: ['Save', ''] }];
      const invalidInit = await client.callTool({
        name: 'sn_project_init',
        arguments: { workspacePath: workspace, originalRequest, initialRequirements: invalidCriteria }
      });
      assert.equal(invalidInit.isError, true);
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
      const initialReceipt = await call('sn_delivery_receipt', { workspacePath: workspace });
      const initialChecks = (initialReceipt.data.receipt as { checks: Array<{ id: string; summary: string }> }).checks;
      assert.match(initialChecks.find(check => check.id === 'visual_qa')?.summary ?? '', /not yet recorded/);
      const invalidBrief = await client.callTool({
        name: 'sn_update_brief',
        arguments: { workspacePath: workspace, mode: 'clarify', requirements: invalidCriteria }
      });
      assert.equal(invalidBrief.isError, true);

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

      for (const location of [path.join(workspace, 'src', 'preview.html'), 'My Preview.html']) {
        const unisolatedProposal = await call('sn_proposal_create', {
          workspacePath: workspace,
          scopeSummary: 'Should reject workspace preview',
          exclusions: [],
          risks: [],
          preview: {
            kind: 'interactive_ui',
            location,
            summary: 'Inside workspace tree',
            journeys: ['Add bookmark'],
            simulationsLabeled: true,
            isolatedFromProduction: true
          }
        });
        assert.equal(unisolatedProposal.isError, true, location);
        assert.equal((unisolatedProposal.data.error as { code: string }).code, 'PREVIEW_NOT_ISOLATED');
      }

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
      const manifestCall = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev,
          changedFiles: ['src/store/bookmarks.ts', 'src/ui/app.ts'],
          artifactPaths: ['dist/bookmark-manager'],
          environment: 'macOS local desktop'
        }
      });
      const manifestToken = manifestCall.data.manifestToken as string;
      assert.ok(manifestToken.startsWith('mf_'));

      const postManifestStatus = await call('sn_project_status', {
        workspacePath: workspace
      });
      assert.equal(postManifestStatus.isError, false);
      const postStatusObj = postManifestStatus.data.status as {
        deliveryManifestChangedFiles: string[];
        deliveryManifestArtifactPaths: string[];
        recordPaths: { brief: string; decisions: string; plan: string; tasks: string; previewsDir: string };
      };
      assert.deepEqual(postStatusObj.deliveryManifestChangedFiles, ['src/store/bookmarks.ts', 'src/ui/app.ts']);
      assert.deepEqual(postStatusObj.deliveryManifestArtifactPaths, ['dist/bookmark-manager']);
      assert.equal(postStatusObj.recordPaths.brief, paths.briefPath);
      assert.equal(postStatusObj.recordPaths.previewsDir, paths.previewsDir);

      const authorTesterAttempt = await call('sn_record_tests', {
        workspacePath: workspace,
        testerWorkerId: 'dev_data_1',
        manifestToken,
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
      });
      assert.equal(authorTesterAttempt.isError, true);
      assert.equal((authorTesterAttempt.data.error as { code: string }).code, 'TESTER_NOT_INDEPENDENT');

      const testsRes = await call('sn_record_tests', {
        workspacePath: workspace,
        testerWorkerId: 'e2e_tester_1',
        manifestToken,
        revisionId: rev,
        summary: 'End-of-phase E2E and persistence journeys passed.',
        suites: [
          {
            name: 'Bookmark persistence and search E2E',
            kind: 'e2e',
            requirementIds: ['REQ-01', 'REQ-02'],
            criteria: [
              { requirementId: 'REQ-01', criterion: 'Bookmarks survive restart' },
              { requirementId: 'REQ-01', criterion: 'Folder and tag filtering work' }
            ],
            passed: true,
            details: 'Verified create, tag, reload persistence, search, and error recovery.'
          }
        ]
      });
      assert.equal(testsRes.isError, false);

      await call('sn_record_review', {
        workspacePath: workspace,
        reviewType: 'maintainer',
        reviewerWorkerId: 'reviewer_maintainer',
        manifestToken,
        revisionId: rev,
        verdict: 'approve',
        productFidelityChecked: true,
        engineeringEconomyChecked: true,
        usabilityChecked: true,
        findings: []
      });

      const sameReviewerAttempt = await call('sn_record_review', {
        workspacePath: workspace,
        reviewType: 'edge_cases',
        reviewerWorkerId: 'reviewer_maintainer',
        manifestToken,
        revisionId: rev,
        verdict: 'approve',
        productFidelityChecked: true,
        engineeringEconomyChecked: true,
        usabilityChecked: true,
        findings: []
      });
      assert.equal(sameReviewerAttempt.isError, true);
      assert.equal((sameReviewerAttempt.data.error as { code: string }).code, 'REVIEWS_NOT_DISTINCT');

      await call('sn_record_review', {
        workspacePath: workspace,
        reviewType: 'edge_cases',
        reviewerWorkerId: 'reviewer_edge_cases',
        manifestToken,
        revisionId: rev,
        verdict: 'approve',
        productFidelityChecked: true,
        engineeringEconomyChecked: true,
        usabilityChecked: true,
        findings: []
      });

      const preVisualEval = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'evaluate'
      });
      assert.equal(preVisualEval.isError, false);
      assert.equal(preVisualEval.data.verdict, 'OPEN');

      await call('sn_record_visual_qa', {
        workspacePath: workspace,
        reviewerWorkerId: 'visual_qa_1',
        manifestToken,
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
      });

      const finalEval = await call('sn_verify_delivery', {
        workspacePath: workspace,
        action: 'evaluate'
      });
      assert.equal(finalEval.isError, false);
      assert.equal(finalEval.data.verdict, 'VERIFIED');
      assert.deepEqual(finalEval.data.unmetConditions, []);
      const receipt = await call('sn_delivery_receipt', { workspacePath: workspace });
      const rows = (receipt.data.receipt as { requirements: Array<{ traceability: string }> }).requirements;
      assert.deepEqual(rows.map(row => row.traceability), ['criteria', 'requirement']);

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

      projectControl({ workspacePath: workspace, releaseLeaseId: lease3, dataRoot });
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

      projectControl({
        workspacePath: projectA.workspace,
        pausePhase: 'STOPPED_LIMIT',
        dataRoot: projectA.dataRoot
      });
      assertErrorCode(
        () =>
          projectControl({
            workspacePath: projectA.workspace,
            unblockTicketId: 'T-1',
            humanApprovalNote: '   ',
            dataRoot: projectA.dataRoot
          }),
        'HUMAN_APPROVAL_REQUIRED'
      );
      assertErrorCode(
        () =>
          projectControl({
            workspacePath: projectA.workspace,
            unblockTicketId: 'T-2',
            humanApprovalNote: 'Not escalated yet',
            dataRoot: projectA.dataRoot
          }),
        'TICKET_NOT_ESCALATED'
      );
      const unblockedRes = projectControl({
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

      const reconciled = projectControl({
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
        'secondnature://references/visual-ux-rubric',
        'ui://secondnature/delivery-receipt',
        'ui://secondnature/proposal-review'
      ]);

      for (const appUri of ['ui://secondnature/delivery-receipt', 'ui://secondnature/proposal-review']) {
        const readApp = await client.readResource({ uri: appUri });
        const appItem = readApp.contents[0] as { text?: string; mimeType?: string } | undefined;
        assert.equal(appItem?.mimeType, 'text/html;profile=mcp-app');
        assert.ok(appItem?.text?.includes('<!doctype html>'));
      }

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
      const tok1 = manifestRes.manifestToken as string;
      assert.equal(manifestRes.phase, 'TESTING');

      const earlyVisual = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_early',
          manifestToken: tok1,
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
          manifestToken: tok1,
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
          manifestToken: tok1,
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
          manifestToken: tok1,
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
          manifestToken: tok1,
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
          manifestToken: tok1,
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
          manifestToken: tok1,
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
            ownedPaths: ['src/editor.ts', 'src/editor.css'],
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
      fs.writeFileSync(path.join(workspace, 'src', 'editor.css'), ':root { --toolbar-fg: #94a3b8; }\n');
      completeTicket('T-2', '1', 'src/editor.ts', 'export const editorTheme = "light";\n');

      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'notes.js'), 'export const notesBuilt = 1;\n');
      const rev1 = 'rev-targeted-001';
      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev1,
          changedFiles: ['src/store.ts', 'src/editor.ts', 'src/editor.css'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tok1,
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
          manifestToken: tok1,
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
          manifestToken: tok1,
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
          manifestToken: tok1,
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
        priorManifestToken: tok1,
        priorRevisionId: rev1,
        targetManifestToken: null,
        targetRevisionId: null,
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
            priorManifestToken: string | null;
            priorRevisionId: string | null;
            targetManifestToken: string | null;
            targetRevisionId: string | null;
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
        priorManifestToken: tok1,
        priorRevisionId: rev1,
        targetManifestToken: null,
        targetRevisionId: null,
        invalidatedGates: ['visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      completeTicket('T-2', '2', 'src/editor.css', ':root { --toolbar-fg: #0f172a; }\n');

      const rev2 = 'rev-targeted-002';
      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev2,
          changedFiles: ['src/editor.css'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tok2 = mf2.manifestToken as string;
      const mf2Audit = mf2.carryoverAudit as {
        changedWorkspacePaths: string[];
        outOfScopePaths: string[];
        nonVisualChangedPaths: string[];
        carryoverRevoked: boolean;
      };
      assert.deepEqual(mf2Audit.changedWorkspacePaths, ['src/editor.css']);
      assert.deepEqual(mf2Audit.outOfScopePaths, []);
      assert.deepEqual(mf2Audit.nonVisualChangedPaths, []);
      assert.equal(mf2Audit.carryoverRevoked, false);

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
          manifestToken: tok2,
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
      const missingVisualTargeted = missingVisualEval.targetedReopen as Record<string, unknown>;
      assert.equal(missingVisualTargeted.priorManifestToken, tok1);
      assert.equal(missingVisualTargeted.priorRevisionId, rev1);
      assert.equal(missingVisualTargeted.targetManifestToken, tok2);
      assert.equal(missingVisualTargeted.targetRevisionId, rev2);
      assert.deepEqual(missingVisualTargeted.invalidatedGates, ['visual_qa']);
      assert.deepEqual(missingVisualTargeted.reopenedTicketIds, ['T-2']);

      const passedVisualRev2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_2',
          manifestToken: tok2,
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
      const verifiedTargeted = verifiedEval.targetedReopen as Record<string, unknown>;
      assert.equal(verifiedTargeted.priorManifestToken, tok1);
      assert.equal(verifiedTargeted.priorRevisionId, rev1);
      assert.equal(verifiedTargeted.targetManifestToken, tok2);
      assert.equal(verifiedTargeted.targetRevisionId, rev2);
      assert.deepEqual(verifiedTargeted.invalidatedGates, ['visual_qa']);
      assert.deepEqual(verifiedTargeted.reopenedTicketIds, ['T-2']);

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

      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: workspace,
            scopeSummary: 'Stale plan proposal attempt after amend',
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
          }),
        'PLAN_REVIEW_STALE'
      );

      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa_collab',
        title: 'CRDT sync',
        summary: 'Local-first CRDT collaborative editor',
        architecture: 'CRDT document layer + conflict-free merge',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb_collab',
        title: 'OT server sync',
        summary: 'Operational transform server merge',
        architecture: 'Centralized OT merge queue',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic_collab',
        decision: 'select_A',
        selectedTitle: 'CRDT sync',
        selectedArchitecture: 'CRDT document layer + conflict-free merge',
        rationale: 'Preserves local edits offline',
        criteriaAssessment: { fidelity: 'high' },
        dataRoot
      });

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
      const mf3 = verifyDelivery({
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
      const tok3 = mf3.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_3',
          manifestToken: tok3,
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
          manifestToken: tok3,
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
          manifestToken: tok3,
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
        priorManifestToken: tok3,
        priorRevisionId: rev3,
        targetManifestToken: null,
        targetRevisionId: null,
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
        priorManifestToken: tok3,
        priorRevisionId: rev3,
        targetManifestToken: null,
        targetRevisionId: null,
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
      const tokHead1 = manifestRes.manifestToken as string;
      assert.equal(typeof manifestRes.workspaceDigest, 'string');
      assert.equal(manifestRes.dirty, false);

      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tokHead1,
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
          manifestToken: tokHead1,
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
          manifestToken: tokHead1,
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
              manifestToken: tokHead1,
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

      const mfNested = verifyDelivery({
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
      const tokNested = mfNested.manifestToken as string;
      verifyDelivery({
        workspacePath: calcDir,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tokNested,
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
          manifestToken: tokNested,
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
          manifestToken: tokNested,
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
      const mfWt = verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_manifest',
        manifest: { revisionId: wtRev, gitHead: wtRev, changedFiles: ['calculator.cjs'], artifactPaths: [], environment: 'wt' },
        dataRoot: wtData
      });
      const tokWt = mfWt.manifestToken as string;
      verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_tests',
        tests: { testerWorkerId: 'wt_tester', manifestToken: tokWt, revisionId: wtRev, summary: 'ok', suites: [{ name: 'wt', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] },
        dataRoot: wtData
      });
      verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'wt_m', manifestToken: tokWt, revisionId: wtRev, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: wtData
      });
      verifyDelivery({
        workspacePath: wtCalc,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'wt_e', manifestToken: tokWt, revisionId: wtRev, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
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

      const mfUi = verifyDelivery({
        workspacePath: uiDir,
        action: 'record_manifest',
        manifest: { revisionId: uiRev1, gitHead: uiRev1, changedFiles: ['calculator.cjs'], artifactPaths: [], environment: 'local' },
        dataRoot: uiData
      });
      const tokUi = mfUi.manifestToken as string;
      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_tests',
        tests: { testerWorkerId: 'ui_tester', manifestToken: tokUi, revisionId: uiRev1, summary: 'ok', suites: [{ name: 'ui', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] },
        dataRoot: uiData
      });
      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'ui_m', manifestToken: tokUi, revisionId: uiRev1, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: uiData
      });
      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'ui_e', manifestToken: tokUi, revisionId: uiRev1, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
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
            visualQa: { reviewerWorkerId: 'ui_vis', manifestToken: tokUi, revisionId: uiRev1, surface: 'webapp', applicable: false, rubric: allFalseRubric, findings: [] },
            dataRoot: uiData
          }),
        'VISUAL_QA_REQUIRED_FOR_UI'
      );
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: uiDir,
            action: 'record_visual_qa',
            visualQa: { reviewerWorkerId: 'ui_builder', manifestToken: tokUi, revisionId: uiRev1, surface: 'webapp', applicable: true, rubric: allTrueRubric, findings: [] },
            dataRoot: uiData
          }),
        'VISUAL_REVIEWER_NOT_INDEPENDENT'
      );
      const unverifiedSurfaceRes = verifyDelivery({
        workspacePath: uiDir,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'ui_vis', manifestToken: tokUi, revisionId: uiRev1, surface: 'UNVERIFIED_VISUAL', applicable: true, rubric: allTrueRubric, findings: [] },
        dataRoot: uiData
      });
      assert.equal(unverifiedSurfaceRes.passed, false);
      assert.equal(verifyDelivery({ workspacePath: uiDir, action: 'evaluate', dataRoot: uiData }).verdict, 'OPEN');

      verifyDelivery({
        workspacePath: uiDir,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'ui_vis', manifestToken: tokUi, revisionId: uiRev1, surface: 'Desktop browser', applicable: true, rubric: allTrueRubric, findings: [] },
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
      projectControl({ workspacePath: limDir, pausePhase: 'PAUSED_USER', dataRoot: limData });
      const resumedSame = projectControl({ workspacePath: limDir, resume: true, dataRoot: limData }).status as {
        config: { structuralLimits: { maxConcurrentWorkers: number } };
        proposal: { approved: boolean };
      };
      assert.equal(resumedSame.config.structuralLimits.maxConcurrentWorkers, 1);
      assert.equal(resumedSame.proposal.approved, true);
      assertErrorCode(
        () => ticketClaim({ workspacePath: limDir, ticketId: 'T-2', workerId: 'w2', role: 'specialist', dataRoot: limData }),
        'CONCURRENCY_LIMIT_EXCEEDED'
      );

      projectControl({ workspacePath: limDir, pausePhase: 'PAUSED_USER', dataRoot: limData });
      fs.writeFileSync(path.join(limDir, 'SECONDNATURE.md'), '# SECONDNATURE.md\n\n## Structural Limits\n- Max concurrent workers: 3\n');
      const resumedRelaxed = projectControl({ workspacePath: limDir, resume: true, dataRoot: limData }).status as {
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
      bootstrapVerifiedBuild(tgDir, tgData, { hasUi: true });
      ticketUpsert({
        workspacePath: tgDir,
        tickets: [
          {
            id: 'T-1',
            title: 'Calculator and styles',
            description: 'Add and theme',
            discipline: 'ui',
            requirementIds: ['REQ-01'],
            ownedPaths: ['calculator.cjs', 'theme.css'],
            acceptanceCriteria: ['1 + 2 = 3', 'Accessible contrast']
          }
        ],
        dataRoot: tgData
      });
      const tgPreview = path.join(tgData, 'preview.html');
      fs.writeFileSync(tgPreview, '<main>Calc Preview</main>\n');
      const tgProp = proposalCreate({
        workspacePath: tgDir,
        scopeSummary: 'Calc with stylesheet',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: tgPreview,
          summary: 'Calc preview',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot: tgData
      });
      proposalApprove({ workspacePath: tgDir, proposalHash: tgProp.proposalHash as string, approved: true, dataRoot: tgData });
      const runCycle = (fileName: string, content: string, workerSuffix: string) => {
        const sc = ticketClaim({ workspacePath: tgDir, ticketId: 'T-1', workerId: `dev_${workerSuffix}`, role: 'specialist', dataRoot: tgData });
        fs.writeFileSync(path.join(tgDir, fileName), content);
        ticketTransition({ workspacePath: tgDir, ticketId: 'T-1', leaseId: (sc.lease as { leaseId: string }).leaseId, workerId: `dev_${workerSuffix}`, targetStatus: 'IN_QA', dataRoot: tgData });
        const qc = ticketClaim({ workspacePath: tgDir, ticketId: 'T-1', workerId: `qa_${workerSuffix}`, role: 'qa', dataRoot: tgData });
        ticketTransition({ workspacePath: tgDir, ticketId: 'T-1', leaseId: (qc.lease as { leaseId: string }).leaseId, workerId: `qa_${workerSuffix}`, targetStatus: 'ACCEPTED', dataRoot: tgData });
        const ic = ticketClaim({ workspacePath: tgDir, ticketId: 'T-1', workerId: `int_${workerSuffix}`, role: 'integrator', dataRoot: tgData });
        ticketTransition({ workspacePath: tgDir, ticketId: 'T-1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${workerSuffix}`, targetStatus: 'INTEGRATED', dataRoot: tgData });
      };
      fs.writeFileSync(path.join(tgDir, 'theme.css'), ':root { color: #64748b; }\n');
      runCycle('calculator.cjs', 'module.exports = (a, b) => a + b;\n', '1');
      gitExec(tgDir, 'add', '.');
      gitExec(tgDir, 'commit', '-qm', 'Commit A');
      const revA = gitExec(tgDir, 'rev-parse', 'HEAD');
      const mfA = verifyDelivery({ workspacePath: tgDir, action: 'record_manifest', manifest: { revisionId: revA, gitHead: revA, changedFiles: ['calculator.cjs', 'theme.css'], artifactPaths: [], environment: 'local' }, dataRoot: tgData });
      const tokA = mfA.manifestToken as string;
      verifyDelivery({ workspacePath: tgDir, action: 'record_tests', tests: { testerWorkerId: 't_a', manifestToken: tokA, revisionId: revA, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'm_a', manifestToken: tokA, revisionId: revA, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'e_a', manifestToken: tokA, revisionId: revA, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_visual_qa', visualQa: { reviewerWorkerId: 'v_a', manifestToken: tokA, revisionId: revA, surface: 'Desktop browser', applicable: true, rubric: allTrueRubric, findings: [] }, dataRoot: tgData });
      assert.equal(verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData }).verdict, 'VERIFIED');

      ticketTransition({
        workspacePath: tgDir,
        ticketId: 'T-1',
        workerId: 'int_1',
        targetStatus: 'REOPENED',
        summary: 'Increase contrast in stylesheet',
        evidence: 'CSS contrast tweak',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot: tgData
      });
      runCycle('theme.css', ':root { color: #0f172a; }\n', '2');
      gitExec(tgDir, 'add', '.');
      gitExec(tgDir, 'commit', '-qm', 'Commit B');
      const revB = gitExec(tgDir, 'rev-parse', 'HEAD');
      const mfB = verifyDelivery({ workspacePath: tgDir, action: 'record_manifest', manifest: { revisionId: revB, gitHead: revB, changedFiles: ['theme.css'], artifactPaths: [], environment: 'local' }, dataRoot: tgData });
      const tokB = mfB.manifestToken as string;
      verifyDelivery({ workspacePath: tgDir, action: 'record_tests', tests: { testerWorkerId: 't_b', manifestToken: tokB, revisionId: revB, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_visual_qa', visualQa: { reviewerWorkerId: 'v_b', manifestToken: tokB, revisionId: revB, surface: 'Desktop browser', applicable: true, rubric: allTrueRubric, findings: [] }, dataRoot: tgData });
      assert.equal(verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData }).verdict, 'VERIFIED');
      assert.equal(verifyDelivery({ workspacePath: tgDir, action: 'evaluate', dataRoot: tgData }).verdict, 'VERIFIED');

      fs.writeFileSync(path.join(tgDir, 'other.cjs'), 'exports.extra = 1;\n');
      gitExec(tgDir, 'add', '.');
      gitExec(tgDir, 'commit', '-qm', 'Commit C');
      const revC = gitExec(tgDir, 'rev-parse', 'HEAD');
      const mfC = verifyDelivery({ workspacePath: tgDir, action: 'record_manifest', manifest: { revisionId: revC, gitHead: revC, changedFiles: ['theme.css', 'other.cjs'], artifactPaths: [], environment: 'local' }, dataRoot: tgData });
      const tokC = mfC.manifestToken as string;
      verifyDelivery({ workspacePath: tgDir, action: 'record_tests', tests: { testerWorkerId: 't_c', manifestToken: tokC, revisionId: revC, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] }, dataRoot: tgData });
      verifyDelivery({ workspacePath: tgDir, action: 'record_visual_qa', visualQa: { reviewerWorkerId: 'v_c', manifestToken: tokC, revisionId: revC, surface: 'Desktop browser', applicable: true, rubric: allTrueRubric, findings: [] }, dataRoot: tgData });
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
      const mfBg = verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_manifest',
        manifest: { revisionId: delHead, gitHead: delHead, changedFiles: ['calculator.cjs', 'obsolete.cjs'], artifactPaths: [], environment: 'local' },
        dataRoot: badGitData
      });
      const tokBg = mfBg.manifestToken as string;
      verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_tests',
        tests: { testerWorkerId: 'bg_t', manifestToken: tokBg, revisionId: delHead, summary: 'ok', suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }] },
        dataRoot: badGitData
      });
      verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'bg_m', manifestToken: tokBg, revisionId: delHead, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: badGitData
      });
      verifyDelivery({
        workspacePath: badGitDir,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'bg_e', manifestToken: tokBg, revisionId: delHead, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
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

      const mfDirty = verifyDelivery({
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
      const tokDirty = mfDirty.manifestToken as string;
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'adv_tester',
          manifestToken: tokDirty,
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
          manifestToken: tokDirty,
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
          manifestToken: tokDirty,
          revisionId: dirtyHead,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });

      const resumeBeforeEval = projectControl({ workspacePath: repoDir, resume: true, dataRoot }).status as {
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

      const resumeAfterFailedEval = projectControl({ workspacePath: repoDir, resume: true, dataRoot }).status as {
        phase: string;
      };
      assert.notEqual(resumeAfterFailedEval.phase, 'VERIFIED');

      fs.writeFileSync(path.join(repoDir, 'dirty.cjs'), 'module.exports = 2;\n');
      gitExec(repoDir, 'add', '.');
      gitExec(repoDir, 'commit', '-qm', 'Remove stray comment');
      const cleanHead = gitExec(repoDir, 'rev-parse', 'HEAD');
      const mfClean = verifyDelivery({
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
      const tokClean = mfClean.manifestToken as string;
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'adv_tester_2',
          manifestToken: tokClean,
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
          manifestToken: tokClean,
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
          manifestToken: tokClean,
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

      projectControl({ workspacePath: repoDir, pausePhase: 'PAUSED_USER', dataRoot });
      const resumedClean = projectControl({ workspacePath: repoDir, resume: true, dataRoot }).status as {
        phase: string;
      };
      assert.equal(resumedClean.phase, 'VERIFIED');

      fs.writeFileSync(
        path.join(repoDir, 'SECONDNATURE.md'),
        '# Policy\n\n- Engineering profile: adaptive\n'
      );
      const resumedTampered = projectControl({ workspacePath: repoDir, resume: true, dataRoot }).status as {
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

  it('enforces V01 immutable manifestToken binding across same Git HEAD, restarts, proposal replacement, and single-use carryover', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v013-v01-'));
    const repoDir = path.join(tempRoot, 'repo');
    const dataRoot = path.join(tempRoot, 'data');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });
    const gitExec = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com'
        }
      }).trim();

    try {
      gitExec('init', '-q');
      fs.writeFileSync(path.join(repoDir, 'calc.cjs'), 'module.exports = (a, b) => a + b;\n');
      gitExec('add', '.');
      gitExec('commit', '-qm', 'Init calc');
      const head = gitExec('rev-parse', 'HEAD');

      const previewFile = path.join(dataRoot, 'preview.txt');
      fs.writeFileSync(previewFile, '1 + 2 = 3');

      projectInit({
        workspacePath: repoDir,
        originalRequest: 'Add two numbers',
        assignmentType: 'full_build',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Return a + b', acceptanceCriteria: ['1 + 2 = 3'] }],
        dataRoot
      });
      planSubmit({
        workspacePath: repoDir,
        slot: 'A',
        workerId: 'pa',
        title: 'Plan A',
        summary: 'Add',
        architecture: 'Pure add',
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
        summary: 'Wrap',
        architecture: 'Wrapper',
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
        selectedArchitecture: 'Pure add',
        rationale: 'Clean',
        criteriaAssessment: { clarity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: repoDir,
        tickets: [
          {
            id: 'T-1',
            title: 'Adder',
            description: 'Implement add',
            discipline: 'logic',
            requirementIds: ['REQ-01'],
            ownedPaths: ['calc.cjs'],
            acceptanceCriteria: ['1 + 2 = 3']
          }
        ],
        dataRoot
      });
      const prop1 = proposalCreate({
        workspacePath: repoDir,
        scopeSummary: 'Adder v1',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Calc UI',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath: repoDir, proposalHash: prop1.proposalHash as string, approved: true, dataRoot });

      const c1 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-1', workerId: 'dev_1', role: 'specialist', dataRoot });
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-1', leaseId: (c1.lease as { leaseId: string }).leaseId, workerId: 'dev_1', targetStatus: 'IN_QA', dataRoot });
      const q1 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-1', workerId: 'qa_1', role: 'qa', dataRoot });
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-1', leaseId: (q1.lease as { leaseId: string }).leaseId, workerId: 'qa_1', targetStatus: 'ACCEPTED', dataRoot });
      const i1 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-1', workerId: 'int_1', role: 'integrator', dataRoot });
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-1', leaseId: (i1.lease as { leaseId: string }).leaseId, workerId: 'int_1', targetStatus: 'INTEGRATED', dataRoot });

      const mf1 = verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['calc.cjs'], artifactPaths: [], environment: 'local' },
        dataRoot
      });
      const token1 = mf1.manifestToken as string;

      fs.writeFileSync(path.join(repoDir, 'calc.cjs'), 'module.exports = (a, b) => a - b;\n');
      const mf2 = verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['calc.cjs'], artifactPaths: [], environment: 'local' },
        dataRoot
      });
      const token2 = mf2.manifestToken as string;
      assert.notEqual(token1, token2);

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
            workspacePath: repoDir,
            action: 'record_tests',
            tests: { testerWorkerId: 'tester_1', manifestToken: token1, revisionId: head, summary: 'stale', suites: [{ name: 'add', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: '3' }] },
            dataRoot
          }),
        'MANIFEST_TOKEN_MISMATCH'
      );
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_review',
            review: { reviewType: 'maintainer', reviewerWorkerId: 'rev_m', manifestToken: token1, revisionId: head, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
            dataRoot
          }),
        'MANIFEST_TOKEN_MISMATCH'
      );
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_review',
            review: { reviewType: 'edge_cases', reviewerWorkerId: 'rev_e', manifestToken: token1, revisionId: head, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
            dataRoot
          }),
        'MANIFEST_TOKEN_MISMATCH'
      );
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_visual_qa',
            visualQa: { reviewerWorkerId: 'rev_v', manifestToken: token1, revisionId: head, surface: 'Browser', applicable: true, rubric: allTrueRubric, findings: [] },
            dataRoot
          }),
        'MANIFEST_TOKEN_MISMATCH'
      );

      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve(import.meta.dirname, '../../dist/cli.js'), '--data-dir', dataRoot],
        stderr: 'pipe'
      });
      const client = new Client({ name: 'v01-restart-client', version: '0.2.0' });
      await client.connect(transport);
      try {
        const staleRestartRes = await client.callTool({
          name: 'sn_record_tests',
          arguments: {
            workspacePath: repoDir,
            testerWorkerId: 'tester_1',
            manifestToken: token1,
            revisionId: head,
            summary: 'late after restart',
            suites: [{ name: 'add', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: '3' }]
          }
        });
        assert.equal(staleRestartRes.isError, true);
        const parsedErr = JSON.parse((staleRestartRes.content as Array<{ text: string }>)[0]!.text);
        assert.equal(parsedErr.error.code, 'MANIFEST_TOKEN_MISMATCH');
      } finally {
        await client.close();
      }

      const prop2 = proposalCreate({
        workspacePath: repoDir,
        scopeSummary: 'Adder v2 repaired',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Calc UI v2',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath: repoDir, proposalHash: prop2.proposalHash as string, approved: true, dataRoot });
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_tests',
            tests: { testerWorkerId: 'tester_1', manifestToken: token2, revisionId: head, summary: 'stale across proposal', suites: [{ name: 'add', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: '3' }] },
            dataRoot
          }),
        'MANIFEST_TOKEN_MISMATCH'
      );

      fs.writeFileSync(path.join(repoDir, 'calc.cjs'), 'module.exports = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(repoDir, 'calc.test.cjs'), 'const add = require("./calc.cjs");\nif (add(1, 2) !== 3) process.exit(1);\n');
      const mfRepaired = verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['calc.cjs', 'calc.test.cjs'], environment: 'local' },
        dataRoot
      });
      const tokenRepaired = mfRepaired.manifestToken as string;
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_tests',
        tests: { testerWorkerId: 'tester_2', manifestToken: tokenRepaired, revisionId: head, summary: '1+2=3 verified', suites: [{ name: 'add', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: '3' }] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'rev_m2', manifestToken: tokenRepaired, revisionId: head, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'rev_e2', manifestToken: tokenRepaired, revisionId: head, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'rev_v2', manifestToken: tokenRepaired, revisionId: head, surface: 'Browser', applicable: true, rubric: allTrueRubric, findings: [] },
        dataRoot
      });
      assert.equal(verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('enforces V02 requirement reservation, duplicate rejection, legacy ambiguity handling, V03 orthogonal holds, and V04 material upsert reopen', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v013-v02-v04-'));
    const repoDir = path.join(tempRoot, 'repo');
    const dataRoot = path.join(tempRoot, 'data');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });
    try {
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: repoDir,
            originalRequest: 'Duplicate explicit IDs',
            hasUi: false,
            initialRequirements: [
              { id: 'REQ-02', text: 'First' },
              { id: 'REQ-02', text: 'Second' }
            ],
            dataRoot
          }),
        'DUPLICATE_REQUIREMENT_ID'
      );

      projectInit({
        workspacePath: repoDir,
        originalRequest: 'Build addition and division calculator',
        hasUi: false,
        initialRequirements: [
          { text: 'Support addition' },
          { id: 'REQ-02', text: 'Support subtraction' },
          { text: 'Support division' }
        ],
        dataRoot
      });
      const paths = getProjectPaths(repoDir, dataRoot);
      const stateAfterInit = loadProjectState(paths)!;
      assert.deepEqual(
        stateAfterInit.requirements.map((r) => r.id),
        ['REQ-01', 'REQ-02', 'REQ-03']
      );

      stateAfterInit.requirements.push({
        id: 'REQ-02',
        text: 'Legacy colliding requirement',
        status: 'active',
        revision: 1,
        source: 'original_request',
        acceptanceCriteria: [],
        createdAt: stateAfterInit.createdAt,
        updatedAt: stateAfterInit.updatedAt
      });
      saveProjectState(paths, stateAfterInit);
      const dupStatus = projectStatus({ workspacePath: repoDir, dataRoot }).status as {
        duplicateRequirementIds: string[];
      };
      assert.deepEqual(dupStatus.duplicateRequirementIds, ['REQ-02']);
      assertErrorCode(
        () =>
          ticketUpsert({
            workspacePath: repoDir,
            tickets: [
              {
                id: 'T-1',
                title: 'Add',
                description: 'Add',
                discipline: 'logic',
                requirementIds: ['REQ-01'],
                ownedPaths: ['add.cjs'],
                acceptanceCriteria: ['1+2=3']
              }
            ],
            dataRoot
          }),
        'AMBIGUOUS_REQUIREMENT_IDS'
      );

      const reconciled = updateBrief({
        workspacePath: repoDir,
        mode: 'clarify',
        reconcileDuplicateRequirementIds: [{ index: 3, newId: 'REQ-04' }],
        requirements: [{ id: 'REQ-04', text: 'Legacy reconciled', status: 'removed' }],
        dataRoot
      });
      assert.deepEqual(reconciled.duplicateRequirementIds, []);

      updateBrief({
        workspacePath: repoDir,
        mode: 'clarify',
        requirements: [{ id: 'REQ-02', text: 'Subtraction dropped', status: 'removed' }],
        dataRoot
      });

      planSubmit({ workspacePath: repoDir, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planSubmit({ workspacePath: repoDir, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planFinalize({ workspacePath: repoDir, action: 'record_review', reviewerWorkerId: 'critic', decision: 'select_A', selectedTitle: 'A', selectedArchitecture: 'A', rationale: 'ok', criteriaAssessment: { ok: 'yes' }, dataRoot });

      const previewFile = path.join(dataRoot, 'preview.txt');
      fs.writeFileSync(previewFile, 'calc preview');
      ticketUpsert({
        workspacePath: repoDir,
        tickets: [
          { id: 'T-1', title: 'Add', description: 'Add two numbers', discipline: 'logic', requirementIds: ['REQ-01'], ownedPaths: ['add.cjs'], acceptanceCriteria: ['1+2=3'] },
          { id: 'T-2', title: 'Format', description: 'Format result', discipline: 'logic', requirementIds: ['REQ-03'], dependencies: ['T-1'], ownedPaths: ['div.cjs'], acceptanceCriteria: ['6/2=3'] },
          { id: 'T-3', title: 'Helper', description: 'Unrelated util', discipline: 'logic', isTechnicalDependency: true, technicalJustification: 'shared util', requirementIds: [], ownedPaths: ['util.cjs'], acceptanceCriteria: ['ok'] }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: repoDir,
        scopeSummary: 'Add and divide',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: previewFile, summary: 'demo', journeys: ['add', 'div'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot
      });
      proposalApprove({ workspacePath: repoDir, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const completeTicket = (id: string, suffix: string, file: string, body: string) => {
        const sc = ticketClaim({ workspacePath: repoDir, ticketId: id, workerId: `dev_${suffix}`, role: 'specialist', dataRoot });
        fs.writeFileSync(path.join(repoDir, file), body);
        ticketTransition({ workspacePath: repoDir, ticketId: id, leaseId: (sc.lease as { leaseId: string }).leaseId, workerId: `dev_${suffix}`, targetStatus: 'IN_QA', dataRoot });
        const qc = ticketClaim({ workspacePath: repoDir, ticketId: id, workerId: `qa_${suffix}`, role: 'qa', dataRoot });
        ticketTransition({ workspacePath: repoDir, ticketId: id, leaseId: (qc.lease as { leaseId: string }).leaseId, workerId: `qa_${suffix}`, targetStatus: 'ACCEPTED', dataRoot });
        const ic = ticketClaim({ workspacePath: repoDir, ticketId: id, workerId: `int_${suffix}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: repoDir, ticketId: id, leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${suffix}`, targetStatus: 'INTEGRATED', dataRoot });
      };
      completeTicket('T-1', '1', 'add.cjs', 'module.exports = (a, b) => a + b;\n');
      completeTicket('T-2', '2', 'div.cjs', 'module.exports = (a, b) => a / b;\n');
      completeTicket('T-3', '3', 'util.cjs', 'module.exports = { ok: true };\n');

      for (const hold of ['PAUSED_USER', 'BLOCKED_PERMISSION', 'STOPPED_LIMIT'] as const) {
        projectControl({ workspacePath: repoDir, pausePhase: hold, dataRoot });
        const ev = verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot });
        assert.equal(ev.verdict, 'OPEN');
        assert.equal(ev.phase, hold);
        assertErrorCode(
          () =>
            ticketTransition({
              workspacePath: repoDir,
              ticketId: 'T-1',
              workerId: 'rev',
              targetStatus: 'REOPENED',
              summary: 'blocked during hold',
              evidence: 'must not bypass hold',
              dataRoot
            }),
          'PROJECT_PAUSED_OR_BLOCKED'
        );
        assertErrorCode(
          () =>
            verifyDelivery({
              workspacePath: repoDir,
              action: 'record_manifest',
              manifest: { revisionId: 'r1', changedFiles: ['add.cjs'], environment: 'local' },
              dataRoot
            }),
          'PROJECT_PAUSED_OR_BLOCKED'
        );
        const st = projectStatus({ workspacePath: repoDir, dataRoot }).status as { phase: string; holdState: { reason: string } | null };
        assert.equal(st.phase, hold);
        assert.equal(st.holdState?.reason, hold);
        if (hold === 'BLOCKED_PERMISSION' || hold === 'STOPPED_LIMIT') {
          assertErrorCode(
            () => projectControl({ workspacePath: repoDir, resume: true, dataRoot }),
            'HUMAN_APPROVAL_REQUIRED'
          );
          projectControl({
            workspacePath: repoDir,
            resume: true,
            humanApprovalNote: `Authorized recovery from ${hold}`,
            dataRoot
          });
        } else {
          projectControl({ workspacePath: repoDir, resume: true, dataRoot });
        }
      }

      const noopUpsert = ticketUpsert({
        workspacePath: repoDir,
        tickets: [
          { id: 'T-1', title: 'Add', description: 'Add two numbers', discipline: 'logic', requirementIds: ['REQ-01'], ownedPaths: ['add.cjs'], acceptanceCriteria: ['1+2=3'] }
        ],
        dataRoot
      });
      assert.deepEqual(noopUpsert.reopenedTicketIds, []);
      assert.deepEqual(noopUpsert.unchangedTicketIds, ['T-1']);
      assert.equal(noopUpsert.proposalInvalidated, false);

      const roundUpsert = ticketUpsert({
        workspacePath: repoDir,
        tickets: [
          { id: 'T-1', title: 'Add', description: 'Add two numbers rounded to 2 decimals', discipline: 'logic', requirementIds: ['REQ-01'], ownedPaths: ['add.cjs'], acceptanceCriteria: ['1.256 + 1.256 = 2.51'] }
        ],
        dataRoot
      });
      assert.deepEqual(roundUpsert.reopenedTicketIds, ['T-1', 'T-2']);
      assert.equal(roundUpsert.proposalInvalidated, true);

      const afterRoundState = loadProjectState(paths)!;
      assert.equal(afterRoundState.tickets.find((t) => t.id === 'T-1')?.status, 'REOPENED');
      assert.equal(afterRoundState.tickets.find((t) => t.id === 'T-2')?.status, 'PENDING');
      assert.equal(afterRoundState.tickets.find((t) => t.id === 'T-3')?.status, 'INTEGRATED');
      assert.deepEqual(afterRoundState.tickets.find((t) => t.id === 'T-1')?.authorWorkerIds, ['dev_1']);

      const resumeBlocked = projectControl({ workspacePath: repoDir, resume: true, dataRoot });
      assert.equal((resumeBlocked.status as { phase: string }).phase, 'CHANGE_REVIEW');
      assert.ok(typeof resumeBlocked.resumeBlockedReason === 'string');

      const propRound = proposalCreate({
        workspacePath: repoDir,
        scopeSummary: 'Add rounded to 2 decimals',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: previewFile, summary: 'demo', journeys: ['add', 'div'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot
      });
      proposalApprove({ workspacePath: repoDir, proposalHash: propRound.proposalHash as string, approved: true, dataRoot });

      const prematureEval = verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot });
      assert.equal(prematureEval.verdict, 'OPEN');
      assert.ok((prematureEval.unmetConditions as string[]).some((m) => m.includes('T-1(REOPENED)')));

      completeTicket('T-1', '1b', 'add.cjs', 'module.exports = (a, b) => Math.round((a + b) * 100) / 100;\n');
      completeTicket('T-2', '2b', 'div.cjs', 'module.exports = (a, b) => Math.round((a / b) * 100) / 100;\n');
      const addResult = execFileSync(
        process.execPath,
        ['-e', 'process.stdout.write(String(require(process.argv[1])(1.256, 1.256)))', path.join(repoDir, 'add.cjs')],
        { encoding: 'utf8' }
      ).trim();
      assert.equal(addResult, '2.51');

      const mf = verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: { revisionId: 'r-round', changedFiles: ['add.cjs', 'div.cjs', 'util.cjs'], environment: 'local' },
        dataRoot
      });
      const tok = mf.manifestToken as string;
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_round',
          manifestToken: tok,
          revisionId: 'r-round',
          summary: 'add and div verified',
          suites: [{ name: 'calc', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-03'], passed: true, details: '1.256+1.256=2.51, 6/2=3' }]
        },
        dataRoot
      });
      verifyDelivery({ workspacePath: repoDir, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'rm_round', manifestToken: tok, revisionId: 'r-round', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot });
      verifyDelivery({ workspacePath: repoDir, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 're_round', manifestToken: tok, revisionId: 'r-round', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot });
      assert.equal(verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('enforces V05 truthful status, V06 integrator & 3-way distinctness, V07 symmetric overlap, V08 plan freshness, V09 artifacts, V10 POSIX mode & depth 40, V11 standalone isolation, V12 single-plan, P01 privacy, and P02 annotations', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v013-v05-p02-'));
    const repoDir = path.join(tempRoot, 'repo');
    const dataRoot = path.join(tempRoot, 'data');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });

    try {
      const syntheticMarker = 'sk-test_synthetic_marker_0123456789abcdef';
      const rejectDir = path.join(tempRoot, 'reject-repo');
      const rejectData = path.join(tempRoot, 'reject-data');
      fs.mkdirSync(rejectDir, { recursive: true });
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: rejectDir,
            originalRequest: `Use token ${syntheticMarker}`,
            sensitiveInputHandling: 'reject',
            dataRoot: rejectData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assert.equal(fs.existsSync(rejectData), false);

      const redactDir = path.join(tempRoot, 'redact-repo');
      const redactData = path.join(tempRoot, 'redact-data');
      fs.mkdirSync(redactDir, { recursive: true });
      const redactInit = projectInit({
        workspacePath: redactDir,
        originalRequest: `Use token ${syntheticMarker}`,
        sensitiveInputHandling: 'redact',
        hasUi: false,
        dataRoot: redactData
      });
      const redactStatus = redactInit.status as { originalRequest: string; privacy: { originalRequestRedacted: boolean } };
      assert.equal(redactStatus.privacy.originalRequestRedacted, true);
      assert.ok(!redactStatus.originalRequest.includes(syntheticMarker));
      const redactPaths = getProjectPaths(redactDir, redactData);
      assert.ok(!fs.readFileSync(redactPaths.briefPath, 'utf8').includes(syntheticMarker));

      const retry1 = projectInit({
        workspacePath: redactDir,
        originalRequest: 'Fresh second run',
        startNewRun: true,
        hasUi: false,
        dataRoot: redactData
      });
      assert.ok(typeof retry1.archivedPreviousRunPath === 'string');
      const retry2 = projectInit({
        workspacePath: redactDir,
        originalRequest: 'Fresh second run',
        startNewRun: true,
        hasUi: false,
        dataRoot: redactData
      });
      assert.equal(retry2.deduplicatedStartNewRun, true);
      assert.equal(fs.readdirSync(redactPaths.runsDir).length, 1);

      const singlePlanDir = path.join(tempRoot, 'single-plan');
      const singlePlanData = path.join(tempRoot, 'single-plan-data');
      fs.mkdirSync(singlePlanDir, { recursive: true });
      fs.writeFileSync(
        path.join(singlePlanDir, 'SECONDNATURE.md'),
        '# SECONDNATURE.md\n\n- Engineering profile: custom\n- Require independent competing plans: false\n- Require visual preview: false\n'
      );
      projectInit({
        workspacePath: singlePlanDir,
        originalRequest: 'Single plan CLI tool',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Print hello' }],
        dataRoot: singlePlanData
      });
      const spStatus = projectStatus({ workspacePath: singlePlanDir, dataRoot: singlePlanData }).status as {
        config: { requireIndependentPlans: boolean; requireVisualPreview: boolean };
        plans: { mode: string };
      };
      assert.equal(spStatus.config.requireIndependentPlans, false);
      assert.equal(spStatus.config.requireVisualPreview, false);
      assert.equal(spStatus.plans.mode, 'single_plan');
      const spUnlock = planFinalize({
        workspacePath: singlePlanDir,
        action: 'unlock',
        reviewerWorkerId: 'critic_sp',
        dataRoot: singlePlanData
      });
      assert.equal(spUnlock.mode, 'single_plan');
      assert.equal(spUnlock.skippedDualPlanning, true);
      planFinalize({
        workspacePath: singlePlanDir,
        action: 'record_review',
        reviewerWorkerId: 'critic_sp',
        decision: 'single_plan',
        selectedTitle: 'Direct single plan',
        selectedArchitecture: 'Single file CLI',
        rationale: 'Independent planning disabled by user config',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot: singlePlanData
      });
      ticketUpsert({
        workspacePath: singlePlanDir,
        tickets: [{ id: 'T-1', title: 'Hello', description: 'Print hello', discipline: 'cli', requirementIds: ['REQ-01'], ownedPaths: ['index.js'], acceptanceCriteria: ['prints hello'] }],
        dataRoot: singlePlanData
      });
      const spPreview = path.join(singlePlanData, 'sp-preview.txt');
      fs.writeFileSync(spPreview, 'hello');
      const spProp = proposalCreate({
        workspacePath: singlePlanDir,
        scopeSummary: 'Single plan build',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: spPreview, summary: 'cli', journeys: ['hello'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot: singlePlanData
      });
      assert.ok(typeof spProp.proposalHash === 'string');

      fs.writeFileSync(path.join(repoDir, 'SECONDNATURE.md'), '# Policy\n- Engineering profile: strict\n');
      projectInit({
        workspacePath: repoDir,
        originalRequest: `Build static client (${syntheticMarker})`,
        sensitiveInputHandling: 'warn',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Render home view' }, { id: 'REQ-02', text: 'Render details view' }],
        dataRoot
      });
      planSubmit({ workspacePath: repoDir, slot: 'A', workerId: 'pa1', title: 'Static A', summary: 'Static', architecture: 'Static client', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planSubmit({ workspacePath: repoDir, slot: 'B', workerId: 'pb1', title: 'Static B', summary: 'Static B', architecture: 'Static SPA', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planFinalize({ workspacePath: repoDir, action: 'record_review', reviewerWorkerId: 'critic1', decision: 'select_A', selectedTitle: 'Static A', selectedArchitecture: 'Static client', rationale: 'Simple', criteriaAssessment: { speed: 'high' }, dataRoot });

      updateBrief({
        workspacePath: repoDir,
        mode: 'amend',
        requirements: [{ id: 'REQ-01', text: 'Serve via HTTP server API' }],
        amendment: { summary: 'Switch static client to server API', verbatimText: 'Make it an HTTP server API instead of a static client.', affectedRequirementIds: ['REQ-01'] },
        dataRoot
      });
      assertErrorCode(
        () =>
          planFinalize({
            workspacePath: repoDir,
            action: 'reaffirm',
            reviewerWorkerId: 'critic1',
            rationale: 'Should fail after amend',
            dataRoot
          }),
        'REPLAN_REQUIRED_FOR_AMENDMENT'
      );

      planSubmit({ workspacePath: repoDir, slot: 'A', workerId: 'pa2', title: 'Server A', summary: 'HTTP', architecture: 'Node HTTP API', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planSubmit({ workspacePath: repoDir, slot: 'B', workerId: 'pb2', title: 'Server B', summary: 'Fastify', architecture: 'Express API', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planFinalize({ workspacePath: repoDir, action: 'record_review', reviewerWorkerId: 'critic2', decision: 'select_A', selectedTitle: 'Server A', selectedArchitecture: 'Node HTTP API', rationale: 'Zero deps', criteriaAssessment: { economy: 'high' }, dataRoot });

      recordResearch({
        workspacePath: repoDir,
        topic: 'Node HTTP',
        conclusion: 'Use built-in node:http',
        sources: [{ url: 'https://nodejs.org/api/http.html', title: 'Node HTTP' }],
        scope: 'build',
        dataRoot
      });
      planFinalize({
        workspacePath: repoDir,
        action: 'reaffirm',
        reviewerWorkerId: 'critic2',
        rationale: 'Research confirmed built-in node:http aligns with Server A.',
        dataRoot
      });

      const previewFile = path.join(dataRoot, 'ui-preview.html');
      fs.writeFileSync(previewFile, '<h1>API UI</h1>');
      ticketUpsert({
        workspacePath: repoDir,
        tickets: [
          { id: 'T-1', title: 'Shared dir file 1', description: 'Build home', discipline: 'web', requirementIds: ['REQ-01'], ownedPaths: ['src/shared'], acceptanceCriteria: ['ok'] },
          { id: 'T-2', title: 'Shared dir file 2', description: 'Build details', discipline: 'web', requirementIds: ['REQ-02'], ownedPaths: ['src/shared/details.js'], acceptanceCriteria: ['ok'] }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: repoDir,
        scopeSummary: 'HTTP API build',
        exclusions: [],
        risks: [],
        preview: { kind: 'interactive_ui', location: previewFile, summary: 'UI', journeys: ['home'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot
      });
      proposalApprove({ workspacePath: repoDir, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const sc1 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-1', workerId: 'dev_1', role: 'specialist', dataRoot });
      fs.mkdirSync(path.join(repoDir, 'src', 'shared'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'src', 'shared', 'home.js'), 'export const home = 1;\n');
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-1', leaseId: (sc1.lease as { leaseId: string }).leaseId, workerId: 'dev_1', targetStatus: 'IN_QA', dataRoot });

      const qa1 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-1', workerId: 'qa_1', role: 'qa', dataRoot });
      assertErrorCode(
        () => ticketClaim({ workspacePath: repoDir, ticketId: 'T-2', workerId: 'dev_2', role: 'specialist', dataRoot }),
        'OWNERSHIP_CONFLICT'
      );
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-1', leaseId: (qa1.lease as { leaseId: string }).leaseId, workerId: 'qa_1', targetStatus: 'ACCEPTED', dataRoot });

      const sc2 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-2', workerId: 'dev_2', role: 'specialist', dataRoot });
      assertErrorCode(
        () => ticketClaim({ workspacePath: repoDir, ticketId: 'T-1', workerId: 'int_1', role: 'integrator', dataRoot }),
        'OWNERSHIP_CONFLICT'
      );

      const standRes = recordResearch({
        workspacePath: repoDir,
        topic: 'Side question',
        conclusion: 'Isolated note',
        sources: [{ url: 'https://example.org/spec', title: 'Spec' }],
        dataRoot
      });
      assert.equal(standRes.isolatedFromBuild, true);
      assert.equal(standRes.proposalInvalidated, false);
      const standMf = verifyDelivery({
        workspacePath: repoDir,
        scope: 'standalone',
        action: 'record_manifest',
        manifest: { revisionId: 'standalone-1', changedFiles: ['src/shared/home.js'], environment: 'local' },
        dataRoot
      });
      assert.equal(standMf.isolatedFromBuild, true);
      assert.equal(standMf.buildPhaseUnchanged, 'IMPLEMENTING');
      assert.ok((standMf.manifestToken as string).startsWith('smf_'));

      fs.writeFileSync(path.join(repoDir, 'src', 'shared', 'details.js'), 'export const details = 2;\n');
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-2', leaseId: (sc2.lease as { leaseId: string }).leaseId, workerId: 'dev_2', targetStatus: 'IN_QA', dataRoot });
      const qa2 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-2', workerId: 'qa_2', role: 'qa', dataRoot });
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-2', leaseId: (qa2.lease as { leaseId: string }).leaseId, workerId: 'qa_2', targetStatus: 'ACCEPTED', dataRoot });

      const int1 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-1', workerId: 'int_code', role: 'integrator', dataRoot });
      assertErrorCode(
        () => ticketClaim({ workspacePath: repoDir, ticketId: 'T-2', workerId: 'int_other', role: 'integrator', dataRoot }),
        'OWNERSHIP_CONFLICT'
      );
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-1', leaseId: (int1.lease as { leaseId: string }).leaseId, workerId: 'int_code', targetStatus: 'INTEGRATED', dataRoot });
      const int2 = ticketClaim({ workspacePath: repoDir, ticketId: 'T-2', workerId: 'int_code', role: 'integrator', dataRoot });
      ticketTransition({ workspacePath: repoDir, ticketId: 'T-2', leaseId: (int2.lease as { leaseId: string }).leaseId, workerId: 'int_code', targetStatus: 'INTEGRATED', dataRoot });

      const binPath = path.join(repoDir, 'dist', 'run.sh');
      fs.mkdirSync(path.dirname(binPath), { recursive: true });
      fs.writeFileSync(binPath, '#!/bin/sh\necho ok\n', { mode: 0o755 });
      fs.chmodSync(binPath, 0o755);

      let deepDir = path.join(repoDir, 'dist', 'deep40');
      for (let d = 1; d <= 40; d += 1) {
        deepDir = path.join(deepDir, `d${d}`);
      }
      fs.mkdirSync(deepDir, { recursive: true });
      fs.writeFileSync(path.join(deepDir, 'leaf.txt'), 'depth40\n');

      const mf1 = verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-1',
          changedFiles: ['src/shared/home.js', 'src/shared/details.js'],
          artifactPaths: ['dist/run.sh', 'dist/deep40'],
          environment: 'local'
        },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      const stAfterMf = projectStatus({ workspacePath: repoDir, dataRoot }).status as {
        deliveryManifestArtifactPaths: string[];
        deliveryManifest: { artifactPaths: string[]; manifestToken: string };
      };
      assert.deepEqual(stAfterMf.deliveryManifestArtifactPaths, ['dist/run.sh', 'dist/deep40']);
      assert.equal(stAfterMf.deliveryManifest.manifestToken, tok1);

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_manifest',
            manifest: { revisionId: 'rev-1', changedFiles: ['src/shared/home.js', 'src/shared/details.js'], artifactPaths: [], environment: 'local' },
            dataRoot
          }),
        'ARTIFACT_REMOVAL_NOT_AUTHORIZED'
      );

      fs.writeFileSync(path.join(repoDir, 'test-suite.js'), '// stray comment in test\nexport const ok = true;\n');
      const mfRefresh = verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-1', changedFiles: ['src/shared/home.js', 'src/shared/details.js', 'test-suite.js'], environment: 'local' },
        dataRoot
      });
      assert.equal(mfRefresh.preservedArtifactPaths, true);
      assert.deepEqual(mfRefresh.artifactPaths, ['dist/run.sh', 'dist/deep40']);
      const tok2 = mfRefresh.manifestToken as string;

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_tests',
            tests: { testerWorkerId: 'int_code', manifestToken: tok2, revisionId: 'rev-1', summary: 'int as tester', suites: [{ name: 's', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }] },
            dataRoot
          }),
        'TESTER_NOT_INDEPENDENT'
      );

      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_tests',
        tests: { testerWorkerId: 'tester_ind', manifestToken: tok2, revisionId: 'rev-1', summary: 'ok', suites: [{ name: 's', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }] },
        dataRoot
      });

      const allTrueRubric = {
        previewFidelity: true,
        visualHierarchyLayout: true,
        typographyContrast: true,
        realisticContentEdgeLengths: true,
        completeUiStates: true,
        responsiveKeyboardAccess: true,
        responsivenessPlatformFit: true
      };
      verifyDelivery({
        workspacePath: repoDir,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'rev_visual', manifestToken: tok2, revisionId: 'rev-1', surface: 'Browser', applicable: true, rubric: allTrueRubric, findings: [] },
        dataRoot
      });
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_review',
            review: { reviewType: 'maintainer', reviewerWorkerId: 'rev_visual', manifestToken: tok2, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
            dataRoot
          }),
        'REVIEWS_NOT_DISTINCT'
      );
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: repoDir,
            action: 'record_review',
            review: { reviewType: 'maintainer', reviewerWorkerId: 'int_code', manifestToken: tok2, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
            dataRoot
          }),
        'REVIEWER_NOT_INDEPENDENT'
      );

      verifyDelivery({ workspacePath: repoDir, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'rev_maint', manifestToken: tok2, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot });
      verifyDelivery({ workspacePath: repoDir, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'rev_edge', manifestToken: tok2, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot });

      const statusWithComment = projectStatus({ workspacePath: repoDir, dataRoot }).status as {
        verification: { currentlyVerified: boolean; readyToEvaluate: boolean; hygienePassed: boolean; commentViolationsCount: number };
      };
      assert.equal(statusWithComment.verification.currentlyVerified, false);
      assert.equal(statusWithComment.verification.readyToEvaluate, false);
      assert.equal(statusWithComment.verification.hygienePassed, false);
      assert.ok(statusWithComment.verification.commentViolationsCount > 0);
      assert.equal(verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot }).verdict, 'OPEN');

      fs.writeFileSync(path.join(repoDir, 'test-suite.js'), 'export const ok = true;\n');
      const mfClean = verifyDelivery({
        workspacePath: repoDir,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-clean',
          changedFiles: ['src/shared/home.js', 'src/shared/details.js', 'test-suite.js'],
          artifactPaths: ['dist/run.sh'],
          allowArtifactRemoval: true,
          artifactRemovalReason: 'deep40 fixture not part of final release artifact',
          environment: 'local'
        },
        dataRoot
      });
      const tokClean = mfClean.manifestToken as string;
      verifyDelivery({ workspacePath: repoDir, action: 'record_tests', tests: { testerWorkerId: 'tester_ind', manifestToken: tokClean, revisionId: 'rev-clean', summary: 'ok', suites: [{ name: 's', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }] }, dataRoot });
      verifyDelivery({ workspacePath: repoDir, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'rev_maint', manifestToken: tokClean, revisionId: 'rev-clean', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot });
      verifyDelivery({ workspacePath: repoDir, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'rev_edge', manifestToken: tokClean, revisionId: 'rev-clean', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot });
      verifyDelivery({ workspacePath: repoDir, action: 'record_visual_qa', visualQa: { reviewerWorkerId: 'rev_visual', manifestToken: tokClean, revisionId: 'rev-clean', surface: 'Browser', applicable: true, rubric: allTrueRubric, findings: [] }, dataRoot });

      const preEvalStatus = projectStatus({ workspacePath: repoDir, dataRoot }).status as {
        verification: { currentlyVerified: boolean; readyToEvaluate: boolean };
      };
      assert.equal(preEvalStatus.verification.readyToEvaluate, true);
      assert.equal(preEvalStatus.verification.currentlyVerified, false);

      assert.equal(verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');
      const postEvalStatus = projectStatus({ workspacePath: repoDir, dataRoot }).status as {
        verification: { currentlyVerified: boolean };
      };
      assert.equal(postEvalStatus.verification.currentlyVerified, true);

      if (process.platform !== 'win32') {
        fs.chmodSync(binPath, 0o644);
        assert.equal(verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot }).verdict, 'OPEN');
        fs.chmodSync(binPath, 0o755);
        assert.equal(verifyDelivery({ workspacePath: repoDir, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');
      }

      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve(import.meta.dirname, '../../dist/cli.js'), '--data-dir', dataRoot],
        stderr: 'pipe'
      });
      const client = new Client({ name: 'p02-annotations-client', version: '0.2.0' });
      await client.connect(transport);
      try {
        const listed = await client.listTools();
        assert.equal(listed.tools.length, 18);
        const readOnlyToolNames = new Set(['sn_project_status', 'sn_delivery_receipt']);
        const additiveToolNames = new Set([
          'sn_project_init',
          'sn_record_research',
          'sn_plan_submit',
          'sn_ticket_claim',
          'sn_record_tests',
          'sn_record_review',
          'sn_record_visual_qa'
        ]);
        for (const tool of listed.tools) {
          assert.ok(Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8') < 4096, `${tool.name} schema < 4096B`);
          assert.equal(tool.annotations?.openWorldHint, false, `${tool.name} openWorldHint`);
          if (readOnlyToolNames.has(tool.name)) {
            assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} readOnlyHint`);
            assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} destructiveHint`);
            assert.equal(tool.annotations?.idempotentHint, true, `${tool.name} idempotentHint`);
          } else {
            assert.equal(tool.annotations?.readOnlyHint, false, `${tool.name} readOnlyHint`);
            assert.equal(
              tool.annotations?.destructiveHint,
              !additiveToolNames.has(tool.name),
              `${tool.name} destructiveHint`
            );
            assert.equal(
              tool.annotations?.idempotentHint,
              tool.name === 'sn_ticket_upsert',
              `${tool.name} idempotentHint`
            );
          }
        }
      } finally {
        await client.close();
      }
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('blocks hold downgrades, unapproved reopens, paused limitOverrides, single-plan post-review tamper, stale status booleans, decision secrets, and supports implicit standalone review', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-review-hardening-'));
    try {
      const repoA = path.join(tempRoot, 'repo-a');
      const dataA = path.join(tempRoot, 'data-a');
      fs.mkdirSync(repoA, { recursive: true });
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args], {
          cwd,
          encoding: 'utf8'
        }).trim();
      git(repoA, 'init', '-q');
      git(repoA, 'commit', '-qm', 'init', '--allow-empty');

      projectInit({
        workspacePath: repoA,
        originalRequest: 'Build calculator',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Add numbers', acceptanceCriteria: ['1+2=3'] }],
        dataRoot: dataA
      });
      assertErrorCode(
        () =>
          updateBrief({
            workspacePath: repoA,
            mode: 'clarify',
            decisions: [
              {
                question: 'Credentials',
                recommendation: 'Use env vars',
                chosen: 'API_KEY=EXAMPLE_SYNTHETIC_SECRET_9999',
                consequences: 'none',
                decidedBy: 'user'
              }
            ],
            sensitiveInputHandling: 'reject',
            dataRoot: dataA
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      updateBrief({
        workspacePath: repoA,
        mode: 'clarify',
        decisions: [
          {
            question: 'Credentials',
            recommendation: 'Use env vars',
            chosen: 'API_KEY=EXAMPLE_SYNTHETIC_SECRET_9999',
            consequences: 'none',
            decidedBy: 'user'
          }
        ],
        openQuestions: ['Confirm AUTH_TOKEN=SYNTHETIC_TOKEN_8888 handling'],
        sensitiveInputHandling: 'redact',
        dataRoot: dataA
      });
      const decisionsText = fs.readFileSync(
        (projectStatus({ workspacePath: repoA, dataRoot: dataA }).status as { recordPaths: { decisions: string } }).recordPaths.decisions,
        'utf8'
      );
      assert.equal(decisionsText.includes('EXAMPLE_SYNTHETIC_SECRET_9999'), false);
      assert.ok(decisionsText.includes('[REDACTED]'));

      updateBrief({
        workspacePath: repoA,
        mode: 'amend',
        requirements: [{ id: 'REQ-01', text: 'Add two integers', acceptanceCriteria: ['1+2=3'] }],
        amendment: { summary: 'Clarify integer addition', verbatimText: 'Add two integers', affectedRequirementIds: ['REQ-01'] },
        dataRoot: dataA
      });
      assertErrorCode(
        () => projectControl({ workspacePath: repoA, pausePhase: 'PAUSED_USER', dataRoot: dataA }),
        'HOLD_STATE_CONFLICT'
      );

      planSubmit({ workspacePath: repoA, slot: 'A', workerId: 'pa', title: 'PA', summary: 's', architecture: 'a', tradeOffs: [], risks: [], dependencies: [], dataRoot: dataA });
      planSubmit({ workspacePath: repoA, slot: 'B', workerId: 'pb', title: 'PB', summary: 's', architecture: 'b', tradeOffs: [], risks: [], dependencies: [], dataRoot: dataA });
      planFinalize({ workspacePath: repoA, action: 'record_review', reviewerWorkerId: 'critic', decision: 'select_A', selectedTitle: 'PA', selectedArchitecture: 'a', rationale: 'ok', criteriaAssessment: { s: 'ok' }, dataRoot: dataA });
      ticketUpsert({
        workspacePath: repoA,
        tickets: [
          { id: 'T-1', title: 'Add', description: 'd', discipline: 'logic', requirementIds: ['REQ-01'], ownedPaths: ['add.cjs'], acceptanceCriteria: ['1+2=3'] },
          { id: 'T-2', title: 'Helper', description: 'h', discipline: 'logic', requirementIds: ['REQ-01'], ownedPaths: ['helper.cjs'], acceptanceCriteria: ['ok'] }
        ],
        dataRoot: dataA
      });
      const prevA = path.join(tempRoot, 'prev-a.txt');
      fs.writeFileSync(prevA, '1+2=3');
      const propA = proposalCreate({
        workspacePath: repoA,
        scopeSummary: 'Add',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: prevA, summary: 'Add', journeys: ['add'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot: dataA
      });
      proposalApprove({ workspacePath: repoA, proposalHash: propA.proposalHash as string, approved: true, dataRoot: dataA });

      const c1 = ticketClaim({ workspacePath: repoA, ticketId: 'T-1', role: 'specialist', workerId: 'dev1', dataRoot: dataA });
      fs.writeFileSync(path.join(repoA, 'add.cjs'), 'module.exports = (a, b) => a + b;\n');
      ticketTransition({ workspacePath: repoA, ticketId: 'T-1', workerId: 'dev1', leaseId: (c1.lease as { leaseId: string }).leaseId, targetStatus: 'IN_QA', summary: 's', evidence: 'e', dataRoot: dataA });
      const q1 = ticketClaim({ workspacePath: repoA, ticketId: 'T-1', role: 'qa', workerId: 'qa1', dataRoot: dataA });
      ticketTransition({ workspacePath: repoA, ticketId: 'T-1', workerId: 'qa1', leaseId: (q1.lease as { leaseId: string }).leaseId, targetStatus: 'REJECTED', issueId: 'same', failureSignature: 'same', summary: 'fail', evidence: 'ev', dataRoot: dataA });
      const c2 = ticketClaim({ workspacePath: repoA, ticketId: 'T-1', role: 'specialist', workerId: 'dev1', dataRoot: dataA });
      ticketTransition({ workspacePath: repoA, ticketId: 'T-1', workerId: 'dev1', leaseId: (c2.lease as { leaseId: string }).leaseId, targetStatus: 'IN_QA', summary: 's', evidence: 'e', dataRoot: dataA });
      const q2 = ticketClaim({ workspacePath: repoA, ticketId: 'T-1', role: 'qa', workerId: 'qa1', dataRoot: dataA });
      const esc = ticketTransition({ workspacePath: repoA, ticketId: 'T-1', workerId: 'qa1', leaseId: (q2.lease as { leaseId: string }).leaseId, targetStatus: 'REJECTED', issueId: 'same', failureSignature: 'same', summary: 'fail', evidence: 'ev', dataRoot: dataA });
      assert.equal(esc.status, 'ESCALATED');

      projectControl({ workspacePath: repoA, pausePhase: 'STOPPED_LIMIT', dataRoot: dataA });
      assertErrorCode(
        () => projectControl({ workspacePath: repoA, pausePhase: 'PAUSED_USER', dataRoot: dataA }),
        'HOLD_STATE_CONFLICT'
      );
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: repoA,
            originalRequest: 'Build calculator',
            limitOverrides: { maxConcurrentWorkers: 8 },
            dataRoot: dataA
          }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );
      projectControl({
        workspacePath: repoA,
        unblockTicketId: 'T-1',
        humanApprovalNote: 'Approved fresh retry after fix',
        dataRoot: dataA
      });

      const completeT = (id: string, file: string) => {
        const sc = ticketClaim({ workspacePath: repoA, ticketId: id, role: 'specialist', workerId: `dev_${id}`, dataRoot: dataA });
        fs.writeFileSync(path.join(repoA, file), 'module.exports = (a, b) => a + b;\n');
        ticketTransition({ workspacePath: repoA, ticketId: id, workerId: `dev_${id}`, leaseId: (sc.lease as { leaseId: string }).leaseId, targetStatus: 'IN_QA', summary: 's', evidence: 'e', dataRoot: dataA });
        const qc = ticketClaim({ workspacePath: repoA, ticketId: id, role: 'qa', workerId: `qa_${id}`, dataRoot: dataA });
        ticketTransition({ workspacePath: repoA, ticketId: id, workerId: `qa_${id}`, leaseId: (qc.lease as { leaseId: string }).leaseId, targetStatus: 'ACCEPTED', summary: 's', evidence: 'e', dataRoot: dataA });
        const ic = ticketClaim({ workspacePath: repoA, ticketId: id, role: 'integrator', workerId: `int_${id}`, dataRoot: dataA });
        ticketTransition({ workspacePath: repoA, ticketId: id, workerId: `int_${id}`, leaseId: (ic.lease as { leaseId: string }).leaseId, targetStatus: 'INTEGRATED', summary: 's', evidence: 'e', dataRoot: dataA });
      };
      completeT('T-1', 'add.cjs');
      completeT('T-2', 'helper.cjs');

      const mf1 = verifyDelivery({
        workspacePath: repoA,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-1', changedFiles: ['add.cjs', 'helper.cjs'], environment: 'local' },
        dataRoot: dataA
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({ workspacePath: repoA, action: 'record_tests', tests: { testerWorkerId: 'tester1', manifestToken: tok1, revisionId: 'rev-1', summary: 'ok', suites: [{ name: 's', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] }, dataRoot: dataA });
      verifyDelivery({ workspacePath: repoA, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'm1', manifestToken: tok1, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: dataA });
      verifyDelivery({ workspacePath: repoA, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'e1', manifestToken: tok1, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: dataA });
      const statusBeforeRefresh = projectStatus({ workspacePath: repoA, dataRoot: dataA }).status as {
        verification: { testsRecorded: boolean; testsPassed: boolean; maintainerReviewRecorded: boolean; edgeCasesReviewRecorded: boolean };
      };
      assert.equal(statusBeforeRefresh.verification.testsRecorded, true);
      assert.equal(statusBeforeRefresh.verification.maintainerReviewRecorded, true);
      verifyDelivery({
        workspacePath: repoA,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-2', changedFiles: ['add.cjs', 'helper.cjs'], environment: 'local' },
        dataRoot: dataA
      });
      const statusAfterRefresh = projectStatus({ workspacePath: repoA, dataRoot: dataA }).status as {
        verification: { testsRecorded: boolean; testsPassed: boolean; maintainerReviewRecorded: boolean; edgeCasesReviewRecorded: boolean };
      };
      assert.equal(statusAfterRefresh.verification.testsRecorded, false);
      assert.equal(statusAfterRefresh.verification.testsPassed, false);
      assert.equal(statusAfterRefresh.verification.maintainerReviewRecorded, false);
      assert.equal(statusAfterRefresh.verification.edgeCasesReviewRecorded, false);

      proposalApprove({ workspacePath: repoA, proposalHash: propA.proposalHash as string, approved: false, approvalNote: 'Withdraw', dataRoot: dataA });
      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: repoA,
            ticketId: 'T-1',
            workerId: 'rev',
            targetStatus: 'REOPENED',
            summary: 'attempt during awaiting approval',
            evidence: 'must fail',
            dataRoot: dataA
          }),
        'APPROVAL_REQUIRED'
      );

      const repoB = path.join(tempRoot, 'repo-b');
      const dataB = path.join(tempRoot, 'data-b');
      fs.mkdirSync(repoB, { recursive: true });
      fs.writeFileSync(path.join(repoB, 'SECONDNATURE.md'), '# SECONDNATURE.md\n- Independent plans: skip\n');
      projectInit({
        workspacePath: repoB,
        originalRequest: 'Single plan calc',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Add', acceptanceCriteria: ['1+2=3'] }],
        dataRoot: dataB
      });
      assertErrorCode(
        () =>
          planFinalize({
            workspacePath: repoB,
            action: 'record_review',
            reviewerWorkerId: 'arch',
            decision: 'combine',
            selectedTitle: 'Combined',
            selectedArchitecture: 'x',
            rationale: 'y',
            criteriaAssessment: { s: 'ok' },
            dataRoot: dataB
          }),
        'PLANS_INCOMPLETE'
      );
      planFinalize({
        workspacePath: repoB,
        action: 'record_review',
        reviewerWorkerId: 'arch',
        decision: 'single_plan',
        selectedTitle: 'Single',
        selectedArchitecture: 'fn',
        rationale: 'ok',
        criteriaAssessment: { s: 'ok' },
        dataRoot: dataB
      });
      planSubmit({ workspacePath: repoB, slot: 'A', workerId: 'rogueA', title: 'Rogue', summary: 's', architecture: 'diff', tradeOffs: [], risks: [], dependencies: [], dataRoot: dataB });
      ticketUpsert({
        workspacePath: repoB,
        tickets: [{ id: 'T-1', title: 'Add', description: 'd', discipline: 'logic', requirementIds: ['REQ-01'], ownedPaths: ['a.js'], acceptanceCriteria: ['ok'] }],
        dataRoot: dataB
      });
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: repoB,
            scopeSummary: 'Add',
            exclusions: [],
            risks: [],
            preview: { kind: 'nonvisual_demo', location: prevA, summary: 's', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
            dataRoot: dataB
          }),
        'PLAN_REVIEW_STALE'
      );

      const repoC = path.join(tempRoot, 'repo-c');
      const dataC = path.join(tempRoot, 'data-c');
      fs.mkdirSync(repoC, { recursive: true });
      fs.writeFileSync(path.join(repoC, 'app.js'), 'export const sum = (a, b) => a + b;\n');
      projectInit({ workspacePath: repoC, originalRequest: 'Review app.js', assignmentType: 'review', hasUi: false, dataRoot: dataC });
      const mfC = verifyDelivery({
        workspacePath: repoC,
        action: 'record_manifest',
        manifest: { revisionId: 'r1', changedFiles: ['app.js'], environment: 'node' },
        dataRoot: dataC
      });
      verifyDelivery({ workspacePath: repoC, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'revA', revisionId: 'r1', manifestToken: mfC.manifestToken as string, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: dataC });
      verifyDelivery({ workspacePath: repoC, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'revB', revisionId: 'r1', manifestToken: mfC.manifestToken as string, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: dataC });
      const evalC = verifyDelivery({ workspacePath: repoC, action: 'evaluate', dataRoot: dataC });
      assert.equal(evalC.verdict, 'REVIEW_PASSED');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('closes all red-team Angle A invariants across upsert, holds, worker normalization, hygiene, artifacts, planning, symlinks, privacy, and standalone isolation', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-redteam-a-'));
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
        { cwd, encoding: 'utf8' }
      ).trim();
    const allTrueRubric = {
      previewFidelity: true,
      visualHierarchyLayout: true,
      typographyContrast: true,
      realisticContentEdgeLengths: true,
      completeUiStates: true,
      responsiveKeyboardAccess: true,
      responsivenessPlatformFit: true
    };
    const failRubric = { ...allTrueRubric, visualHierarchyLayout: false };

    try {
      const ws1 = path.join(tempRoot, 'ws1');
      const data1 = path.join(tempRoot, 'data1');
      fs.mkdirSync(ws1, { recursive: true });
      const prev1 = path.join(tempRoot, 'prev1.txt');
      fs.writeFileSync(prev1, 'preview 1');

      assertErrorCode(() => projectStatus({ workspacePath: ws1, dataRoot: data1 }), 'PROJECT_NOT_INITIALIZED');
      assert.equal(fs.existsSync(path.join(data1, 'projects')), false);

      const ticket1 = {
        id: 'T-1',
        title: 'Add',
        description: 'Add two numbers',
        discipline: 'core',
        requirementIds: ['REQ-01'],
        ownedPaths: ['src/calc.ts'],
        acceptanceCriteria: ['1+2=3']
      };
      projectInit({
        workspacePath: ws1,
        originalRequest: 'Build calc',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Add' }],
        limitOverrides: { maxCorrectionAttempts: 1, maxProjectReopens: 1 },
        dataRoot: data1
      });
      assertErrorCode(
        () =>
          updateBrief({
            workspacePath: ws1,
            mode: 'clarify',
            requirements: [{ id: 'req-01', text: 'Case collision' }],
            dataRoot: data1
          }),
        'DUPLICATE_REQUIREMENT_ID'
      );
      planSubmit({ workspacePath: ws1, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot: data1 });
      assertErrorCode(
        () => planSubmit({ workspacePath: ws1, slot: 'B', workerId: ' PA ', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot: data1 }),
        'PLANNER_NOT_INDEPENDENT'
      );
      assertErrorCode(
        () => planSubmit({ workspacePath: ws1, slot: 'B', workerId: '   ', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot: data1 }),
        'INVALID_WORKER_ID'
      );
      planSubmit({ workspacePath: ws1, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot: data1 });
      assertErrorCode(
        () =>
          planFinalize({
            workspacePath: ws1,
            action: 'record_review',
            reviewerWorkerId: ' Pa ',
            decision: 'select_A',
            selectedTitle: 'A',
            selectedArchitecture: 'A',
            rationale: 'ok',
            criteriaAssessment: { fit: 'ok' },
            dataRoot: data1
          }),
        'CRITIC_NOT_INDEPENDENT'
      );
      planFinalize({
        workspacePath: ws1,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'ok',
        criteriaAssessment: { fit: 'ok' },
        dataRoot: data1
      });
      ticketUpsert({ workspacePath: ws1, tickets: [ticket1], dataRoot: data1 });
      assertErrorCode(
        () => ticketUpsert({ workspacePath: ws1, tickets: [{ ...ticket1, withdraw: true }, ticket1], dataRoot: data1 }),
        'DUPLICATE_TICKET_ID'
      );
      const prop1 = proposalCreate({
        workspacePath: ws1,
        scopeSummary: 'Calc',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: prev1, summary: 'p', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot: data1
      });
      const evalPending = verifyDelivery({ workspacePath: ws1, action: 'evaluate', dataRoot: data1 });
      assert.equal(evalPending.verdict, 'OPEN');
      assert.equal(evalPending.phase, 'AWAITING_APPROVAL');

      proposalApprove({ workspacePath: ws1, proposalHash: prop1.proposalHash as string, approved: true, dataRoot: data1 });
      const liveSpec = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'spec-1', role: 'specialist', dataRoot: data1 });
      assertErrorCode(
        () => ticketUpsert({ workspacePath: ws1, tickets: [{ ...ticket1, description: 'Edit while leased' }], dataRoot: data1 }),
        'TICKET_ALREADY_LEASED'
      );
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: ws1,
            action: 'record_manifest',
            manifest: { revisionId: 'premature', changedFiles: ['src/calc.ts'], environment: 'node22' },
            dataRoot: data1
          }),
        'TICKETS_NOT_INTEGRATED'
      );

      fs.writeFileSync(path.join(ws1, 'SECONDNATURE.md'), '- Max concurrent workers: 6\n');
      const standResInit = projectInit({
        workspacePath: ws1,
        originalRequest: 'Side research',
        assignmentType: 'research',
        limitOverrides: { maxConcurrentWorkers: 7 },
        dataRoot: data1
      });
      assert.equal(standResInit.standaloneIsolatedAvailable, true);
      assert.equal((standResInit.status as { phase: string }).phase, 'IMPLEMENTING');
      assert.equal((standResInit.status as { leases: { activeCount: number } }).leases.activeCount, 1);
      fs.unlinkSync(path.join(ws1, 'SECONDNATURE.md'));

      fs.mkdirSync(path.join(ws1, 'src'), { recursive: true });
      fs.writeFileSync(path.join(ws1, 'src', 'calc.ts'), 'export const add = (a: number, b: number) => a + b;\n');
      ticketTransition({
        workspacePath: ws1,
        ticketId: 'T-1',
        leaseId: (liveSpec.lease as { leaseId: string }).leaseId,
        workerId: 'spec-1',
        targetStatus: 'IN_QA',
        dataRoot: data1
      });
      assertErrorCode(
        () => ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: ' SPEC-1 ', role: 'qa', dataRoot: data1 }),
        'SELF_REVIEW_FORBIDDEN'
      );
      const q1 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'qa-1', role: 'qa', dataRoot: data1 });
      ticketTransition({
        workspacePath: ws1,
        ticketId: 'T-1',
        leaseId: (q1.lease as { leaseId: string }).leaseId,
        workerId: 'qa-1',
        targetStatus: 'REJECTED',
        summary: 'bad',
        evidence: 'ev',
        issueId: 'i1',
        failureSignature: 'sig1',
        dataRoot: data1
      });
      const s2 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'spec-2', role: 'specialist', dataRoot: data1 });
      ticketTransition({
        workspacePath: ws1,
        ticketId: 'T-1',
        leaseId: (s2.lease as { leaseId: string }).leaseId,
        workerId: 'spec-2',
        targetStatus: 'IN_QA',
        dataRoot: data1
      });
      const q2 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'qa-2', role: 'qa', dataRoot: data1 });
      const esc = ticketTransition({
        workspacePath: ws1,
        ticketId: 'T-1',
        leaseId: (q2.lease as { leaseId: string }).leaseId,
        workerId: 'qa-2',
        targetStatus: 'REJECTED',
        summary: 'bad',
        evidence: 'ev',
        issueId: 'i1',
        failureSignature: 'sig1',
        dataRoot: data1
      });
      assert.equal(esc.escalated, true);
      const stEsc = projectStatus({ workspacePath: ws1, dataRoot: data1 }).status as {
        holdState: { reason: string } | null;
      };
      assert.equal(stEsc.holdState?.reason, 'STOPPED_LIMIT');
      assertErrorCode(
        () => ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'spec-3', role: 'specialist', dataRoot: data1 }),
        'TICKET_ESCALATED'
      );
      assertErrorCode(
        () => ticketUpsert({ workspacePath: ws1, tickets: [{ ...ticket1, withdraw: true }], dataRoot: data1 }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, pausePhase: 'PAUSED_USER', dataRoot: data1 }),
        'HOLD_STATE_CONFLICT'
      );
      assertErrorCode(
        () => proposalApprove({ workspacePath: ws1, proposalHash: prop1.proposalHash as string, approved: false, dataRoot: data1 }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );
      assertErrorCode(
        () => projectInit({ workspacePath: ws1, originalRequest: 'Escape hold', startNewRun: true, dataRoot: data1 }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, reconcileExpiredLeases: true, dataRoot: data1 }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );

      projectControl({
        workspacePath: ws1,
        unblockTicketId: 'T-1',
        humanApprovalNote: 'Approved retry after review',
        dataRoot: data1
      });
      projectControl({ workspacePath: ws1, pausePhase: 'BLOCKED_PERMISSION', dataRoot: data1 });
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, pausePhase: 'PAUSED_USER', dataRoot: data1 }),
        'HOLD_STATE_CONFLICT'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, resume: true, dataRoot: data1 }),
        'HUMAN_APPROVAL_REQUIRED'
      );
      projectControl({ workspacePath: ws1, resume: true, humanApprovalNote: 'Permission granted', dataRoot: data1 });

      const s3 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'spec-3', role: 'specialist', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-1', leaseId: (s3.lease as { leaseId: string }).leaseId, workerId: 'spec-3', targetStatus: 'IN_QA', dataRoot: data1 });
      const q3 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'qa-3', role: 'qa', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-1', leaseId: (q3.lease as { leaseId: string }).leaseId, workerId: 'qa-3', targetStatus: 'ACCEPTED', dataRoot: data1 });
      const i3 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'int-1', role: 'integrator', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-1', leaseId: (i3.lease as { leaseId: string }).leaseId, workerId: 'int-1', targetStatus: 'INTEGRATED', dataRoot: data1 });

      fs.mkdirSync(path.join(ws1, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(ws1, 'dist', 'app.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
      const mf1 = verifyDelivery({
        workspacePath: ws1,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-1', changedFiles: ['src/calc.ts'], artifactPaths: ['dist/app.sh'], environment: 'node22' },
        dataRoot: data1
      });
      const tok1 = mf1.manifestToken as string;

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: ws1,
            action: 'record_tests',
            tests: { testerWorkerId: 'QA-3', manifestToken: tok1, revisionId: 'rev-1', summary: 'ok', suites: [{ name: 'e', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] },
            dataRoot: data1
          }),
        'TESTER_NOT_INDEPENDENT'
      );
      verifyDelivery({
        workspacePath: ws1,
        action: 'record_tests',
        tests: { testerWorkerId: 'tester-1', manifestToken: tok1, revisionId: 'rev-1', summary: 'ok', suites: [{ name: 'e', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] },
        dataRoot: data1
      });
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: ws1,
            action: 'record_review',
            review: { reviewType: 'maintainer', reviewerWorkerId: ' TESTER-1 ', manifestToken: tok1, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
            dataRoot: data1
          }),
        'REVIEWS_NOT_DISTINCT'
      );
      verifyDelivery({
        workspacePath: ws1,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'maint-1', manifestToken: tok1, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: data1
      });
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: ws1,
            action: 'record_review',
            review: { reviewType: 'edge_cases', reviewerWorkerId: ' Maint-1 ', manifestToken: tok1, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
            dataRoot: data1
          }),
        'REVIEWS_NOT_DISTINCT'
      );
      verifyDelivery({
        workspacePath: ws1,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'edge-1', manifestToken: tok1, revisionId: 'rev-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot: data1
      });
      verifyDelivery({
        workspacePath: ws1,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'vis-1', manifestToken: tok1, revisionId: 'rev-1', surface: 'UNVERIFIED_VISUAL', applicable: true, rubric: failRubric, findings: ['broken'] },
        dataRoot: data1
      });
      const evalFailVis = verifyDelivery({ workspacePath: ws1, action: 'evaluate', dataRoot: data1 });
      assert.equal(evalFailVis.verdict, 'OPEN');

      verifyDelivery({
        workspacePath: ws1,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'vis-1', manifestToken: tok1, revisionId: 'rev-1', surface: 'none', applicable: false, rubric: allTrueRubric, findings: [] },
        dataRoot: data1
      });
      const evalPass = verifyDelivery({ workspacePath: ws1, action: 'evaluate', dataRoot: data1 });
      assert.equal(evalPass.verdict, 'VERIFIED');

      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: ws1,
            ticketId: 'T-1',
            workerId: 'lead',
            targetStatus: 'REOPENED',
            summary: 'empty targeted',
            evidence: 'ev',
            reopenScope: 'targeted',
            invalidateGates: [],
            dataRoot: data1
          }),
        'INVALID_TARGETED_REOPEN'
      );

      const mfAfterVerified = verifyDelivery({
        workspacePath: ws1,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-2', changedFiles: ['src/calc.ts'], environment: 'node22' },
        dataRoot: data1
      });
      assert.equal(mfAfterVerified.phase, 'TESTING');
      const tasksAfterRefresh = loadProjectState(getProjectPaths(ws1, data1))!;
      assert.equal(tasksAfterRefresh.phase, 'TESTING');
      assert.equal(tasksAfterRefresh.tickets[0]?.status, 'INTEGRATED');

      proposalApprove({ workspacePath: ws1, proposalHash: prop1.proposalHash as string, approved: false, dataRoot: data1 });
      proposalApprove({ workspacePath: ws1, proposalHash: prop1.proposalHash as string, approved: true, dataRoot: data1 });
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: ws1,
            action: 'record_manifest',
            manifest: { revisionId: 'rev-3', changedFiles: ['src/calc.ts'], artifactPaths: [], environment: 'node22' },
            dataRoot: data1
          }),
        'ARTIFACT_REMOVAL_NOT_AUTHORIZED'
      );

      const clarifyRes = updateBrief({
        workspacePath: ws1,
        mode: 'clarify',
        requirements: [{ id: 'REQ-01', text: 'Add with 2-decimal rounding', acceptanceCriteria: ['1.256+1.256=2.51'] }],
        dataRoot: data1
      });
      assert.deepEqual(clarifyRes.affectedTicketIds, ['T-1']);
      assert.equal(loadProjectState(getProjectPaths(ws1, data1))?.tickets[0]?.status, 'REOPENED');

      const ws2 = path.join(tempRoot, 'ws2-hygiene');
      fs.mkdirSync(path.join(ws2, 'src'), { recursive: true });
      fs.writeFileSync(path.join(ws2, 'src', 'calc.ts'), 'export const add = (a: number, b: number) => `${/* STRAY */ a + b}`;\n');
      const tmplViolations = scanFileForComments(path.join(ws2, 'src', 'calc.ts'), 'src/calc.ts');
      assert.equal(tmplViolations.length, 1);

      const wsUnborn = path.join(tempRoot, 'ws-unborn');
      fs.mkdirSync(path.join(wsUnborn, 'src'), { recursive: true });
      git(wsUnborn, 'init', '-q');
      fs.writeFileSync(path.join(wsUnborn, 'src', 'orig.ts'), 'export const x = 1;\n');
      const unbornBaseline = captureGitBaseline(wsUnborn);
      fs.writeFileSync(path.join(wsUnborn, 'src', 'orig.ts'), '// added comment\nexport const x = 1;\n');
      fs.writeFileSync(path.join(wsUnborn, 'src', 'new.ts'), '// brand new comment\nexport const y = 2;\n');
      git(wsUnborn, 'add', '.');
      git(wsUnborn, 'commit', '-qm', 'first commit');
      fs.appendFileSync(path.join(wsUnborn, 'src', 'new.ts'), 'export const z = 3;\n');
      const unbornScan = runHygieneScan(wsUnborn, unbornBaseline, 'none', 512, undefined, true);
      assert.equal(unbornScan.passed, false);
      assert.ok(unbornScan.commentViolations.some((v) => v.file === 'src/orig.ts'));
      assert.ok(unbornScan.commentViolations.some((v) => v.file === 'src/new.ts'));

      const wsSingle = path.join(tempRoot, 'ws-single');
      const dataSingle = path.join(tempRoot, 'data-single');
      fs.mkdirSync(wsSingle, { recursive: true });
      fs.writeFileSync(path.join(wsSingle, 'SECONDNATURE.md'), '- Independent plans: disabled\n');
      projectInit({
        workspacePath: wsSingle,
        originalRequest: 'Static client',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Static' }],
        dataRoot: dataSingle
      });
      ticketUpsert({
        workspacePath: wsSingle,
        tickets: [{ id: 'T-1', title: 'T1', description: 'D', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['a.ts'], acceptanceCriteria: ['ok'] }],
        dataRoot: dataSingle
      });
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: wsSingle,
            scopeSummary: 'Zero plan',
            exclusions: [],
            risks: [],
            preview: { kind: 'nonvisual_demo', location: prev1, summary: 'p', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
            dataRoot: dataSingle
          }),
        'PLAN_REVIEW_REQUIRED'
      );
      planSubmit({ workspacePath: wsSingle, slot: 'A', workerId: 'pa', title: 'v1', summary: 'v1', architecture: 'v1', tradeOffs: [], risks: [], dependencies: [], dataRoot: dataSingle });
      planFinalize({ workspacePath: wsSingle, action: 'record_review', reviewerWorkerId: 'c1', decision: 'select_A', selectedTitle: 'v1', selectedArchitecture: 'v1', rationale: 'ok', criteriaAssessment: { fit: 'ok' }, dataRoot: dataSingle });
      planSubmit({ workspacePath: wsSingle, slot: 'A', workerId: 'pa', title: 'v2-tampered', summary: 'v2', architecture: 'v2', tradeOffs: [], risks: [], dependencies: [], dataRoot: dataSingle });
      assertErrorCode(
        () => planFinalize({ workspacePath: wsSingle, action: 'reaffirm', reviewerWorkerId: 'c1', rationale: 'try rebind', dataRoot: dataSingle }),
        'PLAN_REVIEW_STALE'
      );
      planFinalize({ workspacePath: wsSingle, action: 'record_review', reviewerWorkerId: 'c1', decision: 'select_A', selectedTitle: 'v2-tampered', selectedArchitecture: 'v2', rationale: 'ok', criteriaAssessment: { fit: 'ok' }, dataRoot: dataSingle });
      updateBrief({
        workspacePath: wsSingle,
        mode: 'amend',
        amendment: { summary: 'Switch to API', verbatimText: 'Make it an API', affectedRequirementIds: [' REQ-01 '] },
        dataRoot: dataSingle
      });
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: wsSingle,
            scopeSummary: 'Stale after amend without reqs',
            exclusions: [],
            risks: [],
            preview: { kind: 'nonvisual_demo', location: prev1, summary: 'p', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
            dataRoot: dataSingle
          }),
        'PLAN_REVIEW_STALE'
      );

      const wsPriv = path.join(tempRoot, 'ws-priv');
      const dataPriv = path.join(tempRoot, 'data-priv');
      fs.mkdirSync(wsPriv, { recursive: true });
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: wsPriv,
            originalRequest: 'Use OPENAI_API_KEY=SN_PREF_1111 {"password": "SN_JSON_2222"} postgres://u:SN_URI_3333@db.example/prod',
            sensitiveInputHandling: 'reject',
            dataRoot: dataPriv
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      const privInit = projectInit({
        workspacePath: wsPriv,
        originalRequest: 'Use OPENAI_API_KEY=SN_PREF_1111 {"password": "SN_JSON_2222"} postgres://u:SN_URI_3333@db.example/prod',
        sensitiveInputHandling: 'redact',
        runRequestId: 'req-dedup-1',
        dataRoot: dataPriv
      });
      const privBrief = fs.readFileSync((privInit.recordPaths as { brief: string }).brief, 'utf8');
      assert.equal(privBrief.includes('SN_PREF_1111'), false);
      assert.equal(privBrief.includes('SN_JSON_2222'), false);
      assert.equal(privBrief.includes('SN_URI_3333'), false);
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: wsPriv,
            originalRequest: 'Different payload with same runRequestId',
            startNewRun: true,
            runRequestId: 'req-dedup-1',
            dataRoot: dataPriv
          }),
        'RUN_REQUEST_ID_CONFLICT'
      );
      assertErrorCode(
        () =>
          recordResearch({
            workspacePath: wsPriv,
            topic: 'DB',
            conclusion: 'Found DB_PASSWORD=SN_RES_4444',
            sources: [{ url: 'https://example.test' }],
            sensitiveInputHandling: 'reject',
            dataRoot: dataPriv
          }),
        'SENSITIVE_INPUT_DETECTED'
      );

      const wsSym = path.join(tempRoot, 'ws-sym');
      const dataSym = path.join(tempRoot, 'data-sym');
      const outsideSym = path.join(tempRoot, 'outside-sym');
      const sneakyPrevDir = path.join(tempRoot, 'sneaky-preview');
      fs.mkdirSync(path.join(wsSym, 'src', 'real'), { recursive: true });
      fs.mkdirSync(outsideSym, { recursive: true });
      fs.mkdirSync(sneakyPrevDir, { recursive: true });
      fs.writeFileSync(path.join(outsideSym, 'ext.ts'), 'export const v = 1;\n');
      fs.writeFileSync(path.join(wsSym, 'src', 'real', 'app.ts'), 'export const y = 2;\n');
      fs.symlinkSync(outsideSym, path.join(wsSym, 'src', 'escape'));
      fs.symlinkSync('real', path.join(wsSym, 'src', 'alias'));
      fs.symlinkSync(path.join(wsSym, 'src', 'real', 'app.ts'), path.join(sneakyPrevDir, 'index.html'));
      projectInit({
        workspacePath: wsSym,
        originalRequest: 'Symlink checks',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Check' }],
        dataRoot: dataSym
      });
      planSubmit({ workspacePath: wsSym, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot: dataSym });
      planSubmit({ workspacePath: wsSym, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot: dataSym });
      planFinalize({ workspacePath: wsSym, action: 'record_review', reviewerWorkerId: 'c1', decision: 'select_A', selectedTitle: 'A', selectedArchitecture: 'A', rationale: 'ok', criteriaAssessment: { ok: 'yes' }, dataRoot: dataSym });
      assertErrorCode(
        () =>
          ticketUpsert({
            workspacePath: wsSym,
            tickets: [{ id: 'T-ESC', title: 'Esc', description: 'D', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['src/escape/ext.ts'], acceptanceCriteria: ['ok'] }],
            dataRoot: dataSym
          }),
        'PATH_OUTSIDE_WORKSPACE'
      );
      ticketUpsert({
        workspacePath: wsSym,
        tickets: [
          { id: 'T-R', title: 'Real', description: 'D', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['src/real/app.ts'], acceptanceCriteria: ['ok'] },
          { id: 'T-A', title: 'Alias', description: 'D', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['src/alias/app.ts'], acceptanceCriteria: ['ok'] }
        ],
        dataRoot: dataSym
      });
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: wsSym,
            scopeSummary: 'Sneaky preview',
            exclusions: [],
            risks: [],
            preview: { kind: 'nonvisual_demo', location: sneakyPrevDir, summary: 'p', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
            dataRoot: dataSym
          }),
        'PREVIEW_NOT_ISOLATED'
      );
      const propSym = proposalCreate({
        workspacePath: wsSym,
        scopeSummary: 'Valid preview',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: prev1, summary: 'p', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot: dataSym
      });
      proposalApprove({ workspacePath: wsSym, proposalHash: propSym.proposalHash as string, approved: true, dataRoot: dataSym });
      ticketClaim({ workspacePath: wsSym, ticketId: 'T-R', workerId: 'w1', role: 'specialist', dataRoot: dataSym });
      assertErrorCode(
        () => ticketClaim({ workspacePath: wsSym, ticketId: 'T-A', workerId: 'w2', role: 'specialist', dataRoot: dataSym }),
        'OWNERSHIP_CONFLICT'
      );
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('closes non-UI targeted visual_qa bypass, independent-plan toggle bypass, status resume+reconcile/pre-approval/conflict edges, expired parentLeaseId, and updateBrief dependent demotion', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-core-audit-fixes-'));
    try {
      const ws1 = path.join(tempRoot, 'ws1');
      const data1 = path.join(tempRoot, 'data1');
      const prev1 = path.join(tempRoot, 'prev1');
      fs.mkdirSync(path.join(ws1, 'src'), { recursive: true });
      fs.mkdirSync(prev1, { recursive: true });
      fs.writeFileSync(path.join(ws1, 'src', 'calc.js'), 'export const add = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(prev1, 'demo.txt'), 'demo\n');

      projectInit({
        workspacePath: ws1,
        originalRequest: 'Build calculator',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Add two numbers' }],
        dataRoot: data1
      });
      planSubmit({ workspacePath: ws1, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot: data1 });
      planSubmit({ workspacePath: ws1, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot: data1 });
      planFinalize({
        workspacePath: ws1,
        action: 'record_review',
        reviewerWorkerId: 'critic-1',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { clarity: 'ok' },
        dataRoot: data1
      });
      ticketUpsert({
        workspacePath: ws1,
        tickets: [
          { id: 'T-1', title: 'Core calc', description: 'Add', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['src/calc.js'], acceptanceCriteria: ['adds'] },
          { id: 'T-2', title: 'Follow-up calc', description: 'Wrap', discipline: 'core', requirementIds: ['REQ-01'], dependencies: ['T-1'], ownedPaths: ['src/wrap.js'], acceptanceCriteria: ['wraps'] }
        ],
        dataRoot: data1
      });
      const propPre = proposalCreate({
        workspacePath: ws1,
        scopeSummary: 'Calc v1',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: prev1, summary: 'd', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot: data1
      });
      assert.equal(propPre.phase, 'AWAITING_APPROVAL');

      updateBrief({
        workspacePath: ws1,
        mode: 'clarify',
        requirements: [{ id: 'REQ-01', text: 'Add two finite numbers accurately' }],
        dataRoot: data1
      });
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, pausePhase: 'PAUSED_USER', resume: true, dataRoot: data1 }),
        'CONFLICTING_STATUS_OPTIONS'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, pausePhase: 'PAUSED_USER', reconcileExpiredLeases: true, dataRoot: data1 }),
        'CONFLICTING_STATUS_OPTIONS'
      );
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, pausePhase: 'PAUSED_USER', unblockTicketId: 'T-1', humanApprovalNote: 'n', dataRoot: data1 }),
        'CONFLICTING_STATUS_OPTIONS'
      );
      projectControl({ workspacePath: ws1, pausePhase: 'PAUSED_USER', dataRoot: data1 });
      const resumedPreApproval = projectControl({ workspacePath: ws1, resume: true, dataRoot: data1 }).status as {
        phase: string;
        holdState: { reason: string } | null;
      };
      assert.equal(resumedPreApproval.holdState, null);
      assert.equal(resumedPreApproval.phase, 'CLARIFYING');

      planFinalize({
        workspacePath: ws1,
        action: 'reaffirm',
        reviewerWorkerId: 'critic-1',
        rationale: 'Finite number clarification preserves architecture.',
        dataRoot: data1
      });
      const prop1 = proposalCreate({
        workspacePath: ws1,
        scopeSummary: 'Calc v2',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: prev1, summary: 'd', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot: data1
      });
      proposalApprove({ workspacePath: ws1, proposalHash: prop1.proposalHash as string, approved: true, dataRoot: data1 });

      const claim1 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'spec-1', role: 'specialist', dataRoot: data1 });
      const lease1Id = (claim1.lease as { leaseId: string }).leaseId;
      const tasksPath1 = getProjectPaths(ws1, data1).tasksPath;
      const rawTasks = JSON.parse(fs.readFileSync(tasksPath1, 'utf8')) as {
        tickets: Array<{ id: string; activeLease?: { expiresAt: string } }>;
      };
      const t1Rec = rawTasks.tickets.find((t) => t.id === 'T-1');
      assert.ok(t1Rec?.activeLease);
      t1Rec.activeLease.expiresAt = '2020-01-01T00:00:00.000Z';
      fs.writeFileSync(tasksPath1, `${JSON.stringify(rawTasks, null, 2)}\n`);

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: ws1,
            ticketId: 'T-2',
            workerId: 'sub-1',
            role: 'specialist',
            parentLeaseId: lease1Id,
            dataRoot: data1
          }),
        'EXPIRED_LEASE_NEEDS_RECONCILIATION'
      );

      projectControl({ workspacePath: ws1, pausePhase: 'PAUSED_USER', dataRoot: data1 });
      assertErrorCode(
        () => projectControl({ workspacePath: ws1, reconcileExpiredLeases: true, dataRoot: data1 }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );
      const resumeAndReconcile = projectControl({
        workspacePath: ws1,
        resume: true,
        reconcileExpiredLeases: true,
        dataRoot: data1
      });
      assert.deepEqual(resumeAndReconcile.releasedLeases, [lease1Id]);
      assert.equal((resumeAndReconcile.status as { holdState: unknown }).holdState, null);

      const s1 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'spec-1', role: 'specialist', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-1', leaseId: (s1.lease as { leaseId: string }).leaseId, workerId: 'spec-1', targetStatus: 'IN_QA', dataRoot: data1 });
      const q1 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'qa-1', role: 'qa', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-1', leaseId: (q1.lease as { leaseId: string }).leaseId, workerId: 'qa-1', targetStatus: 'ACCEPTED', dataRoot: data1 });
      const i1 = ticketClaim({ workspacePath: ws1, ticketId: 'T-1', workerId: 'int-1', role: 'integrator', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-1', leaseId: (i1.lease as { leaseId: string }).leaseId, workerId: 'int-1', targetStatus: 'INTEGRATED', dataRoot: data1 });

      fs.writeFileSync(path.join(ws1, 'src', 'wrap.js'), 'export const wrap = (x) => x;\n');
      const s2 = ticketClaim({ workspacePath: ws1, ticketId: 'T-2', workerId: 'spec-1', role: 'specialist', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-2', leaseId: (s2.lease as { leaseId: string }).leaseId, workerId: 'spec-1', targetStatus: 'IN_QA', dataRoot: data1 });
      const q2 = ticketClaim({ workspacePath: ws1, ticketId: 'T-2', workerId: 'qa-1', role: 'qa', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-2', leaseId: (q2.lease as { leaseId: string }).leaseId, workerId: 'qa-1', targetStatus: 'ACCEPTED', dataRoot: data1 });
      const i2 = ticketClaim({ workspacePath: ws1, ticketId: 'T-2', workerId: 'int-1', role: 'integrator', dataRoot: data1 });
      ticketTransition({ workspacePath: ws1, ticketId: 'T-2', leaseId: (i2.lease as { leaseId: string }).leaseId, workerId: 'int-1', targetStatus: 'INTEGRATED', dataRoot: data1 });

      const mf1 = verifyDelivery({
        workspacePath: ws1,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-1', changedFiles: ['src/calc.js', 'src/wrap.js'], artifactPaths: [], environment: 'node' },
        dataRoot: data1
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: ws1,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester-1',
          manifestToken: tok1,
          revisionId: 'rev-1',
          summary: 'ok',
          suites: [{ name: 'calc', kind: 'integration', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot: data1
      });
      verifyDelivery({
        workspacePath: ws1,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev-m',
          manifestToken: tok1,
          revisionId: 'rev-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot: data1
      });
      verifyDelivery({
        workspacePath: ws1,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev-e',
          manifestToken: tok1,
          revisionId: 'rev-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot: data1
      });
      assert.equal(verifyDelivery({ workspacePath: ws1, action: 'evaluate', dataRoot: data1 }).verdict, 'VERIFIED');

      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: ws1,
            ticketId: 'T-1',
            workerId: 'orchestrator',
            targetStatus: 'REOPENED',
            reopenScope: 'targeted',
            invalidateGates: ['visual_qa'],
            issueId: 'bad-ui-gate',
            failureSignature: 'sig-ui',
            summary: 'Attempt visual_qa-only targeted reopen',
            evidence: 'Attempting visual_qa-only targeted reopen on non-UI build',
            dataRoot: data1
          }),
        'INVALID_TARGETED_REOPEN'
      );

      updateBrief({
        workspacePath: ws1,
        mode: 'amend',
        amendment: {
          summary: 'Require integer rounding',
          verbatimText: 'Round results to integers',
          affectedRequirementIds: ['REQ-01']
        },
        dataRoot: data1
      });
      const afterAmendTasks = JSON.parse(fs.readFileSync(tasksPath1, 'utf8')) as {
        tickets: Array<{ id: string; status: string }>;
      };
      assert.equal(afterAmendTasks.tickets.find((t) => t.id === 'T-1')?.status, 'REOPENED');
      assert.equal(afterAmendTasks.tickets.find((t) => t.id === 'T-2')?.status, 'PENDING');

      const ws2 = path.join(tempRoot, 'ws2');
      const data2 = path.join(tempRoot, 'data2');
      const prev2 = path.join(tempRoot, 'prev2');
      fs.mkdirSync(ws2, { recursive: true });
      fs.mkdirSync(prev2, { recursive: true });
      fs.writeFileSync(path.join(prev2, 'demo.txt'), 'demo\n');
      fs.writeFileSync(
        path.join(ws2, 'SECONDNATURE.md'),
        '# SECONDNATURE.md\n- Engineering profile: strict\n- Independent plans: skip\n- Interactive visual preview: skip\n'
      );
      projectInit({
        workspacePath: ws2,
        originalRequest: 'Plan toggle test',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Work' }],
        dataRoot: data2
      });
      planSubmit({ workspacePath: ws2, slot: 'A', workerId: 'p1', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot: data2 });
      planSubmit({ workspacePath: ws2, slot: 'B', workerId: 'p2', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot: data2 });
      planFinalize({
        workspacePath: ws2,
        action: 'record_review',
        reviewerWorkerId: 'p1',
        decision: 'single_plan',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Single plan',
        criteriaAssessment: { ok: 'yes' },
        dataRoot: data2
      });
      ticketUpsert({
        workspacePath: ws2,
        tickets: [{ id: 'T-1', title: 'Work', description: 'W', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['src/w.js'], acceptanceCriteria: ['ok'] }],
        dataRoot: data2
      });
      fs.writeFileSync(
        path.join(ws2, 'SECONDNATURE.md'),
        '# SECONDNATURE.md\n- Engineering profile: strict\n- Independent plans: always require\n- Interactive visual preview: skip\n'
      );
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: ws2,
            scopeSummary: 'Should reject single_plan under independent mode',
            exclusions: [],
            risks: [],
            preview: { kind: 'nonvisual_demo', location: prev2, summary: 'd', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
            dataRoot: data2
          }),
        'INDEPENDENT_PLANS_REQUIRED'
      );
      assertErrorCode(
        () =>
          planFinalize({
            workspacePath: ws2,
            action: 'reaffirm',
            reviewerWorkerId: 'critic-fresh',
            rationale: 'Attempt to reaffirm single_plan under independent mode',
            dataRoot: data2
          }),
        'INDEPENDENT_PLANS_REQUIRED'
      );

      const ws3 = path.join(tempRoot, 'targeted-artifact-removal');
      const data3 = path.join(tempRoot, 'data-3');
      const prev3 = path.join(tempRoot, 'prev-3.txt');
      const git3 = (cwd: string, ...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
          { cwd, encoding: 'utf8' }
        ).trim();
      fs.mkdirSync(ws3, { recursive: true });
      fs.writeFileSync(prev3, '1+2=3\n');
      git3(ws3, 'init', '-q');
      git3(ws3, 'commit', '-qm', 'Base', '--allow-empty');
      projectInit({
        workspacePath: ws3,
        originalRequest: 'Artifact removal carryover check',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Add', acceptanceCriteria: ['1+2=3'] }],
        dataRoot: data3
      });
      planSubmit({ workspacePath: ws3, slot: 'A', workerId: 'p3a', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot: data3 });
      planSubmit({ workspacePath: ws3, slot: 'B', workerId: 'p3b', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot: data3 });
      planFinalize({ workspacePath: ws3, action: 'record_review', reviewerWorkerId: 'c3', decision: 'select_A', selectedTitle: 'A', selectedArchitecture: 'A', rationale: 'ok', criteriaAssessment: { ok: 'yes' }, dataRoot: data3 });
      ticketUpsert({
        workspacePath: ws3,
        tickets: [{ id: 'T-1', title: 'Calc', description: 'Add', discipline: 'logic', requirementIds: ['REQ-01'], ownedPaths: ['calc.cjs'], acceptanceCriteria: ['1+2=3'] }],
        dataRoot: data3
      });
      const prop3 = proposalCreate({
        workspacePath: ws3,
        scopeSummary: 'Calc',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: prev3, summary: 'd', journeys: ['j'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot: data3
      });
      proposalApprove({ workspacePath: ws3, proposalHash: prop3.proposalHash as string, approved: true, dataRoot: data3 });
      const runCalcCycle = (suffix: string, body: string) => {
        const cl = ticketClaim({ workspacePath: ws3, ticketId: 'T-1', workerId: `d_${suffix}`, role: 'specialist', dataRoot: data3 });
        fs.writeFileSync(path.join(ws3, 'calc.cjs'), body);
        ticketTransition({ workspacePath: ws3, ticketId: 'T-1', leaseId: (cl.lease as { leaseId: string }).leaseId, workerId: `d_${suffix}`, targetStatus: 'IN_QA', dataRoot: data3 });
        const ql = ticketClaim({ workspacePath: ws3, ticketId: 'T-1', workerId: `q_${suffix}`, role: 'qa', dataRoot: data3 });
        ticketTransition({ workspacePath: ws3, ticketId: 'T-1', leaseId: (ql.lease as { leaseId: string }).leaseId, workerId: `q_${suffix}`, targetStatus: 'ACCEPTED', dataRoot: data3 });
        const il = ticketClaim({ workspacePath: ws3, ticketId: 'T-1', workerId: `i_${suffix}`, role: 'integrator', dataRoot: data3 });
        ticketTransition({ workspacePath: ws3, ticketId: 'T-1', leaseId: (il.lease as { leaseId: string }).leaseId, workerId: `i_${suffix}`, targetStatus: 'INTEGRATED', dataRoot: data3 });
      };
      runCalcCycle('1', 'module.exports = (a, b) => a + b;\n');
      fs.mkdirSync(path.join(ws3, 'out'), { recursive: true });
      fs.writeFileSync(path.join(ws3, 'out/bundle.js'), 'exports.ok = true;\n');
      git3(ws3, 'add', '.');
      git3(ws3, 'commit', '-qm', 'Rev 1');
      const r3a = git3(ws3, 'rev-parse', 'HEAD');
      const m3a = verifyDelivery({ workspacePath: ws3, action: 'record_manifest', manifest: { revisionId: r3a, gitHead: r3a, changedFiles: ['calc.cjs'], artifactPaths: ['out/bundle.js'], environment: 'node' }, dataRoot: data3 });
      const t3a = m3a.manifestToken as string;
      verifyDelivery({ workspacePath: ws3, action: 'record_tests', tests: { testerWorkerId: 'ts_1', revisionId: r3a, manifestToken: t3a, summary: 'ok', suites: [{ name: 's', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] }, dataRoot: data3 });
      verifyDelivery({ workspacePath: ws3, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'mr_1', revisionId: r3a, manifestToken: t3a, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: data3 });
      verifyDelivery({ workspacePath: ws3, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'ec_1', revisionId: r3a, manifestToken: t3a, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: data3 });
      assert.equal(verifyDelivery({ workspacePath: ws3, action: 'evaluate', dataRoot: data3 }).verdict, 'VERIFIED');

      ticketTransition({
        workspacePath: ws3,
        ticketId: 'T-1',
        workerId: 'i_1',
        targetStatus: 'REOPENED',
        summary: 'Adjust',
        evidence: 'Targeted fix',
        reopenScope: 'targeted',
        invalidateGates: ['maintainer'],
        dataRoot: data3
      });
      runCalcCycle('2', 'module.exports = (x, y) => x + y;\n');
      git3(ws3, 'add', 'calc.cjs');
      git3(ws3, 'commit', '-qm', 'Rev 2');
      const r3b = git3(ws3, 'rev-parse', 'HEAD');
      const m3b = verifyDelivery({
        workspacePath: ws3,
        action: 'record_manifest',
        manifest: {
          revisionId: r3b,
          gitHead: r3b,
          changedFiles: ['calc.cjs'],
          artifactPaths: [],
          allowArtifactRemoval: true,
          artifactRemovalReason: 'Dropped separate bundle artifact',
          environment: 'node'
        },
        dataRoot: data3
      });
      const t3b = m3b.manifestToken as string;
      verifyDelivery({ workspacePath: ws3, action: 'record_tests', tests: { testerWorkerId: 'ts_2', revisionId: r3b, manifestToken: t3b, summary: 'ok', suites: [{ name: 's', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] }, dataRoot: data3 });
      verifyDelivery({ workspacePath: ws3, action: 'record_review', review: { reviewType: 'maintainer', reviewerWorkerId: 'mr_2', revisionId: r3b, manifestToken: t3b, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: data3 });
      const evalDropped = verifyDelivery({ workspacePath: ws3, action: 'evaluate', dataRoot: data3 });
      assert.equal(evalDropped.verdict, 'OPEN');
      assert.ok((evalDropped.unmetConditions as string[]).some((msg) => msg.includes('edge_cases')));
      verifyDelivery({ workspacePath: ws3, action: 'record_review', review: { reviewType: 'edge_cases', reviewerWorkerId: 'ec_2', revisionId: r3b, manifestToken: t3b, verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] }, dataRoot: data3 });
      assert.equal(verifyDelivery({ workspacePath: ws3, action: 'evaluate', dataRoot: data3 }).verdict, 'VERIFIED');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('enforces file-diff targeted carryover invalidation, default-reject secret persistence across all tools, lock-free read-only queries, and inspectable delivery receipts', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v014-carryover-privacy-receipt-'));
    try {
      const secretDir = path.join(tempRoot, 'secret-repo');
      const secretData = path.join(tempRoot, 'secret-data');
      fs.mkdirSync(secretDir, { recursive: true });
      const fakeSecret = 'sk-test_default_reject_0123456789abcdef';

      assertErrorCode(
        () =>
          projectInit({
            workspacePath: secretDir,
            originalRequest: `Configure ${fakeSecret}`,
            hasUi: false,
            dataRoot: secretData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assert.equal(fs.existsSync(secretData), false);

      const explicitWarn = projectInit({
        workspacePath: secretDir,
        originalRequest: `Explicit test fixture ${fakeSecret}`,
        sensitiveInputHandling: 'warn',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Compute payment total' }],
        dataRoot: secretData
      });
      assert.ok(explicitWarn.privacyWarning);

      assertErrorCode(
        () =>
          recordResearch({
            workspacePath: secretDir,
            topic: 'Auth',
            conclusion: `Default reject ${fakeSecret}`,
            sources: [{ url: 'https://example.test' }],
            dataRoot: secretData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assertErrorCode(
        () =>
          updateBrief({
            workspacePath: secretDir,
            mode: 'clarify',
            openQuestions: [`Token ${fakeSecret}`],
            dataRoot: secretData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assertErrorCode(
        () =>
          planSubmit({
            workspacePath: secretDir,
            slot: 'A',
            workerId: 'pa',
            title: 'Plan A',
            summary: 'Summary',
            architecture: `Use ${fakeSecret}`,
            tradeOffs: [],
            risks: [],
            dependencies: [],
            dataRoot: secretData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assertErrorCode(
        () =>
          ticketUpsert({
            workspacePath: secretDir,
            tickets: [
              {
                id: 'T-1',
                title: 'Payments',
                description: `Embed ${fakeSecret}`,
                discipline: 'backend',
                requirementIds: ['REQ-01'],
                ownedPaths: ['src/payments.ts'],
                acceptanceCriteria: ['Computes total']
              }
            ],
            dataRoot: secretData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assertErrorCode(
        () =>
          projectControl({
            workspacePath: secretDir,
            pausePhase: 'PAUSED_USER',
            humanApprovalNote: `Bearer secret_bearer_token_12345678`,
            dataRoot: secretData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );

      const repo = path.join(tempRoot, 'carryover-repo');
      const dataRoot = path.join(tempRoot, 'carryover-data');
      fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
      fs.mkdirSync(dataRoot, { recursive: true });
      const git = (...args: string[]): string =>
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args], {
          cwd: repo,
          encoding: 'utf8'
        }).trim();
      git('init', '-q');
      fs.writeFileSync(path.join(repo, 'src', 'payments.ts'), 'export const total = (a: number, b: number) => a + b;\n');
      fs.writeFileSync(path.join(repo, 'src', 'button.ts'), 'export const buttonLabel = "Pay";\n');
      fs.writeFileSync(path.join(repo, 'src', 'button.css'), '.pay-btn { color: #64748b; }\n');
      fs.writeFileSync(path.join(repo, 'dist', 'app.js'), 'export const built = 1;\n');
      git('add', '.');
      git('commit', '-qm', 'Baseline');

      const previewPath = path.join(dataRoot, 'preview.html');
      fs.writeFileSync(previewPath, '<!doctype html><main>Simulated checkout preview</main>\n');

      projectInit({
        workspacePath: repo,
        originalRequest: 'Checkout page with payment calculator and button theme',
        assignmentType: 'full_build',
        hasUi: true,
        initialRequirements: [
          { id: 'REQ-01', text: 'Compute payment totals accurately' },
          { id: 'REQ-02', text: 'Render accessible checkout button' }
        ],
        dataRoot
      });
      planSubmit({ workspacePath: repo, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planSubmit({ workspacePath: repo, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planFinalize({
        workspacePath: repo,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { clarity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: repo,
        tickets: [
          {
            id: 'T-PAY',
            title: 'Payments math',
            description: 'Total calculation',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/payments.ts'],
            acceptanceCriteria: ['Accurate sum']
          },
          {
            id: 'T-BTN',
            title: 'Checkout button',
            description: 'Button styling and markup',
            discipline: 'ui',
            requirementIds: ['REQ-02'],
            ownedPaths: ['src/button.ts', 'src/button.css'],
            acceptanceCriteria: ['Accessible button']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: repo,
        scopeSummary: 'Checkout payments and button',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewPath,
          summary: 'Checkout preview',
          journeys: ['Pay'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath: repo, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const runTicket = (id: string, suffix: string): void => {
        const sc = ticketClaim({ workspacePath: repo, ticketId: id, workerId: `dev_${id}_${suffix}`, role: 'specialist', dataRoot });
        ticketTransition({ workspacePath: repo, ticketId: id, leaseId: (sc.lease as { leaseId: string }).leaseId, workerId: `dev_${id}_${suffix}`, targetStatus: 'IN_QA', dataRoot });
        const qc = ticketClaim({ workspacePath: repo, ticketId: id, workerId: `qa_${id}_${suffix}`, role: 'qa', dataRoot });
        ticketTransition({ workspacePath: repo, ticketId: id, leaseId: (qc.lease as { leaseId: string }).leaseId, workerId: `qa_${id}_${suffix}`, targetStatus: 'ACCEPTED', dataRoot });
        const ic = ticketClaim({ workspacePath: repo, ticketId: id, workerId: `int_${id}_${suffix}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: repo, ticketId: id, leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${id}_${suffix}`, targetStatus: 'INTEGRATED', dataRoot });
      };
      runTicket('T-PAY', '1');
      runTicket('T-BTN', '1');

      const allTrueRubric = {
        previewFidelity: true,
        visualHierarchyLayout: true,
        typographyContrast: true,
        realisticContentEdgeLengths: true,
        completeUiStates: true,
        responsiveKeyboardAccess: true,
        responsivenessPlatformFit: true
      };

      const mf1 = verifyDelivery({
        workspacePath: repo,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-1',
          changedFiles: ['src/payments.ts', 'src/button.ts', 'src/button.css'],
          artifactPaths: ['dist/app.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: repo,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tok1,
          revisionId: 'rev-1',
          summary: 'All passed',
          suites: [{ name: 'Checkout E2E', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_m_1',
          manifestToken: tok1,
          revisionId: 'rev-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [
            { severity: 'non_blocking', summary: 'Consider memoizing currency formatter', evidence: 'src/payments.ts:1', resolved: false }
          ]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_e_1',
          manifestToken: tok1,
          revisionId: 'rev-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'rev_v_1',
          manifestToken: tok1,
          revisionId: 'rev-1',
          surface: 'Desktop browser',
          applicable: true,
          rubric: { ...allTrueRubric, typographyContrast: false },
          findings: ['Button contrast below 4.5:1']
        },
        dataRoot
      });

      ticketTransition({
        workspacePath: repo,
        ticketId: 'T-BTN',
        workerId: 'rev_v_1',
        targetStatus: 'REOPENED',
        summary: 'Darken pay button color',
        evidence: 'Contrast measured 3.2:1',
        issueId: 'btn-contrast',
        failureSignature: 'btn_contrast_low',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });
      fs.writeFileSync(path.join(repo, 'src', 'button.css'), '.pay-btn { color: #0f172a; }\n');
      fs.writeFileSync(path.join(repo, 'src', 'payments.ts'), 'export const total = (a: number, b: number) => a - b;\n');
      runTicket('T-BTN', '2');

      const mfSmuggled = verifyDelivery({
        workspacePath: repo,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-2-smuggled',
          changedFiles: ['src/button.css'],
          artifactPaths: ['dist/app.js'],
          environment: 'local'
        },
        dataRoot
      });
      const smuggledAudit = mfSmuggled.carryoverAudit as {
        outOfScopePaths: string[];
        nonVisualChangedPaths: string[];
        carryoverRevoked: boolean;
      };
      assert.equal(smuggledAudit.carryoverRevoked, true);
      assert.ok(smuggledAudit.outOfScopePaths.includes('src/payments.ts'));
      assert.ok(smuggledAudit.nonVisualChangedPaths.includes('src/payments.ts'));
      assert.equal(mfSmuggled.targetedReopen, null);

      const tokSmuggled = mfSmuggled.manifestToken as string;
      verifyDelivery({
        workspacePath: repo,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_2',
          manifestToken: tokSmuggled,
          revisionId: 'rev-2-smuggled',
          summary: 'Tests',
          suites: [{ name: 'Checkout E2E', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'rev_v_2',
          manifestToken: tokSmuggled,
          revisionId: 'rev-2-smuggled',
          surface: 'Desktop browser',
          applicable: true,
          rubric: allTrueRubric,
          findings: []
        },
        dataRoot
      });
      const evalSmuggled = verifyDelivery({ workspacePath: repo, action: 'evaluate', dataRoot });
      assert.equal(evalSmuggled.verdict, 'OPEN');
      assert.ok((evalSmuggled.unmetConditions as string[]).some((c) => c.includes('maintainer')));
      assert.ok((evalSmuggled.unmetConditions as string[]).some((c) => c.includes('edge_cases')));

      fs.writeFileSync(path.join(repo, 'src', 'payments.ts'), 'export const total = (a: number, b: number) => a + b;\n');
      const mfClean = verifyDelivery({
        workspacePath: repo,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-3-clean',
          changedFiles: ['src/payments.ts', 'src/button.css'],
          artifactPaths: ['dist/app.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tokClean = mfClean.manifestToken as string;
      verifyDelivery({
        workspacePath: repo,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_3',
          manifestToken: tokClean,
          revisionId: 'rev-3-clean',
          summary: 'Clean tests',
          suites: [{ name: 'Checkout E2E', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_m_3',
          manifestToken: tokClean,
          revisionId: 'rev-3-clean',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [{ severity: 'non_blocking', summary: 'Optional theme token', evidence: 'src/button.css:1', resolved: false }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_e_3',
          manifestToken: tokClean,
          revisionId: 'rev-3-clean',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'rev_v_3',
          manifestToken: tokClean,
          revisionId: 'rev-3-clean',
          surface: 'Desktop browser',
          applicable: true,
          rubric: allTrueRubric,
          findings: []
        },
        dataRoot
      });
      const evalClean = verifyDelivery({ workspacePath: repo, action: 'evaluate', dataRoot });
      assert.equal(evalClean.verdict, 'VERIFIED');

      ticketTransition({
        workspacePath: repo,
        ticketId: 'T-BTN',
        workerId: 'rev_v_3',
        targetStatus: 'REOPENED',
        summary: 'Adjust button border color and add regression test',
        evidence: 'Border contrast refinement',
        issueId: 'btn-border',
        failureSignature: 'btn_border_contrast',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });
      fs.writeFileSync(path.join(repo, 'src', 'button.css'), '.pay-btn { color: #0f172a; border-color: #334155; }\n');
      runTicket('T-BTN', '3');

      const mfCssOnly = verifyDelivery({
        workspacePath: repo,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-4-css',
          changedFiles: ['src/button.css'],
          artifactPaths: ['dist/app.js'],
          environment: 'local'
        },
        dataRoot
      });
      assert.equal((mfCssOnly.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, false);

      fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'test', 'button.test.ts'), 'export const ok = true;\n');
      const mfTestRefresh = verifyDelivery({
        workspacePath: repo,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-4-css',
          changedFiles: ['src/button.css', 'test/button.test.ts'],
          artifactPaths: ['dist/app.js'],
          environment: 'local'
        },
        dataRoot
      });
      assert.equal((mfTestRefresh.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, false);
      const tokCss = mfTestRefresh.manifestToken as string;

      verifyDelivery({
        workspacePath: repo,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_4',
          manifestToken: tokCss,
          revisionId: 'rev-4-css',
          summary: 'CSS + regression test passed',
          suites: [{ name: 'Checkout E2E', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: repo,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'rev_v_4',
          manifestToken: tokCss,
          revisionId: 'rev-4-css',
          surface: 'Desktop browser',
          applicable: true,
          rubric: allTrueRubric,
          findings: []
        },
        dataRoot
      });
      const evalCssVerified = verifyDelivery({ workspacePath: repo, action: 'evaluate', dataRoot });
      assert.equal(evalCssVerified.verdict, 'VERIFIED');
      const receiptFilePath = evalCssVerified.receiptPath as string;
      assert.ok(fs.existsSync(receiptFilePath));
      assert.equal(receiptFilePath.startsWith(repo), false);

      const repoPaths = getProjectPaths(repo, dataRoot);
      assert.equal(fs.existsSync(repoPaths.lockPath), false);
      const statusReadOnly = projectStatus({ workspacePath: repo, dataRoot });
      assert.equal(fs.existsSync(repoPaths.lockPath), false);
      assert.equal((statusReadOnly.status as { recordPaths: { receipt: string } }).recordPaths.receipt, receiptFilePath);

      const receiptRes = deliveryReceipt({ workspacePath: repo, dataRoot });
      assert.equal(fs.existsSync(repoPaths.lockPath), false);
      assert.equal(receiptRes.verdict, 'VERIFIED');
      const receiptObj = receiptRes.receipt as {
        checks: Array<{ id: string; evidenceLevel: string }>;
        reviews: { maintainer: { evidenceLevel: string; carriedOver: boolean } };
        residualRisks: Array<{ summary: string }>;
        requirements: Array<{ id: string; coveredByPassingTest: boolean }>;
      };
      assert.equal(receiptObj.checks.find((c) => c.id === 'workspace_digest')?.evidenceLevel, 'engine_verified');
      assert.equal(receiptObj.checks.find((c) => c.id === 'end_of_phase_tests')?.evidenceLevel, 'agent_reported');
      assert.equal(receiptObj.reviews.maintainer.evidenceLevel, 'carried_over');
      assert.equal(receiptObj.reviews.maintainer.carriedOver, true);
      assert.equal(receiptObj.requirements.length, 2);
      assert.ok(receiptObj.requirements.every((r) => r.coveredByPassingTest));
      assert.ok(receiptObj.residualRisks.some((r) => r.summary.includes('Optional theme token')));
      assert.ok((receiptRes.markdown as string).includes('# Secondnature Delivery Receipt'));

      ticketTransition({
        workspacePath: repo,
        ticketId: 'T-BTN',
        workerId: 'rev_v_4',
        targetStatus: 'REOPENED',
        summary: 'Touch button TypeScript code',
        evidence: 'Verify executable code inside reopened ticket revokes code-review carryover',
        issueId: 'btn-ts-code',
        failureSignature: 'btn_ts_change',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });
      fs.writeFileSync(path.join(repo, 'src', 'button.ts'), 'export const buttonLabel = "Pay Now";\n');
      runTicket('T-BTN', '4');
      const mfInScopeCode = verifyDelivery({
        workspacePath: repo,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-5-ts',
          changedFiles: ['src/button.ts'],
          artifactPaths: ['dist/app.js'],
          environment: 'local'
        },
        dataRoot
      });
      const inScopeAudit = mfInScopeCode.carryoverAudit as {
        outOfScopePaths: string[];
        nonVisualChangedPaths: string[];
        carryoverRevoked: boolean;
      };
      assert.deepEqual(inScopeAudit.outOfScopePaths, []);
      assert.ok(inScopeAudit.nonVisualChangedPaths.includes('src/button.ts'));
      assert.equal(inScopeAudit.carryoverRevoked, true);
      assert.equal(mfInScopeCode.targetedReopen, null);

      fs.writeFileSync(path.join(repo, 'src', 'payments.ts'), 'export const total = (a: number, b: number) => a * b;\n');
      const staleReceipt = deliveryReceipt({ workspacePath: repo, dataRoot }).receipt as {
        verdict: string;
        checks: Array<{ id: string; evidenceLevel: string }>;
      };
      assert.equal(staleReceipt.verdict, 'OPEN');
      assert.equal(staleReceipt.checks.find((c) => c.id === 'workspace_digest')?.evidenceLevel, 'stale');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('supports focused workflow mode with anti-downgrade guard, hashes referenced evidenceFiles with live tamper detection, and recovers legacy/cross-host state safely', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v014-focused-evidence-recovery-'));
    try {
      const focusedWs = path.join(tempRoot, 'focused-ws');
      const focusedData = path.join(tempRoot, 'focused-data');
      fs.mkdirSync(path.join(focusedWs, 'src'), { recursive: true });
      fs.mkdirSync(focusedData, { recursive: true });

      const initFocused = projectInit({
        workspacePath: focusedWs,
        originalRequest: 'Fix dropdown keyboard dismissal on Escape',
        assignmentType: 'full_build',
        workflowMode: 'focused',
        hasUi: true,
        initialRequirements: [
          { id: 'REQ-01', text: 'Close dropdown menu on Escape key and restore trigger focus' }
        ],
        dataRoot: focusedData
      });
      const focusedStatus = initFocused.status as {
        workflowMode: string;
        config: { requireIndependentPlans: boolean; requireVisualPreview: boolean };
      };
      assert.equal(focusedStatus.workflowMode, 'focused');
      assert.equal(focusedStatus.config.requireIndependentPlans, false);
      assert.equal(focusedStatus.config.requireVisualPreview, false);

      planFinalize({
        workspacePath: focusedWs,
        action: 'record_review',
        reviewerWorkerId: 'critic_focused',
        decision: 'single_plan',
        selectedTitle: 'Focused Escape handler fix',
        selectedArchitecture: 'Bind keydown Escape listener to close menu and focus trigger',
        rationale: 'Targeted fix in existing component',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot: focusedData
      });
      ticketUpsert({
        workspacePath: focusedWs,
        tickets: [
          {
            id: 'T-FIX',
            title: 'Dropdown Escape dismissal',
            description: 'Close menu and focus trigger on Escape',
            discipline: 'ui',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/dropdown.ts'],
            acceptanceCriteria: ['Escape closes menu and focuses trigger']
          }
        ],
        dataRoot: focusedData
      });

      const summaryDemo = path.join(focusedData, 'focused-demo.txt');
      fs.writeFileSync(summaryDemo, 'Press Escape while menu open -> menu closes, focus returns to button.\n');
      const prop = proposalCreate({
        workspacePath: focusedWs,
        scopeSummary: 'Focused Escape-key fix in src/dropdown.ts',
        exclusions: ['No redesign'],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: summaryDemo,
          summary: 'Focused fix verification plan',
          journeys: ['Escape dismiss'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot: focusedData
      });
      proposalApprove({ workspacePath: focusedWs, proposalHash: prop.proposalHash as string, approved: true, dataRoot: focusedData });

      const sc = ticketClaim({ workspacePath: focusedWs, ticketId: 'T-FIX', workerId: 'dev_fix', role: 'specialist', dataRoot: focusedData });
      fs.writeFileSync(
        path.join(focusedWs, 'src', 'dropdown.ts'),
        'export function handleKey(key: string): boolean { return key === "Escape"; }\n'
      );
      ticketTransition({
        workspacePath: focusedWs,
        ticketId: 'T-FIX',
        leaseId: (sc.lease as { leaseId: string }).leaseId,
        workerId: 'dev_fix',
        targetStatus: 'IN_QA',
        dataRoot: focusedData
      });
      const qc = ticketClaim({ workspacePath: focusedWs, ticketId: 'T-FIX', workerId: 'qa_fix', role: 'qa', dataRoot: focusedData });
      ticketTransition({
        workspacePath: focusedWs,
        ticketId: 'T-FIX',
        leaseId: (qc.lease as { leaseId: string }).leaseId,
        workerId: 'qa_fix',
        targetStatus: 'ACCEPTED',
        dataRoot: focusedData
      });
      const ic = ticketClaim({ workspacePath: focusedWs, ticketId: 'T-FIX', workerId: 'int_fix', role: 'integrator', dataRoot: focusedData });
      ticketTransition({
        workspacePath: focusedWs,
        ticketId: 'T-FIX',
        leaseId: (ic.lease as { leaseId: string }).leaseId,
        workerId: 'int_fix',
        targetStatus: 'INTEGRATED',
        dataRoot: focusedData
      });

      const mf = verifyDelivery({
        workspacePath: focusedWs,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-fix-1', changedFiles: ['src/dropdown.ts'], environment: 'local' },
        dataRoot: focusedData
      });
      const tok = mf.manifestToken as string;

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: focusedWs,
            action: 'record_tests',
            tests: {
              testerWorkerId: 'tester_fix',
              manifestToken: tok,
              revisionId: 'rev-fix-1',
              summary: 'Escape test',
              suites: [{ name: 'Dropdown E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }],
              evidenceFiles: [path.join(focusedData, 'missing.log')]
            },
            dataRoot: focusedData
          }),
        'INVALID_EVIDENCE_FILE'
      );

      const testLogFile = path.join(focusedData, 'test-output.log');
      const visualShotFile = path.join(focusedData, 'dropdown-desktop.png');
      fs.writeFileSync(testLogFile, 'PASS Dropdown E2E (1/1)\n');
      fs.writeFileSync(visualShotFile, 'PNG_BYTES_V1');

      verifyDelivery({
        workspacePath: focusedWs,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_fix',
          manifestToken: tok,
          revisionId: 'rev-fix-1',
          summary: 'Escape test passed',
          suites: [{ name: 'Dropdown E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }],
          evidenceFiles: [testLogFile]
        },
        dataRoot: focusedData
      });
      verifyDelivery({
        workspacePath: focusedWs,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_m_fix',
          manifestToken: tok,
          revisionId: 'rev-fix-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot: focusedData
      });
      verifyDelivery({
        workspacePath: focusedWs,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_e_fix',
          manifestToken: tok,
          revisionId: 'rev-fix-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot: focusedData
      });
      verifyDelivery({
        workspacePath: focusedWs,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'rev_v_fix',
          manifestToken: tok,
          revisionId: 'rev-fix-1',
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
          findings: [],
          evidenceFiles: [visualShotFile]
        },
        dataRoot: focusedData
      });

      assert.equal(verifyDelivery({ workspacePath: focusedWs, action: 'evaluate', dataRoot: focusedData }).verdict, 'VERIFIED');
      const verifiedReceipt = deliveryReceipt({ workspacePath: focusedWs, dataRoot: focusedData }).receipt as {
        workflowMode: string;
        verdict: string;
        tests: { evidenceFileHashes: Record<string, string> };
        visualQa: { evidenceFileHashes: Record<string, string> };
      };
      assert.equal(verifiedReceipt.workflowMode, 'focused');
      assert.equal(verifiedReceipt.verdict, 'VERIFIED');
      assert.ok(verifiedReceipt.tests.evidenceFileHashes[testLogFile]);
      assert.ok(verifiedReceipt.visualQa.evidenceFileHashes[visualShotFile]);

      fs.writeFileSync(visualShotFile, 'PNG_BYTES_TAMPERED');
      const tamperedEval = verifyDelivery({ workspacePath: focusedWs, action: 'evaluate', dataRoot: focusedData });
      assert.equal(tamperedEval.verdict, 'OPEN');
      assert.ok((tamperedEval.unmetConditions as string[]).some((c) => c.includes('visual QA evidence file')));
      const tamperedReceipt = deliveryReceipt({ workspacePath: focusedWs, dataRoot: focusedData }).receipt as {
        checks: Array<{ id: string; evidenceLevel: string }>;
      };
      assert.equal(tamperedReceipt.checks.find((c) => c.id === 'visual_qa')?.evidenceLevel, 'stale');

      const fullWs = path.join(tempRoot, 'full-no-downgrade');
      const fullData = path.join(tempRoot, 'full-data');
      fs.mkdirSync(fullWs, { recursive: true });
      fs.mkdirSync(fullData, { recursive: true });
      projectInit({
        workspacePath: fullWs,
        originalRequest: 'Full architecture build',
        assignmentType: 'full_build',
        workflowMode: 'full',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Core engine' }],
        dataRoot: fullData
      });
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: fullWs,
            originalRequest: 'Full architecture build',
            assignmentType: 'full_build',
            workflowMode: 'focused',
            dataRoot: fullData
          }),
        'WORKFLOW_MODE_DOWNGRADE_FORBIDDEN'
      );

      const legacyPaths = getProjectPaths(fullWs, fullData);
      const rawState = JSON.parse(fs.readFileSync(legacyPaths.tasksPath, 'utf8')) as Record<string, unknown>;
      delete rawState.runId;
      delete rawState.manifestSequence;
      delete rawState.workflowMode;
      rawState.phase = 'PAUSED_USER';
      delete rawState.holdState;
      fs.writeFileSync(legacyPaths.tasksPath, `${JSON.stringify(rawState, null, 2)}\n`);

      const recoveredStatus = projectStatus({ workspacePath: fullWs, dataRoot: fullData }).status as {
        runId: string | null;
        workflowMode: string;
        holdState: { reason: string } | null;
      };
      assert.ok(recoveredStatus.runId?.startsWith('legacy_'));
      assert.equal(recoveredStatus.workflowMode, 'full');
      assert.equal(recoveredStatus.holdState?.reason, 'PAUSED_USER');

      const resumedCrossHost = projectControl({
        workspacePath: fullWs,
        resume: true,
        reconcileExpiredLeases: true,
        dataRoot: fullData
      });
      assert.equal((resumedCrossHost.status as { holdState: unknown }).holdState, null);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('unifies standalone and build receipt verdicts, closes src/spec and artifact carryover bypasses, and rejects secrets across all persisted inputs', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v015-regressions-'));
    try {
      const standaloneWs = path.join(tempRoot, 'standalone-ws');
      const standaloneData = path.join(tempRoot, 'standalone-data');
      fs.mkdirSync(standaloneWs, { recursive: true });
      fs.mkdirSync(standaloneData, { recursive: true });
      fs.writeFileSync(path.join(standaloneWs, 'app.ts'), 'export const ok = true;\n');

      projectInit({
        workspacePath: standaloneWs,
        originalRequest: 'Standalone audit of app.ts',
        assignmentType: 'review',
        hasUi: false,
        dataRoot: standaloneData
      });

      const tasksPathStandalone = getProjectPaths(standaloneWs, standaloneData).tasksPath;
      const bytesBeforeSecretAttempt = fs.readFileSync(tasksPathStandalone, 'utf8');
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: standaloneWs,
            scope: 'standalone',
            action: 'record_manifest',
            manifest: { revisionId: 'rev-secret', changedFiles: ['app.ts'], environment: 'PASSWORD=fixture_only' },
            dataRoot: standaloneData
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assert.equal(fs.readFileSync(tasksPathStandalone, 'utf8'), bytesBeforeSecretAttempt);

      const smf = verifyDelivery({
        workspacePath: standaloneWs,
        scope: 'standalone',
        action: 'record_manifest',
        manifest: { revisionId: 'rev-s1', changedFiles: ['app.ts'], environment: 'ci-linux' },
        dataRoot: standaloneData
      });
      const smfToken = smf.manifestToken as string;
      const evidenceLog = path.join(tempRoot, 'maintainer-evidence.log');
      fs.writeFileSync(evidenceLog, 'Initial standalone maintainer evidence\n');

      verifyDelivery({
        workspacePath: standaloneWs,
        scope: 'standalone',
        action: 'record_review',
        review: {
          manifestToken: smfToken,
          revisionId: 'rev-s1',
          reviewType: 'maintainer',
          reviewerWorkerId: 's_maint',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [],
          evidenceFiles: [evidenceLog]
        },
        dataRoot: standaloneData
      });
      verifyDelivery({
        workspacePath: standaloneWs,
        scope: 'standalone',
        action: 'record_review',
        review: {
          manifestToken: smfToken,
          revisionId: 'rev-s1',
          reviewType: 'edge_cases',
          reviewerWorkerId: 's_edge',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot: standaloneData
      });

      const receiptBeforeEval = deliveryReceipt({
        workspacePath: standaloneWs,
        scope: 'standalone',
        dataRoot: standaloneData
      });
      assert.equal(receiptBeforeEval.verdict, 'REVIEW_OPEN');
      assert.equal(receiptBeforeEval.readyToEvaluate, true);
      assert.equal(receiptBeforeEval.currentlyVerified, false);
      assert.equal(receiptBeforeEval.receiptPath, null);

      const firstStandaloneEval = verifyDelivery({
        workspacePath: standaloneWs,
        scope: 'standalone',
        action: 'evaluate',
        dataRoot: standaloneData
      });
      assert.equal(firstStandaloneEval.verdict, 'REVIEW_PASSED');
      assert.ok(typeof firstStandaloneEval.receiptPath === 'string' && fs.existsSync(firstStandaloneEval.receiptPath));
      assert.equal(firstStandaloneEval.receiptPath, getProjectPaths(standaloneWs, standaloneData).standaloneReceiptPath);
      assert.equal(fs.existsSync(getProjectPaths(standaloneWs, standaloneData).receiptPath), false);

      const receiptAfterPass = deliveryReceipt({
        workspacePath: standaloneWs,
        scope: 'standalone',
        dataRoot: standaloneData
      });
      assert.equal(receiptAfterPass.verdict, 'REVIEW_PASSED');
      assert.equal(receiptAfterPass.currentlyVerified, true);
      assert.equal(receiptAfterPass.receiptPath, firstStandaloneEval.receiptPath);
      const maintHashes = (
        receiptAfterPass.receipt as { reviews: { maintainer: { evidenceFileHashes: Record<string, string> } } }
      ).reviews.maintainer.evidenceFileHashes;
      const recordedDigest = Object.values(maintHashes)[0] ?? '';
      assert.ok(recordedDigest.length >= 64);
      assert.ok((receiptAfterPass.markdown as string).includes(recordedDigest));

      fs.writeFileSync(evidenceLog, 'Tampered standalone evidence\n');
      const staleStandaloneEval = verifyDelivery({
        workspacePath: standaloneWs,
        scope: 'standalone',
        action: 'evaluate',
        dataRoot: standaloneData
      });
      assert.equal(staleStandaloneEval.verdict, 'REVIEW_OPEN');
      const staleStandaloneReceipt = deliveryReceipt({
        workspacePath: standaloneWs,
        scope: 'standalone',
        dataRoot: standaloneData
      });
      assert.equal(staleStandaloneReceipt.verdict, 'REVIEW_OPEN');
      assert.equal(staleStandaloneReceipt.currentlyVerified, false);
      const staleReceiptBody = staleStandaloneReceipt.receipt as {
        summary: { reviewsApproved: number };
        checks: Array<{ id: string; status: string; evidenceLevel: string }>;
        unmetConditions: string[];
      };
      assert.equal(staleReceiptBody.summary.reviewsApproved, 1);
      assert.deepEqual(staleReceiptBody.unmetConditions, staleStandaloneEval.unmetConditions);
      const maintCheck = staleReceiptBody.checks.find((c) => c.id === 'maintainer_review');
      assert.equal(maintCheck?.status, 'fail');
      assert.equal(maintCheck?.evidenceLevel, 'stale');
      assert.ok((staleStandaloneReceipt.markdown as string).includes('`REVIEW_OPEN`'));

      projectControl({ workspacePath: standaloneWs, pausePhase: 'PAUSED_USER', dataRoot: standaloneData });
      fs.writeFileSync(evidenceLog, 'Initial standalone maintainer evidence\n');
      const heldStandaloneEval = verifyDelivery({
        workspacePath: standaloneWs,
        scope: 'standalone',
        action: 'evaluate',
        dataRoot: standaloneData
      });
      assert.equal(heldStandaloneEval.verdict, 'REVIEW_OPEN');
      const heldStandaloneReceipt = deliveryReceipt({
        workspacePath: standaloneWs,
        scope: 'standalone',
        dataRoot: standaloneData
      });
      assert.equal(heldStandaloneReceipt.verdict, 'REVIEW_OPEN');

      projectControl({ workspacePath: standaloneWs, resume: true, dataRoot: standaloneData });
      const recoveredStandaloneEval = verifyDelivery({
        workspacePath: standaloneWs,
        scope: 'standalone',
        action: 'evaluate',
        dataRoot: standaloneData
      });
      assert.equal(recoveredStandaloneEval.verdict, 'REVIEW_PASSED');
      assert.equal(
        deliveryReceipt({ workspacePath: standaloneWs, scope: 'standalone', dataRoot: standaloneData }).verdict,
        'REVIEW_PASSED'
      );

      const visualStandWs = path.join(tempRoot, 'standalone-visual-ws');
      const visualStandData = path.join(tempRoot, 'standalone-visual-data');
      fs.mkdirSync(visualStandWs, { recursive: true });
      fs.mkdirSync(visualStandData, { recursive: true });
      fs.writeFileSync(path.join(visualStandWs, 'index.html'), '<h1>UI</h1>\n');
      projectInit({
        workspacePath: visualStandWs,
        originalRequest: 'Standalone UI review',
        assignmentType: 'review',
        hasUi: true,
        dataRoot: visualStandData
      });
      const vmf = verifyDelivery({
        workspacePath: visualStandWs,
        scope: 'standalone',
        action: 'record_manifest',
        manifest: { revisionId: 'rev-v1', changedFiles: ['index.html'], environment: 'ci' },
        dataRoot: visualStandData
      });
      const vtok = vmf.manifestToken as string;
      for (const reviewType of ['maintainer', 'edge_cases'] as const) {
        verifyDelivery({
          workspacePath: visualStandWs,
          scope: 'standalone',
          action: 'record_review',
          review: {
            manifestToken: vtok,
            revisionId: 'rev-v1',
            reviewType,
            reviewerWorkerId: `v_${reviewType}`,
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          },
          dataRoot: visualStandData
        });
      }
      verifyDelivery({
        workspacePath: visualStandWs,
        scope: 'standalone',
        action: 'record_visual_qa',
        visualQa: {
          manifestToken: vtok,
          revisionId: 'rev-v1',
          reviewerWorkerId: 'v_vis',
          applicable: true,
          surface: 'Desktop Chromium',
          findings: ['Contrast failed'],
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: false,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          }
        },
        dataRoot: visualStandData
      });
      const vEval = verifyDelivery({
        workspacePath: visualStandWs,
        scope: 'standalone',
        action: 'evaluate',
        dataRoot: visualStandData
      });
      const vRec = deliveryReceipt({
        workspacePath: visualStandWs,
        scope: 'standalone',
        dataRoot: visualStandData
      });
      assert.equal(vEval.verdict, 'REVIEW_OPEN');
      assert.equal(vRec.verdict, 'REVIEW_OPEN');
      assert.deepEqual((vRec.receipt as { unmetConditions: string[] }).unmetConditions, vEval.unmetConditions);

      const carryWs = path.join(tempRoot, 'carry-ws');
      const carryData = path.join(tempRoot, 'carry-data');
      fs.mkdirSync(path.join(carryWs, 'src', 'spec'), { recursive: true });
      fs.mkdirSync(carryData, { recursive: true });
      fs.writeFileSync(path.join(carryWs, 'src', 'spec', 'parser.ts'), 'export const version = 1;\n');
      fs.writeFileSync(path.join(carryWs, 'editor.css'), '.editor { opacity: 0.5; }\n');
      fs.writeFileSync(path.join(carryWs, 'other.css'), '.menu { color: blue; }\n');
      execFileSync('git', ['init', '-q'], { cwd: carryWs });
      execFileSync('git', ['add', '.'], { cwd: carryWs });
      execFileSync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'],
        { cwd: carryWs }
      );
      const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: carryWs, encoding: 'utf8' }).trim();

      projectInit({
        workspacePath: carryWs,
        originalRequest: 'Build editor with parser',
        assignmentType: 'full_build',
        workflowMode: 'focused',
        hasUi: true,
        initialRequirements: [
          { id: 'REQ-01', text: 'Parser works' },
          { id: 'REQ-02', text: 'Editor is legible' }
        ],
        dataRoot: carryData
      });
      planFinalize({
        workspacePath: carryWs,
        action: 'record_review',
        reviewerWorkerId: 'c_critic',
        decision: 'single_plan',
        selectedTitle: 'Focused plan',
        selectedArchitecture: 'Parser plus CSS',
        rationale: 'Direct fix',
        criteriaAssessment: { intent: 'ok' },
        dataRoot: carryData
      });
      ticketUpsert({
        workspacePath: carryWs,
        tickets: [
          {
            id: 'T-1',
            title: 'Parser',
            description: 'Parser module',
            discipline: 'data',
            ownedPaths: ['src/spec/parser.ts'],
            dependencies: [],
            requirementIds: ['REQ-01'],
            acceptanceCriteria: ['Parses']
          },
          {
            id: 'T-2',
            title: 'Editor CSS',
            description: 'Editor styles',
            discipline: 'ui',
            ownedPaths: ['editor.css'],
            dependencies: ['T-1'],
            requirementIds: ['REQ-02'],
            acceptanceCriteria: ['Legible']
          }
        ],
        dataRoot: carryData
      });
      const prop = proposalCreate({
        workspacePath: carryWs,
        scopeSummary: 'Editor and parser',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline:focused',
          summary: 'Focused editor update',
          journeys: ['Edit'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot: carryData
      });
      proposalApprove({ workspacePath: carryWs, proposalHash: prop.proposalHash as string, approved: true, dataRoot: carryData });

      const completeTicket = (ticketId: string, round: string): void => {
        const sp = ticketClaim({ workspacePath: carryWs, ticketId, workerId: `sp_${ticketId}_${round}`, role: 'specialist', dataRoot: carryData });
        ticketTransition({ workspacePath: carryWs, ticketId, workerId: `sp_${ticketId}_${round}`, leaseId: (sp.lease as { leaseId: string }).leaseId, targetStatus: 'IN_QA', dataRoot: carryData });
        const qa = ticketClaim({ workspacePath: carryWs, ticketId, workerId: `qa_${ticketId}_${round}`, role: 'qa', dataRoot: carryData });
        ticketTransition({ workspacePath: carryWs, ticketId, workerId: `qa_${ticketId}_${round}`, leaseId: (qa.lease as { leaseId: string }).leaseId, targetStatus: 'ACCEPTED', dataRoot: carryData });
        const ig = ticketClaim({ workspacePath: carryWs, ticketId, workerId: `ig_${ticketId}_${round}`, role: 'integrator', dataRoot: carryData });
        ticketTransition({ workspacePath: carryWs, ticketId, workerId: `ig_${ticketId}_${round}`, leaseId: (ig.lease as { leaseId: string }).leaseId, targetStatus: 'INTEGRATED', dataRoot: carryData });
      };

      completeTicket('T-1', '1');
      completeTicket('T-2', '1');
      const m1 = verifyDelivery({
        workspacePath: carryWs,
        action: 'record_manifest',
        manifest: { revisionId: headSha, gitHead: headSha, changedFiles: ['src/spec/parser.ts', 'editor.css'], artifactPaths: ['other.css'], environment: 'ci' },
        dataRoot: carryData
      });
      const t1 = m1.manifestToken as string;
      verifyDelivery({
        workspacePath: carryWs,
        action: 'record_tests',
        tests: {
          manifestToken: t1,
          revisionId: headSha,
          testerWorkerId: 'tester_1',
          summary: 'Passed',
          suites: [{ name: 'All', kind: 'integration', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot: carryData
      });
      for (const reviewType of ['maintainer', 'edge_cases'] as const) {
        verifyDelivery({
          workspacePath: carryWs,
          action: 'record_review',
          review: {
            manifestToken: t1,
            revisionId: headSha,
            reviewType,
            reviewerWorkerId: `rev_${reviewType}`,
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          },
          dataRoot: carryData
        });
      }
      verifyDelivery({
        workspacePath: carryWs,
        action: 'record_visual_qa',
        visualQa: {
          manifestToken: t1,
          revisionId: headSha,
          reviewerWorkerId: 'rev_vis',
          applicable: true,
          surface: 'Desktop Chromium',
          findings: ['Low contrast'],
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: false,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          }
        },
        dataRoot: carryData
      });

      ticketTransition({
        workspacePath: carryWs,
        ticketId: 'T-2',
        workerId: 'rev_vis',
        targetStatus: 'REOPENED',
        summary: 'Improve editor contrast',
        evidence: 'Contrast ratio low',
        issueId: 'contrast',
        failureSignature: 'low_contrast',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot: carryData
      });
      fs.writeFileSync(path.join(carryWs, 'editor.css'), '.editor { opacity: 0.9; }\n');
      fs.writeFileSync(path.join(carryWs, 'other.css'), '.menu { color: orange; }\n');
      completeTicket('T-2', '2');

      const mUnownedArt = verifyDelivery({
        workspacePath: carryWs,
        action: 'record_manifest',
        manifest: { revisionId: headSha, gitHead: headSha, changedFiles: ['src/spec/parser.ts', 'editor.css'], artifactPaths: ['other.css'], environment: 'ci' },
        dataRoot: carryData
      });
      assert.equal((mUnownedArt.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, true);
      assert.ok((mUnownedArt.carryoverAudit as { outOfScopePaths: string[] }).outOfScopePaths.includes('other.css'));

      fs.writeFileSync(path.join(carryWs, 'other.css'), '.menu { color: blue; }\n');
      const mCleanCss = verifyDelivery({
        workspacePath: carryWs,
        action: 'record_manifest',
        manifest: { revisionId: headSha, gitHead: headSha, changedFiles: ['src/spec/parser.ts', 'editor.css'], artifactPaths: ['other.css'], environment: 'ci' },
        dataRoot: carryData
      });
      const tClean = mCleanCss.manifestToken as string;
      for (const reviewType of ['maintainer', 'edge_cases'] as const) {
        verifyDelivery({
          workspacePath: carryWs,
          action: 'record_review',
          review: {
            manifestToken: tClean,
            revisionId: headSha,
            reviewType,
            reviewerWorkerId: `rev_${reviewType}`,
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          },
          dataRoot: carryData
        });
      }
      verifyDelivery({
        workspacePath: carryWs,
        action: 'record_tests',
        tests: {
          manifestToken: tClean,
          revisionId: headSha,
          testerWorkerId: 'tester_1',
          summary: 'Passed',
          suites: [{ name: 'All', kind: 'integration', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot: carryData
      });
      verifyDelivery({
        workspacePath: carryWs,
        action: 'record_visual_qa',
        visualQa: {
          manifestToken: tClean,
          revisionId: headSha,
          reviewerWorkerId: 'rev_vis',
          applicable: true,
          surface: 'Desktop Chromium',
          findings: [],
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: true,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          }
        },
        dataRoot: carryData
      });

      const buildReceiptBeforeEval = deliveryReceipt({ workspacePath: carryWs, dataRoot: carryData });
      assert.equal(buildReceiptBeforeEval.verdict, 'OPEN');
      assert.equal(buildReceiptBeforeEval.readyToEvaluate, true);
      assert.equal(buildReceiptBeforeEval.currentlyVerified, false);
      assert.equal(buildReceiptBeforeEval.receiptPath, null);

      assert.equal(verifyDelivery({ workspacePath: carryWs, action: 'evaluate', dataRoot: carryData }).verdict, 'VERIFIED');
      const buildReceiptAfterEval = deliveryReceipt({ workspacePath: carryWs, dataRoot: carryData });
      assert.equal(buildReceiptAfterEval.verdict, 'VERIFIED');
      assert.equal(buildReceiptAfterEval.currentlyVerified, true);
      assert.ok(typeof buildReceiptAfterEval.receiptPath === 'string' && fs.existsSync(buildReceiptAfterEval.receiptPath));

      ticketTransition({
        workspacePath: carryWs,
        ticketId: 'T-2',
        workerId: 'rev_vis',
        targetStatus: 'REOPENED',
        summary: 'Tweak spacing',
        evidence: 'Spacing nit',
        issueId: 'spacing',
        failureSignature: 'spacing_nit',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot: carryData
      });
      fs.writeFileSync(path.join(carryWs, 'editor.css'), '.editor { opacity: 1; }\n');
      completeTicket('T-2', '3');
      const mCssOnly = verifyDelivery({
        workspacePath: carryWs,
        action: 'record_manifest',
        manifest: { revisionId: headSha, gitHead: headSha, changedFiles: ['src/spec/parser.ts', 'editor.css'], artifactPaths: ['other.css'], environment: 'ci' },
        dataRoot: carryData
      });
      assert.equal((mCssOnly.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, false);

      fs.writeFileSync(path.join(carryWs, 'src', 'spec', 'parser.ts'), 'export const version = 2;\n');
      const mSpecCode = verifyDelivery({
        workspacePath: carryWs,
        action: 'record_manifest',
        manifest: { revisionId: headSha, gitHead: headSha, changedFiles: ['src/spec/parser.ts', 'editor.css'], artifactPaths: ['other.css'], environment: 'ci' },
        dataRoot: carryData
      });
      assert.equal((mSpecCode.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, true);
      assert.ok((mSpecCode.carryoverAudit as { nonVisualChangedPaths: string[] }).nonVisualChangedPaths.includes('src/spec/parser.ts'));
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('prevents historical verification revival across expanded hygiene scope and evidence swaps, catches gitignored/staged carryover edits, fixes receipt rows, and supports pre-lock research redaction', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-v016-invariants-'));
    try {
      const ws = path.join(tempRoot, 'ws');
      const dataRoot = path.join(tempRoot, 'data');
      fs.mkdirSync(path.join(ws, 'generated'), { recursive: true });
      fs.mkdirSync(dataRoot, { recursive: true });
      fs.writeFileSync(path.join(ws, '.gitignore'), 'generated/\n');
      fs.writeFileSync(path.join(ws, 'store.ts'), 'export const version = 0;\n');
      fs.writeFileSync(path.join(ws, 'editor.css'), '.contrast { opacity: 0.2; }\n');
      fs.writeFileSync(path.join(ws, 'legacy.ts'), '// Legacy comment\nexport const legacy = 1;\n');
      fs.writeFileSync(path.join(ws, 'generated', 'client.ts'), 'export const clientVersion = 1;\n');
      execFileSync('git', ['init', '-q'], { cwd: ws });
      execFileSync('git', ['add', '.'], { cwd: ws });
      execFileSync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'],
        { cwd: ws }
      );
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ws, encoding: 'utf8' }).trim();

      projectInit({
        workspacePath: ws,
        originalRequest: 'Build accessible note editor',
        assignmentType: 'full_build',
        workflowMode: 'focused',
        hasUi: true,
        initialRequirements: [
          { id: 'REQ-01', text: 'Store notes' },
          { id: 'REQ-02', text: 'Legible editor' }
        ],
        dataRoot
      });

      const paths = getProjectPaths(ws, dataRoot);
      const tasksBeforeResearchReject = fs.readFileSync(paths.tasksPath, 'utf8');
      assertErrorCode(
        () =>
          recordResearch({
            workspacePath: ws,
            topic: 'Editor',
            conclusion: 'Notes',
            sources: [{ url: 'https://example.org', title: 'PASSWORD=fixture_only' }],
            dataRoot
          }),
        'SENSITIVE_INPUT_DETECTED'
      );
      assert.equal(fs.readFileSync(paths.tasksPath, 'utf8'), tasksBeforeResearchReject);
      assert.equal(fs.existsSync(paths.lockPath), false);

      const redactedResearch = recordResearch({
        workspacePath: ws,
        topic: 'Editor',
        conclusion: 'Notes',
        sources: [{ url: 'https://example.org', title: 'PASSWORD=fixture_only' }],
        sensitiveInputHandling: 'redact',
        dataRoot
      });
      assert.ok(redactedResearch.findingId);
      const warnedResearch = recordResearch({
        workspacePath: ws,
        topic: 'Editor warning',
        conclusion: 'Notes',
        sources: [{ url: 'https://example.org', title: 'PASSWORD=fixture_only' }],
        sensitiveInputHandling: 'warn',
        dataRoot
      });
      assert.ok(warnedResearch.privacyWarning);

      planFinalize({
        workspacePath: ws,
        action: 'record_review',
        reviewerWorkerId: 'critic_v16',
        decision: 'single_plan',
        selectedTitle: 'Focused',
        selectedArchitecture: 'Store plus CSS',
        rationale: 'Direct',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: ws,
        tickets: [
          {
            id: 'T-1',
            title: 'Store',
            description: 'Store',
            discipline: 'data',
            ownedPaths: ['store.ts'],
            dependencies: [],
            requirementIds: ['REQ-01'],
            acceptanceCriteria: ['Works']
          },
          {
            id: 'T-2',
            title: 'Editor',
            description: 'Editor',
            discipline: 'ui',
            ownedPaths: ['editor.css'],
            dependencies: ['T-1'],
            requirementIds: ['REQ-02'],
            acceptanceCriteria: ['Legible']
          }
        ],
        dataRoot
      });
      const previewFile = path.join(paths.previewsDir, 'editor.html');
      fs.mkdirSync(paths.previewsDir, { recursive: true });
      fs.writeFileSync(previewFile, '<!doctype html><textarea aria-label="Note"></textarea>\n');
      const prop = proposalCreate({
        workspacePath: ws,
        scopeSummary: 'Editor',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Editor preview',
          journeys: ['Edit'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath: ws, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const finish = (ticketId: string, round: string): void => {
        const sp = ticketClaim({ workspacePath: ws, ticketId, workerId: `sp_${ticketId}_${round}`, role: 'specialist', dataRoot });
        ticketTransition({ workspacePath: ws, ticketId, workerId: `sp_${ticketId}_${round}`, leaseId: (sp.lease as { leaseId: string }).leaseId, targetStatus: 'IN_QA', dataRoot });
        const qa = ticketClaim({ workspacePath: ws, ticketId, workerId: `qa_${ticketId}_${round}`, role: 'qa', dataRoot });
        ticketTransition({ workspacePath: ws, ticketId, workerId: `qa_${ticketId}_${round}`, leaseId: (qa.lease as { leaseId: string }).leaseId, targetStatus: 'ACCEPTED', dataRoot });
        const ig = ticketClaim({ workspacePath: ws, ticketId, workerId: `ig_${ticketId}_${round}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: ws, ticketId, workerId: `ig_${ticketId}_${round}`, leaseId: (ig.lease as { leaseId: string }).leaseId, targetStatus: 'INTEGRATED', dataRoot });
      };

      fs.writeFileSync(path.join(ws, 'store.ts'), 'export const version = 1;\n');
      finish('T-1', '1');
      fs.writeFileSync(path.join(ws, 'editor.css'), '.contrast { opacity: 0.7; }\n');
      finish('T-2', '1');

      const mf = verifyDelivery({
        workspacePath: ws,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['store.ts', 'editor.css'], environment: 'ci' },
        dataRoot
      });
      const tok = mf.manifestToken as string;
      const pushTests = (passed: boolean, label: string): void => {
        verifyDelivery({
          workspacePath: ws,
          action: 'record_tests',
          tests: {
            manifestToken: tok,
            revisionId: head,
            testerWorkerId: 'tester_v16',
            summary: `${label} tests`,
            suites: [{ name: `${label} suite`, kind: 'integration', requirementIds: ['REQ-01', 'REQ-02'], passed, details: 'ok' }]
          },
          dataRoot
        });
      };
      pushTests(true, 'Original');
      for (const reviewType of ['maintainer', 'edge_cases'] as const) {
        verifyDelivery({
          workspacePath: ws,
          action: 'record_review',
          review: {
            manifestToken: tok,
            revisionId: head,
            reviewType,
            reviewerWorkerId: `rev_${reviewType}`,
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          },
          dataRoot
        });
      }
      verifyDelivery({
        workspacePath: ws,
        action: 'record_visual_qa',
        visualQa: {
          manifestToken: tok,
          revisionId: head,
          reviewerWorkerId: 'rev_vis',
          applicable: true,
          surface: 'Desktop Chromium',
          findings: [],
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: true,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          }
        },
        dataRoot
      });

      assert.equal(verifyDelivery({ workspacePath: ws, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');

      pushTests(false, 'Failing');
      assert.equal(verifyDelivery({ workspacePath: ws, action: 'evaluate', dataRoot }).verdict, 'OPEN');
      pushTests(true, 'Different');
      const statusBeforeReeval = projectStatus({ workspacePath: ws, dataRoot }).status as {
        verification: { currentlyVerified: boolean; readyToEvaluate: boolean };
      };
      const receiptBeforeReeval = deliveryReceipt({ workspacePath: ws, dataRoot });
      assert.equal(statusBeforeReeval.verification.readyToEvaluate, true);
      assert.equal(statusBeforeReeval.verification.currentlyVerified, false);
      assert.equal(receiptBeforeReeval.verdict, 'OPEN');
      assert.equal(verifyDelivery({ workspacePath: ws, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');

      fs.writeFileSync(previewFile, '<!doctype html><input aria-label="Changed preview">\n');
      assert.equal(verifyDelivery({ workspacePath: ws, action: 'evaluate', dataRoot }).verdict, 'OPEN');
      const driftedPreviewReceipt = deliveryReceipt({ workspacePath: ws, dataRoot }).receipt as {
        checks: Array<{ id: string; status: string; evidenceLevel: string }>;
      };
      const previewCheck = driftedPreviewReceipt.checks.find((c) => c.id === 'preview_integrity');
      assert.equal(previewCheck?.status, 'fail');
      assert.equal(previewCheck?.evidenceLevel, 'stale');

      fs.writeFileSync(previewFile, '<!doctype html><textarea aria-label="Note"></textarea>\n');
      assert.equal(verifyDelivery({ workspacePath: ws, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');

      const expandedEval = verifyDelivery({
        workspacePath: ws,
        action: 'evaluate',
        hygieneFiles: ['legacy.ts'],
        dataRoot
      });
      assert.equal(expandedEval.verdict, 'OPEN');
      const statusAfterExpanded = projectStatus({ workspacePath: ws, dataRoot }).status as {
        verification: { currentlyVerified: boolean; unmetConditions: string[] };
      };
      const receiptAfterExpanded = deliveryReceipt({ workspacePath: ws, dataRoot });
      assert.equal(statusAfterExpanded.verification.currentlyVerified, false);
      assert.equal(receiptAfterExpanded.verdict, 'OPEN');
      assert.ok((receiptAfterExpanded.receipt as { unmetConditions: string[] }).unmetConditions.length > 0);
      assert.equal(verifyDelivery({ workspacePath: ws, action: 'evaluate', dataRoot }).verdict, 'OPEN');

      ticketTransition({
        workspacePath: ws,
        ticketId: 'T-2',
        workerId: 'rev_vis',
        targetStatus: 'REOPENED',
        summary: 'Adjust opacity',
        evidence: 'CSS tweak',
        issueId: 'opacity',
        failureSignature: 'opacity_tweak',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });
      fs.writeFileSync(path.join(ws, 'editor.css'), '.contrast { opacity: 0.9; }\n');
      finish('T-2', '2');
      const mfCss = verifyDelivery({
        workspacePath: ws,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['store.ts', 'editor.css'], environment: 'ci' },
        dataRoot
      });
      assert.equal((mfCss.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, false);

      fs.writeFileSync(path.join(ws, 'generated', 'client.ts'), 'export const clientVersion = 2;\n');
      const mfIgnoredNew = verifyDelivery({
        workspacePath: ws,
        action: 'record_manifest',
        manifest: {
          revisionId: head,
          gitHead: head,
          changedFiles: ['store.ts', 'editor.css', 'generated/client.ts'],
          environment: 'ci'
        },
        dataRoot
      });
      assert.equal((mfIgnoredNew.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, true);

      const mfStagedBase = verifyDelivery({
        workspacePath: ws,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['store.ts', 'editor.css'], environment: 'ci' },
        dataRoot
      });
      const tokBase = mfStagedBase.manifestToken as string;
      for (const reviewType of ['maintainer', 'edge_cases'] as const) {
        verifyDelivery({
          workspacePath: ws,
          action: 'record_review',
          review: {
            manifestToken: tokBase,
            revisionId: head,
            reviewType,
            reviewerWorkerId: `rev_${reviewType}`,
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          },
          dataRoot
        });
      }
      verifyDelivery({
        workspacePath: ws,
        action: 'record_tests',
        tests: {
          manifestToken: tokBase,
          revisionId: head,
          testerWorkerId: 'tester_v16',
          summary: 'Passed',
          suites: [{ name: 'All', kind: 'integration', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: ws,
        action: 'record_visual_qa',
        visualQa: {
          manifestToken: tokBase,
          revisionId: head,
          reviewerWorkerId: 'rev_vis',
          applicable: true,
          surface: 'Desktop Chromium',
          findings: [],
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: true,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          }
        },
        dataRoot
      });
      assert.equal(verifyDelivery({ workspacePath: ws, action: 'evaluate', dataRoot }).verdict, 'VERIFIED');

      ticketTransition({
        workspacePath: ws,
        ticketId: 'T-2',
        workerId: 'rev_vis',
        targetStatus: 'REOPENED',
        summary: 'Adjust opacity again',
        evidence: 'CSS tweak 2',
        issueId: 'opacity2',
        failureSignature: 'opacity_tweak_2',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });
      fs.writeFileSync(path.join(ws, 'editor.css'), '.contrast { opacity: 0.95; }\n');
      finish('T-2', '3');
      const mfCss2 = verifyDelivery({
        workspacePath: ws,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['store.ts', 'editor.css'], environment: 'ci' },
        dataRoot
      });
      assert.equal((mfCss2.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, false);

      fs.writeFileSync(path.join(ws, 'store.ts'), 'export const version = 2;\n');
      execFileSync('git', ['add', 'store.ts'], { cwd: ws });
      fs.writeFileSync(path.join(ws, 'store.ts'), 'export const version = 1;\n');
      const mfStagedDiff = verifyDelivery({
        workspacePath: ws,
        action: 'record_manifest',
        manifest: { revisionId: head, gitHead: head, changedFiles: ['store.ts', 'editor.css'], environment: 'ci' },
        dataRoot
      });
      assert.equal((mfStagedDiff.carryoverAudit as { carryoverRevoked: boolean }).carryoverRevoked, true);

      const standUiWs = path.join(tempRoot, 'stand-ui');
      const standUiData = path.join(tempRoot, 'stand-ui-data');
      fs.mkdirSync(standUiWs, { recursive: true });
      fs.mkdirSync(standUiData, { recursive: true });
      fs.writeFileSync(path.join(standUiWs, 'index.html'), '<h1>App</h1>\n');
      projectInit({
        workspacePath: standUiWs,
        originalRequest: 'UI standalone review',
        assignmentType: 'review',
        hasUi: true,
        dataRoot: standUiData
      });
      const smf = verifyDelivery({
        workspacePath: standUiWs,
        scope: 'standalone',
        action: 'record_manifest',
        manifest: { revisionId: 'rev-ui', changedFiles: ['index.html'], environment: 'ci' },
        dataRoot: standUiData
      });
      const stok = smf.manifestToken as string;
      for (const reviewType of ['maintainer', 'edge_cases'] as const) {
        verifyDelivery({
          workspacePath: standUiWs,
          scope: 'standalone',
          action: 'record_review',
          review: {
            manifestToken: stok,
            revisionId: 'rev-ui',
            reviewType,
            reviewerWorkerId: `su_${reviewType}`,
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: []
          },
          dataRoot: standUiData
        });
      }
      verifyDelivery({
        workspacePath: standUiWs,
        scope: 'standalone',
        action: 'record_visual_qa',
        visualQa: {
          manifestToken: stok,
          revisionId: 'rev-ui',
          reviewerWorkerId: 'su_vis',
          applicable: false,
          surface: 'Desktop Chromium',
          findings: [],
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: true,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          }
        },
        dataRoot: standUiData
      });
      const suEval = verifyDelivery({ workspacePath: standUiWs, scope: 'standalone', action: 'evaluate', dataRoot: standUiData });
      const suRec = deliveryReceipt({ workspacePath: standUiWs, scope: 'standalone', dataRoot: standUiData }).receipt as {
        summary: { visualQaStatus: string };
        checks: Array<{ id: string; status: string }>;
      };
      const suStatus = projectStatus({ workspacePath: standUiWs, dataRoot: standUiData }).status as {
        standaloneReview: { visualQaPassed: boolean };
      };
      assert.equal(suEval.verdict, 'REVIEW_OPEN');
      assert.equal(suStatus.standaloneReview.visualQaPassed, false);
      assert.equal(suRec.summary.visualQaStatus, 'failed');
      assert.equal(suRec.checks.find((c) => c.id === 'visual_qa')?.status, 'fail');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('allows single_plan without criteriaAssessment and prose nonvisual_demo locations containing dots while still isolating real workspace files', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-focused-fixes-'));
    const ws = path.join(tempRoot, 'workspace');
    const dataRoot = path.join(tempRoot, 'data');
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, 'notes.mjs'), 'export function visibleNotes(n){return n;}\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'my preview.html'), '<h1>local</h1>\n', 'utf8');

    try {
      const init = projectInit({
        workspacePath: ws,
        originalRequest: 'Fix visibleNotes filter combining pinnedOnly and query.',
        assignmentType: 'full_build',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [
          {
            id: 'REQ-1',
            text: 'Apply pinnedOnly and query together',
            acceptanceCriteria: ['Combining pinnedOnly and query excludes unpinned matches']
          }
        ],
        dataRoot
      });
      const briefHash = (init.status as { briefHash: string }).briefHash;

      const finalized = planFinalize({
        workspacePath: ws,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        expectedBriefHash: briefHash,
        selectedTitle: 'Single filter predicate',
        selectedArchitecture: 'Combine pin and title checks in one filter pass.',
        rationale: 'Preserves order without early return bypass.',
        dataRoot
      });
      assert.equal(finalized.decision, 'single_plan');
      assert.equal(finalized.planningMode, 'single_plan');
      const tasksPath = (init.status as { recordPaths: { tasks: string } }).recordPaths.tasks;
      const savedState = JSON.parse(fs.readFileSync(tasksPath, 'utf8')) as {
        planReview: { decision: string; criteriaAssessment: Record<string, string> };
      };
      assert.equal(savedState.planReview.decision, 'single_plan');
      assert.deepEqual(savedState.planReview.criteriaAssessment, {});

      ticketUpsert({
        workspacePath: ws,
        tickets: [
          {
            id: 'T-01',
            title: 'Fix visibleNotes',
            description: 'Apply both filters in one pass',
            discipline: 'backend',
            requirementIds: ['REQ-1'],
            ownedPaths: ['notes.mjs'],
            acceptanceCriteria: ['Combining pinnedOnly and query excludes unpinned matches']
          }
        ],
        dataRoot
      });

      assert.throws(
        () =>
          proposalCreate({
            workspacePath: ws,
            scopeSummary: 'Reject bare workspace filename',
            exclusions: [],
            risks: [],
            preview: {
              kind: 'nonvisual_demo',
              location: 'notes.mjs',
              summary: 'Workspace source file must remain isolated',
              journeys: ['Filter check'],
              simulationsLabeled: true,
              isolatedFromProduction: true
            },
            dataRoot
          }),
        (error: unknown) => error instanceof SecondnatureError && error.code === 'PREVIEW_NOT_ISOLATED'
      );

      assert.throws(
        () =>
          proposalCreate({
            workspacePath: ws,
            scopeSummary: 'Reject existing workspace file with spaces',
            exclusions: [],
            risks: [],
            preview: {
              kind: 'nonvisual_demo',
              location: 'my preview.html',
              summary: 'Existing workspace file with spaces must remain isolated',
              journeys: ['Filter check'],
              simulationsLabeled: true,
              isolatedFromProduction: true
            },
            dataRoot
          }),
        (error: unknown) => error instanceof SecondnatureError && error.code === 'PREVIEW_NOT_ISOLATED'
      );

      for (const location of ['Inline Node.js 22 assertion in chat.', 'Inline assertion in Node.js', 'In chat, see section 2.1']) {
        const created = proposalCreate({
          workspacePath: ws,
          scopeSummary: 'Combine filters in visibleNotes',
          exclusions: ['No API changes'],
          risks: ['Blank queries still respect pinnedOnly'],
          preview: {
            kind: 'nonvisual_demo',
            location,
            summary: 'Query GREEN with pinnedOnly true returns only pinned matching notes.',
            journeys: ['Combined filter excludes unpinned matches'],
            simulationsLabeled: true,
            isolatedFromProduction: true
          },
          dataRoot
        });
        assert.ok(typeof created.proposalHash === 'string' && created.proposalHash.length > 0);
        assert.equal(created.previewVerificationMode, 'inline_metadata_only');
        const savedAfterProposal = JSON.parse(fs.readFileSync(tasksPath, 'utf8')) as {
          preview: { verificationMode: string; location: string };
        };
        assert.equal(savedAfterProposal.preview.verificationMode, 'inline_metadata_only');
        assert.equal(savedAfterProposal.preview.location, location);
      }

      const fullWs = path.join(tempRoot, 'full-ws');
      fs.mkdirSync(fullWs, { recursive: true });
      const fullInit = projectInit({
        workspacePath: fullWs,
        originalRequest: 'Full dual-plan check',
        assignmentType: 'full_build',
        workflowMode: 'full',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-1', text: 'Deliver feature' }],
        dataRoot
      });
      const fullHash = (fullInit.status as { briefHash: string }).briefHash;
      planSubmit({
        workspacePath: fullWs,
        slot: 'A',
        workerId: 'pa',
        title: 'Plan A',
        summary: 'A',
        architecture: 'Arch A',
        tradeOffs: ['Simple'],
        risks: ['None'],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: fullWs,
        slot: 'B',
        workerId: 'pb',
        title: 'Plan B',
        summary: 'B',
        architecture: 'Arch B',
        tradeOffs: ['Extensible'],
        risks: ['None'],
        dependencies: [],
        dataRoot
      });
      assert.throws(
        () =>
          planFinalize({
            workspacePath: fullWs,
            action: 'record_review',
            reviewerWorkerId: 'pc',
            decision: 'select_A',
            expectedBriefHash: fullHash,
            selectedTitle: 'Plan A',
            selectedArchitecture: 'Arch A',
            rationale: 'Missing criteriaAssessment must still fail for dual-plan decisions.',
            dataRoot
          }),
        (error: unknown) => error instanceof SecondnatureError && error.code === 'INCOMPLETE_PLAN_REVIEW'
      );
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('validates documented MCP schemas over stdio including string[] evidence coercion and non-file inline URI preview isolation', async () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    const cliPath = path.resolve(import.meta.dirname, '../../dist/cli.js');
    fs.writeFileSync(path.join(workspace, 'notes.mjs'), 'export function visibleNotes(n){return n;}\n', 'utf8');

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, '--data-dir', dataRoot],
      stderr: 'pipe'
    });
    const client = new Client({ name: 'secondnature-schema-test', version: '0.2.0' });

    try {
      await client.connect(transport);

      const call = async (name: string, args: Record<string, unknown>) =>
        parseToolResponse(
          (await client.callTool({ name, arguments: args })) as unknown as Record<string, unknown>
        );

      const initRes = await call('sn_project_init', {
        workspacePath: workspace,
        originalRequest: 'Fix visibleNotes filter in notes.mjs.',
        assignmentType: 'full_build',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [
          {
            id: 'REQ-1',
            text: 'Combine pinnedOnly and query filters',
            acceptanceCriteria: ['Pinned and query combine without dropping matches']
          }
        ]
      });
      assert.equal(initRes.isError, false);
      assert.equal(initRes.data.ok, true);

      const resRes = await call('sn_record_research', {
        workspacePath: workspace,
        topic: 'Workspace inspection',
        conclusion: 'Single module notes.mjs with Node 22 built-in test runner.',
        sources: [{ url: `file://${workspace}`, title: 'Workspace inspection' }]
      });
      assert.equal(resRes.isError, false);

      const briefRes = await call('sn_update_brief', {
        workspacePath: workspace,
        mode: 'clarify',
        requirements: [
          {
            id: 'REQ-1',
            text: 'Combine pinnedOnly and query filters',
            status: 'active',
            acceptanceCriteria: ['Pinned and query combine without dropping matches']
          }
        ]
      });
      assert.equal(briefRes.isError, false);
      const briefHash = briefRes.data.briefHash as string;

      const planRes = await call('sn_plan_finalize', {
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        expectedBriefHash: briefHash,
        selectedTitle: 'Combine filters in one pass',
        selectedArchitecture: 'Filter notes with both predicates together.',
        rationale: 'Minimal fix preserving order.'
      });
      assert.equal(planRes.isError, false);

      const ticketRes = await call('sn_ticket_upsert', {
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-01',
            title: 'Fix visibleNotes',
            description: 'Apply pinnedOnly and query together',
            discipline: 'backend',
            requirementIds: ['REQ-1'],
            ownedPaths: ['notes.mjs'],
            acceptanceCriteria: ['Pinned and query combine without dropping matches']
          }
        ]
      });
      assert.equal(ticketRes.isError, false);

      const windowsDriveCases = [
        'C:/app/preview.html',
        'C://app/preview.html',
        'C:\\app\\preview.html',
        'ftp://example.com/preview.html'
      ];
      for (const candidatePath of windowsDriveCases) {
        const classified = resolvePreviewLocationCandidate(workspace, candidatePath);
        assert.equal(
          classified.isExplicitPath,
          true,
          `Expected ${candidatePath} to be classified as an explicit file path`
        );
        assert.equal(classified.isUrl, false);
        const rejectedPreview = await call('sn_proposal_create', {
          workspacePath: workspace,
          scopeSummary: `Reject non-inline preview path ${candidatePath}`,
          exclusions: [],
          risks: [],
          preview: {
            kind: 'nonvisual_demo',
            location: candidatePath,
            summary: 'Must never bypass file isolation as inline metadata',
            journeys: ['Isolation check'],
            simulationsLabeled: true,
            isolatedFromProduction: true
          }
        });
        assert.equal(rejectedPreview.isError, true, `Expected ${candidatePath} to fail preview validation`);
      }

      const inlineClassified = resolvePreviewLocationCandidate(workspace, 'inline://chat');
      assert.equal(inlineClassified.isExplicitPath, false);
      assert.equal(inlineClassified.isUrl, false);
      const chatClassified = resolvePreviewLocationCandidate(workspace, 'chat://notes/case');
      assert.equal(chatClassified.isExplicitPath, false);
      assert.equal(chatClassified.isUrl, false);

      const badFileUri = await call('sn_proposal_create', {
        workspacePath: workspace,
        scopeSummary: 'Reject file URI inside workspace',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: `file://${path.join(workspace, 'notes.mjs')}`,
          summary: 'Must fail workspace isolation',
          journeys: ['Filter check'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      assert.equal(badFileUri.isError, true);
      assert.equal((badFileUri.data.error as { code: string }).code, 'PREVIEW_NOT_ISOLATED');

      const chatUri = await call('sn_proposal_create', {
        workspacePath: workspace,
        scopeSummary: 'Accept chat URI inline preview',
        exclusions: ['No UI'],
        risks: ['None'],
        preview: {
          kind: 'nonvisual_demo',
          location: 'chat://notes/combined-search',
          summary: 'Combined query and pinnedOnly returns only pinned matches.',
          journeys: ['Combined filter check'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      assert.equal(chatUri.isError, false);
      assert.equal(chatUri.data.previewVerificationMode, 'inline_metadata_only');

      const inlineUri = await call('sn_proposal_create', {
        workspacePath: workspace,
        scopeSummary: 'Accept canonical inline://chat preview',
        exclusions: ['No UI'],
        risks: ['None'],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://chat',
          summary: 'Combined query and pinnedOnly returns only pinned matches.',
          journeys: ['Combined filter check'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        }
      });
      assert.equal(inlineUri.isError, false);
      assert.equal(inlineUri.data.previewVerificationMode, 'inline_metadata_only');
      const proposalHash = inlineUri.data.proposalHash as string;

      const approveRes = await call('sn_proposal_approve', {
        workspacePath: workspace,
        proposalHash,
        approved: true
      });
      assert.equal(approveRes.isError, false);

      const specClaim = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-01',
        workerId: 'spec-1',
        role: 'specialist'
      });
      assert.equal(specClaim.isError, false);

      const specTrans = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        leaseId: (specClaim.data.lease as { leaseId: string }).leaseId,
        workerId: 'spec-1',
        targetStatus: 'IN_QA',
        summary: 'Applied filter fix',
        evidence: ['node --check notes.mjs: ok', 'manual probe passed']
      });
      assert.equal(specTrans.isError, false);
      assert.equal(specTrans.data.status, 'IN_QA');

      const qaClaim = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-01',
        workerId: 'qa-1',
        role: 'qa'
      });
      assert.equal(qaClaim.isError, false);
      const qaLeaseId = (qaClaim.data.lease as { leaseId: string }).leaseId;

      const emptyArrayReject = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        leaseId: qaLeaseId,
        workerId: 'qa-1',
        targetStatus: 'REJECTED',
        summary: 'Missing evidence array',
        evidence: []
      });
      assert.equal(emptyArrayReject.isError, true);
      assert.equal((emptyArrayReject.data.error as { code: string }).code, 'MISSING_EVIDENCE');

      const blankArrayReject = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        leaseId: qaLeaseId,
        workerId: 'qa-1',
        targetStatus: 'REJECTED',
        summary: 'Whitespace-only evidence array',
        evidence: ['   ', '\t']
      });
      assert.equal(blankArrayReject.isError, true);
      assert.equal((blankArrayReject.data.error as { code: string }).code, 'MISSING_EVIDENCE');

      const arrayReject = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        leaseId: qaLeaseId,
        workerId: 'qa-1',
        targetStatus: 'REJECTED',
        summary: 'Filter order failed under combined query',
        evidence: ['first finding line: order mismatch', 'second finding line: dropped pinned item'],
        issueId: 'notes-order-regression',
        failureSignature: 'order-mismatch-v1'
      });
      assert.equal(arrayReject.isError, false);
      assert.equal(arrayReject.data.status, 'REJECTED');

      const stateAfterReject = loadProjectState(getProjectPaths(workspace, dataRoot));
      assert.ok(stateAfterReject);
      const rejectedTicket = stateAfterReject.tickets.find((t) => t.id === 'T-01');
      assert.ok(rejectedTicket);
      assert.equal(rejectedTicket.findings.length, 1);
      assert.equal(
        rejectedTicket.findings[0]?.evidence,
        'first finding line: order mismatch\nsecond finding line: dropped pinned item'
      );

      const specReclaim = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-01',
        workerId: 'spec-1',
        role: 'specialist'
      });
      assert.equal(specReclaim.isError, false);

      const specResubmit = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        leaseId: (specReclaim.data.lease as { leaseId: string }).leaseId,
        workerId: 'spec-1',
        targetStatus: 'IN_QA',
        summary: 'Fixed combined ordering',
        evidence: ['node --check notes.mjs: ok']
      });
      assert.equal(specResubmit.isError, false);
      assert.equal(specResubmit.data.status, 'IN_QA');

      const qaReclaim = await call('sn_ticket_claim', {
        workspacePath: workspace,
        ticketId: 'T-01',
        workerId: 'qa-1',
        role: 'qa'
      });
      assert.equal(qaReclaim.isError, false);

      const qaAccept = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        leaseId: (qaReclaim.data.lease as { leaseId: string }).leaseId,
        workerId: 'qa-1',
        targetStatus: 'ACCEPTED',
        summary: 'Verified filter fix',
        evidence: 'Single string evidence accepted'
      });
      assert.equal(qaAccept.isError, false);
      assert.equal(qaAccept.data.status, 'ACCEPTED');

      const emptyReopen = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        workerId: 'reviewer-1',
        targetStatus: 'REOPENED',
        summary: 'Missing reopen evidence',
        evidence: '   '
      });
      assert.equal(emptyReopen.isError, true);
      assert.equal((emptyReopen.data.error as { code: string }).code, 'MISSING_EVIDENCE');

      const stringReopen = await call('sn_ticket_transition', {
        workspacePath: workspace,
        ticketId: 'T-01',
        workerId: 'reviewer-1',
        targetStatus: 'REOPENED',
        summary: 'Found edge case on frozen input',
        evidence: 'Single string evidence preserved verbatim',
        issueId: 'notes-frozen-input',
        failureSignature: 'frozen-input-v1'
      });
      assert.equal(stringReopen.isError, false);
      assert.equal(stringReopen.data.status, 'REOPENED');

      const stateAfterReopen = loadProjectState(getProjectPaths(workspace, dataRoot));
      assert.ok(stateAfterReopen);
      const reopenedTicket = stateAfterReopen.tickets.find((t) => t.id === 'T-01');
      assert.ok(reopenedTicket);
      assert.equal(reopenedTicket.findings.length, 2);
      assert.equal(reopenedTicket.findings[1]?.evidence, 'Single string evidence preserved verbatim');
    } finally {
      await client.close();
      cleanup();
    }
  });

  it('never resolves foreign Windows drive preview paths against cwd or workspace on POSIX', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    const fakeCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-foreign-drive-cwd-'));
    const cliPath = path.resolve(import.meta.dirname, '../../dist/cli.js');
    const originalCwd = process.cwd();

    fs.writeFileSync(path.join(workspace, 'app.mjs'), 'export const ok = true;\n', 'utf8');
    for (const root of [fakeCwd, workspace]) {
      const nestedDir = path.join(root, 'C:', 'app');
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.writeFileSync(path.join(nestedDir, 'preview.html'), '<h1>decoy slash preview</h1>\n', 'utf8');
      fs.writeFileSync(path.join(root, 'C:\\app\\preview.html'), '<h1>decoy backslash preview</h1>\n', 'utf8');
    }

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, '--data-dir', dataRoot],
      cwd: fakeCwd,
      stderr: 'pipe'
    });
    const client = new Client({ name: 'secondnature-foreign-drive-test', version: '0.2.0' });

    try {
      projectInit({
        workspacePath: workspace,
        dataRoot,
        originalRequest: 'Verify foreign Windows drive preview paths fail closed on POSIX.',
        assignmentType: 'full_build',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [
          {
            id: 'REQ-1',
            text: 'Reject foreign Windows drive preview paths without probing cwd',
            acceptanceCriteria: ['Foreign drive preview paths fail closed']
          }
        ]
      });
      recordResearch({
        workspacePath: workspace,
        dataRoot,
        topic: 'Workspace check',
        conclusion: 'Single module workspace.',
        sources: [{ url: `file://${workspace}`, title: 'Workspace check' }]
      });
      const brief = updateBrief({
        workspacePath: workspace,
        dataRoot,
        mode: 'clarify',
        requirements: [
          {
            id: 'REQ-1',
            text: 'Reject foreign Windows drive preview paths without probing cwd',
            status: 'active',
            acceptanceCriteria: ['Foreign drive preview paths fail closed']
          }
        ]
      });
      planFinalize({
        workspacePath: workspace,
        dataRoot,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        expectedBriefHash: brief.briefHash as string,
        selectedTitle: 'Keep app.mjs minimal',
        selectedArchitecture: 'Single exported flag.',
        rationale: 'Minimal fixture.'
      });
      ticketUpsert({
        workspacePath: workspace,
        dataRoot,
        tickets: [
          {
            id: 'T-01',
            title: 'Update app.mjs',
            description: 'Keep app.mjs intact',
            discipline: 'backend',
            requirementIds: ['REQ-1'],
            ownedPaths: ['app.mjs'],
            acceptanceCriteria: ['Foreign drive preview paths fail closed']
          }
        ]
      });

      const foreignPaths = ['C:/app/preview.html', 'C://app/preview.html', 'C:\\app\\preview.html'];
      process.chdir(fakeCwd);
      try {
        for (const candidatePath of foreignPaths) {
          const classified = resolvePreviewLocationCandidate(workspace, candidatePath);
          assert.equal(classified.isExplicitPath, true);
          assert.equal(classified.isUrl, false);
          assert.equal(classified.isForeignWindowsDrivePath, true);
          assert.throws(
            () =>
              computeLivePreviewHash(
                workspace,
                { location: candidatePath, summary: 'Foreign Windows drive decoy' },
                25,
                'PREVIEW_NOT_FOUND'
              ),
            (err: unknown) => err instanceof SecondnatureError && err.code === 'PREVIEW_NOT_ISOLATED',
            `Expected computeLivePreviewHash to reject ${candidatePath} even when decoy exists in cwd`
          );

          for (const isolatedFromProduction of [true, false]) {
            assert.throws(
              () =>
                proposalCreate({
                  workspacePath: workspace,
                  dataRoot,
                  scopeSummary: `Direct proposal reject ${candidatePath}`,
                  exclusions: [],
                  risks: [],
                  preview: {
                    kind: 'nonvisual_demo',
                    location: candidatePath,
                    summary: 'Decoy must never be hashed from cwd',
                    journeys: ['Foreign drive rejection'],
                    simulationsLabeled: true,
                    isolatedFromProduction
                  }
                }),
              (err: unknown) => err instanceof SecondnatureError && err.code === 'PREVIEW_NOT_ISOLATED',
              `Expected proposalCreate (isolated=${isolatedFromProduction}) to reject ${candidatePath}`
            );
          }
        }
      } finally {
        process.chdir(originalCwd);
      }

      await client.connect(transport);
      for (const candidatePath of foreignPaths) {
        const res = parseToolResponse(
          (await client.callTool({
            name: 'sn_proposal_create',
            arguments: {
              workspacePath: workspace,
              scopeSummary: `Stdio proposal reject ${candidatePath}`,
              exclusions: [],
              risks: [],
              preview: {
                kind: 'nonvisual_demo',
                location: candidatePath,
                summary: 'Decoy exists in MCP server cwd outside workspace',
                journeys: ['Foreign drive rejection over stdio'],
                simulationsLabeled: true,
                isolatedFromProduction: true
              }
            }
          })) as unknown as Record<string, unknown>
        );
        assert.equal(res.isError, true, `Expected stdio sn_proposal_create to reject ${candidatePath}`);
        assert.equal((res.data.error as { code: string }).code, 'PREVIEW_NOT_ISOLATED');
      }
    } finally {
      await client.close();
      process.chdir(originalCwd);
      fs.rmSync(fakeCwd, { recursive: true, force: true });
      cleanup();
    }
  });
});
