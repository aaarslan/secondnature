import {
  assessRequirementCoverage,
  assessWorkerIndependence,
  IndependenceAssessment,
  RequirementCoverage,
  reviewApproved,
  testReferenceError
} from './evidence.js';
import {
  ArtifactRemovalAudit,
  CarryoverAudit,
  DeliveryManifest,
  EndOfPhaseTestEvidence,
  FinalReviewEvidence,
  HygieneReport,
  ProjectHoldState,
  ProjectPhase,
  ProjectState,
  VerificationGate,
  VisualQaEvidence
} from './types.js';

export type EvidenceLevel =
  | 'engine_verified'
  | 'agent_reported'
  | 'carried_over'
  | 'stale'
  | 'unverified'
  | 'not_applicable';

export interface ReceiptCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'open' | 'not_applicable';
  evidenceLevel: EvidenceLevel;
  summary: string;
  details?: Record<string, unknown>;
}

export interface ReceiptRequirementRow extends RequirementCoverage {
  ticketIds: string[];
  coveredByPassingTest: boolean;
}

export interface ReceiptResidualRisk {
  source: 'maintainer_review' | 'edge_cases_review' | 'visual_qa' | 'preview' | 'artifacts';
  severity: 'non_blocking' | 'theoretical' | 'notice';
  summary: string;
  evidence: string;
  preconditions?: string;
  executionPath?: string;
}

export interface DeliveryReceipt {
  schemaVersion: 1;
  generatedAt: string;
  scope: 'build' | 'standalone';
  projectId: string;
  runId: string | null;
  workspacePath: string;
  assignmentType: ProjectState['assignmentType'];
  workflowMode: 'full' | 'focused';
  hasUi: boolean;
  verdict: 'VERIFIED' | 'OPEN' | 'REVIEW_PASSED' | 'REVIEW_OPEN';
  readyToEvaluate: boolean;
  currentlyVerified: boolean;
  phase: ProjectPhase;
  holdState: ProjectHoldState | null;
  receiptPath: string | null;
  summary: {
    requirementsTotal: number;
    requirementsCoveredByTickets: number;
    requirementsVerifiedByPassingTests: number;
    ticketsTotal: number;
    ticketsIntegratedOrVerified: number;
    changedFilesCount: number;
    artifactsCount: number;
    testSuitesTotal: number;
    testSuitesPassed: number;
    reviewsApproved: number;
    reviewsRequired: number;
    visualQaStatus: 'passed' | 'failed' | 'unverified_visual' | 'missing' | 'not_applicable';
    openBlockingFindingsCount: number;
    residualRisksCount: number;
    unmetConditionsCount: number;
  };
  checks: ReceiptCheckItem[];
  integrity: {
    proposalHash: string | null;
    proposalApproved: boolean;
    previewHash: string | null;
    previewContentHash: string | null;
    previewVerificationMode: string | null;
    revisionId: string | null;
    manifestToken: string | null;
    gitHead: string | null;
    workspaceDigest: string | null;
    currentWorkspaceDigest: string | null;
    workspaceMatchesManifest: boolean | null;
    artifactDigest: string | null;
    artifactPaths: string[];
    artifactHashes: Record<string, string>;
    artifactRemovals: ArtifactRemovalAudit[];
    changedFiles: string[];
    hygienePassed: boolean;
    commentViolationsCount: number;
    duplicateRepoDirs: string[];
    diskDeltaMb: number;
  };
  requirements: ReceiptRequirementRow[];
  tests: {
    evidenceLevel: EvidenceLevel;
    testerWorkerId: string;
    revisionId: string;
    manifestToken: string | null;
    passed: boolean;
    summary: string;
    recordedAt: string;
    evidenceFileHashes: Record<string, string>;
    suites: EndOfPhaseTestEvidence['suites'];
  } | null;
  reviews: {
    maintainer: {
      evidenceLevel: EvidenceLevel;
      carriedOver: boolean;
      reviewerWorkerId: string;
      revisionId: string;
      manifestToken: string | null;
      verdict: 'approve' | 'block';
      evidenceFileHashes: Record<string, string>;
      findings: FinalReviewEvidence['findings'];
      recordedAt: string;
    } | null;
    edge_cases: {
      evidenceLevel: EvidenceLevel;
      carriedOver: boolean;
      reviewerWorkerId: string;
      revisionId: string;
      manifestToken: string | null;
      verdict: 'approve' | 'block';
      evidenceFileHashes: Record<string, string>;
      findings: FinalReviewEvidence['findings'];
      recordedAt: string;
    } | null;
  };
  visualQa: {
    applicable: boolean;
    evidenceLevel: EvidenceLevel;
    carriedOver: boolean;
    reviewerWorkerId: string;
    revisionId: string;
    manifestToken: string | null;
    surface: string;
    passed: boolean;
    rubric: VisualQaEvidence['rubric'];
    evidenceFileHashes: Record<string, string>;
    findings: string[];
    recordedAt: string;
  } | null;
  targetedReopen: {
    priorManifestToken: string | null;
    priorRevisionId: string | null;
    targetManifestToken: string | null;
    targetRevisionId: string | null;
    invalidatedGates: VerificationGate[];
    reopenedTicketIds: string[];
    carryoverAudit: CarryoverAudit | null;
  } | null;
  residualRisks: ReceiptResidualRisk[];
  unmetConditions: string[];
}

