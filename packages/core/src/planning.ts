import path from 'node:path';
import {
  findContainingGitRoots,
  isPathInsideDir,
  normalizeRepoPath,
  resolveRealOrNormalized,
  runWithGitContextCache
} from './hygiene.js';
import { assertNoSensitiveDataInToolInput } from './privacy.js';
import { getProjectPaths, saveProjectState, withProjectLock } from './storage.js';
import {
  PlanFinalizeInput,
  PlanSubmitInput,
  ProposalApproveInput,
  ProposalCreateInput,
  TicketUpsertInput
} from './engine-inputs.js';
import {
  assertNoAmbiguousRequirementIds,
  assertNotHeld,
  assertPlanReviewFresh,
  assertProposalInputsFresh,
  assertValidPreviewLocationCandidate,
  assertWorkspaceDir,
  canonicalHash,
  canonicalPlanReviewPayload,
  canonicalWorkerId,
  clearDeliveryEvidence,
  clearHoldState,
  computeBriefHash,
  computeLiveEffectiveConfig,
  computeLivePreviewHash,
  computePlanReviewHash,
  computeTicketsHash,
  demoteVerifiedTickets,
  detectDependencyCycles,
  effectiveReviewTopology,
  effectiveTicketQaMode,
  findDownstreamDependentTickets,
  getActiveHold,
  getLatestProposal,
  hasNewerAmendmentAfterPlan,
  hasNewerAmendmentAfterReview,
  invalidateLatestProposalIfDrifted,
  isDependencySatisfied,
  normalizeWorkerId,
  PreviewIsolationCheck,
  refreshReadyTickets,
  releaseAllActiveLeases,
  requireState,
  resolvePreviewLocationCandidate
} from './engine-state.js';
import {
  PlanReview,
  PreviewArtifact,
  ProposalRecord,
  SealedPlan,
  SecondnatureError,
  TicketRecord
} from './types.js';

export function planSubmit(input: PlanSubmitInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  assertNoSensitiveDataInToolInput(input, 'sealed architecture plan');

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    assertNotHeld(state, 'submit architecture plans', ['CHANGE_REVIEW']);
    const workerId = normalizeWorkerId(input.workerId, 'workerId');
    const otherSlot = input.slot === 'A' ? 'B' : 'A';
    const sibling = state.sealedPlans[otherSlot];

    if (sibling && canonicalWorkerId(sibling.workerId) === canonicalWorkerId(workerId)) {
      throw new SecondnatureError(
        'PLANNER_NOT_INDEPENDENT',
        'Planner A and Planner B must have distinct worker identities.',
        { slot: input.slot, workerId }
      );
    }

    const briefHash = computeBriefHash(state);
    const existingSlot = state.sealedPlans[input.slot];
    if (input.allowOverwrite === false && existingSlot && existingSlot.briefHash === briefHash) {
      const existingFingerprint = canonicalHash({
        workerId: existingSlot.workerId,
        briefHash: existingSlot.briefHash,
        title: existingSlot.title,
        summary: existingSlot.summary,
        architecture: existingSlot.architecture,
        tradeOffs: existingSlot.tradeOffs,
        risks: existingSlot.risks,
        dependencies: existingSlot.dependencies
      });
      const incomingFingerprint = canonicalHash({
        workerId,
        briefHash,
        title: input.title,
        summary: input.summary,
        architecture: input.architecture,
        tradeOffs: input.tradeOffs,
        risks: input.risks,
        dependencies: input.dependencies
      });
      if (existingFingerprint === incomingFingerprint) {
        return {
          slot: input.slot,
          briefHash,
          bothSubmitted: Boolean(state.sealedPlans.A && state.sealedPlans.B),
          sealed: true,
          deduplicated: true
        };
      }
      throw new SecondnatureError(
        'PLAN_SLOT_ALREADY_SUBMITTED',
        'Sealed plan slot is already populated for the current briefHash. Finalize via sn_plan_finalize(decision="reject_both") before submitting replacement plans.',
        { slot: input.slot, briefHash }
      );
    }
    const plan: SealedPlan = {
      slot: input.slot,
      workerId,
      briefHash,
      amendmentCountAtSubmit: state.amendments.length,
      title: input.title,
      summary: input.summary,
      architecture: input.architecture,
      tradeOffs: input.tradeOffs,
      risks: input.risks,
      dependencies: input.dependencies,
      submittedAt: new Date().toISOString()
    };

    state.sealedPlans[input.slot] = plan;
    if (
      !getActiveHold(state) &&
      (state.phase === 'REQUESTED' || state.phase === 'RESEARCHING' || state.phase === 'CLARIFYING')
    ) {
      state.phase = 'PLANNING';
    }

    saveProjectState(paths, state);
    const bothSubmitted = Boolean(state.sealedPlans.A && state.sealedPlans.B);
    return {
      slot: input.slot,
      briefHash,
      bothSubmitted,
      sealed: true
    };
  });
  });
}

