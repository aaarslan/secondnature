import fs from 'node:fs';
import { loadAndValidateBrowserFacts, parseTestReceipt } from './audit.js';
import { assessRequirementCoverage, effectiveReviewTopology, testReferenceError } from './evidence.js';
import { evaluateTargetedCarryover, toSnapshotDiffBase } from './carryover.js';
import { captureDeliverySnapshot, normalizeRepoPath, runWithGitContextCache } from './hygiene.js';
import { assertNoSensitiveDataInToolInput } from './privacy.js';
import { buildDeliveryReceipt, DeliveryReceipt, renderDeliveryReceiptMarkdown } from './receipt.js';
import {
  getProjectPaths,
  ProjectPaths,
  saveProjectState,
  saveReceiptMarkdown,
  saveStandaloneReceiptMarkdown,
  withProjectLock
} from './storage.js';
import { DeliveryReceiptInput, VerifyDeliveryInput } from './engine-inputs.js';
import {
  activeLeases,
  assertEvidenceFilesOutsidePreviewsDir,
  assertNoAmbiguousRequirementIds,
  assertNotHeld,
  assertProposalInputsFresh,
  assertWorkspaceDir,
  assertWorkspaceMatchesManifest,
  canonicalWorkerId,
  captureEvidenceFileHashes,
  collectCodeContributorWorkerIds,
  collectTicketQaWorkerIds,
  computeConfigPolicyHash,
  computeEffectiveBuildPhase,
  computeLiveEffectiveConfig,
  demoteVerifiedTickets,
  evaluateBuildSnapshot,
  EvaluatedBuildSnapshot,
  evaluateStandaloneSnapshot,
  EvaluatedStandaloneSnapshot,
  formatTargetedReopen,
  getFailedVisualRubricDimensions,
  getLatestProposal,
  isBuildCurrentlyVerified,
  isReviewAcceptedForRevision,
  isStandaloneCurrentlyVerified,
  isUnverifiedVisualSurface,
  isVisualQaAcceptedForRevision,
  mintManifestToken,
  mintRunId,
  normalizeArtifactKey,
  normalizeWorkerId,
  requireState
} from './engine-state.js';
import {
  ArtifactRemovalAudit,
  AuditWaiver,
  CarryoverAudit,
  DeliveryManifest,
  EndOfPhaseTestEvidence,
  FinalReviewEvidence,
  ProjectConfig,
  ProjectPhase,
  ProjectState,
  ProposalRecord,
  RewardHackingFindingCode,
  SecondnatureError,
  StandaloneReviewState,
  VisualQaEvidence
} from './types.js';

const VALID_AUDIT_WAIVER_CODES = new Set<RewardHackingFindingCode>([
  'SKIPPED_OR_FOCUSED_TEST',
  'ADDED_SUPPRESSION_DIRECTIVE',
  'DELETED_TEST_FILE',
  'ADDED_TARGETED_SUPPRESSION',
  'REMOVED_TEST_ASSERTIONS'
]);

function normalizeAndRecordAuditWaivers(
  workspacePath: string,
  state: ProjectState,
  rawWaivers: Array<{ code: RewardHackingFindingCode; path: string; reason: string }> | undefined,
  now: string
): AuditWaiver[] {
  if (!rawWaivers || rawWaivers.length === 0) {
    return [];
  }
  const normalized: AuditWaiver[] = [];
  for (const waiver of rawWaivers) {
    if (!VALID_AUDIT_WAIVER_CODES.has(waiver.code)) {
      throw new SecondnatureError('INVALID_AUDIT_WAIVER', `Unsupported audit waiver code: "${String(waiver.code)}".`);
    }
    const reason = waiver.reason.trim();
    const rawPath = waiver.path.trim();
    if (!reason || !rawPath) {
      throw new SecondnatureError(
        'INVALID_AUDIT_WAIVER',
        'Each audit waiver requires a non-empty code, path, and reason.'
      );
    }
    const relPath = normalizeRepoPath(workspacePath, rawPath);
    normalized.push({ code: waiver.code, path: relPath, reason, recordedAt: now });
    state.decisions.push({
      id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
      question: `Waive anti-reward-hacking audit finding ${waiver.code} on ${relPath}`,
      recommendation: 'Resolve blocking audit findings in code rather than waiving unless explicitly justified.',
      chosen: `Waived ${waiver.code} on ${relPath}: ${reason}`,
      alternatives: ['Fix the flagged test skip, deletion, or suppression directive'],
      consequences: `Finding ${waiver.code} on ${relPath} is disclosed as waived in receipt.md.`,
      decidedBy: 'engineering',
      scope: 'operational',
      createdAt: now
    });
  }
  return normalized;
}

function mergeUniquePaths(
  base: string[] | undefined,
  extra: string[]
): string[] | undefined {
  const merged = [...new Set([...(base ?? []), ...extra].map((p) => p.trim()).filter(Boolean))];
  return merged.length > 0 ? merged : undefined;
}

function requireActiveApprovedProposalForVerification(
  workspacePath: string,
  state: ProjectState,
  effectiveConfig: ProjectConfig
): ProposalRecord | undefined {
  const proposalRequired = state.assignmentType === 'full_build' || state.proposals.length > 0;
  if (!proposalRequired) {
    return undefined;
  }
  const latestProposal = getLatestProposal(state);
  if (!latestProposal || !latestProposal.approvedAt) {
    throw new SecondnatureError(
      'APPROVAL_REQUIRED',
      'Verification evidence requires an active approved proposal.'
    );
  }
  if (latestProposal.invalidatedReason) {
    throw new SecondnatureError(
      'PROPOSAL_INVALIDATED',
      'Active proposal is invalidated; create and approve a fresh proposal before recording verification evidence.',
      { invalidatedReason: latestProposal.invalidatedReason }
    );
  }
  assertProposalInputsFresh(workspacePath, state, latestProposal, true, effectiveConfig);
  return latestProposal;
}

function assertManifestTokenMatches(
  manifest: DeliveryManifest | undefined,
  suppliedToken: string | undefined,
  context: string
): DeliveryManifest {
  if (!suppliedToken || suppliedToken.trim().length === 0) {
    throw new SecondnatureError(
      'MANIFEST_TOKEN_REQUIRED',
      `${context} must supply the exact manifestToken returned by sn_verify_delivery(action="record_manifest").`
    );
  }
  if (!manifest || !manifest.manifestToken) {
    throw new SecondnatureError(
      'MANIFEST_TOKEN_MISMATCH',
      `No active deliveryManifest with an immutable manifestToken is recorded for ${context}; record a fresh deliveryManifest first.`
    );
  }
  if (manifest.manifestToken !== suppliedToken) {
    throw new SecondnatureError(
      'MANIFEST_TOKEN_MISMATCH',
      `${context} manifestToken does not match the current deliveryManifest; stale or superseded pending reports are rejected.`,
      {
        expectedManifestToken: manifest.manifestToken,
        receivedManifestToken: suppliedToken
      }
    );
  }
  return manifest;
}