export interface BuildDeliveryReceiptInput {
  scope: 'build' | 'standalone';
  state: ProjectState;
  receiptPath: string | null;
  verdict: 'VERIFIED' | 'OPEN' | 'REVIEW_PASSED' | 'REVIEW_OPEN';
  readyToEvaluate: boolean;
  currentlyVerified: boolean;
  effectivePhase: ProjectPhase;
  activeHold: ProjectHoldState | null;
  manifest: DeliveryManifest | undefined;
  currentWorkspace: Record<string, unknown> | null;
  workspaceMatchesManifest: boolean | null;
  hygieneReport: HygieneReport;
  unmetConditions: string[];
  proposalApproved: boolean;
  previewIntegrityValid: boolean;
  proposalHash: string | null;
  previewHash: string | null;
  workerIndependence?: IndependenceAssessment;
  testsCurrent: boolean;
  testsEvidenceFilesValid: boolean;
  maintainerAccepted: boolean;
  maintainerCarriedOver: boolean;
  maintainerEvidenceFilesValid: boolean;
  edgeCasesAccepted: boolean;
  edgeCasesCarriedOver: boolean;
  edgeCasesEvidenceFilesValid: boolean;
  visualAccepted: boolean;
  visualCarriedOver: boolean;
  visualEvidenceFilesValid: boolean;
  visualApplicableSatisfied: boolean;
  visualRubricPassed: boolean;
  visualSurfaceUnverified: boolean;
  tests: EndOfPhaseTestEvidence | undefined;
  maintainerReview: FinalReviewEvidence | undefined;
  edgeCasesReview: FinalReviewEvidence | undefined;
  visualQa: VisualQaEvidence | undefined;
  targetedReopenSummary: DeliveryReceipt['targetedReopen'];
}