export function planFinalize(input: PlanFinalizeInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  if (input.action !== 'unlock') {
    assertNoSensitiveDataInToolInput(input, 'plan critic decision');
  }

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const reviewerWorkerId = normalizeWorkerId(input.reviewerWorkerId, 'reviewerWorkerId');
    const reviewerKey = canonicalWorkerId(reviewerWorkerId);
    const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);
    const currentBriefHash = computeBriefHash(state);
    const planA = state.sealedPlans.A;
    const planB = state.sealedPlans.B;

    if (input.action === 'unlock') {
      if (effectiveConfig.requireIndependentPlans) {
        if (!planA || !planB) {
          throw new SecondnatureError(
            'PLANS_INCOMPLETE',
            'Both Planner A and Planner B must submit sealed plans before Critic evaluation.',
            { slotASubmitted: Boolean(planA), slotBSubmitted: Boolean(planB) }
          );
        }
        if (planA.briefHash !== currentBriefHash || planB.briefHash !== currentBriefHash) {
          throw new SecondnatureError(
            'PLANS_STALE',
            'One or both sealed plans were written against an older brief hash and must be refreshed.',
            { currentBriefHash, planABriefHash: planA.briefHash, planBBriefHash: planB.briefHash }
          );
        }
        if (reviewerKey === canonicalWorkerId(planA.workerId) || reviewerKey === canonicalWorkerId(planB.workerId)) {
          throw new SecondnatureError(
            'CRITIC_NOT_INDEPENDENT',
            'The plan critic must be distinct from both Planner A and Planner B.',
            { reviewerWorkerId }
          );
        }
        return {
          mode: 'independent_dual',
          requireIndependentPlans: true,
          briefHash: currentBriefHash,
          planA,
          planB
        };
      }

      if (planA && planA.briefHash !== currentBriefHash) {
        throw new SecondnatureError(
          'PLANS_STALE',
          'Submitted Plan A was written against an older brief hash and must be refreshed.',
          { currentBriefHash, planABriefHash: planA.briefHash }
        );
      }
      if (planB && planB.briefHash !== currentBriefHash) {
        throw new SecondnatureError(
          'PLANS_STALE',
          'Submitted Plan B was written against an older brief hash and must be refreshed.',
          { currentBriefHash, planBBriefHash: planB.briefHash }
        );
      }
      return {
        mode: 'single_plan',
        requireIndependentPlans: false,
        skippedDualPlanning: !planA && !planB,
        briefHash: currentBriefHash,
        planA: planA ?? null,
        planB: planB ?? null
      };
    }

    assertNotHeld(state, 'finalize architecture plan review', ['CHANGE_REVIEW']);

    if (input.action === 'reaffirm') {
      const existingReview = state.planReview;
      if (!existingReview || existingReview.decision === 'reject_both') {
        throw new SecondnatureError(
          'PLAN_REVIEW_REQUIRED',
          'No prior approved plan review exists to reaffirm.'
        );
      }
      if (!input.rationale?.trim()) {
        throw new SecondnatureError(
          'INCOMPLETE_PLAN_REVIEW',
          'Reaffirming an existing plan review requires a non-empty rationale explaining why the brief update did not alter the architecture.'
        );
      }
      if (input.expectedBriefHash && input.expectedBriefHash !== currentBriefHash) {
        throw new SecondnatureError(
          'STALE_BRIEF_HASH',
          'expectedBriefHash does not match the current brief hash.',
          { expectedBriefHash: input.expectedBriefHash, currentBriefHash }
        );
      }
      if (effectiveConfig.requireIndependentPlans) {
        if (existingReview.decision === 'single_plan' || existingReview.planningMode === 'single_plan') {
          throw new SecondnatureError(
            'INDEPENDENT_PLANS_REQUIRED',
            'Cannot reaffirm a single-plan review while requireIndependentPlans is enabled; submit independent plans and run a Critic review.'
          );
        }
        if (!planA || !planB) {
          throw new SecondnatureError(
            'PLANS_INCOMPLETE',
            'Both sealed plans must exist before reaffirming a Critic plan review.'
          );
        }
        if (canonicalWorkerId(planA.workerId) === canonicalWorkerId(planB.workerId)) {
          throw new SecondnatureError(
            'PLANNER_NOT_INDEPENDENT',
            'Planner A and Planner B must have distinct worker identities.'
          );
        }
        if (reviewerKey === canonicalWorkerId(planA.workerId) || reviewerKey === canonicalWorkerId(planB.workerId)) {
          throw new SecondnatureError(
            'CRITIC_NOT_INDEPENDENT',
            'The plan critic reaffirming the review must be distinct from both Planner A and Planner B.',
            { reviewerWorkerId }
          );
        }
      }

      if (planA && (!existingReview.planAHash || existingReview.planAHash !== canonicalHash(planA))) {
        throw new SecondnatureError(
          'PLAN_REVIEW_STALE',
          'Plan A was submitted or replaced since the prior plan review; run a fresh record_review instead of reaffirm.'
        );
      }
      if (!planA && existingReview.planAHash) {
        throw new SecondnatureError(
          'PLAN_REVIEW_STALE',
          'Plan A referenced by the prior plan review is no longer present; run a fresh record_review instead of reaffirm.'
        );
      }
      if (planB && (!existingReview.planBHash || existingReview.planBHash !== canonicalHash(planB))) {
        throw new SecondnatureError(
          'PLAN_REVIEW_STALE',
          'Plan B was submitted or replaced since the prior plan review; run a fresh record_review instead of reaffirm.'
        );
      }
      if (!planB && existingReview.planBHash) {
        throw new SecondnatureError(
          'PLAN_REVIEW_STALE',
          'Plan B referenced by the prior plan review is no longer present; run a fresh record_review instead of reaffirm.'
        );
      }

      const newerAmendmentId =
        hasNewerAmendmentAfterReview(state, existingReview) ??
        (planA ? hasNewerAmendmentAfterPlan(state, planA) : undefined) ??
        (planB ? hasNewerAmendmentAfterPlan(state, planB) : undefined);
      if (newerAmendmentId) {
        throw new SecondnatureError(
          'REPLAN_REQUIRED_FOR_AMENDMENT',
          'Cannot reaffirm a prior plan review after a material brief amendment; submit fresh plans and run a fresh Critic review.',
          { amendmentId: newerAmendmentId }
        );
      }

      const now = new Date().toISOString();
      const priorBriefHash = existingReview.briefHash;
      state.planReview = {
        ...existingReview,
        reviewerWorkerId,
        briefHash: currentBriefHash,
        amendmentCountAtReview: existingReview.amendmentCountAtReview ?? state.amendments.length,
        planningMode: 'reaffirmed',
        reaffirmedFromBriefHash: priorBriefHash,
        reaffirmationNote: input.rationale.trim(),
        reviewedAt: now
      };
      state.decisions.push({
        id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
        question: `Reaffirm architecture plan "${existingReview.selectedTitle}" against brief ${currentBriefHash.slice(0, 12)}`,
        recommendation: 'Reaffirm only when clarifications or research did not materially change architecture scope.',
        chosen: input.rationale.trim(),
        alternatives: ['Run full fresh Planner A/B + Critic planning'],
        consequences: `Plan review bound from brief ${priorBriefHash.slice(0, 12)} to ${currentBriefHash.slice(0, 12)}.`,
        decidedBy: 'engineering',
        scope: 'operational',
        createdAt: now
      });

      const latestProposal = getLatestProposal(state);
      const nextPlanHash = computePlanReviewHash(state);
      if (latestProposal && !latestProposal.invalidatedReason && latestProposal.planHash !== nextPlanHash) {
        invalidateLatestProposalIfDrifted(
          state,
          'Architecture plan review reaffirmed against updated brief; fresh proposal approval required.',
          now,
          'PLANNING'
        );
      } else if (!getActiveHold(state)) {
        state.phase = 'PLANNING';
      }

      saveProjectState(paths, state);
      return {
        decision: state.planReview.decision,
        planningMode: state.planReview.planningMode,
        selectedTitle: state.planReview.selectedTitle,
        briefHash: currentBriefHash,
        reaffirmedFromBriefHash: priorBriefHash,
        requiresReplan: false
      };
    }

    if (effectiveConfig.requireIndependentPlans) {
      if (!planA || !planB) {
        throw new SecondnatureError(
          'PLANS_INCOMPLETE',
          'Both Planner A and Planner B must submit sealed plans before Critic evaluation.',
          { slotASubmitted: Boolean(planA), slotBSubmitted: Boolean(planB) }
        );
      }
      if (planA.briefHash !== currentBriefHash || planB.briefHash !== currentBriefHash) {
        throw new SecondnatureError(
          'PLANS_STALE',
          'One or both sealed plans were written against an older brief hash and must be refreshed.',
          { currentBriefHash, planABriefHash: planA.briefHash, planBBriefHash: planB.briefHash }
        );
      }
      if (reviewerKey === canonicalWorkerId(planA.workerId) || reviewerKey === canonicalWorkerId(planB.workerId)) {
        throw new SecondnatureError(
          'CRITIC_NOT_INDEPENDENT',
          'The plan critic must be distinct from both Planner A and Planner B.',
          { reviewerWorkerId }
        );
      }
      if (input.decision === 'single_plan') {
        throw new SecondnatureError(
          'INDEPENDENT_PLANS_REQUIRED',
          'decision="single_plan" is only allowed when requireIndependentPlans is false in project configuration.'
        );
      }
    } else {
      if (planA && planA.briefHash !== currentBriefHash) {
        throw new SecondnatureError(
          'PLANS_STALE',
          'Submitted Plan A was written against an older brief hash and must be refreshed.',
          { currentBriefHash, planABriefHash: planA.briefHash }
        );
      }
      if (planB && planB.briefHash !== currentBriefHash) {
        throw new SecondnatureError(
          'PLANS_STALE',
          'Submitted Plan B was written against an older brief hash and must be refreshed.',
          { currentBriefHash, planBBriefHash: planB.briefHash }
        );
      }
      if (input.decision === 'select_A' && !planA) {
        throw new SecondnatureError('PLANS_INCOMPLETE', 'decision="select_A" requires Plan A to be submitted.');
      }
      if (input.decision === 'select_B' && !planB) {
        throw new SecondnatureError('PLANS_INCOMPLETE', 'decision="select_B" requires Plan B to be submitted.');
      }
      if (input.decision === 'combine' && (!planA || !planB)) {
        throw new SecondnatureError('PLANS_INCOMPLETE', 'decision="combine" requires both Plan A and Plan B to be submitted.');
      }
    }

    const requiresCriteria = input.decision !== 'single_plan';
    if (
      !input.decision ||
      !input.selectedTitle ||
      !input.selectedArchitecture ||
      !input.rationale ||
      (requiresCriteria && (!input.criteriaAssessment || Object.keys(input.criteriaAssessment).length === 0))
    ) {
      throw new SecondnatureError(
        'INCOMPLETE_PLAN_REVIEW',
        requiresCriteria
          ? 'record_review requires decision, selectedTitle, selectedArchitecture, rationale, and criteriaAssessment.'
          : 'record_review for single_plan requires decision, selectedTitle, selectedArchitecture, and rationale.'
      );
    }

    const reviewNow = new Date().toISOString();
    const review: PlanReview = {
      reviewerWorkerId,
      briefHash: currentBriefHash,
      amendmentCountAtReview: state.amendments.length,
      ...(planA ? { planAHash: canonicalHash(planA) } : {}),
      ...(planB ? { planBHash: canonicalHash(planB) } : {}),
      planningMode: effectiveConfig.requireIndependentPlans ? 'independent_dual' : 'single_plan',
      decision: input.decision,
      selectedTitle: input.selectedTitle,
      selectedArchitecture: input.selectedArchitecture,
      rationale: input.rationale,
      criteriaAssessment: input.criteriaAssessment ?? {},
      tradeOffs: input.tradeOffs ?? [],
      reviewedAt: reviewNow
    };

    if (
      state.planReview &&
      canonicalHash(canonicalPlanReviewPayload(state.planReview)) ===
        canonicalHash(canonicalPlanReviewPayload(review))
    ) {
      return {
        decision: state.planReview.decision,
        planningMode: state.planReview.planningMode,
        selectedTitle: state.planReview.selectedTitle,
        briefHash: currentBriefHash,
        requiresReplan: state.planReview.decision === 'reject_both',
        deduplicated: true
      };
    }

    if (input.decision === 'reject_both') {
      state.sealedPlans = {};
    }
    state.planReview = review;

    const latestProposal = getLatestProposal(state);
    const nextPlanHash = computePlanReviewHash(state);
    if (latestProposal && !latestProposal.invalidatedReason && latestProposal.planHash !== nextPlanHash) {
      invalidateLatestProposalIfDrifted(
        state,
        'Architecture plan review updated after proposal creation.',
        reviewNow,
        'PLANNING'
      );
    } else if (!getActiveHold(state)) {
      state.phase = 'PLANNING';
    }

    saveProjectState(paths, state);
    return {
      decision: review.decision,
      planningMode: review.planningMode,
      selectedTitle: review.selectedTitle,
      briefHash: currentBriefHash,
      requiresReplan: review.decision === 'reject_both'
    };
  });
  });
}