function handleStandaloneVerifyDelivery(
  workspacePath: string,
  paths: ProjectPaths,
  state: ProjectState,
  input: VerifyDeliveryInput,
  now: string
): Record<string, unknown> {
  const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);
  const standalone: StandaloneReviewState = state.standaloneReview ?? {
    finalReviews: {},
    updatedAt: now
  };

  if (input.action === 'record_tests') {
    throw new SecondnatureError(
      'UNSUPPORTED_STANDALONE_ACTION',
      'Standalone review isolation supports record_manifest, record_review, record_visual_qa, and evaluate.'
    );
  }

  if (input.action === 'record_manifest') {
    if (!input.manifest) {
      throw new SecondnatureError('MISSING_MANIFEST', 'manifest payload is required for record_manifest.');
    }
    const changedFiles = input.manifest.changedFiles.map((f) => normalizeRepoPath(workspacePath, f));
    const artifactPaths = (input.manifest.artifactPaths ?? []).map((p) => p.trim()).filter((p) => p.length > 0);
    const snapshot = captureDeliverySnapshot(workspacePath, changedFiles, artifactPaths);
    if (snapshot.artifactIssues.length > 0) {
      throw new SecondnatureError(
        'INVALID_DELIVERY_ARTIFACT',
        `Declared standalone review artifact(s) must exist and be readable: ${snapshot.artifactIssues.map((i) => `${i.path} (${i.reason})`).join('; ')}.`,
        { artifactIssues: snapshot.artifactIssues }
      );
    }
    if (snapshot.isGitRepo && input.manifest.gitHead && snapshot.gitHead && input.manifest.gitHead !== snapshot.gitHead) {
      throw new SecondnatureError(
        'GIT_HEAD_MISMATCH',
        'Declared manifest gitHead does not match the current repository HEAD.',
        { declaredGitHead: input.manifest.gitHead, actualGitHead: snapshot.gitHead }
      );
    }

    state.runId = state.runId ?? mintRunId();
    state.manifestSequence = (state.manifestSequence ?? 0) + 1;
    const manifestToken = mintManifestToken(
      'standalone',
      state.runId,
      state.manifestSequence,
      undefined,
      undefined,
      snapshot.digest,
      snapshot.artifactDigest
    );
    const auditWaivers = normalizeAndRecordAuditWaivers(workspacePath, state, input.manifest.auditWaivers, now);
    const manifest: DeliveryManifest = {
      manifestToken,
      runId: state.runId,
      revisionId: input.manifest.revisionId,
      ...(input.manifest.baseRef ? { baseRef: input.manifest.baseRef } : {}),
      gitHead: snapshot.gitHead ?? input.manifest.gitHead,
      changedFiles,
      artifactPaths,
      ...(auditWaivers.length > 0 ? { auditWaivers } : {}),
      environment: input.manifest.environment,
      workspaceDigest: snapshot.digest,
      artifactDigest: snapshot.artifactDigest,
      artifactHashes: snapshot.artifactHashes,
      isGitRepo: snapshot.isGitRepo,
      dirtyAtRecord: snapshot.dirty,
      recordedAt: now
    };
    standalone.deliveryManifest = manifest;
    standalone.evaluatedHygieneScope = undefined;
    if (standalone.lastVerifiedEvaluation && !standalone.lastVerifiedEvaluation.supersededAt) {
      standalone.lastVerifiedEvaluation.supersededAt = now;
      standalone.lastVerifiedEvaluation.supersededReason = 'Superseded by a new standalone manifest.';
    }
    standalone.updatedAt = now;
    state.standaloneReview = standalone;
    saveProjectState(paths, state);
    return {
      scope: 'standalone',
      isolatedFromBuild: true,
      recorded: 'manifest',
      manifestToken,
      revisionId: manifest.revisionId,
      gitHead: manifest.gitHead ?? null,
      changedFiles: manifest.changedFiles,
      artifactPaths: manifest.artifactPaths,
      workspaceDigest: snapshot.digest,
      artifactDigest: snapshot.artifactDigest,
      dirty: snapshot.dirty,
      buildPhaseUnchanged: state.phase
    };
  }

  if (input.action === 'record_review') {
    if (!input.review) {
      throw new SecondnatureError('MISSING_REVIEW', 'review payload is required for record_review.');
    }
    if (input.review.reviewType === 'combined') {
      throw new SecondnatureError(
        'COMBINED_REVIEW_NOT_ALLOWED',
        'Standalone reviews require two distinct reviewers (maintainer and edge_cases); combined review is only permitted in focused build mode.'
      );
    }
    const reviewerWorkerId = normalizeWorkerId(input.review.reviewerWorkerId, 'review.reviewerWorkerId');
    const revKey = canonicalWorkerId(reviewerWorkerId);
    const manifest = assertManifestTokenMatches(
      standalone.deliveryManifest,
      input.review.manifestToken,
      'Standalone review'
    );
    if (manifest.revisionId !== input.review.revisionId) {
      throw new SecondnatureError(
        'REVISION_MISMATCH',
        'Standalone review must reference the currently recorded standalone manifest revisionId.'
      );
    }
    assertWorkspaceMatchesManifest(workspacePath, manifest);
    if (
      input.allowOverwrite === false &&
      standalone.finalReviews[input.review.reviewType]?.manifestToken === manifest.manifestToken
    ) {
      throw new SecondnatureError(
        'EVIDENCE_ALREADY_RECORDED',
        `Standalone ${input.review.reviewType} review is already recorded for this manifestToken.`
      );
    }

    const otherType = input.review.reviewType === 'maintainer' ? 'edge_cases' : 'maintainer';
    const otherReview = standalone.finalReviews[otherType];
    if (
      otherReview &&
      otherReview.manifestToken === manifest.manifestToken &&
      canonicalWorkerId(otherReview.reviewerWorkerId) === revKey
    ) {
      throw new SecondnatureError(
        'REVIEWS_NOT_DISTINCT',
        'Maintainer review and edge-case discovery review must be performed by two distinct independent reviewers.'
      );
    }
    if (
      standalone.visualQa &&
      standalone.visualQa.manifestToken === manifest.manifestToken &&
      standalone.visualQa.applicable &&
      canonicalWorkerId(standalone.visualQa.reviewerWorkerId) === revKey
    ) {
      throw new SecondnatureError(
        'REVIEWS_NOT_DISTINCT',
        'Final reviewer must be distinct from the standalone visual UX/UI reviewer.'
      );
    }

    const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, input.review.evidenceFiles);
    const evidence: FinalReviewEvidence = {
      ...input.review,
      reviewType: input.review.reviewType,
      reviewerWorkerId,
      manifestToken: manifest.manifestToken,
      workspaceDigest: manifest.workspaceDigest,
      ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
      recordedAt: now
    };
    standalone.finalReviews[input.review.reviewType] = evidence;
    if (standalone.lastVerifiedEvaluation && !standalone.lastVerifiedEvaluation.supersededAt) {
      standalone.lastVerifiedEvaluation.supersededAt = now;
      standalone.lastVerifiedEvaluation.supersededReason = 'Superseded by updated standalone review evidence.';
    }
    standalone.updatedAt = now;
    state.standaloneReview = standalone;
    saveProjectState(paths, state);
    return {
      scope: 'standalone',
      isolatedFromBuild: true,
      recorded: 'review',
      reviewType: evidence.reviewType,
      manifestToken: manifest.manifestToken,
      verdict: evidence.verdict,
      workspaceDigest: evidence.workspaceDigest ?? null,
      buildPhaseUnchanged: state.phase
    };
  }

  if (input.action === 'record_visual_qa') {
    if (!input.visualQa) {
      throw new SecondnatureError('MISSING_VISUAL_QA', 'visualQa payload is required for record_visual_qa.');
    }
    const reviewerWorkerId = normalizeWorkerId(input.visualQa.reviewerWorkerId, 'visualQa.reviewerWorkerId');
    const visKey = canonicalWorkerId(reviewerWorkerId);
    const manifest = assertManifestTokenMatches(
      standalone.deliveryManifest,
      input.visualQa.manifestToken,
      'Standalone visual QA'
    );
    if (manifest.revisionId !== input.visualQa.revisionId) {
      throw new SecondnatureError(
        'REVISION_MISMATCH',
        'Standalone visual QA must reference the currently recorded standalone manifest revisionId.'
      );
    }
    assertWorkspaceMatchesManifest(workspacePath, manifest);
    if (
      input.allowOverwrite === false &&
      standalone.visualQa?.manifestToken === manifest.manifestToken
    ) {
      throw new SecondnatureError(
        'EVIDENCE_ALREADY_RECORDED',
        'Standalone visual QA is already recorded for this manifestToken.'
      );
    }

    if (input.visualQa.applicable) {
      for (const reviewKey of ['maintainer', 'edge_cases'] as const) {
        const rev = standalone.finalReviews[reviewKey];
        if (
          rev &&
          rev.manifestToken === manifest.manifestToken &&
          canonicalWorkerId(rev.reviewerWorkerId) === visKey
        ) {
          throw new SecondnatureError(
            'REVIEWS_NOT_DISTINCT',
            `Standalone visual UX/UI reviewer must be distinct from the ${reviewKey} reviewer.`
          );
        }
      }
    }

    const browserCheck =
      input.visualQa.hostSurface !== undefined ||
      input.visualQa.browserFacts !== undefined ||
      input.visualQa.browserFactsFile !== undefined
        ? loadAndValidateBrowserFacts(workspacePath, paths, {
            hostSurface: input.visualQa.hostSurface,
            browserFacts: input.visualQa.browserFacts,
            browserFactsFile: input.visualQa.browserFactsFile,
            surface: input.visualQa.surface,
            applicable: input.visualQa.applicable
          })
        : undefined;
    const combinedFindings = [...input.visualQa.findings];
    for (const failure of browserCheck?.factFailures ?? []) {
      if (!combinedFindings.includes(failure)) {
        combinedFindings.push(failure);
      }
    }
    const passed = !input.visualQa.applicable
      ? !state.hasUi
      : !isUnverifiedVisualSurface(input.visualQa.surface) &&
        !browserCheck?.isUnverifiedHostSurface &&
        (browserCheck?.factFailures.length ?? 0) === 0 &&
        getFailedVisualRubricDimensions(input.visualQa.rubric).length === 0;
    const mergedEvidenceFiles = mergeUniquePaths(
      input.visualQa.evidenceFiles,
      browserCheck?.extraEvidenceFiles ?? []
    );
    assertEvidenceFilesOutsidePreviewsDir(workspacePath, paths, mergedEvidenceFiles);
    const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, mergedEvidenceFiles);
    standalone.visualQa = {
      reviewerWorkerId,
      manifestToken: manifest.manifestToken,
      revisionId: input.visualQa.revisionId,
      workspaceDigest: manifest.workspaceDigest,
      surface: input.visualQa.surface,
      ...(browserCheck?.hostSurface ? { hostSurface: browserCheck.hostSurface } : {}),
      ...(browserCheck?.browserFacts ? { browserFacts: browserCheck.browserFacts } : {}),
      ...(browserCheck?.browserFactsFile ? { browserFactsFile: browserCheck.browserFactsFile } : {}),
      applicable: input.visualQa.applicable,
      rubric: input.visualQa.rubric,
      findings: combinedFindings,
      ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
      passed,
      recordedAt: now
    };
    if (standalone.lastVerifiedEvaluation && !standalone.lastVerifiedEvaluation.supersededAt) {
      standalone.lastVerifiedEvaluation.supersededAt = now;
      standalone.lastVerifiedEvaluation.supersededReason = 'Superseded by updated standalone visual QA evidence.';
    }
    standalone.updatedAt = now;
    state.standaloneReview = standalone;
    saveProjectState(paths, state);
    return {
      scope: 'standalone',
      isolatedFromBuild: true,
      recorded: 'visual_qa',
      manifestToken: manifest.manifestToken,
      revisionId: input.visualQa.revisionId,
      passed,
      buildPhaseUnchanged: state.phase
    };
  }

  state.standaloneReview = standalone;
  const evaluated = evaluateStandaloneSnapshot(workspacePath, state, effectiveConfig, input.hygieneFiles);
  const manifest = evaluated.manifest;
  standalone.lastHygieneReport = evaluated.hygieneReport;
  standalone.evaluatedHygieneScope =
    evaluated.effectiveHygieneFiles && evaluated.effectiveHygieneFiles.length > 0 && manifest?.manifestToken
      ? { manifestToken: manifest.manifestToken, hygieneFiles: [...evaluated.effectiveHygieneFiles] }
      : undefined;
  if (evaluated.readyToEvaluate && manifest) {
    standalone.lastVerifiedEvaluation = {
      runId: state.runId,
      manifestToken: manifest.manifestToken,
      revisionId: manifest.revisionId,
      workspaceDigest: manifest.workspaceDigest,
      artifactDigest: manifest.artifactDigest,
      gitHead: manifest.gitHead,
      configPolicyHash: computeConfigPolicyHash(effectiveConfig),
      evidenceFingerprint: evaluated.evidenceFingerprint,
      hygieneScopeHash: evaluated.hygieneScopeHash,
      verifiedAt: now
    };
  } else if (standalone.lastVerifiedEvaluation && !standalone.lastVerifiedEvaluation.supersededAt) {
    standalone.lastVerifiedEvaluation.supersededAt = now;
    standalone.lastVerifiedEvaluation.supersededReason =
      evaluated.unmetConditions[0] ?? 'Standalone evaluation returned REVIEW_OPEN.';
  }
  standalone.updatedAt = now;
  state.standaloneReview = standalone;
  saveProjectState(paths, state);

  const postCurrentlyVerified = isStandaloneCurrentlyVerified(
    state,
    computeConfigPolicyHash(effectiveConfig),
    manifest,
    evaluated.readyToEvaluate,
    evaluated.evidenceFingerprint,
    evaluated.hygieneScopeHash
  );
  const receipt = computeProjectDeliveryReceipt(
    workspacePath,
    paths,
    state,
    'standalone',
    paths.standaloneReceiptPath,
    input.hygieneFiles,
    {
      standalone: {
        ...evaluated,
        currentlyVerified: postCurrentlyVerified
      }
    }
  );
  saveStandaloneReceiptMarkdown(paths, renderDeliveryReceiptMarkdown(receipt));

  return {
    scope: 'standalone',
    isolatedFromBuild: true,
    verdict: receipt.verdict,
    readyToEvaluate: receipt.readyToEvaluate,
    currentlyVerified: receipt.currentlyVerified,
    buildPhaseUnchanged: state.phase,
    unmetConditions: receipt.unmetConditions,
    hygieneReport: evaluated.hygieneReport,
    deliveryManifest: manifest ?? null,
    currentWorkspace: evaluated.currentWorkspace,
    receiptPath: paths.standaloneReceiptPath
  };
}

