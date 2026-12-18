import fs from 'node:fs';
import { evaluateTargetedCarryover, toSnapshotDiffBase } from './carryover.js';
import { captureDeliverySnapshot, normalizeRepoPath } from './hygiene.js';
import { assertNoSensitiveDataInPayload } from './privacy.js';
import { buildDeliveryReceipt, DeliveryReceipt, renderDeliveryReceiptMarkdown } from './receipt.js';
import { getProjectPaths, ProjectPaths, saveProjectState, saveReceiptMarkdown, withProjectLock } from './storage.js';
import { DeliveryReceiptInput, VerifyDeliveryInput } from './engine-inputs.js';
import {
  activeLeases,
  assessDeliveryEligibility,
  assertNoAmbiguousRequirementIds,
  assertNotHeld,
  assertProposalInputsFresh,
  assertWorkspaceDir,
  assertWorkspaceMatchesManifest,
  canonicalWorkerId,
  captureEvidenceFileHashes,
  collectCodeContributorWorkerIds,
  collectHygieneUnmetConditions,
  collectProposalDriftIssues,
  collectTicketQaWorkerIds,
  computeConfigPolicyHash,
  computeCurrentHygieneReport,
  computeLiveEffectiveConfig,
  demoteVerifiedTickets,
  findDriftedEvidenceFiles,
  formatTargetedReopen,
  getActiveHold,
  getFailedVisualRubricDimensions,
  getLatestProposal,
  isReviewAcceptedForRevision,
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
  CarryoverAudit,
  DeliveryManifest,
  EndOfPhaseTestEvidence,
  FinalReviewEvidence,
  ProjectConfig,
  ProjectPhase,
  ProjectState,
  ProposalRecord,
  SecondnatureError,
  StandaloneReviewState,
  VisualQaEvidence
} from './types.js';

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
    const manifest: DeliveryManifest = {
      manifestToken,
      runId: state.runId,
      revisionId: input.manifest.revisionId,
      gitHead: snapshot.gitHead ?? input.manifest.gitHead,
      changedFiles,
      artifactPaths,
      environment: input.manifest.environment,
      workspaceDigest: snapshot.digest,
      artifactDigest: snapshot.artifactDigest,
      artifactHashes: snapshot.artifactHashes,
      isGitRepo: snapshot.isGitRepo,
      dirtyAtRecord: snapshot.dirty,
      recordedAt: now
    };
    standalone.deliveryManifest = manifest;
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
      reviewerWorkerId,
      manifestToken: manifest.manifestToken,
      workspaceDigest: manifest.workspaceDigest,
      ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
      recordedAt: now
    };
    standalone.finalReviews[input.review.reviewType] = evidence;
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

    const passed = !input.visualQa.applicable
      ? true
      : !isUnverifiedVisualSurface(input.visualQa.surface) &&
        getFailedVisualRubricDimensions(input.visualQa.rubric).length === 0;
    const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, input.visualQa.evidenceFiles);
    standalone.visualQa = {
      reviewerWorkerId,
      manifestToken: manifest.manifestToken,
      revisionId: input.visualQa.revisionId,
      workspaceDigest: manifest.workspaceDigest,
      surface: input.visualQa.surface,
      applicable: input.visualQa.applicable,
      rubric: input.visualQa.rubric,
      findings: input.visualQa.findings,
      ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
      passed,
      recordedAt: now
    };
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

  const unmetConditions: string[] = [];
  const manifest = standalone.deliveryManifest;
  let currentWorkspace: Record<string, unknown> | null = null;
  if (!manifest || !manifest.manifestToken) {
    unmetConditions.push('Standalone review manifest has not been recorded.');
  } else {
    try {
      const liveSnapshot = captureDeliverySnapshot(workspacePath, manifest.changedFiles, manifest.artifactPaths);
      const matches = liveSnapshot.artifactIssues.length === 0 && liveSnapshot.digest === manifest.workspaceDigest;
      currentWorkspace = {
        matchesManifest: matches,
        recordedDigest: manifest.workspaceDigest ?? null,
        currentDigest: liveSnapshot.digest,
        recordedGitHead: manifest.gitHead ?? null,
        currentGitHead: liveSnapshot.gitHead ?? null,
        dirty: liveSnapshot.dirty,
        dirtyPaths: liveSnapshot.dirtyPaths,
        artifactIssues: liveSnapshot.artifactIssues
      };
      if (!matches) {
        unmetConditions.push('Workspace changed since standalone review manifest was recorded.');
      }
    } catch (error) {
      unmetConditions.push(`Unable to verify standalone review snapshot: ${error instanceof Error ? error.message : String(error)}`);
    }

    for (const reviewKey of ['maintainer', 'edge_cases'] as const) {
      const rev = standalone.finalReviews[reviewKey];
      if (!rev || rev.manifestToken !== manifest.manifestToken) {
        unmetConditions.push(`Standalone review (${reviewKey}) missing for current standalone manifest.`);
      } else {
        if (!canonicalWorkerId(rev.reviewerWorkerId)) {
          unmetConditions.push(`Standalone review (${reviewKey}) has a blank or invalid reviewerWorkerId.`);
        }
        if (rev.verdict !== 'approve') {
          unmetConditions.push(`Standalone review (${reviewKey}) returned block verdict.`);
        }
        if (rev.findings.some((f) => f.severity === 'blocking' && !f.resolved)) {
          unmetConditions.push(`Standalone review (${reviewKey}) has unresolved blocking findings.`);
        }
        if (!rev.productFidelityChecked || !rev.engineeringEconomyChecked || !rev.usabilityChecked) {
          unmetConditions.push(`Standalone review (${reviewKey}) did not complete fidelity/economy/usability checks.`);
        }
        const driftedRevEvidence = findDriftedEvidenceFiles(workspacePath, rev.evidenceFileHashes);
        if (driftedRevEvidence.length > 0) {
          unmetConditions.push(`Referenced standalone ${reviewKey} review evidence file(s) changed or are missing: ${driftedRevEvidence.join(', ')}.`);
        }
      }
    }
    const maint = standalone.finalReviews.maintainer;
    const edge = standalone.finalReviews.edge_cases;
    if (
      maint &&
      edge &&
      maint.manifestToken === manifest.manifestToken &&
      edge.manifestToken === manifest.manifestToken &&
      canonicalWorkerId(maint.reviewerWorkerId) === canonicalWorkerId(edge.reviewerWorkerId)
    ) {
      unmetConditions.push('Standalone maintainer and edge-case reviews must use distinct reviewers.');
    }
    if (standalone.visualQa && standalone.visualQa.manifestToken === manifest.manifestToken && standalone.visualQa.applicable) {
      const visKey = canonicalWorkerId(standalone.visualQa.reviewerWorkerId);
      if (!visKey) {
        unmetConditions.push('Standalone visual QA has a blank or invalid reviewerWorkerId.');
      }
      if (!standalone.visualQa.passed || isUnverifiedVisualSurface(standalone.visualQa.surface) || getFailedVisualRubricDimensions(standalone.visualQa.rubric).length > 0) {
        unmetConditions.push('Standalone visual QA did not pass.');
      }
      const driftedStandaloneVisual = findDriftedEvidenceFiles(workspacePath, standalone.visualQa.evidenceFileHashes);
      if (driftedStandaloneVisual.length > 0) {
        unmetConditions.push(`Referenced standalone visual QA evidence file(s) changed or are missing: ${driftedStandaloneVisual.join(', ')}.`);
      }
      if (maint && maint.manifestToken === manifest.manifestToken && canonicalWorkerId(maint.reviewerWorkerId) === visKey) {
        unmetConditions.push('Standalone visual QA reviewer must be distinct from maintainer reviewer.');
      }
      if (edge && edge.manifestToken === manifest.manifestToken && canonicalWorkerId(edge.reviewerWorkerId) === visKey) {
        unmetConditions.push('Standalone visual QA reviewer must be distinct from edge-case reviewer.');
      }
    }
  }

  const hygieneReport = computeCurrentHygieneReport(
    workspacePath,
    state,
    effectiveConfig,
    manifest,
    input.hygieneFiles
  );
  unmetConditions.push(...collectHygieneUnmetConditions(hygieneReport, effectiveConfig));
  standalone.lastHygieneReport = hygieneReport;
  standalone.updatedAt = now;
  state.standaloneReview = standalone;
  saveProjectState(paths, state);

  return {
    scope: 'standalone',
    isolatedFromBuild: true,
    verdict: unmetConditions.length === 0 ? 'REVIEW_PASSED' : 'REVIEW_OPEN',
    buildPhaseUnchanged: state.phase,
    unmetConditions,
    hygieneReport,
    deliveryManifest: manifest ?? null,
    currentWorkspace
  };
}

