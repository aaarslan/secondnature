import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { detectDependencyCycles } from '../src/engine-state.js';
import { resolvePreviewLocationCandidate } from '../src/preview.js';
import {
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
  saveProjectState,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  updateBrief,
  verifyDelivery
} from '../src/index.js';
import { assertErrorCode, makeTempDirs, parseToolResponse } from './fixtures.js';

describe('secondnature-core lifecycle, concurrency, and MCP stdio contracts', () => {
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

  it('counts nested redactions once and rejects sensitive brief updates before changing state', (t) => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    t.after(cleanup);
    const project = { workspacePath: workspace, dataRoot };
    const paths = getProjectPaths(workspace, dataRoot);
    const marker = 'password=fixture-only';
    const decision = {
      question: 'Store credentials?', recommendation: 'No', chosen: 'No',
      alternatives: [marker], consequences: 'Use placeholders', decidedBy: 'user' as const
    };
    projectInit({
      ...project, originalRequest: 'Build a client', sensitiveInputHandling: 'redact',
      initialRequirements: [{ text: 'Client', acceptanceCriteria: [marker] }],
      initialDecisions: [decision]
    });
    assert.equal(loadProjectState(paths)?.redactedSensitiveCount, 2);
    const before = fs.readFileSync(paths.tasksPath);
    const change = { ...project, mode: 'clarify' as const, decisions: [decision], openQuestions: [marker] };
    assert.throws(() => updateBrief(change), { code: 'SENSITIVE_INPUT_DETECTED' });
    assert.deepEqual(fs.readFileSync(paths.tasksPath), before);
    updateBrief({ ...change, sensitiveInputHandling: 'redact' });
    recordResearch({
      ...project, topic: 'Approach', conclusion: 'Use a placeholder', sensitiveInputHandling: 'redact',
      sources: [{ url: 'workspace://client', title: marker }], constraints: [marker]
    });
    const state = loadProjectState(paths)!;
    assert.equal(state.redactedSensitiveCount, 6);
    assert.equal(state.openQuestions[0], 'password=[REDACTED]');
    assert.ok(!JSON.stringify(state).includes(marker));
  });

  it('checks deep dependency chains and reports only the cycle in dependency order', () => {
    const tickets = Array.from({ length: 12000 }, (_, index) => ({
      id: String(index),
      status: 'PENDING' as const,
      dependencies: index === 11999 ? [] : [String(index + 1)]
    }));
    assert.equal(detectDependencyCycles(tickets), undefined);
    tickets[11999]!.dependencies.push('11997');
    assert.deepEqual(detectDependencyCycles(tickets), ['11997', '11998', '11999', '11997']);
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

});