export function buildDeliveryReceipt(input: BuildDeliveryReceiptInput): DeliveryReceipt {
  const {
    scope,
    state,
    receiptPath,
    verdict,
    readyToEvaluate,
    currentlyVerified,
    effectivePhase,
    activeHold,
    manifest,
    currentWorkspace,
    workspaceMatchesManifest,
    hygieneReport,
    unmetConditions,
    proposalApproved,
    previewIntegrityValid,
    proposalHash,
    previewHash,
    testsCurrent,
    testsEvidenceFilesValid,
    maintainerAccepted,
    maintainerCarriedOver,
    maintainerEvidenceFilesValid,
    edgeCasesAccepted,
    edgeCasesCarriedOver,
    edgeCasesEvidenceFilesValid,
    visualAccepted,
    visualCarriedOver,
    visualEvidenceFilesValid,
    visualApplicableSatisfied,
    visualRubricPassed,
    visualSurfaceUnverified,
    tests,
    maintainerReview,
    edgeCasesReview,
    visualQa,
    targetedReopenSummary
  } = input;

  const generatedAt = new Date().toISOString();
  const activeReqs = state.requirements.filter((r) => r.status === 'active');
  const nonWithdrawnTickets = state.tickets.filter((t) => t.status !== 'WITHDRAWN');
  const integratedOrVerifiedTickets = nonWithdrawnTickets.filter(
    (t) => t.status === 'INTEGRATED' || t.status === 'VERIFIED'
  );

  const independence = input.workerIndependence ?? assessWorkerIndependence(
    state,
    scope,
    testsCurrent ? tests : undefined,
    {
      maintainer: maintainerAccepted ? maintainerReview : undefined,
      edge_cases: edgeCasesAccepted ? edgeCasesReview : undefined
    },
    visualAccepted ? visualQa : undefined
  );
  const testsValid = Boolean(
    tests && testsCurrent && testsEvidenceFilesValid && workspaceMatchesManifest &&
    !testReferenceError(activeReqs, tests.suites)
  );
  const coverage = assessRequirementCoverage(
    activeReqs,
    tests?.suites ?? [],
    scope === 'standalone' ? 'not_applicable' : tests && !testsValid ? 'stale' : 'current'
  );
  const requirementRows: ReceiptRequirementRow[] = coverage.map(row => ({
    ...row,
    ticketIds: nonWithdrawnTickets.filter(ticket => ticket.requirementIds.includes(row.id)).map(ticket => ticket.id),
    coveredByPassingTest: row.testStatus === 'passed'
  }));
  const testsPassing = Boolean(testsValid && tests?.passed && requirementRows.every(row => row.coveredByPassingTest));
  const maintainerValid = Boolean(
    maintainerAccepted && maintainerEvidenceFilesValid && maintainerReview && reviewApproved(maintainerReview)
  );
  const edgeCasesValid = Boolean(
    edgeCasesAccepted && edgeCasesEvidenceFilesValid && edgeCasesReview && reviewApproved(edgeCasesReview)
  );
  const visualValid = Boolean(
    visualAccepted &&
      visualEvidenceFilesValid &&
      visualApplicableSatisfied &&
      visualQa &&
      visualQa.passed &&
      visualRubricPassed &&
      !visualSurfaceUnverified
  );

  const residualRisks: ReceiptResidualRisk[] = [];
  for (const [sourceKey, review] of [
    ['maintainer_review', maintainerReview],
    ['edge_cases_review', edgeCasesReview]
  ] as const) {
    if (!review) {
      continue;
    }
    for (const finding of review.findings) {
      if (finding.severity !== 'blocking' && !finding.resolved) {
        residualRisks.push({
          source: sourceKey,
          severity: finding.severity,
          summary: finding.summary,
          evidence: finding.evidence,
          ...(finding.preconditions ? { preconditions: finding.preconditions } : {}),
          ...(finding.executionPath ? { executionPath: finding.executionPath } : {})
        });
      }
    }
  }
  if (visualQa && visualQa.passed && visualQa.findings.length > 0) {
    for (const note of visualQa.findings) {
      residualRisks.push({
        source: 'visual_qa',
        severity: 'notice',
        summary: note,
        evidence: `Visual QA surface: ${visualQa.surface}`
      });
    }
  }
  if (
    scope === 'build' &&
    (state.preview?.verificationMode === 'url_metadata_only' ||
      state.preview?.verificationMode === 'inline_metadata_only')
  ) {
    residualRisks.push({
      source: 'preview',
      severity: 'notice',
      summary: `Approved preview used ${state.preview.verificationMode} rather than verified local file bytes.`,
      evidence: state.preview.verificationNote ?? state.preview.location
    });
  }
  for (const removal of manifest?.artifactRemovals ?? []) {
    residualRisks.push({
      source: 'artifacts',
      severity: 'notice',
      summary: `Declared artifact(s) removed: ${removal.removedPaths.join(', ')}`,
      evidence: removal.reason
    });
  }

  let openBlockingFindingsCount = 0;
  for (const rev of [maintainerReview, edgeCasesReview]) {
    if (!rev) {
      continue;
    }
    openBlockingFindingsCount += rev.findings.filter((f) => f.severity === 'blocking' && !f.resolved).length;
  }

  const testsEvidenceLevel: EvidenceLevel =
    scope === 'standalone'
      ? 'not_applicable'
      : !tests
        ? 'unverified'
        : testsValid
          ? 'agent_reported'
          : 'stale';

  const maintainerEvidenceLevel: EvidenceLevel = !maintainerReview
    ? 'unverified'
    : maintainerAccepted && maintainerEvidenceFilesValid
      ? maintainerCarriedOver
        ? 'carried_over'
        : 'agent_reported'
      : 'stale';

  const edgeCasesEvidenceLevel: EvidenceLevel = !edgeCasesReview
    ? 'unverified'
    : edgeCasesAccepted && edgeCasesEvidenceFilesValid
      ? edgeCasesCarriedOver
        ? 'carried_over'
        : 'agent_reported'
      : 'stale';

  const visualApplicable = state.hasUi || Boolean(visualQa?.applicable);
  const visualEvidenceLevel: EvidenceLevel = !visualApplicable
    ? 'not_applicable'
    : !visualQa
      ? 'unverified'
      : visualSurfaceUnverified
        ? 'unverified'
        : visualAccepted && visualEvidenceFilesValid
          ? visualCarriedOver
            ? 'carried_over'
            : 'agent_reported'
          : 'stale';

  const visualQaStatus: DeliveryReceipt['summary']['visualQaStatus'] = !visualApplicable
    ? 'not_applicable'
    : !visualQa
      ? 'missing'
      : visualSurfaceUnverified
        ? 'unverified_visual'
        : visualValid
          ? 'passed'
          : 'failed';

  const checks: ReceiptCheckItem[] = [];

  if (scope === 'build') {
    checks.push({
      id: 'proposal_approval',
      label: 'Approved proposal hash lock',
      status: proposalApproved ? 'pass' : 'open',
      evidenceLevel: proposalApproved ? 'engine_verified' : proposalHash ? 'stale' : 'unverified',
      summary: proposalApproved
        ? `Locked to approved proposalHash ${proposalHash}`
        : 'No active, non-invalidated approved proposal.'
    });

    const previewMode = state.preview?.verificationMode ?? null;
    checks.push({
      id: 'preview_integrity',
      label: 'Preview integrity',
      status: !state.preview
        ? state.config.requireVisualPreview
          ? 'open'
          : 'not_applicable'
        : previewIntegrityValid
          ? 'pass'
          : 'fail',
      evidenceLevel: !state.preview
        ? state.config.requireVisualPreview
          ? 'unverified'
          : 'not_applicable'
        : !previewIntegrityValid
          ? 'stale'
          : previewMode === 'file_bytes'
            ? 'engine_verified'
            : 'agent_reported',
      summary: !state.preview
        ? 'No preview recorded.'
        : previewIntegrityValid
          ? `${state.preview.kind} (${previewMode ?? 'verified'}) hash ${state.preview.contentHash}`
          : `Approved preview content drifted from recorded hash ${state.preview.contentHash}.`
    });
  }

  checks.push({
    id: 'workspace_digest',
    label: 'Live workspace & execution-bit digest',
    status: !manifest ? 'open' : workspaceMatchesManifest ? 'pass' : 'fail',
    evidenceLevel: !manifest ? 'unverified' : workspaceMatchesManifest ? 'engine_verified' : 'stale',
    summary: !manifest
      ? 'No deliveryManifest recorded.'
      : workspaceMatchesManifest
        ? `Live workspace matches ${manifest.revisionId} (${manifest.manifestToken ?? 'no-token'})`
        : 'Live workspace digest drifted from recorded deliveryManifest.'
  });

  const artifactPaths = manifest?.artifactPaths ?? [];
  const artifactIssues = Array.isArray(currentWorkspace?.artifactIssues)
    ? (currentWorkspace.artifactIssues as unknown[])
    : [];
  checks.push({
    id: 'artifact_integrity',
    label: 'Declared delivery artifacts',
    status:
      artifactPaths.length === 0
        ? 'not_applicable'
        : workspaceMatchesManifest && artifactIssues.length === 0
          ? 'pass'
          : 'fail',
    evidenceLevel:
      artifactPaths.length === 0
        ? 'not_applicable'
        : workspaceMatchesManifest && artifactIssues.length === 0
          ? 'engine_verified'
          : 'stale',
    summary:
      artifactPaths.length === 0
        ? 'No external/build artifactPaths declared.'
        : `${artifactPaths.length} declared artifact(s), digest ${manifest?.artifactDigest ?? 'none'}`
  });

  checks.push({
    id: 'code_hygiene',
    label: 'Diff-only comment & repo hygiene',
    status: hygieneReport.passed ? 'pass' : 'fail',
    evidenceLevel: 'engine_verified',
    summary: hygieneReport.passed
      ? `Scanned ${hygieneReport.scannedFiles} file(s), 0 stray comments, 0 duplicate repo dirs`
      : `${hygieneReport.commentViolations.length} comment violation(s), ${hygieneReport.duplicateRepoDirs.length} duplicate repo dir(s)`
  });

  checks.push({
    id: 'worker_independence',
    label: 'Contributor & reviewer distinctness',
    status: independence.status,
    evidenceLevel: independence.status === 'open' ? 'unverified' : 'engine_verified',
    summary: independence.conflicts[0] ?? (independence.missing.length
      ? `Awaiting worker IDs for ${independence.missing.join(', ')}.`
      : 'Required reviewer IDs are distinct from one another and from any excluded workers.'),
    details: {
      identityBasis: 'host_reported_worker_ids',
      missing: independence.missing,
      conflicts: independence.conflicts
    }
  });

  if (scope === 'build') {
    checks.push({
      id: 'targeted_carryover',
      label: 'Targeted carryover file-diff audit',
      status: !targetedReopenSummary
        ? 'not_applicable'
        : targetedReopenSummary.carryoverAudit?.carryoverRevoked
          ? 'open'
          : 'pass',
      evidenceLevel: !targetedReopenSummary
        ? 'not_applicable'
        : targetedReopenSummary.carryoverAudit?.carryoverRevoked
          ? 'stale'
          : 'engine_verified',
      summary: !targetedReopenSummary
        ? 'No targeted reopen carryover active.'
        : targetedReopenSummary.carryoverAudit?.carryoverRevoked
          ? targetedReopenSummary.carryoverAudit.reasons.join(' ')
          : `Validated carryover from ${targetedReopenSummary.priorRevisionId ?? 'prior'} -> ${targetedReopenSummary.targetRevisionId ?? 'pending'} (invalidated: ${targetedReopenSummary.invalidatedGates.join(', ')})`
    });

    const failedSuites = testsValid && tests ? tests.suites.filter(suite => !suite.passed) : [];
    const incomplete = requirementRows.filter(row => row.testStatus === 'unverified');
    let testStatus: ReceiptCheckItem['status'] = 'open';
    let testSummary = 'No test results recorded.';
    if (testsPassing && tests) {
      testStatus = 'pass';
      const count = tests.suites.length;
      testSummary = `${count} test ${count === 1 ? 'suite' : 'suites'} passed (tester: ${tests.testerWorkerId})`;
    } else if (tests && !testsValid) {
      testStatus = 'fail';
      testSummary = testsCurrent && !testsEvidenceFilesValid
        ? 'Referenced test evidence files changed or are missing. Run the tests again.'
        : 'The recorded tests no longer apply to this version.';
    } else if (failedSuites.length) {
      testStatus = 'fail';
      testSummary = `Failed suites: ${failedSuites.map(suite => suite.name).join(', ')}.`;
    } else if (tests && incomplete.length) {
      testSummary = `Missing coverage for ${incomplete.map(row => row.id).join(', ')}.`;
    } else if (tests) {
      testStatus = 'fail';
      testSummary = 'The test report did not pass.';
    }
    checks.push({
      id: 'end_of_phase_tests',
      label: 'End-of-phase high-value tests',
      status: testStatus,
      evidenceLevel: testsEvidenceLevel,
      summary: testSummary
    });
  }

  checks.push({
    id: 'maintainer_review',
    label: 'Independent Maintainer review',
    status: maintainerValid ? 'pass' : maintainerReview ? 'fail' : 'open',
    evidenceLevel: maintainerEvidenceLevel,
    summary:
      maintainerValid && maintainerReview
        ? `${maintainerReview.verdict} by ${maintainerReview.reviewerWorkerId}${maintainerCarriedOver ? ' (carried over across pure visual diff)' : ''}`
        : maintainerReview && maintainerAccepted && !maintainerEvidenceFilesValid
          ? 'Referenced maintainer review evidence file(s) changed or are missing; review is stale.'
          : maintainerReview
            ? 'Maintainer review is blocked, incomplete, or stale for current manifest.'
            : 'Maintainer review not yet recorded.'
  });

  checks.push({
    id: 'edge_cases_review',
    label: 'Independent Edge-Case discovery review',
    status: edgeCasesValid ? 'pass' : edgeCasesReview ? 'fail' : 'open',
    evidenceLevel: edgeCasesEvidenceLevel,
    summary:
      edgeCasesValid && edgeCasesReview
        ? `${edgeCasesReview.verdict} by ${edgeCasesReview.reviewerWorkerId}${edgeCasesCarriedOver ? ' (carried over across pure visual diff)' : ''}`
        : edgeCasesReview && edgeCasesAccepted && !edgeCasesEvidenceFilesValid
          ? 'Referenced edge-case review evidence file(s) changed or are missing; review is stale.'
          : edgeCasesReview
            ? 'Edge-case review is blocked, incomplete, or stale for current manifest.'
            : 'Edge-case review not yet recorded.'
  });

  checks.push({
    id: 'visual_qa',
    label: 'Running-app Visual UX/UI inspection',
    status: !visualApplicable
      ? 'not_applicable'
      : visualValid
        ? 'pass'
        : visualQa
          ? 'fail'
          : 'open',
    evidenceLevel: visualEvidenceLevel,
    summary: !visualApplicable
      ? 'Not applicable (hasUi=false).'
      : !visualQa
        ? 'Visual UX/UI inspection not yet recorded.'
        : !visualApplicableSatisfied
          ? 'Visual QA was marked inapplicable on a UI project (hasUi=true).'
          : visualSurfaceUnverified
            ? `Explicitly unverified (${visualQa.surface}).`
            : visualValid
              ? `passed on ${visualQa.surface} by ${visualQa.reviewerWorkerId}`
              : visualAccepted && !visualEvidenceFilesValid
                ? 'Referenced visual QA evidence file(s) changed or are missing; visual QA is stale.'
                : `failed or stale on ${visualQa.surface} by ${visualQa.reviewerWorkerId}`
  });

  const reviewsApproved = (maintainerValid ? 1 : 0) + (edgeCasesValid ? 1 : 0);

  return {
    schemaVersion: 1,
    generatedAt,
    scope,
    projectId: state.projectId,
    runId: state.runId ?? null,
    workspacePath: state.workspacePath,
    assignmentType: state.assignmentType,
    workflowMode: state.workflowMode ?? 'full',
    hasUi: state.hasUi,
    verdict,
    readyToEvaluate,
    currentlyVerified,
    phase: effectivePhase,
    holdState: activeHold,
    receiptPath,
    summary: {
      requirementsTotal: activeReqs.length,
      requirementsCoveredByTickets: requirementRows.filter((r) => r.ticketIds.length > 0).length,
      requirementsVerifiedByPassingTests: requirementRows.filter((r) => r.coveredByPassingTest).length,
      ticketsTotal: nonWithdrawnTickets.length,
      ticketsIntegratedOrVerified: integratedOrVerifiedTickets.length,
      changedFilesCount: manifest?.changedFiles.length ?? 0,
      artifactsCount: artifactPaths.length,
      testSuitesTotal: testsValid && tests ? tests.suites.length : 0,
      testSuitesPassed: testsValid && tests ? tests.suites.filter((s) => s.passed).length : 0,
      reviewsApproved,
      reviewsRequired: 2,
      visualQaStatus,
      openBlockingFindingsCount,
      residualRisksCount: residualRisks.length,
      unmetConditionsCount: unmetConditions.length
    },
    checks,
    integrity: {
      proposalHash,
      proposalApproved,
      previewHash,
      previewContentHash: state.preview?.contentHash ?? null,
      previewVerificationMode: state.preview?.verificationMode ?? null,
      revisionId: manifest?.revisionId ?? null,
      manifestToken: manifest?.manifestToken ?? null,
      gitHead: manifest?.gitHead ?? null,
      workspaceDigest: manifest?.workspaceDigest ?? null,
      currentWorkspaceDigest:
        typeof currentWorkspace?.currentDigest === 'string' ? currentWorkspace.currentDigest : null,
      workspaceMatchesManifest,
      artifactDigest: manifest?.artifactDigest ?? null,
      artifactPaths: [...artifactPaths],
      artifactHashes: { ...(manifest?.artifactHashes ?? {}) },
      artifactRemovals: [...(manifest?.artifactRemovals ?? [])],
      changedFiles: [...(manifest?.changedFiles ?? [])],
      hygienePassed: hygieneReport.passed,
      commentViolationsCount: hygieneReport.commentViolations.length,
      duplicateRepoDirs: [...hygieneReport.duplicateRepoDirs],
      diskDeltaMb: hygieneReport.diskDeltaMb
    },
    requirements: requirementRows,
    tests: tests
      ? {
          evidenceLevel: testsEvidenceLevel,
          testerWorkerId: tests.testerWorkerId,
          revisionId: tests.revisionId,
          manifestToken: tests.manifestToken ?? null,
          passed: testsPassing,
          summary: tests.summary,
          recordedAt: tests.recordedAt,
          evidenceFileHashes: { ...(tests.evidenceFileHashes ?? {}) },
          suites: tests.suites
        }
      : null,
    reviews: {
      maintainer: maintainerReview
        ? {
            evidenceLevel: maintainerEvidenceLevel,
            carriedOver: maintainerCarriedOver,
            reviewerWorkerId: maintainerReview.reviewerWorkerId,
            revisionId: maintainerReview.revisionId,
            manifestToken: maintainerReview.manifestToken ?? null,
            verdict: maintainerReview.verdict,
            evidenceFileHashes: { ...(maintainerReview.evidenceFileHashes ?? {}) },
            findings: maintainerReview.findings,
            recordedAt: maintainerReview.recordedAt
          }
        : null,
      edge_cases: edgeCasesReview
        ? {
            evidenceLevel: edgeCasesEvidenceLevel,
            carriedOver: edgeCasesCarriedOver,
            reviewerWorkerId: edgeCasesReview.reviewerWorkerId,
            revisionId: edgeCasesReview.revisionId,
            manifestToken: edgeCasesReview.manifestToken ?? null,
            verdict: edgeCasesReview.verdict,
            evidenceFileHashes: { ...(edgeCasesReview.evidenceFileHashes ?? {}) },
            findings: edgeCasesReview.findings,
            recordedAt: edgeCasesReview.recordedAt
          }
        : null
    },
    visualQa: visualQa
      ? {
          applicable: visualQa.applicable,
          evidenceLevel: visualEvidenceLevel,
          carriedOver: visualCarriedOver,
          reviewerWorkerId: visualQa.reviewerWorkerId,
          revisionId: visualQa.revisionId,
          manifestToken: visualQa.manifestToken ?? null,
          surface: visualQa.surface,
          passed: visualQa.passed,
          rubric: visualQa.rubric,
          evidenceFileHashes: { ...(visualQa.evidenceFileHashes ?? {}) },
          findings: visualQa.findings,
          recordedAt: visualQa.recordedAt
        }
      : null,
    targetedReopen: targetedReopenSummary,
    residualRisks,
    unmetConditions: [...unmetConditions]
  };
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function renderSummary(receipt: DeliveryReceipt): string[] {
  const { summary } = receipt;
  const headline = {
    VERIFIED: 'The approved build passed its required checks.',
    OPEN: 'The build still needs verification.',
    REVIEW_PASSED: 'The independent review passed.',
    REVIEW_OPEN: 'The independent review remains open.'
  }[receipt.verdict];
  const lines = [`**${headline}**`, ''];
  if (receipt.scope === 'build') {
    const noun = summary.requirementsTotal === 1 ? 'requirement' : 'requirements';
    lines.push(`Reported tests passed for ${summary.requirementsVerifiedByPassingTests} of ${summary.requirementsTotal} ${noun}.`, '');
    for (const row of receipt.requirements) {
      lines.push(`- **${row.testStatus}** — ${escapeCell(row.text)}`);
    }
    lines.push('');
  }
  lines.push(`${summary.reviewsApproved} of ${summary.reviewsRequired} required approvals apply to this version.`);
  if (summary.visualQaStatus !== 'not_applicable') {
    const inspection = {
      passed: 'The running app passed visual inspection.',
      failed: 'The app needs another visual inspection.',
      missing: 'No visual inspection has been recorded.',
      unverified_visual: 'No live app inspection could be verified.'
    }[summary.visualQaStatus];
    lines.push(inspection);
  }
  if (receipt.residualRisks.length || !receipt.currentlyVerified) {
    lines.push('', '### What remains', '');
    for (const risk of receipt.residualRisks) {
      lines.push(`- ${escapeCell(risk.summary)}`);
    }
    if (receipt.readyToEvaluate && !receipt.currentlyVerified) {
      lines.push('- Run the final evaluation to confirm this version.');
    } else if (receipt.unmetConditions.length) {
      if (receipt.integrity.workspaceMatchesManifest === false) {
        lines.push('- The files have changed. Repeat the checks on the current version.');
      } else if (receipt.tests?.evidenceLevel === 'stale') {
        lines.push('- Replace outdated test results with a fresh run.');
      } else if (receipt.requirements.some(row => row.testStatus === 'failed')) {
        lines.push('- Resolve the failures and rerun the affected tests.');
      } else if (receipt.requirements.some(row => row.testStatus === 'unverified')) {
        lines.push('- Add test evidence for the remaining requirements and acceptance checks.');
      }
      if (summary.openBlockingFindingsCount) {
        lines.push('- Resolve the blocking findings from the reviews.');
      }
      lines.push('- See [all open issues](#open-blockers--unverified-behavior) for details.');
    }
  }
  lines.push('', 'Agents report test and review outcomes. Secondnature checks that their records match the files and version being evaluated.');
  return lines;
}

function suiteList(names: string[]): string {
  return names.length ? names.map(escapeCell).join(', ') : '_none_';
}

export function renderDeliveryReceiptMarkdown(receipt: DeliveryReceipt): string {
  const lines: string[] = [
    '# Secondnature Delivery Receipt',
    '',
    ...renderSummary(receipt),
    '',
    '## Engineering details',
    '',
    `- Verdict: \`${receipt.verdict}\``,
    `- Currently Verified: \`${receipt.currentlyVerified ? 'yes' : 'no'}\` · Ready to Evaluate: \`${receipt.readyToEvaluate ? 'yes' : 'no'}\``,
    `- Phase: \`${receipt.phase}\``,
    `- Scope: \`${receipt.scope}\``,
    `- Assignment: \`${receipt.assignmentType}\` (Workflow: \`${receipt.workflowMode}\`, UI: \`${receipt.hasUi ? 'yes' : 'no'}\`)`,
    `- Project ID: \`${receipt.projectId}\`${receipt.runId ? ` · Run ID: \`${receipt.runId}\`` : ''}`,
    `- Workspace: \`${receipt.workspacePath}\``,
    `- Generated: \`${receipt.generatedAt}\``,
    ...(receipt.holdState ? [`- Active Hold: \`${receipt.holdState.reason}\``] : []),
    '',
    '## Verification Matrix',
    '',
    '| Verification | Status | Evidence Level | Summary |',
    '| --- | --- | --- | --- |'
  ];

  for (const check of receipt.checks) {
    lines.push(
      `| ${escapeCell(check.label)} | \`${check.status}\` | \`${check.evidenceLevel}\` | ${escapeCell(check.summary)} |`
    );
  }

  lines.push(
    '',
    '## Integrity Digests',
    '',
    `- Revision ID: \`${receipt.integrity.revisionId ?? 'none'}\``,
    `- Manifest Token: \`${receipt.integrity.manifestToken ?? 'none'}\``,
    `- Proposal Hash: \`${receipt.integrity.proposalHash ?? 'none'}\` (approved: \`${receipt.integrity.proposalApproved ? 'yes' : 'no'}\`)`,
    `- Preview Hash: \`${receipt.integrity.previewHash ?? 'none'}\` (mode: \`${receipt.integrity.previewVerificationMode ?? 'none'}\`)`,
    `- Workspace Digest: \`${receipt.integrity.workspaceDigest ?? 'none'}\` (matches live: \`${receipt.integrity.workspaceMatchesManifest === null ? 'unknown' : receipt.integrity.workspaceMatchesManifest ? 'yes' : 'no'}\`)`,
    `- Artifact Digest: \`${receipt.integrity.artifactDigest ?? 'none'}\` (${receipt.integrity.artifactPaths.length} artifact(s))`,
    `- Changed Files (${receipt.integrity.changedFiles.length}): ${receipt.integrity.changedFiles.length > 0 ? receipt.integrity.changedFiles.map((f) => `\`${f}\``).join(', ') : '_none_'}`
  );

  const evidenceHashEntries: Array<{ gate: string; filePath: string; digest: string }> = [];
  for (const [gate, hashes] of [
    ['tests', receipt.tests?.evidenceFileHashes],
    ['maintainer_review', receipt.reviews.maintainer?.evidenceFileHashes],
    ['edge_cases_review', receipt.reviews.edge_cases?.evidenceFileHashes],
    ['visual_qa', receipt.visualQa?.evidenceFileHashes]
  ] as const) {
    if (!hashes) {
      continue;
    }
    for (const [filePath, digest] of Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b))) {
      evidenceHashEntries.push({ gate, filePath, digest });
    }
  }
  if (evidenceHashEntries.length > 0) {
    lines.push('', '## Attached Evidence File Digests', '');
    for (const item of evidenceHashEntries) {
      lines.push(`- \`${item.gate}\` · \`${item.filePath}\` -> \`${item.digest}\``);
    }
  }

  if (receipt.requirements.length > 0) {
    lines.push(
      '',
      '## Requirement Traceability',
      '',
      '| Requirement | Tickets | Passing Test Suites | Failing Test Suites | Test outcome |',
      '| --- | --- | --- | --- | --- |'
    );
    for (const row of receipt.requirements) {
      const tickets = row.ticketIds.map(id => `\`${id}\``);
      lines.push(
        `| \`${row.id}\` ${escapeCell(row.text)} | ${suiteList(tickets)} | ${suiteList(row.passingTestSuites)} | ${suiteList(row.failingTestSuites)} | \`${row.testStatus}\` |`
      );
    }
    if (receipt.scope === 'build' && receipt.requirements.some(row => row.criteria.length)) {
      lines.push('', '### Acceptance checks', '');
      for (const row of receipt.requirements) {
        if (!row.criteria.length) {
          continue;
        }
        if (row.traceability === 'requirement') {
          lines.push(`- \`${row.id}\` — Tests linked to the requirement only. Individual criteria are unverified.`);
          continue;
        }
        for (const check of row.criteria) {
          const suites = [...check.passingTestSuites, ...check.failingTestSuites];
          lines.push(`- \`${row.id}\` ${escapeCell(check.criterion)} — \`${check.testStatus}\` (${suiteList(suites)})`);
        }
      }
    }
  }

  lines.push('', '## Residual Risks', '');
  if (receipt.residualRisks.length === 0) {
    lines.push('_None recorded._');
  } else {
    for (const risk of receipt.residualRisks) {
      lines.push(`- **[${risk.source} · ${risk.severity}]** ${risk.summary} — ${risk.evidence}`);
    }
  }

  lines.push('', '## Open Blockers & Unverified Behavior', '');
  if (receipt.unmetConditions.length === 0 && receipt.currentlyVerified) {
    lines.push('_None. All required delivery gates satisfied and certified for this snapshot._');
  } else if (receipt.unmetConditions.length === 0) {
    lines.push('- Prerequisites are ready, but authoritative `sn_verify_delivery(action="evaluate")` has not yet certified this snapshot.');
  } else {
    for (const cond of receipt.unmetConditions) {
      lines.push(`- ${cond}`);
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