export function verifyDelivery(input: VerifyDeliveryInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
    const workspacePath = assertWorkspaceDir(input.workspacePath);
    const paths = getProjectPaths(workspacePath, input.dataRoot);
    if (input.action !== 'evaluate') {
      assertNoSensitiveDataInToolInput(input, 'verification evidence');
    }

    return withProjectLock(paths, () => {
    const state = requireState(paths);
    const now = new Date().toISOString();

    const implicitStandaloneReview =
      input.scope === undefined &&
      state.assignmentType === 'review' &&
      state.proposals.length === 0 &&
      state.tickets.length === 0 &&
      input.action !== 'record_tests';
    if (input.scope === 'standalone' || implicitStandaloneReview) {
      return handleStandaloneVerifyDelivery(workspacePath, paths, state, input, now);
    }

    const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);

    if (input.action === 'record_manifest') {
      assertNotHeld(state, 'record a delivery manifest');
      if (!input.manifest) {
        throw new SecondnatureError('MISSING_MANIFEST', 'manifest payload is required for record_manifest.');
      }
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state, effectiveConfig);
      if (state.assignmentType === 'full_build' || state.tickets.length > 0) {
        const nonWithdrawnTickets = state.tickets.filter((t) => t.status !== 'WITHDRAWN');
        if (nonWithdrawnTickets.length === 0) {
          throw new SecondnatureError(
            'NO_TICKETS',
            'At least one active ticket must be integrated before recording a build deliveryManifest.'
          );
        }
        const unfinishedTickets = nonWithdrawnTickets.filter(
          (t) => t.status !== 'INTEGRATED' && t.status !== 'VERIFIED'
        );
        if (unfinishedTickets.length > 0) {
          throw new SecondnatureError(
            'TICKETS_NOT_INTEGRATED',
            `Cannot record build deliveryManifest while unfinished tickets remain: ${unfinishedTickets.map((t) => `${t.id}(${t.status})`).join(', ')}. Use scope="standalone" for isolated review.`,
            { unfinishedTickets: unfinishedTickets.map((t) => ({ id: t.id, status: t.status })) }
          );
        }
        const openLeases = activeLeases(state);
        if (openLeases.length > 0) {
          throw new SecondnatureError(
            'ACTIVE_LEASES_OPEN',
            `Cannot record build deliveryManifest while active worker leases remain open (${openLeases.map((l) => l.lease.leaseId).join(', ')}); complete or release leases first, or use scope="standalone".`,
            { activeLeaseIds: openLeases.map((l) => l.lease.leaseId) }
          );
        }
      }
      const changedFiles = input.manifest.changedFiles.map((f) => normalizeRepoPath(workspacePath, f));

      const sameProposalPriorArtifacts =
        state.deliveryManifest && state.deliveryManifest.proposalHash === activeProposal?.proposalHash
          ? state.deliveryManifest.artifactPaths
          : activeProposal?.declaredArtifactPaths && activeProposal.declaredArtifactPaths.length > 0
            ? activeProposal.declaredArtifactPaths
            : state.targetedReopen &&
                state.targetedReopen.proposalHash === activeProposal?.proposalHash &&
                state.targetedReopen.priorArtifactPaths
              ? state.targetedReopen.priorArtifactPaths
              : [];

      let artifactPaths: string[];
      let preservedArtifactPaths = false;
      let artifactRemoval: ArtifactRemovalAudit | undefined;

      if (input.manifest.artifactPaths === undefined) {
        artifactPaths = [...sameProposalPriorArtifacts];
        preservedArtifactPaths = sameProposalPriorArtifacts.length > 0;
      } else {
        artifactPaths = input.manifest.artifactPaths.map((p) => p.trim()).filter((p) => p.length > 0);
        if (sameProposalPriorArtifacts.length > 0) {
          const nextKeys = new Set(artifactPaths.map((p) => normalizeArtifactKey(workspacePath, p)));
          const removedPaths = sameProposalPriorArtifacts.filter(
            (prev) => !nextKeys.has(normalizeArtifactKey(workspacePath, prev))
          );
          if (removedPaths.length > 0) {
            const removalReason = input.manifest.artifactRemovalReason?.trim();
            if (!input.manifest.allowArtifactRemoval || !removalReason) {
              throw new SecondnatureError(
                'ARTIFACT_REMOVAL_NOT_AUTHORIZED',
                `Cannot drop previously declared delivery artifact(s) (${removedPaths.join(', ')}) without explicit authorization. Omit artifactPaths to preserve prior outputs during a test-only refresh, or pass allowArtifactRemoval: true with a non-empty artifactRemovalReason.`,
                {
                  removedArtifactPaths: removedPaths,
                  priorArtifactPaths: sameProposalPriorArtifacts
                }
              );
            }
            artifactRemoval = {
              removedPaths,
              reason: removalReason,
              recordedAt: now
            };
            state.decisions.push({
              id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
              question: `Remove declared delivery artifact(s): ${removedPaths.join(', ')}`,
              recommendation: 'Preserve declared outputs unless an explicit, auditable removal is justified.',
              chosen: `Authorized removal of ${removedPaths.join(', ')}: ${removalReason}`,
              alternatives: ['Preserve previously declared delivery artifacts'],
              consequences: `Updated declared artifactPaths to [${artifactPaths.join(', ')}].`,
              decidedBy: 'engineering',
              scope: 'operational',
              createdAt: now
            });
          }
        }
      }

      const snapshot = captureDeliverySnapshot(workspacePath, changedFiles, artifactPaths);
      if (snapshot.artifactIssues.length > 0) {
        throw new SecondnatureError(
          'INVALID_DELIVERY_ARTIFACT',
          `Declared delivery artifact(s) must exist and be readable: ${snapshot.artifactIssues.map((i) => `${i.path} (${i.reason})`).join('; ')}.`,
          { artifactIssues: snapshot.artifactIssues }
        );
      }
      if (snapshot.isGitRepo && input.manifest.gitHead && snapshot.gitHead && input.manifest.gitHead !== snapshot.gitHead) {
        throw new SecondnatureError(
          'GIT_HEAD_MISMATCH',
          'Declared manifest gitHead does not match the current repository HEAD.',
          {
            declaredGitHead: input.manifest.gitHead,
            actualGitHead: snapshot.gitHead
          }
        );
      }

      state.runId = state.runId ?? mintRunId();
      state.manifestSequence = (state.manifestSequence ?? 0) + 1;
      const manifestToken = mintManifestToken(
        'build',
        state.runId,
        state.manifestSequence,
        activeProposal?.proposalHash,
        activeProposal?.previewHash,
        snapshot.digest,
        snapshot.artifactDigest
      );

      const currentSnapshotBase = toSnapshotDiffBase(snapshot);
      let carryoverAudit: CarryoverAudit | undefined;
      if (state.targetedReopen) {
        const proposalMatches =
          state.targetedReopen.proposalHash === activeProposal?.proposalHash &&
          state.targetedReopen.previewHash === activeProposal?.previewHash;
        if (!proposalMatches || state.targetedReopen.consumedAt || Boolean(artifactRemoval)) {
          state.targetedReopen = undefined;
        } else if (
          !state.targetedReopen.targetManifestToken ||
          state.targetedReopen.targetRevisionId === input.manifest.revisionId
        ) {
          const isSameRevisionRefresh = Boolean(
            state.targetedReopen.targetManifestToken &&
              state.targetedReopen.targetRevisionId === input.manifest.revisionId
          );
          const carryoverEval = evaluateTargetedCarryover({
            workspacePath,
            hasUi: state.hasUi,
            targeted: state.targetedReopen,
            tickets: state.tickets,
            declaredArtifactPaths: artifactPaths,
            currentSnapshot: currentSnapshotBase,
            sameRevisionPriorSnapshot: isSameRevisionRefresh
              ? state.deliveryManifest?.snapshotDiffBase
              : undefined
          });
          carryoverAudit = carryoverEval.audit;
          if (carryoverEval.invalidatedGates.includes('maintainer')) {
            delete state.finalReviews.maintainer;
          }
          if (carryoverEval.invalidatedGates.includes('edge_cases')) {
            delete state.finalReviews.edge_cases;
          }
          if (carryoverEval.invalidatedGates.includes('visual_qa')) {
            state.visualQa = undefined;
          }
          if (!carryoverEval.keepCarryover) {
            state.targetedReopen = undefined;
          } else {
            state.targetedReopen.invalidatedGates = carryoverEval.invalidatedGates;
            state.targetedReopen.carryoverAudit = carryoverEval.audit;
            state.targetedReopen.targetManifestToken = manifestToken;
            state.targetedReopen.targetRevisionId = input.manifest.revisionId;
            state.targetedReopen.targetWorkspaceDigest = snapshot.digest;
          }
        } else {
          state.targetedReopen = undefined;
        }
      }

      if (activeProposal) {
        activeProposal.declaredArtifactPaths = [...artifactPaths];
      }

      const priorRemovals =
        state.deliveryManifest && state.deliveryManifest.proposalHash === activeProposal?.proposalHash
          ? (state.deliveryManifest.artifactRemovals ?? [])
          : [];
      const artifactRemovals = artifactRemoval ? [...priorRemovals, artifactRemoval] : priorRemovals;

      const auditWaivers = normalizeAndRecordAuditWaivers(workspacePath, state, input.manifest.auditWaivers, now);
      const manifest: DeliveryManifest = {
        manifestToken,
        runId: state.runId,
        revisionId: input.manifest.revisionId,
        ...(input.manifest.baseRef ? { baseRef: input.manifest.baseRef } : {}),
        gitHead: snapshot.gitHead ?? input.manifest.gitHead,
        changedFiles,
        artifactPaths,
        ...(artifactRemovals.length > 0 ? { artifactRemovals } : {}),
        ...(auditWaivers.length > 0 ? { auditWaivers } : {}),
        environment: input.manifest.environment,
        proposalHash: activeProposal?.proposalHash,
        previewHash: activeProposal?.previewHash,
        previewContentHash: state.preview?.contentHash,
        workspaceDigest: snapshot.digest,
        artifactDigest: snapshot.artifactDigest,
        artifactHashes: snapshot.artifactHashes,
        snapshotDiffBase: currentSnapshotBase,
        isGitRepo: snapshot.isGitRepo,
        dirtyAtRecord: snapshot.dirty,
        recordedAt: now
      };
      state.deliveryManifest = manifest;
      state.evaluatedHygieneScope = undefined;
      if (state.lastVerifiedDelivery && !state.lastVerifiedDelivery.supersededAt) {
        state.lastVerifiedDelivery.supersededAt = now;
        state.lastVerifiedDelivery.supersededReason = 'Superseded by a new delivery manifest.';
      }
      demoteVerifiedTickets(state, now);
      state.phase = 'TESTING';
      saveProjectState(paths, state);
      return {
        recorded: 'manifest',
        manifestToken,
        runId: state.runId,
        revisionId: manifest.revisionId,
        gitHead: manifest.gitHead ?? null,
        proposalHash: manifest.proposalHash ?? null,
        changedFiles: manifest.changedFiles,
        artifactPaths: manifest.artifactPaths,
        preservedArtifactPaths,
        ...(artifactRemoval ? { artifactRemoval } : {}),
        ...(carryoverAudit ? { carryoverAudit } : {}),
        targetedReopen: formatTargetedReopen(state.targetedReopen),
        workspaceDigest: snapshot.digest,
        artifactDigest: snapshot.artifactDigest,
        dirty: snapshot.dirty,
        phase: state.phase
      };
    }

    if (input.action === 'record_tests') {
      assertNotHeld(state, 'record end-of-phase tests');
      assertNoAmbiguousRequirementIds(state, 'recording end-of-phase tests');
      if (!input.tests) {
        throw new SecondnatureError('MISSING_TESTS', 'tests payload is required for record_tests.');
      }
      const testerWorkerId = normalizeWorkerId(input.tests.testerWorkerId, 'tests.testerWorkerId');
      const testerKey = canonicalWorkerId(testerWorkerId);
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state, effectiveConfig);
      const manifest = assertManifestTokenMatches(
        state.deliveryManifest,
        input.tests.manifestToken,
        'End-of-phase tests'
      );
      if (manifest.revisionId !== input.tests.revisionId) {
        throw new SecondnatureError(
          'REVISION_MISMATCH',
          'End-of-phase tests must reference the currently recorded deliveryManifest revisionId.'
        );
      }
      if (activeProposal && manifest.proposalHash !== activeProposal.proposalHash) {
        throw new SecondnatureError(
          'PROPOSAL_MISMATCH',
          'Delivery manifest does not match the current approved proposal; record a fresh deliveryManifest first.'
        );
      }
      assertWorkspaceMatchesManifest(workspacePath, manifest);
      if (input.allowOverwrite === false && state.endOfPhaseTests?.manifestToken === manifest.manifestToken) {
        throw new SecondnatureError(
          'EVIDENCE_ALREADY_RECORDED',
          'End-of-phase tests are already recorded for this manifestToken. Record a fresh deliveryManifest after changes before submitting replacement tests.'
        );
      }
      if (collectCodeContributorWorkerIds(state).has(testerKey)) {
        throw new SecondnatureError(
          'TESTER_NOT_INDEPENDENT',
          'End-of-phase tester must be independent of code-writing authors and integrators.',
          { testerWorkerId }
        );
      }
      if (collectTicketQaWorkerIds(state).has(testerKey)) {
        throw new SecondnatureError(
          'TESTER_NOT_INDEPENDENT',
          'End-of-phase tester must be distinct from Ticket QA reviewers on this build.',
          { testerWorkerId }
        );
      }
      for (const reviewKey of ['maintainer', 'edge_cases'] as const) {
        const rev = state.finalReviews[reviewKey];
        if (
          rev &&
          isReviewAcceptedForRevision(
            state,
            reviewKey,
            manifest.revisionId,
            manifest.workspaceDigest,
            activeProposal?.proposalHash,
            manifest.manifestToken
          ) &&
          canonicalWorkerId(rev.reviewerWorkerId) === testerKey
        ) {
          throw new SecondnatureError(
            'TESTER_NOT_INDEPENDENT',
            `End-of-phase tester must be distinct from the independent ${reviewKey} reviewer.`,
            { testerWorkerId }
          );
        }
      }
      if (
        state.visualQa &&
        (state.hasUi || state.visualQa.applicable) &&
        isVisualQaAcceptedForRevision(
          state,
          manifest.revisionId,
          manifest.workspaceDigest,
          activeProposal?.proposalHash,
          activeProposal?.previewHash,
          manifest.manifestToken
        ) &&
        canonicalWorkerId(state.visualQa.reviewerWorkerId) === testerKey
      ) {
        throw new SecondnatureError(
          'TESTER_NOT_INDEPENDENT',
          'End-of-phase tester must be distinct from the visual UX/UI reviewer.',
          { testerWorkerId }
        );
      }
      const previousTests = state.endOfPhaseTests;
      const referenceError = testReferenceError(
        state.requirements,
        input.tests.suites,
        previousTests && previousTests.manifestToken === manifest.manifestToken ? previousTests.suites : undefined
      );
      if (referenceError) {
        throw referenceError;
      }
      const receiptResult = input.tests.testReceipt
        ? parseTestReceipt(workspacePath, input.tests.testReceipt)
        : undefined;
      if (
        receiptResult &&
        input.tests.suites.every((suite) => suite.passed) &&
        !receiptResult.parsedReceipt.parsedPassed
      ) {
        throw new SecondnatureError(
          'TEST_RECEIPT_MISMATCH',
          `Claimed passing test suites contradict the parsed test receipt (exitCode=${receiptResult.parsedReceipt.exitCode}, total=${receiptResult.parsedReceipt.totalTests}, failed=${receiptResult.parsedReceipt.failedTests}).`,
          {
            format: receiptResult.parsedReceipt.format,
            exitCode: receiptResult.parsedReceipt.exitCode,
            totalTests: receiptResult.parsedReceipt.totalTests,
            failedTests: receiptResult.parsedReceipt.failedTests
          }
        );
      }
      const mergedTestEvidenceFiles = mergeUniquePaths(
        input.tests.evidenceFiles,
        receiptResult?.evidenceFilePaths ?? []
      );
      const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, mergedTestEvidenceFiles);
      const coverage = assessRequirementCoverage(
        state.requirements,
        input.tests.suites,
        'current',
        Boolean(state.strictCriterionCoverage)
      );
      const receiptOk = receiptResult ? receiptResult.parsedReceipt.parsedPassed : true;
      const passed =
        receiptOk &&
        input.tests.suites.every(suite => suite.passed) &&
        coverage.every(row => row.testStatus === 'passed');
      const evidence: EndOfPhaseTestEvidence = {
        testerWorkerId,
        manifestToken: manifest.manifestToken,
        revisionId: input.tests.revisionId,
        proposalHash: activeProposal?.proposalHash,
        workspaceDigest: manifest.workspaceDigest,
        summary: input.tests.summary,
        suites: input.tests.suites,
        ...(receiptResult ? { parsedReceipt: receiptResult.parsedReceipt } : {}),
        ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
        passed,
        recordedAt: now
      };
      state.endOfPhaseTests = evidence;
      if (!passed) {
        state.phase = 'TESTING';
      } else {
        const currentRev = manifest.revisionId;
        const currentDigest = manifest.workspaceDigest;
        const currentPropHash = activeProposal?.proposalHash;
        const currentPreviewHash = activeProposal?.previewHash;
        const currentToken = manifest.manifestToken;
        const maintainerApproved =
          isReviewAcceptedForRevision(state, 'maintainer', currentRev, currentDigest, currentPropHash, currentToken) &&
          state.finalReviews.maintainer?.verdict === 'approve';
        const edgeCasesApproved =
          isReviewAcceptedForRevision(state, 'edge_cases', currentRev, currentDigest, currentPropHash, currentToken) &&
          state.finalReviews.edge_cases?.verdict === 'approve';
        const visualQaAlreadyPassed =
          isVisualQaAcceptedForRevision(
            state,
            currentRev,
            currentDigest,
            currentPropHash,
            currentPreviewHash,
            currentToken
          ) && Boolean(state.visualQa?.passed);
        if (maintainerApproved && edgeCasesApproved && state.hasUi && !visualQaAlreadyPassed) {
          state.phase = 'VISUAL_QA';
        } else {
          state.phase = 'FINAL_REVIEW';
        }
      }
      if (state.lastVerifiedDelivery && !state.lastVerifiedDelivery.supersededAt) {
        state.lastVerifiedDelivery.supersededAt = now;
        state.lastVerifiedDelivery.supersededReason = 'Superseded by updated end-of-phase test evidence.';
      }
      saveProjectState(paths, state);
      return {
        recorded: 'tests',
        manifestToken: evidence.manifestToken ?? null,
        revisionId: evidence.revisionId,
        workspaceDigest: evidence.workspaceDigest ?? null,
        passed,
        phase: state.phase
      };
    }

    if (input.action === 'record_review') {
      assertNotHeld(state, 'record final review');
      if (!input.review) {
        throw new SecondnatureError('MISSING_REVIEW', 'review payload is required for record_review.');
      }
      const reviewerWorkerId = normalizeWorkerId(input.review.reviewerWorkerId, 'review.reviewerWorkerId');
      const revKey = canonicalWorkerId(reviewerWorkerId);
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state, effectiveConfig);
      const manifest = assertManifestTokenMatches(
        state.deliveryManifest,
        input.review.manifestToken,
        'Final review'
      );
      if (manifest.revisionId !== input.review.revisionId) {
        throw new SecondnatureError(
          'REVISION_MISMATCH',
          'Final review must reference the currently recorded deliveryManifest revisionId.'
        );
      }
      if (activeProposal && manifest.proposalHash !== activeProposal.proposalHash) {
        throw new SecondnatureError(
          'PROPOSAL_MISMATCH',
          'Delivery manifest does not match the current approved proposal; record a fresh deliveryManifest first.'
        );
      }
      assertWorkspaceMatchesManifest(workspacePath, manifest);

      if (collectCodeContributorWorkerIds(state).has(revKey)) {
        throw new SecondnatureError(
          'REVIEWER_NOT_INDEPENDENT',
          'Final reviewer cannot be a code-writing author or integrator from this build.',
          { reviewerWorkerId }
        );
      }
      if (collectTicketQaWorkerIds(state).has(revKey)) {
        throw new SecondnatureError(
          'REVIEWER_NOT_INDEPENDENT',
          'Final reviewer must be distinct from Ticket QA reviewers on this build.',
          { reviewerWorkerId }
        );
      }

      const currentRev = manifest.revisionId;
      const currentDigest = manifest.workspaceDigest;
      const currentPropHash = activeProposal?.proposalHash;
      const currentPreviewHash = activeProposal?.previewHash;
      const currentToken = manifest.manifestToken;
      const topology = effectiveReviewTopology(state, 'build');
      if (input.review.reviewType === 'combined') {
        if (topology !== 'combined_single') {
          throw new SecondnatureError(
            'COMBINED_REVIEW_NOT_ALLOWED',
            'Combined single-reviewer submissions are only permitted in focused build mode; full builds require two distinct parallel reviewers (maintainer and edge_cases).'
          );
        }
        if (
          input.allowOverwrite === false &&
          (state.finalReviews.maintainer?.manifestToken === currentToken ||
            state.finalReviews.edge_cases?.manifestToken === currentToken)
        ) {
          throw new SecondnatureError(
            'EVIDENCE_ALREADY_RECORDED',
            'Review evidence is already recorded for this manifestToken. Record a fresh deliveryManifest after changes before submitting a new review.'
          );
        }
      } else if (
        input.allowOverwrite === false &&
        state.finalReviews[input.review.reviewType]?.manifestToken === currentToken
      ) {
        throw new SecondnatureError(
          'EVIDENCE_ALREADY_RECORDED',
          `Final review (${input.review.reviewType}) is already recorded for this manifestToken. Record a fresh deliveryManifest after changes before submitting a new review.`
        );
      }
      if (
        state.endOfPhaseTests &&
        state.endOfPhaseTests.manifestToken === currentToken &&
        canonicalWorkerId(state.endOfPhaseTests.testerWorkerId) === revKey
      ) {
        throw new SecondnatureError(
          'REVIEWS_NOT_DISTINCT',
          `Independent final review (${input.review.reviewType}) must be performed by a reviewer distinct from the end-of-phase tester.`
        );
      }
      if (input.review.reviewType !== 'combined' && topology === 'dual_parallel') {
        const otherType = input.review.reviewType === 'maintainer' ? 'edge_cases' : 'maintainer';
        const otherReview = state.finalReviews[otherType];
        if (
          otherReview &&
          isReviewAcceptedForRevision(state, otherType, currentRev, currentDigest, currentPropHash, currentToken) &&
          canonicalWorkerId(otherReview.reviewerWorkerId) === revKey
        ) {
          throw new SecondnatureError(
            'REVIEWS_NOT_DISTINCT',
            'Maintainer review and edge-case discovery review must be performed by two distinct independent reviewers.'
          );
        }
      }

      if (
        state.visualQa &&
        (state.hasUi || state.visualQa.applicable) &&
        isVisualQaAcceptedForRevision(
          state,
          currentRev,
          currentDigest,
          currentPropHash,
          currentPreviewHash,
          currentToken
        ) &&
        canonicalWorkerId(state.visualQa.reviewerWorkerId) === revKey
      ) {
        throw new SecondnatureError(
          'REVIEWS_NOT_DISTINCT',
          `Independent final review (${input.review.reviewType}) must be performed by a reviewer distinct from the visual UX/UI reviewer.`
        );
      }

      const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, input.review.evidenceFiles);
      let recordedVerdict = input.review.verdict;
      if (input.review.reviewType === 'combined') {
        const maintFindings = input.review.findings.filter((f) => f.lens !== 'edge_cases');
        const edgeFindings = input.review.findings.filter((f) => f.lens === 'edge_cases');
        const maintVerdict = input.review.maintainerVerdict ?? input.review.verdict;
        const edgeVerdict = input.review.edgeCasesVerdict ?? input.review.verdict;
        recordedVerdict = maintVerdict === 'block' || edgeVerdict === 'block' ? 'block' : 'approve';
        state.finalReviews.maintainer = {
          reviewType: 'maintainer',
          reviewerWorkerId,
          combinedReview: true,
          manifestToken: currentToken,
          proposalHash: currentPropHash,
          workspaceDigest: currentDigest,
          revisionId: input.review.revisionId,
          verdict: maintVerdict,
          productFidelityChecked: input.review.productFidelityChecked,
          engineeringEconomyChecked: input.review.engineeringEconomyChecked,
          usabilityChecked: input.review.usabilityChecked,
          findings: maintFindings,
          ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
          recordedAt: now
        };
        state.finalReviews.edge_cases = {
          reviewType: 'edge_cases',
          reviewerWorkerId,
          combinedReview: true,
          manifestToken: currentToken,
          proposalHash: currentPropHash,
          workspaceDigest: currentDigest,
          revisionId: input.review.revisionId,
          verdict: edgeVerdict,
          productFidelityChecked: input.review.productFidelityChecked,
          engineeringEconomyChecked: input.review.engineeringEconomyChecked,
          usabilityChecked: input.review.usabilityChecked,
          findings: edgeFindings,
          ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
          recordedAt: now
        };
      } else {
        const evidence: FinalReviewEvidence = {
          ...input.review,
          reviewType: input.review.reviewType,
          reviewerWorkerId,
          manifestToken: currentToken,
          proposalHash: currentPropHash,
          workspaceDigest: currentDigest,
          ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
          recordedAt: now
        };
        state.finalReviews[input.review.reviewType] = evidence;
      }

      const maintainerReview = isReviewAcceptedForRevision(
        state,
        'maintainer',
        currentRev,
        currentDigest,
        currentPropHash,
        currentToken
      )
        ? state.finalReviews.maintainer
        : undefined;
      const edgeCasesReview = isReviewAcceptedForRevision(
        state,
        'edge_cases',
        currentRev,
        currentDigest,
        currentPropHash,
        currentToken
      )
        ? state.finalReviews.edge_cases
        : undefined;
      const bothReviewsRecorded = Boolean(maintainerReview && edgeCasesReview);
      const anyReviewBlocked =
        maintainerReview?.verdict === 'block' || edgeCasesReview?.verdict === 'block';
      const visualQaAlreadyPassed =
        isVisualQaAcceptedForRevision(
          state,
          currentRev,
          currentDigest,
          currentPropHash,
          currentPreviewHash,
          currentToken
        ) && Boolean(state.visualQa?.passed);

      if (anyReviewBlocked) {
        state.phase = 'FINAL_REVIEW';
      } else if (
        bothReviewsRecorded &&
        maintainerReview?.verdict === 'approve' &&
        edgeCasesReview?.verdict === 'approve' &&
        state.hasUi &&
        !visualQaAlreadyPassed
      ) {
        state.phase = 'VISUAL_QA';
      }
      if (state.lastVerifiedDelivery && !state.lastVerifiedDelivery.supersededAt) {
        state.lastVerifiedDelivery.supersededAt = now;
        state.lastVerifiedDelivery.supersededReason = `Superseded by updated ${input.review.reviewType} review evidence.`;
      }
      saveProjectState(paths, state);
      return {
        recorded: 'review',
        reviewType: input.review.reviewType,
        reviewTopology: topology,
        manifestToken: currentToken ?? null,
        verdict: recordedVerdict,
        workspaceDigest: currentDigest ?? null,
        bothReviewsRecorded,
        phase: state.phase
      };
    }

    if (input.action === 'record_visual_qa') {
      assertNotHeld(state, 'record visual QA');
      if (!input.visualQa) {
        throw new SecondnatureError('MISSING_VISUAL_QA', 'visualQa payload is required for record_visual_qa.');
      }
      const reviewerWorkerId = normalizeWorkerId(input.visualQa.reviewerWorkerId, 'visualQa.reviewerWorkerId');
      const visKey = canonicalWorkerId(reviewerWorkerId);
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state, effectiveConfig);
      const manifest = assertManifestTokenMatches(
        state.deliveryManifest,
        input.visualQa.manifestToken,
        'Visual QA'
      );
      if (manifest.revisionId !== input.visualQa.revisionId) {
        throw new SecondnatureError(
          'REVISION_MISMATCH',
          'Visual QA must reference the currently recorded deliveryManifest revisionId.'
        );
      }
      if (activeProposal && manifest.proposalHash !== activeProposal.proposalHash) {
        throw new SecondnatureError(
          'PROPOSAL_MISMATCH',
          'Delivery manifest does not match the current approved proposal; record a fresh deliveryManifest first.'
        );
      }
      assertWorkspaceMatchesManifest(workspacePath, manifest);
      if (input.allowOverwrite === false && state.visualQa?.manifestToken === manifest.manifestToken) {
        throw new SecondnatureError(
          'EVIDENCE_ALREADY_RECORDED',
          'Visual QA is already recorded for this manifestToken. Record a fresh deliveryManifest after changes before submitting a new visual inspection.'
        );
      }
      if (collectCodeContributorWorkerIds(state).has(visKey)) {
        throw new SecondnatureError(
          'VISUAL_REVIEWER_NOT_INDEPENDENT',
          'Visual UX/UI reviewer cannot be a code-writing author or integrator from this build.',
          { reviewerWorkerId }
        );
      }
      if (state.hasUi && !input.visualQa.applicable) {
        throw new SecondnatureError(
          'VISUAL_QA_REQUIRED_FOR_UI',
          'Visual UX/UI inspection is required for UI projects (hasUi=true) and cannot be marked applicable=false.',
          { hasUi: true }
        );
      }

      const currentRev = manifest.revisionId;
      const currentDigest = manifest.workspaceDigest;
      const currentPropHash = activeProposal?.proposalHash;
      const currentToken = manifest.manifestToken;
      if (state.hasUi || input.visualQa.applicable) {
        if (collectTicketQaWorkerIds(state).has(visKey)) {
          throw new SecondnatureError(
            'VISUAL_REVIEWER_NOT_INDEPENDENT',
            'Visual UX/UI reviewer must be distinct from Ticket QA reviewers on this build.',
            { reviewerWorkerId }
          );
        }
        if (
          state.endOfPhaseTests &&
          state.endOfPhaseTests.manifestToken === currentToken &&
          canonicalWorkerId(state.endOfPhaseTests.testerWorkerId) === visKey
        ) {
          throw new SecondnatureError(
            'REVIEWS_NOT_DISTINCT',
            'Visual UX/UI reviewer must be distinct from the end-of-phase tester.'
          );
        }
        for (const reviewKey of ['maintainer', 'edge_cases'] as const) {
          const rev = state.finalReviews[reviewKey];
          if (
            rev &&
            isReviewAcceptedForRevision(state, reviewKey, currentRev, currentDigest, currentPropHash, currentToken) &&
            canonicalWorkerId(rev.reviewerWorkerId) === visKey
          ) {
            throw new SecondnatureError(
              'REVIEWS_NOT_DISTINCT',
              `Visual UX/UI reviewer must be distinct from the independent ${reviewKey} reviewer.`
            );
          }
        }
      }

      const rubric = input.visualQa.rubric;
      const effectiveApplicable = state.hasUi ? true : input.visualQa.applicable;
      const browserCheck =
        input.visualQa.hostSurface !== undefined ||
        input.visualQa.browserFacts !== undefined ||
        input.visualQa.browserFactsFile !== undefined
          ? loadAndValidateBrowserFacts(workspacePath, paths, {
              hostSurface: input.visualQa.hostSurface,
              browserFacts: input.visualQa.browserFacts,
              browserFactsFile: input.visualQa.browserFactsFile,
              surface: input.visualQa.surface,
              applicable: effectiveApplicable
            })
          : undefined;
      const combinedFindings = [...input.visualQa.findings];
      for (const failure of browserCheck?.factFailures ?? []) {
        if (!combinedFindings.includes(failure)) {
          combinedFindings.push(failure);
        }
      }
      const passed =
        !state.hasUi && !input.visualQa.applicable
          ? true
          : !isUnverifiedVisualSurface(input.visualQa.surface) &&
            !browserCheck?.isUnverifiedHostSurface &&
            (browserCheck?.factFailures.length ?? 0) === 0 &&
            getFailedVisualRubricDimensions(rubric).length === 0;

      const mergedVisualEvidenceFiles = mergeUniquePaths(
        input.visualQa.evidenceFiles,
        browserCheck?.extraEvidenceFiles ?? []
      );
      assertEvidenceFilesOutsidePreviewsDir(workspacePath, paths, mergedVisualEvidenceFiles);
      const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, mergedVisualEvidenceFiles);
      const evidence: VisualQaEvidence = {
        reviewerWorkerId,
        manifestToken: currentToken,
        revisionId: input.visualQa.revisionId,
        proposalHash: activeProposal?.proposalHash,
        previewHash: activeProposal?.previewHash,
        previewContentHash: state.preview?.contentHash,
        workspaceDigest: manifest.workspaceDigest,
        surface: input.visualQa.surface,
        ...(browserCheck?.hostSurface ? { hostSurface: browserCheck.hostSurface } : {}),
        ...(browserCheck?.browserFacts ? { browserFacts: browserCheck.browserFacts } : {}),
        ...(browserCheck?.browserFactsFile ? { browserFactsFile: browserCheck.browserFactsFile } : {}),
        applicable: effectiveApplicable,
        rubric,
        findings: combinedFindings,
        ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
        passed,
        recordedAt: now
      };
      state.visualQa = evidence;
      if (state.lastVerifiedDelivery && !state.lastVerifiedDelivery.supersededAt) {
        state.lastVerifiedDelivery.supersededAt = now;
        state.lastVerifiedDelivery.supersededReason = 'Superseded by updated visual QA evidence.';
      }
      saveProjectState(paths, state);
      return {
        recorded: 'visual_qa',
        manifestToken: evidence.manifestToken ?? null,
        revisionId: evidence.revisionId,
        workspaceDigest: evidence.workspaceDigest ?? null,
        passed,
        phase: state.phase
      };
    }

    const evaluated = evaluateBuildSnapshot(workspacePath, state, effectiveConfig, input.hygieneFiles);
    const { activeHold, assessment, hygieneReport, readyToEvaluate } = evaluated;
    const manifest = state.deliveryManifest;
    const nonWithdrawn = state.tickets.filter((t) => t.status !== 'WITHDRAWN');
    state.lastHygieneReport = hygieneReport;
    state.evaluatedHygieneScope =
      evaluated.effectiveHygieneFiles && evaluated.effectiveHygieneFiles.length > 0 && manifest?.manifestToken
        ? { manifestToken: manifest.manifestToken, hygieneFiles: [...evaluated.effectiveHygieneFiles] }
        : undefined;

    if (readyToEvaluate) {
      for (const ticket of nonWithdrawn) {
        ticket.status = 'VERIFIED';
        ticket.updatedAt = now;
      }
      state.phase = 'VERIFIED';
      if (manifest) {
        if (
          state.targetedReopen &&
          state.targetedReopen.targetManifestToken === manifest.manifestToken &&
          state.targetedReopen.targetRevisionId === manifest.revisionId &&
          state.targetedReopen.targetWorkspaceDigest === manifest.workspaceDigest
        ) {
          state.targetedReopen.consumedAt = state.targetedReopen.consumedAt ?? now;
        }
        state.lastVerifiedDelivery = {
          runId: state.runId,
          manifestToken: manifest.manifestToken,
          revisionId: manifest.revisionId,
          proposalHash: manifest.proposalHash,
          previewHash: manifest.previewHash,
          workspaceDigest: manifest.workspaceDigest,
          artifactDigest: manifest.artifactDigest,
          gitHead: manifest.gitHead,
          configPolicyHash: computeConfigPolicyHash(effectiveConfig),
          evidenceFingerprint: evaluated.evidenceFingerprint,
          hygieneScopeHash: evaluated.hygieneScopeHash,
          verifiedAt: now
        };
      }
      saveProjectState(paths, state);
      const postCurrentlyVerified = isBuildCurrentlyVerified(
        state,
        computeConfigPolicyHash(effectiveConfig),
        manifest,
        evaluated.proposalRequired,
        evaluated.readyToEvaluate,
        evaluated.evidenceFingerprint,
        evaluated.hygieneScopeHash
      );
      const postEffectivePhase = computeEffectiveBuildPhase(state, activeHold, postCurrentlyVerified);
      const receipt = computeProjectDeliveryReceipt(
        workspacePath,
        paths,
        state,
        'build',
        paths.receiptPath,
        input.hygieneFiles,
        {
          build: {
            ...evaluated,
            currentlyVerified: postCurrentlyVerified,
            effectivePhase: postEffectivePhase
          }
        }
      );
      saveReceiptMarkdown(paths, renderDeliveryReceiptMarkdown(receipt));
      return {
        verdict: receipt.verdict,
        readyToEvaluate: receipt.readyToEvaluate,
        currentlyVerified: receipt.currentlyVerified,
        phase: state.phase,
        holdState: null,
        unmetConditions: receipt.unmetConditions,
        hygieneReport,
        deliveryManifest: state.deliveryManifest,
        currentWorkspace: assessment.currentWorkspace,
        lastVerifiedDelivery: state.lastVerifiedDelivery ?? null,
        targetedReopen: formatTargetedReopen(state.targetedReopen),
        receiptPath: paths.receiptPath
      };
    }

    const preVerificationPhases = new Set<ProjectPhase>([
      'REQUESTED',
      'RESEARCHING',
      'CLARIFYING',
      'PLANNING',
      'PREVIEW_READY',
      'AWAITING_APPROVAL'
    ]);
    if (activeHold) {
      state.phase = activeHold.reason;
    } else {
      const keepPreDeliveryPhase =
        preVerificationPhases.has(state.phase) ||
        ((state.phase === 'IMPLEMENTING' || state.phase === 'INTEGRATING') && !manifest);
      if (!keepPreDeliveryPhase) {
        state.phase = 'UNVERIFIED';
      }
      demoteVerifiedTickets(state, now);
    }
    if (state.lastVerifiedDelivery && !state.lastVerifiedDelivery.supersededAt) {
      state.lastVerifiedDelivery.supersededAt = now;
      state.lastVerifiedDelivery.supersededReason =
        evaluated.unmetConditions[0] ?? 'Delivery evaluation returned OPEN.';
    }
    saveProjectState(paths, state);
    const postCurrentlyVerified = isBuildCurrentlyVerified(
      state,
      computeConfigPolicyHash(effectiveConfig),
      manifest,
      evaluated.proposalRequired,
      evaluated.readyToEvaluate,
      evaluated.evidenceFingerprint,
      evaluated.hygieneScopeHash
    );
    const postEffectivePhase = computeEffectiveBuildPhase(state, activeHold, postCurrentlyVerified);
    const receipt = computeProjectDeliveryReceipt(
      workspacePath,
      paths,
      state,
      'build',
      paths.receiptPath,
      input.hygieneFiles,
      {
        build: {
          ...evaluated,
          currentlyVerified: postCurrentlyVerified,
          effectivePhase: postEffectivePhase
        }
      }
    );
    saveReceiptMarkdown(paths, renderDeliveryReceiptMarkdown(receipt));
    return {
      verdict: receipt.verdict,
      readyToEvaluate: receipt.readyToEvaluate,
      currentlyVerified: receipt.currentlyVerified,
      phase: state.phase,
      holdState: activeHold ?? null,
      unmetConditions: receipt.unmetConditions,
      hygieneReport,
      deliveryManifest: state.deliveryManifest ?? null,
      currentWorkspace: assessment.currentWorkspace,
      lastVerifiedDelivery: state.lastVerifiedDelivery ?? null,
      targetedReopen: formatTargetedReopen(state.targetedReopen),
      receiptPath: paths.receiptPath
    };
    });
  });
}