function ticketMaterialFingerprint(ticket: {
  title: string;
  description: string;
  discipline: string;
  requirementIds: string[];
  isTechnicalDependency: boolean;
  technicalJustification?: string;
  dependencies: string[];
  ownedPaths: string[];
  interfaces: string[];
  acceptanceCriteria: string[];
}): string {
  return canonicalHash({
    title: ticket.title,
    description: ticket.description,
    discipline: ticket.discipline,
    requirementIds: [...ticket.requirementIds].sort(),
    isTechnicalDependency: ticket.isTechnicalDependency,
    technicalJustification: ticket.technicalJustification ?? '',
    dependencies: [...ticket.dependencies].sort(),
    ownedPaths: [...ticket.ownedPaths].sort(),
    interfaces: [...ticket.interfaces].sort(),
    acceptanceCriteria: ticket.acceptanceCriteria
  });
}

export function ticketUpsert(input: TicketUpsertInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  assertNoSensitiveDataInToolInput(input, 'ticket specification');

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    assertNotHeld(state, 'upsert tickets', ['CHANGE_REVIEW']);
    assertNoAmbiguousRequirementIds(state, 'ticket upsert');
    const now = new Date().toISOString();
    const activeReqIds = new Set(
      state.requirements.filter((r) => r.status === 'active').map((r) => r.id)
    );

    const nextTickets: TicketRecord[] = state.tickets.map((t) => ({
      ...t,
      authorWorkerIds: [...t.authorWorkerIds],
      integratorWorkerIds: [...(t.integratorWorkerIds ?? [])],
      qaWorkerIds: [...(t.qaWorkerIds ?? (t.lastQaWorkerId ? [t.lastQaWorkerId] : []))],
      issueAttempts: { ...(t.issueAttempts ?? {}) },
      failureFingerprints: [...t.failureFingerprints],
      findings: [...t.findings]
    }));
    const byId = new Map<string, TicketRecord>();
    for (const t of nextTickets) {
      byId.set(t.id, t);
    }

    const seenBatchTicketIds = new Set<string>();
    for (const item of input.tickets) {
      const trimmedId = item.id.trim();
      if (!trimmedId) {
        throw new SecondnatureError('INVALID_TICKET_ID', 'Ticket id must be a non-empty string.');
      }
      if (seenBatchTicketIds.has(trimmedId)) {
        throw new SecondnatureError(
          'DUPLICATE_TICKET_ID',
          `Duplicate ticket ID "${trimmedId}" supplied in a single sn_ticket_upsert batch.`,
          { ticketId: trimmedId }
        );
      }
      seenBatchTicketIds.add(trimmedId);
    }

    const realWorkspace = resolveRealOrNormalized(workspacePath);
    const materiallyChangedIds = new Set<string>();
    const unchangedTicketIds: string[] = [];
    let anyMutation = false;

    for (const item of input.tickets) {
      const trimmedId = item.id.trim();
      const existing = byId.get(trimmedId);
      if (item.withdraw) {
        if (existing && existing.status === 'ESCALATED') {
          throw new SecondnatureError(
            'TICKET_ESCALATED',
            'ESCALATED tickets cannot be withdrawn via sn_ticket_upsert; unblock via sn_project_control(unblockTicketId, humanApprovalNote) first.',
            { ticketId: existing.id }
          );
        }
        if (existing && existing.activeLease) {
          throw new SecondnatureError(
            'TICKET_ALREADY_LEASED',
            'Cannot withdraw a ticket while it holds an active lease; release or complete the lease first.',
            { ticketId: existing.id, leaseId: existing.activeLease.leaseId }
          );
        }
        if (existing && existing.status !== 'WITHDRAWN') {
          existing.status = 'WITHDRAWN';
          existing.activeLease = undefined;
          existing.updatedAt = now;
          materiallyChangedIds.add(existing.id);
          anyMutation = true;
        } else if (existing) {
          unchangedTicketIds.push(existing.id);
        }
        continue;
      }

      const validReqs = item.requirementIds.filter((id) => activeReqIds.has(id));
      const invalidReqs = item.requirementIds.filter((id) => !activeReqIds.has(id));
      if (invalidReqs.length > 0) {
        throw new SecondnatureError('UNKNOWN_REQUIREMENT', 'Ticket references unknown or inactive requirement IDs.', {
          ticketId: trimmedId,
          invalidReqs
        });
      }

      if (validReqs.length === 0 && !(item.isTechnicalDependency && item.technicalJustification?.trim())) {
        throw new SecondnatureError(
          'UNTRACED_TICKET',
          'Every ticket must reference an active requirement ID or declare isTechnicalDependency with technicalJustification.',
          { ticketId: trimmedId }
        );
      }

      if (!item.ownedPaths || item.ownedPaths.length === 0) {
        throw new SecondnatureError('MISSING_OWNED_PATHS', 'Every ticket must declare ownedPaths to prevent edit conflicts.', {
          ticketId: trimmedId
        });
      }

      const normalizedPaths = item.ownedPaths.map((p) => {
        const normalized = normalizeRepoPath(workspacePath, p);
        if (normalized.startsWith('..')) {
          throw new SecondnatureError('PATH_OUTSIDE_WORKSPACE', 'ownedPaths cannot escape the project workspace.', {
            ticketId: trimmedId,
            path: p
          });
        }
        const resolvedAbs = path.resolve(workspacePath, normalized);
        const realCandidate = resolveRealOrNormalized(resolvedAbs);
        if (!isPathInsideDir(realCandidate, realWorkspace)) {
          throw new SecondnatureError(
            'PATH_OUTSIDE_WORKSPACE',
            'ownedPaths resolves via symbolic link outside the project workspace.',
            {
              ticketId: trimmedId,
              path: p,
              resolvedPath: realCandidate
            }
          );
        }
        return normalized;
      });

      const incomingCandidate = {
        title: item.title,
        description: item.description,
        discipline: item.discipline,
        requirementIds: validReqs,
        isTechnicalDependency: Boolean(item.isTechnicalDependency),
        technicalJustification: item.technicalJustification,
        dependencies: item.dependencies ?? [],
        ownedPaths: normalizedPaths,
        interfaces: item.interfaces ?? [],
        acceptanceCriteria: item.acceptanceCriteria
      };

      if (existing) {
        const wasWithdrawn = existing.status === 'WITHDRAWN';
        const changed =
          wasWithdrawn || ticketMaterialFingerprint(existing) !== ticketMaterialFingerprint(incomingCandidate);
        if (!changed) {
          unchangedTicketIds.push(existing.id);
          continue;
        }
        if (existing.status === 'ESCALATED') {
          throw new SecondnatureError(
            'TICKET_ESCALATED',
            'ESCALATED tickets cannot be modified via sn_ticket_upsert; unblock via sn_project_control(unblockTicketId, humanApprovalNote) first.',
            { ticketId: existing.id }
          );
        }
        if (existing.activeLease) {
          throw new SecondnatureError(
            'TICKET_ALREADY_LEASED',
            'Cannot materially modify a ticket while it holds an active lease; release or complete the lease first.',
            { ticketId: existing.id, leaseId: existing.activeLease.leaseId }
          );
        }
        existing.title = incomingCandidate.title;
        existing.description = incomingCandidate.description;
        existing.discipline = incomingCandidate.discipline;
        existing.requirementIds = incomingCandidate.requirementIds;
        existing.isTechnicalDependency = incomingCandidate.isTechnicalDependency;
        existing.technicalJustification = incomingCandidate.technicalJustification;
        existing.dependencies = incomingCandidate.dependencies;
        existing.ownedPaths = incomingCandidate.ownedPaths;
        existing.interfaces = incomingCandidate.interfaces;
        existing.acceptanceCriteria = incomingCandidate.acceptanceCriteria;
        if (wasWithdrawn) {
          existing.status = 'PENDING';
        }
        existing.updatedAt = now;
        materiallyChangedIds.add(existing.id);
        anyMutation = true;
      } else {
        const created: TicketRecord = {
          id: trimmedId,
          ...incomingCandidate,
          status: 'PENDING',
          authorWorkerIds: [],
          integratorWorkerIds: [],
          qaWorkerIds: [],
          attemptCount: 0,
          issueAttempts: {},
          failureFingerprints: [],
          findings: [],
          revisionInvalidated: false,
          createdAt: now,
          updatedAt: now
        };
        nextTickets.push(created);
        byId.set(created.id, created);
        anyMutation = true;
      }
    }

    for (const ticket of nextTickets) {
      if (ticket.status === 'WITHDRAWN') {
        continue;
      }
      for (const depId of ticket.dependencies) {
        const dep = byId.get(depId);
        if (!dep || dep.status === 'WITHDRAWN') {
          throw new SecondnatureError('MISSING_DEPENDENCY', 'Ticket depends on a missing or withdrawn ticket.', {
            ticketId: ticket.id,
            dependencyId: depId
          });
        }
      }
    }

    const cycle = detectDependencyCycles(nextTickets);
    if (cycle) {
      throw new SecondnatureError('DEPENDENCY_CYCLE', 'Ticket dependency graph contains a cycle.', {
        cycle
      });
    }

    const reopenedTicketIds: string[] = [];
    if (materiallyChangedIds.size > 0) {
      const downstreamIds = findDownstreamDependentTickets(nextTickets, materiallyChangedIds);
      const impactedIds = new Set<string>([...materiallyChangedIds, ...downstreamIds]);

      for (const ticket of nextTickets) {
        if (!impactedIds.has(ticket.id) || ticket.status === 'WITHDRAWN') {
          continue;
        }
        const wasCompletedOrInFlight =
          ticket.status === 'ACCEPTED' ||
          ticket.status === 'INTEGRATED' ||
          ticket.status === 'VERIFIED' ||
          ticket.status === 'IN_PROGRESS' ||
          ticket.status === 'IN_QA';
        if (wasCompletedOrInFlight) {
          ticket.activeLease = undefined;
          ticket.revisionInvalidated = true;
          ticket.status = downstreamIds.has(ticket.id) ? 'PENDING' : 'REOPENED';
          ticket.updatedAt = now;
          reopenedTicketIds.push(ticket.id);
        }
      }

      for (const ticket of nextTickets) {
        if (ticket.status === 'REOPENED' || ticket.status === 'READY') {
          const depsSatisfied = ticket.dependencies.every((depId) => {
            const dep = byId.get(depId);
            return dep !== undefined && isDependencySatisfied(dep.status);
          });
          if (!depsSatisfied) {
            ticket.status = 'PENDING';
            ticket.updatedAt = now;
          }
        }
      }
    }

    if (!anyMutation) {
      return {
        totalTickets: state.tickets.filter((t) => t.status !== 'WITHDRAWN').length,
        readyTickets: state.tickets.filter((t) => t.status === 'READY').map((t) => t.id),
        reopenedTicketIds: [],
        unchangedTicketIds,
        ticketsHash: computeTicketsHash(state.tickets),
        proposalInvalidated: false,
        invalidatedProposalRevision: null
      };
    }

    state.tickets = nextTickets;
    refreshReadyTickets(state);
    if (reopenedTicketIds.length > 0) {
      clearDeliveryEvidence(state);
      demoteVerifiedTickets(state, now);
    }
    const ticketsHash = computeTicketsHash(state.tickets);
    let invalidatedProposalRevision: number | null = null;
    const latestProposal = getLatestProposal(state);
    if (latestProposal && !latestProposal.invalidatedReason && latestProposal.ticketsHash !== ticketsHash) {
      const invalidated = invalidateLatestProposalIfDrifted(
        state,
        'Ticket scope changed after proposal creation.',
        now,
        'PLANNING'
      );
      invalidatedProposalRevision = invalidated.invalidatedRevision;
    }
    saveProjectState(paths, state);

    return {
      totalTickets: state.tickets.filter((t) => t.status !== 'WITHDRAWN').length,
      readyTickets: state.tickets.filter((t) => t.status === 'READY').map((t) => t.id),
      reopenedTicketIds,
      unchangedTicketIds,
      ticketsHash,
      proposalInvalidated: invalidatedProposalRevision !== null,
      invalidatedProposalRevision
    };
  });
  });
}