export function verifyDelivery(input: VerifyDeliveryInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  if (input.action !== 'evaluate') {
    assertNoSensitiveDataInPayload(
      {
        artifactRemovalReason: input.manifest?.artifactRemovalReason,
        tests: input.tests
          ? {
              summary: input.tests.summary,
              suites: input.tests.suites.map((s) => ({ name: s.name, details: s.details }))
            }
          : undefined,
        review: input.review
          ? {
              findings: input.review.findings.map((f) => ({
                summary: f.summary,
                evidence: f.evidence,
                preconditions: f.preconditions,
                executionPath: f.executionPath
              }))
            }
          : undefined,
        visualQa: input.visualQa
          ? {
              surface: input.visualQa.surface,
              findings: input.visualQa.findings
            }
          : undefined
      },
      'verification evidence'
    );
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

      const manifest: DeliveryManifest = {
        manifestToken,
        runId: state.runId,
        revisionId: input.manifest.revisionId,
        gitHead: snapshot.gitHead ?? input.manifest.gitHead,
        changedFiles,
        artifactPaths,
        ...(artifactRemovals.length > 0 ? { artifactRemovals } : {}),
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
      if (input.tests.suites.length === 0) {
        throw new SecondnatureError('EMPTY_TEST_SUITES', 'At least one high-value test suite is required.');
      }
      for (const suite of input.tests.suites) {
        if (suite.requirementIds.length === 0) {
          throw new SecondnatureError(
            'LOW_VALUE_UNTRACED_TEST',
            'Every end-of-phase test suite must explicitly declare the approved requirementIds it verifies.',
            { suiteName: suite.name }
          );
        }
      }
      const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, input.tests.evidenceFiles);
      const passed = input.tests.suites.every((s) => s.passed);
      const evidence: EndOfPhaseTestEvidence = {
        testerWorkerId,
        manifestToken: manifest.manifestToken,
        revisionId: input.tests.revisionId,
        proposalHash: activeProposal?.proposalHash,
        workspaceDigest: manifest.workspaceDigest,
        summary: input.tests.summary,
        suites: input.tests.suites,
        ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
        passed,
        recordedAt: now
      };
      state.endOfPhaseTests = evidence;
      if (passed) {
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
      const evidence: FinalReviewEvidence = {
        ...input.review,
        reviewerWorkerId,
        manifestToken: currentToken,
        proposalHash: currentPropHash,
        workspaceDigest: currentDigest,
        ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
        recordedAt: now
      };
      state.finalReviews[input.review.reviewType] = evidence;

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
      saveProjectState(paths, state);
      return {
        recorded: 'review',
        reviewType: evidence.reviewType,
        manifestToken: evidence.manifestToken ?? null,
        verdict: evidence.verdict,
        workspaceDigest: evidence.workspaceDigest ?? null,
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
      const passed =
        !state.hasUi && !input.visualQa.applicable
          ? true
          : !isUnverifiedVisualSurface(input.visualQa.surface) &&
            getFailedVisualRubricDimensions(rubric).length === 0;

      const evidenceFileHashes = captureEvidenceFileHashes(workspacePath, input.visualQa.evidenceFiles);
      const evidence: VisualQaEvidence = {
        reviewerWorkerId,
        manifestToken: currentToken,
        revisionId: input.visualQa.revisionId,
        proposalHash: activeProposal?.proposalHash,
        previewHash: activeProposal?.previewHash,
        previewContentHash: state.preview?.contentHash,
        workspaceDigest: manifest.workspaceDigest,
        surface: input.visualQa.surface,
        applicable: state.hasUi ? true : input.visualQa.applicable,
        rubric,
        findings: input.visualQa.findings,
        ...(evidenceFileHashes ? { evidenceFileHashes } : {}),
        passed,
        recordedAt: now
      };
      state.visualQa = evidence;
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

    const activeHold = getActiveHold(state);
    const assessment = assessDeliveryEligibility(workspacePath, state, effectiveConfig);
    const manifest = state.deliveryManifest;
    const nonWithdrawn = state.tickets.filter((t) => t.status !== 'WITHDRAWN');
    const hygieneReport = computeCurrentHygieneReport(
      workspacePath,
      state,
      effectiveConfig,
      manifest,
      input.hygieneFiles
    );
    state.lastHygieneReport = hygieneReport;

    const unmetConditions = [
      ...assessment.unmetConditions,
      ...collectHygieneUnmetConditions(hygieneReport, effectiveConfig)
    ];

    if (!activeHold && unmetConditions.length === 0) {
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
          verifiedAt: now
        };
      }
      saveProjectState(paths, state);
      const receipt = computeProjectDeliveryReceipt(workspacePath, paths, state, 'build');
      saveReceiptMarkdown(paths, renderDeliveryReceiptMarkdown(receipt));
      return {
        verdict: 'VERIFIED',
        phase: state.phase,
        holdState: null,
        unmetConditions: [],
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
    saveProjectState(paths, state);
    const receipt = computeProjectDeliveryReceipt(workspacePath, paths, state, 'build');
    saveReceiptMarkdown(paths, renderDeliveryReceiptMarkdown(receipt));
    return {
      verdict: 'OPEN',
      phase: state.phase,
      holdState: activeHold ?? null,
      unmetConditions,
      hygieneReport,
      deliveryManifest: state.deliveryManifest ?? null,
      currentWorkspace: assessment.currentWorkspace,
      lastVerifiedDelivery: state.lastVerifiedDelivery ?? null,
      targetedReopen: formatTargetedReopen(state.targetedReopen),
      receiptPath: paths.receiptPath
    };
  });
}

function computeProjectDeliveryReceipt(
  workspacePath: string,
  paths: ProjectPaths,
  state: ProjectState,
  scope: 'build' | 'standalone'
): DeliveryReceipt {
  const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);
  const activeHold = getActiveHold(state) ?? null;

  if (scope === 'standalone') {
    const standalone = state.standaloneReview;
    const manifest = standalone?.deliveryManifest;
    const unmetConditions: string[] = [];
    let currentWorkspace: Record<string, unknown> | null = null;
    let workspaceMatchesManifest: boolean | null = null;
    if (!manifest || !manifest.manifestToken) {
      unmetConditions.push('Standalone review manifest has not been recorded.');
    } else {
      try {
        const liveSnapshot = captureDeliverySnapshot(workspacePath, manifest.changedFiles, manifest.artifactPaths);
        workspaceMatchesManifest =
          liveSnapshot.artifactIssues.length === 0 && liveSnapshot.digest === manifest.workspaceDigest;
        currentWorkspace = {
          matchesManifest: workspaceMatchesManifest,
          recordedDigest: manifest.workspaceDigest ?? null,
          currentDigest: liveSnapshot.digest,
          recordedGitHead: manifest.gitHead ?? null,
          currentGitHead: liveSnapshot.gitHead ?? null,
          dirty: liveSnapshot.dirty,
          dirtyPaths: liveSnapshot.dirtyPaths,
          artifactIssues: liveSnapshot.artifactIssues
        };
        if (!workspaceMatchesManifest) {
          unmetConditions.push('Workspace changed since standalone review manifest was recorded.');
        }
      } catch (error) {
        workspaceMatchesManifest = false;
        unmetConditions.push(
          `Unable to verify standalone review snapshot: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      for (const reviewKey of ['maintainer', 'edge_cases'] as const) {
        const rev = standalone?.finalReviews[reviewKey];
        if (!rev || rev.manifestToken !== manifest.manifestToken) {
          unmetConditions.push(`Standalone review (${reviewKey}) missing for current standalone manifest.`);
        } else {
          if (rev.verdict !== 'approve') {
            unmetConditions.push(`Standalone review (${reviewKey}) returned block verdict.`);
          }
          if (rev.findings.some((f) => f.severity === 'blocking' && !f.resolved)) {
            unmetConditions.push(`Standalone review (${reviewKey}) has unresolved blocking findings.`);
          }
        }
      }
    }
    const hygieneReport = computeCurrentHygieneReport(workspacePath, state, effectiveConfig, manifest);
    unmetConditions.push(...collectHygieneUnmetConditions(hygieneReport, effectiveConfig));
    const maint = standalone?.finalReviews.maintainer;
    const edge = standalone?.finalReviews.edge_cases;
    const vis = standalone?.visualQa;
    const maintAccepted = Boolean(manifest?.manifestToken && maint && maint.manifestToken === manifest.manifestToken);
    const edgeAccepted = Boolean(manifest?.manifestToken && edge && edge.manifestToken === manifest.manifestToken);
    const visAccepted = Boolean(manifest?.manifestToken && vis && vis.manifestToken === manifest.manifestToken);
    return buildDeliveryReceipt({
      scope: 'standalone',
      state,
      receiptPath: paths.receiptPath,
      verdict: unmetConditions.length === 0 ? 'VERIFIED' : 'OPEN',
      effectivePhase: activeHold ? activeHold.reason : state.phase,
      activeHold,
      manifest,
      currentWorkspace,
      workspaceMatchesManifest,
      hygieneReport,
      unmetConditions,
      proposalApproved: false,
      proposalHash: null,
      previewHash: null,
      testsCurrent: false,
      testsEvidenceFilesValid: true,
      maintainerAccepted: maintAccepted,
      maintainerCarriedOver: false,
      maintainerEvidenceFilesValid: findDriftedEvidenceFiles(workspacePath, maint?.evidenceFileHashes).length === 0,
      edgeCasesAccepted: edgeAccepted,
      edgeCasesCarriedOver: false,
      edgeCasesEvidenceFilesValid: findDriftedEvidenceFiles(workspacePath, edge?.evidenceFileHashes).length === 0,
      visualAccepted: visAccepted,
      visualCarriedOver: false,
      visualEvidenceFilesValid: findDriftedEvidenceFiles(workspacePath, vis?.evidenceFileHashes).length === 0,
      visualSurfaceUnverified: Boolean(vis && isUnverifiedVisualSurface(vis.surface)),
      tests: undefined,
      maintainerReview: maint,
      edgeCasesReview: edge,
      visualQa: vis,
      targetedReopenSummary: null
    });
  }

  const assessment = assessDeliveryEligibility(workspacePath, state, effectiveConfig);
  const manifest = state.deliveryManifest;
  const hygieneReport = computeCurrentHygieneReport(workspacePath, state, effectiveConfig, manifest);
  const unmetConditions = [
    ...assessment.unmetConditions,
    ...collectHygieneUnmetConditions(hygieneReport, effectiveConfig)
  ];
  const latestProposal = getLatestProposal(state);
  const proposalDrift =
    latestProposal && !latestProposal.invalidatedReason
      ? collectProposalDriftIssues(workspacePath, state, latestProposal, true, effectiveConfig)
      : [];
  const proposalApproved = Boolean(
    latestProposal && latestProposal.approvedAt && !latestProposal.invalidatedReason && proposalDrift.length === 0
  );
  const proposalRequired = state.assignmentType === 'full_build' || state.proposals.length > 0;
  const activeProposalHash = proposalApproved ? latestProposal?.proposalHash : undefined;
  const activePreviewHash = proposalApproved ? latestProposal?.previewHash : undefined;

  const tests = state.endOfPhaseTests;
  const testsCurrent = Boolean(
    manifest?.manifestToken &&
      tests &&
      tests.manifestToken === manifest.manifestToken &&
      tests.revisionId === manifest.revisionId &&
      manifest.workspaceDigest &&
      tests.workspaceDigest === manifest.workspaceDigest &&
      (!proposalRequired || (tests.proposalHash && tests.proposalHash === activeProposalHash))
  );

  const maint = state.finalReviews.maintainer;
  const edge = state.finalReviews.edge_cases;
  const vis = state.visualQa;

  const maintainerAccepted = Boolean(
    manifest?.manifestToken &&
      isReviewAcceptedForRevision(
        state,
        'maintainer',
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined,
        manifest.manifestToken
      )
  );
  const maintainerCarriedOver = Boolean(
    maintainerAccepted && maint && manifest?.manifestToken && maint.manifestToken !== manifest.manifestToken
  );

  const edgeCasesAccepted = Boolean(
    manifest?.manifestToken &&
      isReviewAcceptedForRevision(
        state,
        'edge_cases',
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined,
        manifest.manifestToken
      )
  );
  const edgeCasesCarriedOver = Boolean(
    edgeCasesAccepted && edge && manifest?.manifestToken && edge.manifestToken !== manifest.manifestToken
  );

  const visualAccepted = Boolean(
    manifest?.manifestToken &&
      isVisualQaAcceptedForRevision(
        state,
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined,
        proposalRequired ? activePreviewHash : undefined,
        manifest.manifestToken
      )
  );
  const visualCarriedOver = Boolean(
    visualAccepted && vis && manifest?.manifestToken && vis.manifestToken !== manifest.manifestToken
  );

  const verdict: 'VERIFIED' | 'OPEN' = !activeHold && unmetConditions.length === 0 ? 'VERIFIED' : 'OPEN';
  const effectivePhase: ProjectPhase = activeHold
    ? activeHold.reason
    : verdict === 'VERIFIED'
      ? 'VERIFIED'
      : state.phase === 'VERIFIED' || state.phase === 'DELIVERED'
        ? 'UNVERIFIED'
        : state.phase;

  return buildDeliveryReceipt({
    scope: 'build',
    state,
    receiptPath: paths.receiptPath,
    verdict,
    effectivePhase,
    activeHold,
    manifest,
    currentWorkspace: assessment.currentWorkspace,
    workspaceMatchesManifest: assessment.workspaceMatchesManifest,
    hygieneReport,
    unmetConditions,
    proposalApproved,
    proposalHash: latestProposal?.proposalHash ?? null,
    previewHash: latestProposal?.previewHash ?? null,
    testsCurrent,
    testsEvidenceFilesValid: findDriftedEvidenceFiles(workspacePath, tests?.evidenceFileHashes).length === 0,
    maintainerAccepted,
    maintainerCarriedOver,
    maintainerEvidenceFilesValid: findDriftedEvidenceFiles(workspacePath, maint?.evidenceFileHashes).length === 0,
    edgeCasesAccepted,
    edgeCasesCarriedOver,
    edgeCasesEvidenceFilesValid: findDriftedEvidenceFiles(workspacePath, edge?.evidenceFileHashes).length === 0,
    visualAccepted,
    visualCarriedOver,
    visualEvidenceFilesValid: findDriftedEvidenceFiles(workspacePath, vis?.evidenceFileHashes).length === 0,
    visualSurfaceUnverified: Boolean(vis && isUnverifiedVisualSurface(vis.surface)),
    tests,
    maintainerReview: maint,
    edgeCasesReview: edge,
    visualQa: vis,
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
    receiptPath: paths.receiptPath,
    ...(format !== 'markdown' ? { receipt } : {}),
    ...(markdown !== undefined ? { markdown } : {})
  };
}