function computeProjectDeliveryReceipt(
  workspacePath: string,
  paths: ProjectPaths,
  state: ProjectState,
  scope: 'build' | 'standalone',
  exportedReceiptPath?: string,
  hygieneFiles?: string[],
  precomputed?: {
    build?: EvaluatedBuildSnapshot;
    standalone?: EvaluatedStandaloneSnapshot;
  }
): DeliveryReceipt {
  if (scope === 'standalone') {
    const evaluated =
      precomputed?.standalone ??
      evaluateStandaloneSnapshot(workspacePath, state, computeLiveEffectiveConfig(workspacePath, state), hygieneFiles);
    const standalone = state.standaloneReview;
    const maint = standalone?.finalReviews.maintainer;
    const edge = standalone?.finalReviews.edge_cases;
    const vis = standalone?.visualQa;
    const resolvedReceiptPath =
      exportedReceiptPath ?? (fs.existsSync(paths.standaloneReceiptPath) ? paths.standaloneReceiptPath : null);
    return buildDeliveryReceipt({
      scope: 'standalone',
      state,
      receiptPath: resolvedReceiptPath,
      verdict: evaluated.currentlyVerified ? 'REVIEW_PASSED' : 'REVIEW_OPEN',
      readyToEvaluate: evaluated.readyToEvaluate,
      currentlyVerified: evaluated.currentlyVerified,
      effectivePhase: evaluated.activeHold ? evaluated.activeHold.reason : state.phase,
      activeHold: evaluated.activeHold,
      manifest: evaluated.manifest,
      currentWorkspace: evaluated.currentWorkspace,
      workspaceMatchesManifest: evaluated.workspaceMatchesManifest,
      hygieneReport: evaluated.hygieneReport,
      unmetConditions: evaluated.unmetConditions,
      proposalApproved: false,
      previewIntegrityValid: false,
      proposalHash: null,
      previewHash: null,
      workerIndependence: evaluated.workerIndependence,
      testsCurrent: false,
      testsEvidenceFilesValid: true,
      maintainerAccepted: evaluated.maintainerAccepted,
      maintainerCarriedOver: false,
      maintainerEvidenceFilesValid: evaluated.maintainerEvidenceFilesValid,
      edgeCasesAccepted: evaluated.edgeCasesAccepted,
      edgeCasesCarriedOver: false,
      edgeCasesEvidenceFilesValid: evaluated.edgeCasesEvidenceFilesValid,
      visualAccepted: evaluated.visualAccepted,
      visualCarriedOver: false,
      visualEvidenceFilesValid: evaluated.visualEvidenceFilesValid,
      visualApplicableSatisfied: evaluated.visualApplicableSatisfied,
      visualRubricPassed: evaluated.visualRubricPassed,
      visualSurfaceUnverified: evaluated.visualSurfaceUnverified,
      tests: undefined,
      maintainerReview: maint,
      edgeCasesReview: edge,
      visualQa: vis,
      targetedReopenSummary: null
    });
  }

  const evaluated =
    precomputed?.build ??
    evaluateBuildSnapshot(workspacePath, state, computeLiveEffectiveConfig(workspacePath, state), hygieneFiles);
  const manifest = state.deliveryManifest;
  const resolvedReceiptPath =
    exportedReceiptPath ?? (fs.existsSync(paths.receiptPath) ? paths.receiptPath : null);

  return buildDeliveryReceipt({
    scope: 'build',
    state,
    receiptPath: resolvedReceiptPath,
    verdict: evaluated.currentlyVerified ? 'VERIFIED' : 'OPEN',
    readyToEvaluate: evaluated.readyToEvaluate,
    currentlyVerified: evaluated.currentlyVerified,
    effectivePhase: evaluated.effectivePhase,
    activeHold: evaluated.activeHold,
    manifest,
    currentWorkspace: evaluated.assessment.currentWorkspace,
    workspaceMatchesManifest: evaluated.assessment.workspaceMatchesManifest,
    hygieneReport: evaluated.hygieneReport,
    unmetConditions: evaluated.unmetConditions,
    proposalApproved: evaluated.proposalApproved,
    previewIntegrityValid: evaluated.previewIntegrityValid,
    proposalHash: evaluated.latestProposal?.proposalHash ?? null,
    previewHash: evaluated.latestProposal?.previewHash ?? null,
    workerIndependence: evaluated.assessment.workerIndependence,
    testsCurrent: evaluated.testsCurrent,
    testsEvidenceFilesValid: evaluated.testsEvidenceFilesValid,
    maintainerAccepted: evaluated.maintainerAccepted,
    maintainerCarriedOver: evaluated.maintainerCarriedOver,
    maintainerEvidenceFilesValid: evaluated.maintainerEvidenceFilesValid,
    edgeCasesAccepted: evaluated.edgeCasesAccepted,
    edgeCasesCarriedOver: evaluated.edgeCasesCarriedOver,
    edgeCasesEvidenceFilesValid: evaluated.edgeCasesEvidenceFilesValid,
    visualAccepted: evaluated.visualAccepted,
    visualCarriedOver: evaluated.visualCarriedOver,
    visualEvidenceFilesValid: evaluated.visualEvidenceFilesValid,
    visualApplicableSatisfied: evaluated.visualApplicableSatisfied,
    visualRubricPassed: evaluated.visualRubricPassed,
    visualSurfaceUnverified: evaluated.visualSurfaceUnverified,
    tests: state.endOfPhaseTests,
    maintainerReview: state.finalReviews.maintainer,
    edgeCasesReview: state.finalReviews.edge_cases,
    visualQa: state.visualQa,
    targetedReopenSummary: state.targetedReopen
      ? {
          priorManifestToken: state.targetedReopen.priorManifestToken ?? null,
          priorRevisionId: state.targetedReopen.priorRevisionId ?? null,
          targetManifestToken: state.targetedReopen.targetManifestToken ?? null,
          targetRevisionId: state.targetedReopen.targetRevisionId ?? null,
          invalidatedGates: [...state.targetedReopen.invalidatedGates],
          reopenedTicketIds: [...state.targetedReopen.reopenedTicketIds],
          carryoverAudit: state.targetedReopen.carryoverAudit ?? null
        }
      : null
  });
}