export function proposalCreate(input: ProposalCreateInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  assertNoSensitiveDataInToolInput(input, 'build proposal');

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    assertNotHeld(state, 'create a proposal', ['CHANGE_REVIEW']);
    assertNoAmbiguousRequirementIds(state, 'proposal creation');

    const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);
    state.config = effectiveConfig;

    if (state.assignmentType === 'full_build') {
      assertPlanReviewFresh(state, effectiveConfig);
    }

    const activeReqs = state.requirements.filter((r) => r.status === 'active');
    const activeTickets = state.tickets.filter((t) => t.status !== 'WITHDRAWN');
    if (activeTickets.length === 0) {
      throw new SecondnatureError('NO_TICKETS', 'At least one active ticket is required before creating a proposal.');
    }

    const coveredReqs = new Set<string>();
    for (const t of activeTickets) {
      for (const reqId of t.requirementIds) {
        coveredReqs.add(reqId);
      }
    }
    const uncoveredReqs = activeReqs.filter((r) => !coveredReqs.has(r.id)).map((r) => r.id);
    if (uncoveredReqs.length > 0) {
      throw new SecondnatureError(
        'UNCOVERED_REQUIREMENTS',
        'Every active requirement must be covered by at least one ticket before proposal creation.',
        { uncoveredReqs }
      );
    }

    if (state.hasUi && effectiveConfig.requireVisualPreview) {
      if (input.preview.kind !== 'interactive_ui') {
        throw new SecondnatureError(
          'VISUAL_PREVIEW_REQUIRED',
          'UI products require an interactive_ui preview before approval.'
        );
      }
      if (!input.preview.isolatedFromProduction) {
        throw new SecondnatureError(
          'PREVIEW_NOT_ISOLATED',
          'Preview must be isolated from production code and data.'
        );
      }
      if (!input.preview.simulationsLabeled) {
        throw new SecondnatureError(
          'SIMULATIONS_UNLABELED',
          'Preview simulations must be visibly labeled.'
        );
      }
    }

    const previewCandidate = resolvePreviewLocationCandidate(workspacePath, input.preview.location, input.preview.kind);
    assertValidPreviewLocationCandidate(input.preview.location, previewCandidate, 'PREVIEW_NOT_FOUND');
    const gitRoots = findContainingGitRoots(workspacePath);
    const realPreviewsDir = resolveRealOrNormalized(paths.previewsDir);
    if (input.preview.isolatedFromProduction && previewCandidate.isExplicitPath) {
      const realCandidate = resolveRealOrNormalized(previewCandidate.fsPath);
      const insideProtected = gitRoots.protectedRoots.some((root) => isPathInsideDir(realCandidate, root));
      if (insideProtected && !isPathInsideDir(realCandidate, realPreviewsDir)) {
        throw new SecondnatureError(
          'PREVIEW_NOT_ISOLATED',
          'Isolated preview location cannot reside inside the workspace source tree or containing Git worktree. Store preview files in previewsDir or outside the repository.',
          {
            location: input.preview.location,
            resolvedPath: realCandidate,
            previewsDir: paths.previewsDir
          }
        );
      }
    }

    const previewIsolationCheck: PreviewIsolationCheck | undefined = input.preview.isolatedFromProduction
      ? { protectedRoots: gitRoots.protectedRoots, allowedRoot: realPreviewsDir }
      : undefined;
    const computedPreview = computeLivePreviewHash(
      workspacePath,
      input.preview,
      effectiveConfig.structuralLimits.maxPreviewMb,
      'PREVIEW_NOT_FOUND',
      previewIsolationCheck
    );
    const suppliedHash = input.preview.contentHash?.trim().toLowerCase();
    if (
      suppliedHash !== undefined &&
      suppliedHash !== computedPreview.contentHash &&
      suppliedHash !== computedPreview.rawFileSha256
    ) {
      throw new SecondnatureError(
        'STALE_PREVIEW',
        'Supplied preview contentHash does not match the computed preview digest.',
        {
          location: input.preview.location,
          expectedContentHash: computedPreview.contentHash,
          receivedContentHash: input.preview.contentHash
        }
      );
    }
    const contentHash = computedPreview.contentHash;

    const now = new Date().toISOString();
    const preview: PreviewArtifact = {
      kind: input.preview.kind,
      location: input.preview.location,
      summary: input.preview.summary,
      journeys: input.preview.journeys,
      simulationsLabeled: input.preview.simulationsLabeled,
      isolatedFromProduction: input.preview.isolatedFromProduction,
      contentHash,
      verificationMode: computedPreview.verificationMode,
      ...(computedPreview.verificationNote ? { verificationNote: computedPreview.verificationNote } : {}),
      createdAt: now
    };

    const workflowMode = state.workflowMode ?? 'full';
    const reviewTopology = effectiveReviewTopology(state, 'build');
    const ticketQaMode = effectiveTicketQaMode(state);
    const briefHash = computeBriefHash(state);
    const planHash = computePlanReviewHash(state);
    const previewHash = canonicalHash(preview);
    const ticketsHash = computeTicketsHash(state.tickets);
    const proposalHash = canonicalHash({
      briefHash,
      planHash,
      previewHash,
      ticketsHash,
      scopeSummary: input.scopeSummary,
      exclusions: input.exclusions,
      risks: input.risks,
      structuralLimits: effectiveConfig.structuralLimits,
      commentPolicy: effectiveConfig.commentPolicy,
      testingTiming: effectiveConfig.testingTiming,
      requireIndependentPlans: effectiveConfig.requireIndependentPlans,
      requireVisualPreview: effectiveConfig.requireVisualPreview,
      workflowMode,
      reviewTopology,
      ticketQaMode
    });

    const revision = state.proposals.length + 1;
    const releasedLeases: string[] = [];
    const priorProposal = getLatestProposal(state);
    if (priorProposal) {
      if (!priorProposal.invalidatedReason) {
        priorProposal.invalidatedReason = `Superseded by proposal revision ${revision}.`;
      }
      priorProposal.approvedAt = undefined;
      priorProposal.supersededByRevision = revision;
      releasedLeases.push(...releaseAllActiveLeases(state, now));
      clearDeliveryEvidence(state);
      demoteVerifiedTickets(state, now);
    }

    const proposal: ProposalRecord = {
      revision,
      proposalHash,
      briefHash,
      planHash,
      previewHash,
      ticketsHash,
      scopeSummary: input.scopeSummary,
      exclusions: input.exclusions,
      risks: input.risks,
      structuralLimits: { ...effectiveConfig.structuralLimits },
      commentPolicy: effectiveConfig.commentPolicy,
      testingTiming: effectiveConfig.testingTiming,
      requireIndependentPlans: effectiveConfig.requireIndependentPlans,
      requireVisualPreview: effectiveConfig.requireVisualPreview,
      workflowMode,
      reviewTopology,
      ticketQaMode,
      createdAt: now
    };

    state.preview = preview;
    state.proposals.push(proposal);
    clearHoldState(state);
    state.phase = 'AWAITING_APPROVAL';
    saveProjectState(paths, state);

    return {
      revision,
      proposalHash,
      briefHash,
      ticketsHash,
      workflowMode,
      reviewTopology,
      ticketQaMode,
      previewVerificationMode: computedPreview.verificationMode,
      ...(computedPreview.verificationNote ? { previewVerificationNote: computedPreview.verificationNote } : {}),
      ...(releasedLeases.length > 0 ? { releasedLeases } : {}),
      phase: state.phase
    };
  });
  });
}

export function proposalApprove(input: ProposalApproveInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  assertNoSensitiveDataInToolInput(input, 'proposal approval payload');

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const latest = getLatestProposal(state);
    if (!latest) {
      throw new SecondnatureError('NO_PROPOSAL', 'No proposal exists to approve.');
    }
    if (latest.invalidatedReason) {
      throw new SecondnatureError('PROPOSAL_INVALIDATED', 'Latest proposal is invalidated; create a fresh proposal first.', {
        invalidatedReason: latest.invalidatedReason
      });
    }
    if (latest.proposalHash !== input.proposalHash) {
      throw new SecondnatureError(
        'STALE_PROPOSAL_HASH',
        'Approval hash does not match the current proposal revision.',
        { expected: latest.proposalHash, received: input.proposalHash }
      );
    }

    if (!input.approved) {
      assertNotHeld(state, 'withdraw or decline a proposal', ['CHANGE_REVIEW']);
      const now = new Date().toISOString();
      const wasApproved = Boolean(latest.approvedAt);
      latest.approvedAt = undefined;
      if (wasApproved) {
        latest.withdrawnAt = now;
      }
      latest.approvalNote =
        input.approvalNote ?? (wasApproved ? 'User withdrew approval.' : 'User declined or requested revisions.');
      const releasedLeases = releaseAllActiveLeases(state, now);
      if (wasApproved) {
        clearDeliveryEvidence(state);
        demoteVerifiedTickets(state, now);
      }
      const activeHold = getActiveHold(state);
      state.phase = activeHold ? activeHold.reason : 'AWAITING_APPROVAL';
      saveProjectState(paths, state);
      return {
        approved: false,
        withdrawn: wasApproved,
        releasedLeases,
        revision: latest.revision,
        phase: state.phase
      };
    }

    assertNotHeld(state, 'approve a proposal');
    assertNoAmbiguousRequirementIds(state, 'proposal approval');
    const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);
    state.config = effectiveConfig;
    assertProposalInputsFresh(workspacePath, state, latest, true, effectiveConfig);

    const byId = new Map(state.tickets.map((t) => [t.id, t]));
    const readyTickets = () =>
      state.tickets
        .filter(
          (t) =>
            (t.status === 'READY' || t.status === 'REOPENED') &&
            t.dependencies.every((depId) => {
              const dep = byId.get(depId);
              return dep !== undefined && isDependencySatisfied(dep.status);
            })
        )
        .map((t) => t.id);

    const alreadyApproved = Boolean(latest.approvedAt) && !latest.withdrawnAt;
    if (alreadyApproved && (input.approvalNote ?? undefined) === (latest.approvalNote ?? undefined)) {
      return {
        approved: true,
        deduplicated: true,
        revision: latest.revision,
        proposalHash: latest.proposalHash,
        phase: state.phase,
        readyTickets: readyTickets()
      };
    }

    if (!alreadyApproved) {
      latest.approvedAt = new Date().toISOString();
      latest.withdrawnAt = undefined;
    }
    latest.approvalNote = input.approvalNote;
    for (const ticket of state.tickets) {
      ticket.revisionInvalidated = false;
    }
    refreshReadyTickets(state);
    clearHoldState(state);
    if (
      !alreadyApproved ||
      state.phase === 'AWAITING_APPROVAL' ||
      state.phase === 'PREVIEW_READY' ||
      state.phase === 'CHANGE_REVIEW'
    ) {
      state.phase = 'IMPLEMENTING';
    }
    saveProjectState(paths, state);

    return {
      approved: true,
      revision: latest.revision,
      proposalHash: latest.proposalHash,
      phase: state.phase,
      readyTickets: readyTickets()
    };
  });
  });
}