export function deliveryReceipt(input: DeliveryReceiptInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
    const workspacePath = assertWorkspaceDir(input.workspacePath);
    const paths = getProjectPaths(workspacePath, input.dataRoot);

    if (!fs.existsSync(paths.tasksPath)) {
      throw new SecondnatureError(
        'PROJECT_NOT_INITIALIZED',
        'No Secondnature project found for this workspace. Call sn_project_init first.',
        { tasksPath: paths.tasksPath }
      );
    }

    const state = requireState(paths);
    const scope: 'build' | 'standalone' =
      input.scope ??
      (state.assignmentType === 'review' && state.proposals.length === 0 && state.tickets.length === 0
        ? 'standalone'
        : 'build');
    const format = input.format ?? 'both';
    const receipt = computeProjectDeliveryReceipt(workspacePath, paths, state, scope);
    const markdown = format === 'json' ? undefined : renderDeliveryReceiptMarkdown(receipt);

    return {
      scope,
      verdict: receipt.verdict,
      readyToEvaluate: receipt.readyToEvaluate,
      currentlyVerified: receipt.currentlyVerified,
      receiptPath: receipt.receiptPath,
      ...(format !== 'markdown' ? { receipt } : {}),
      ...(markdown !== undefined ? { markdown } : {})
    };
  });
}
