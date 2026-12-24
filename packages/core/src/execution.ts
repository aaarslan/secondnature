import {
  execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  createPathOverlapCheck,
  isPathInsideDir,
  measureWorkspaceFootprint,
  resolveRealOrNormalized,
  runHygieneScan,
  sha256Hex,
  WorkspaceFootprint
} from './hygiene.js';
import { assertNoSensitiveDataInToolInput } from './privacy.js';
import { ProjectPaths,
  saveProjectState,
  withProjectLock } from './storage.js';
import { TicketClaimBatchInput,
  TicketClaimInput,
  TicketClaimItem,
  TicketTransitionInput } from './engine-inputs.js';
import {
  activeLeases,
  assertNotHeld,
  assertProposalInputsFresh,
  canonicalWorkerId,
  clearDeliveryEvidence,
  computeLiveEffectiveConfig,
  demoteVerifiedTickets,
  effectiveTicketQaMode,
  getActiveHold,
  getLatestProposal,
  isDependencySatisfied,
  normalizeWorkerId,
  refreshReadyTickets,
  requireState,
  setHoldState,
  withLockedProject,
  withProjectContext
} from './engine-state.js';
import {
  formatTargetedReopen,
  isFinalReviewPassing,
  isVisualQaPassing,
  roleMayWrite
} from './delivery-evaluation.js';
import {
  DEFAULT_STRUCTURAL_LIMITS,
  HARD_SAFETY_CEILINGS,
  ProjectConfig,
  ProjectState,
  ReopenScope,
  SecondnatureError,
  SnapshotDiffBase,
  TicketRecord,
  TicketStatus,
  VerificationGate
} from './types.js';

function resolveAndValidateWorktreePath(
  paths: ProjectPaths,
  rawWorktreePath: string
): { worktreePath: string; branchName?: string } {
  const realWorktree = resolveRealOrNormalized(rawWorktreePath);
  if (!fs.existsSync(realWorktree) || !fs.statSync(realWorktree).isDirectory()) {
    throw new SecondnatureError(
      'INVALID_WORKTREE_PATH',
      `worktreePath "${rawWorktreePath}" does not exist or is not a directory.`,
      { worktreePath: rawWorktreePath, resolvedPath: realWorktree }
    );
  }
  const realProjectDir = resolveRealOrNormalized(paths.projectDir);
  if (isPathInsideDir(realWorktree, realProjectDir) || isPathInsideDir(realProjectDir, realWorktree)) {
    throw new SecondnatureError(
      'UNSAFE_WORKTREE_PATH',
      `Refusing worktreePath "${realWorktree}" because it overlaps Secondnature private records at "${realProjectDir}".`,
      { worktreePath: realWorktree, projectDir: realProjectDir }
    );
  }
  if (paths.dataRoot) {
    const realDataRoot = resolveRealOrNormalized(paths.dataRoot);
    if (isPathInsideDir(realWorktree, realDataRoot)) {
      throw new SecondnatureError(
        'UNSAFE_WORKTREE_PATH',
        `Refusing worktreePath "${realWorktree}" because it is inside Secondnature dataRoot "${realDataRoot}".`,
        { worktreePath: realWorktree, dataRoot: realDataRoot }
      );
    }
  }
  let branchName: string | undefined;
  try {
    const out = execFileSync('git', ['-C', realWorktree, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1'
      },
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (out && out !== 'HEAD') {
      branchName = out;
    }
  } catch {}
  return { worktreePath: realWorktree, ...(branchName ? { branchName } : {}) };
}

function claimItems(input: TicketClaimInput | TicketClaimBatchInput): { batch: boolean; items: TicketClaimItem[] } {
  const record = input as unknown as Record<string, unknown>;
  const batch = record.claims !== undefined;
  const claims = batch ? record.claims : [input];
  const singleFields = ['ticketId', 'workerId', 'role', 'parentLeaseId', 'worktreePath'];
  if (!Array.isArray(claims) || claims.length === 0 || (batch && singleFields.some((key) => record[key] !== undefined))) {
    throw new SecondnatureError('INVALID_TICKET_CLAIM', 'Supply a non-empty claims array without single-claim fields.');
  }
  if (claims.length > HARD_SAFETY_CEILINGS.maxConcurrentWorkers) {
    throw new SecondnatureError('CONCURRENCY_LIMIT_EXCEEDED', 'Batch exceeds the maximum number of concurrent workers.');
  }
  const seen = new Set<string>();
  const items: TicketClaimItem[] = [];
  for (const item of claims) {
    const entry = item as Record<string, unknown> | null | undefined;
    if (
      !entry || typeof entry.ticketId !== 'string' || !entry.ticketId.trim() ||
      typeof entry.workerId !== 'string' || !['specialist', 'qa', 'integrator'].includes(entry.role as string) ||
      (entry.parentLeaseId !== undefined && (typeof entry.parentLeaseId !== 'string' || !entry.parentLeaseId.trim())) ||
      (entry.worktreePath !== undefined && (typeof entry.worktreePath !== 'string' || !entry.worktreePath.trim())) ||
      (batch && (entry.workspacePath !== undefined || entry.dataRoot !== undefined || entry.claims !== undefined))
    ) {
      throw new SecondnatureError('INVALID_TICKET_CLAIM', 'Each claim must specify one ticket, worker and valid role.');
    }
    if (seen.has(entry.ticketId)) {
      throw new SecondnatureError('DUPLICATE_TICKET_ID', 'A batch can claim each ticket only once.', { ticketId: entry.ticketId });
    }
    seen.add(entry.ticketId);
    items.push({
      ticketId: entry.ticketId,
      workerId: normalizeWorkerId(entry.workerId),
      role: entry.role as TicketClaimItem['role'],
      ...(entry.parentLeaseId !== undefined ? { parentLeaseId: entry.parentLeaseId as string } : {}),
      ...(entry.worktreePath !== undefined ? { worktreePath: entry.worktreePath as string } : {})
    });
  }
  return { batch, items };
}

function resolveClaim(
  input: TicketClaimItem,
  byId: Map<string, TicketRecord>,
  leases: ReturnType<typeof activeLeases>,
  maxDepth: number
) {
  const ticket = byId.get(input.ticketId);
  if (!ticket || ticket.status === 'WITHDRAWN') {
    throw new SecondnatureError('TICKET_NOT_FOUND', 'Ticket does not exist or has been withdrawn.', {
      ticketId: input.ticketId
    });
  }

  if (ticket.activeLease) {
    const leaseInfo = leases.find((l) => l.ticketId === ticket.id);
    if (leaseInfo?.expired) {
      throw new SecondnatureError(
        'EXPIRED_LEASE_NEEDS_RECONCILIATION',
        'Ticket has an expired lease from an interrupted run. Reconcile via sn_project_control(reconcileExpiredLeases=true) before claiming.',
        { leaseId: ticket.activeLease.leaseId, ticketId: ticket.id }
      );
    }
    throw new SecondnatureError('TICKET_ALREADY_LEASED', 'Ticket is already actively leased by another worker.', {
      leaseId: ticket.activeLease.leaseId,
      workerId: ticket.activeLease.workerId
    });
  }

  let depth = 1;
  if (input.parentLeaseId) {
    const parent = leases.find((l) => l.lease.leaseId === input.parentLeaseId);
    if (!parent) {
      throw new SecondnatureError('PARENT_LEASE_NOT_FOUND', 'parentLeaseId is not currently active.', {
        parentLeaseId: input.parentLeaseId
      });
    }
    if (parent.expired) {
      throw new SecondnatureError(
        'EXPIRED_LEASE_NEEDS_RECONCILIATION',
        'Parent lease has expired. Reconcile via sn_project_control(reconcileExpiredLeases=true) before delegating child work.',
        { parentLeaseId: input.parentLeaseId, ticketId: parent.ticketId }
      );
    }
    depth = parent.lease.depth + 1;
  }

  if (depth > maxDepth) {
    throw new SecondnatureError('DEPTH_LIMIT_EXCEEDED', 'Delegation depth exceeds configured structural limit.', {
      depth,
      maxDelegationDepth: maxDepth
    });
  }
  return { input, ticket, depth };
}

function assertClaimRole(
  state: ProjectState,
  ticket: TicketRecord,
  { role, workerId }: TicketClaimItem,
  byId: Map<string, TicketRecord>,
  effectiveConfig: ProjectConfig
): void {
  if (role === 'specialist') {
    if (ticket.status === 'ESCALATED') {
      throw new SecondnatureError(
        'TICKET_ESCALATED',
        'Ticket hit its bounded correction limit and is escalated for human/lead intervention.',
        {
          attemptCount: ticket.attemptCount,
          issueAttempts: ticket.issueAttempts ?? {},
          totalProjectReopens: state.totalProjectReopens ?? 0,
          maxProjectReopens:
            effectiveConfig.structuralLimits.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens
        }
      );
    }
    if (ticket.status !== 'READY' && ticket.status !== 'REJECTED' && ticket.status !== 'REOPENED') {
      throw new SecondnatureError(
        'TICKET_NOT_CLAIMABLE',
        `Specialist cannot claim ticket in status ${ticket.status}.`,
        { status: ticket.status }
      );
    }

    const unmetDeps = ticket.dependencies.filter((depId) => {
      const dep = byId.get(depId);
      return !dep || !isDependencySatisfied(dep.status);
    });
    if (unmetDeps.length > 0) {
      throw new SecondnatureError('UNMET_DEPENDENCIES', 'Prerequisite tickets are not yet accepted.', {
        unmetDeps
      });
    }
  } else if (role === 'qa') {
    if (ticket.status !== 'IN_QA') {
      throw new SecondnatureError('TICKET_NOT_IN_QA', `QA can only claim tickets in IN_QA (current: ${ticket.status}).`);
    }
    const workerKey = canonicalWorkerId(workerId);
    const ticketAuthorKeys = new Set(ticket.authorWorkerIds.map((id) => canonicalWorkerId(id)));
    const ticketIntegratorKeys = new Set((ticket.integratorWorkerIds ?? []).map((id) => canonicalWorkerId(id)));
    if (ticketAuthorKeys.has(workerKey) || ticketIntegratorKeys.has(workerKey)) {
      throw new SecondnatureError(
        'SELF_REVIEW_FORBIDDEN',
        'An implementing author or code-writing integrator cannot claim independent QA on their own ticket.',
        { ticketId: ticket.id, workerId }
      );
    }
  } else if (role === 'integrator') {
    const qaMode = effectiveTicketQaMode(state);
    const canClaim =
      qaMode === 'optional_single_ticket'
        ? ticket.status === 'ACCEPTED' || ticket.status === 'IN_QA'
        : ticket.status === 'ACCEPTED';
    if (!canClaim) {
      throw new SecondnatureError(
        'TICKET_NOT_ACCEPTED',
        qaMode === 'optional_single_ticket'
          ? `Integrator can only claim a single-ticket build in IN_QA or ACCEPTED status (current: ${ticket.status}).`
          : `Integrator can only claim tickets in ACCEPTED status (current: ${ticket.status}).`
      );
    }
  }
}

function claimTicketsLocked(
  workspacePath: string,
  paths: ProjectPaths,
  requests: TicketClaimItem[],
  footprint: WorkspaceFootprint
) {
  const state = requireState(paths);
  const activeHold = getActiveHold(state);
  const byId = new Map(state.tickets.map((t) => [t.id, t]));
  if (activeHold?.reason === 'STOPPED_LIMIT') {
    const requestedTicket = requests
      .filter((item) => item.role === 'specialist')
      .map((item) => byId.get(item.ticketId))
      .find((ticket) => ticket?.status === 'ESCALATED');
    if (requestedTicket) {
      const effectiveConfigForEsc = computeLiveEffectiveConfig(workspacePath, state);
      throw new SecondnatureError(
        'TICKET_ESCALATED',
        'Ticket hit its bounded correction limit and is escalated for human/lead intervention.',
        {
          holdReason: activeHold.reason,
          attemptCount: requestedTicket.attemptCount,
          issueAttempts: requestedTicket.issueAttempts ?? {},
          totalProjectReopens: state.totalProjectReopens ?? 0,
          maxProjectReopens:
            effectiveConfigForEsc.structuralLimits.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens
        }
      );
    }
  }
  assertNotHeld(state, 'claim tickets');

  if (state.phase === 'AWAITING_APPROVAL') {
    throw new SecondnatureError(
      'APPROVAL_REQUIRED',
      'Implementation and verification tickets cannot be claimed while awaiting proposal approval.'
    );
  }

  const latestProposal = getLatestProposal(state);
  if (!latestProposal || !latestProposal.approvedAt) {
    throw new SecondnatureError(
      'APPROVAL_REQUIRED',
      'Implementation and verification tickets cannot be claimed without an active approved proposal.'
    );
  }
  if (latestProposal.invalidatedReason) {
    throw new SecondnatureError(
      'PROPOSAL_INVALIDATED',
      'Active proposal is invalidated; create and approve a fresh proposal before claiming tickets.',
      { invalidatedReason: latestProposal.invalidatedReason }
    );
  }
  const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);
  assertProposalInputsFresh(workspacePath, state, latestProposal, effectiveConfig);

  const leases = activeLeases(state);
  const pending = requests.map((item) =>
    resolveClaim(item, byId, leases, effectiveConfig.structuralLimits.maxDelegationDepth)
  );
  if (leases.length + requests.length > effectiveConfig.structuralLimits.maxConcurrentWorkers) {
    throw new SecondnatureError(
      'CONCURRENCY_LIMIT_EXCEEDED',
      'Active concurrent worker limit reached.',
      {
        activeWorkers: leases.length,
        maxConcurrentWorkers: effectiveConfig.structuralLimits.maxConcurrentWorkers
      }
    );
  }

  const diskDeltaMb = Math.max(0, Math.round((footprint.diskUsageMb - state.baseline.diskUsageMb) * 100) / 100);
  if (footprint.duplicateRepoDirs.length > 0) {
    throw new SecondnatureError(
      'DUPLICATE_REPO_DETECTED',
      'Nested .git directory detected inside workspace. Remove duplicate clones before dispatching new work.',
      { duplicateRepoDirs: footprint.duplicateRepoDirs }
    );
  }
  if (diskDeltaMb > effectiveConfig.structuralLimits.maxDiskGrowthMb) {
    setHoldState(
      state,
      'STOPPED_LIMIT',
      new Date().toISOString(),
      `Workspace storage growth (${diskDeltaMb} MB) exceeded maxDiskGrowthMb (${effectiveConfig.structuralLimits.maxDiskGrowthMb} MB).`
    );
    saveProjectState(paths, state);
    throw new SecondnatureError(
      'DISK_LIMIT_EXCEEDED',
      'Workspace storage growth exceeds configured structural limit.',
      { diskDeltaMb, maxDiskGrowthMb: effectiveConfig.structuralLimits.maxDiskGrowthMb, holdReason: 'STOPPED_LIMIT' }
    );
  }

  const ready = pending.map(claim => {
    assertClaimRole(state, claim.ticket, claim.input, byId, effectiveConfig);
    const resolvedWorktree = claim.input.worktreePath === undefined
      ? undefined
      : resolveAndValidateWorktreePath(paths, claim.input.worktreePath);
    return { ...claim, resolvedWorktree };
  });
  const pathsOverlap = createPathOverlapCheck(workspacePath);
  function ownershipOverlaps(a: string, b: string, rootA?: string, rootB?: string): boolean {
    if (pathsOverlap(a, b)) return true;
    if (!rootA && !rootB) return false;
    return pathsOverlap(path.resolve(rootA ?? workspacePath, a), path.resolve(rootB ?? workspacePath, b));
  }

  const owners = leases.map(({ ticketId, lease }) => ({ ticketId, role: lease.role, worktreePath: lease.worktreePath }));
  for (const { input, ticket, resolvedWorktree } of ready) {
    const worktreePath = resolvedWorktree?.worktreePath;
    for (const active of owners) {
      if (!roleMayWrite(input.role) && !roleMayWrite(active.role)) {
        continue;
      }
      const other = byId.get(active.ticketId);
      if (!other) {
        continue;
      }
      for (const p1 of ticket.ownedPaths) {
        for (const p2 of other.ownedPaths) {
          if (ownershipOverlaps(p1, p2, worktreePath, active.worktreePath)) {
            throw new SecondnatureError(
              'OWNERSHIP_CONFLICT',
              'Ticket ownedPaths overlap with another actively leased ticket while a writing role is active.',
              {
                ticketId: ticket.id,
                conflictingTicketId: other.id,
                claimingRole: input.role,
                activeRole: active.role,
                pathA: p1,
                pathB: p2
              }
            );
          }
        }
      }
    }

    owners.push({ ticketId: ticket.id, role: input.role, worktreePath });
  }

  const nowMs = Date.now();
  const results = ready.map(({ input, ticket, depth, resolvedWorktree }) => {
    const { workerId } = input;
    const workerKey = canonicalWorkerId(workerId);
    if (input.role === 'specialist') {
      if (!ticket.authorWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.authorWorkerIds.push(workerId);
      }
      ticket.status = 'IN_PROGRESS';
      if (resolvedWorktree) {
        ticket.lastWorktreePath = resolvedWorktree.worktreePath;
        ticket.lastBranchName = resolvedWorktree.branchName;
      }
    } else if (input.role === 'integrator') {
      ticket.integratorWorkerIds = ticket.integratorWorkerIds ?? [];
      if (!ticket.integratorWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.integratorWorkerIds.push(workerId);
      }
    }

    const lease = {
      leaseId: `lease_${crypto.randomBytes(6).toString('hex')}`,
      workerId,
      role: input.role,
      ticketId: ticket.id,
      proposalHash: latestProposal.proposalHash,
      parentLeaseId: input.parentLeaseId,
      ...(resolvedWorktree ? { worktreePath: resolvedWorktree.worktreePath } : {}),
      ...(resolvedWorktree?.branchName ? { branchName: resolvedWorktree.branchName } : {}),
      depth,
      claimedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + effectiveConfig.structuralLimits.leaseTtlSeconds * 1000).toISOString()
    };

    ticket.activeLease = lease;
    ticket.updatedAt = lease.claimedAt;
    state.totalWorkersClaimed += 1;

    return {
      lease,
      ticket: {
        id: ticket.id,
        title: ticket.title,
        status: ticket.status,
        ownedPaths: ticket.ownedPaths,
        interfaces: ticket.interfaces,
        acceptanceCriteria: ticket.acceptanceCriteria,
        attemptCount: ticket.attemptCount,
        issueAttempts: ticket.issueAttempts ?? {},
        maxCorrectionAttempts: effectiveConfig.structuralLimits.maxCorrectionAttempts
      },
      craftPolicy: {
        profile: effectiveConfig.profile,
        commentPolicy: effectiveConfig.commentPolicy,
        testingTiming: effectiveConfig.testingTiming
      }
    };
  });
  saveProjectState(paths, state);
  return results;
}

type TicketClaimResult = ReturnType<typeof claimTicketsLocked>[number];

export function ticketClaim(input: TicketClaimBatchInput): { claims: TicketClaimResult[] };
export function ticketClaim(input: TicketClaimInput): TicketClaimResult;
export function ticketClaim(input: TicketClaimInput | TicketClaimBatchInput): Record<string, unknown> {
  return withProjectContext(input, (paths, workspacePath) => {
    assertNoSensitiveDataInToolInput(input, 'ticket claim');
    const { batch, items } = claimItems(input);
    const footprint = measureWorkspaceFootprint(workspacePath);
    const claims = withProjectLock(paths, () => claimTicketsLocked(workspacePath, paths, items, footprint));
    return batch ? { claims } : claims[0]!;
  });
}

type EscalationReason =
  | 'repeated_identical_failure'
  | 'max_correction_attempts_reached'
  | 'max_project_reopens_reached';

interface RecordedTicketFailure {
  status: TicketStatus;
  escalated: boolean;
  issueKey: string;
  perIssueAttempts: number;
  maxProjectReopens: number;
  escalationReason: EscalationReason | null;
}

function normalizeFailureText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function recordTicketFailure(
  state: ProjectState,
  ticket: TicketRecord,
  workerId: string,
  summary: string,
  evidence: string,
  now: string,
  nonEscalatedStatus: 'REOPENED' | 'REJECTED',
  issueId?: string,
  failureSignature?: string
): RecordedTicketFailure {
  const issueKey = (issueId?.trim() || failureSignature?.trim() || summary.trim()).toLowerCase();
  const normalizedSignature = normalizeFailureText(failureSignature?.trim() || summary);
  const fingerprint = sha256Hex(
    JSON.stringify([normalizedSignature, normalizeFailureText(summary), normalizeFailureText(evidence)])
  );
  ticket.issueAttempts = ticket.issueAttempts ?? {};
  state.totalProjectReopens = state.totalProjectReopens ?? 0;
  state.totalQaRejections = state.totalQaRejections ?? 0;

  const repeated = ticket.failureFingerprints.includes(fingerprint);
  ticket.failureFingerprints.push(fingerprint);

  const perIssueAttempts = (ticket.issueAttempts[issueKey] ?? 0) + 1;
  ticket.issueAttempts[issueKey] = perIssueAttempts;
  ticket.attemptCount += 1;
  if (nonEscalatedStatus === 'REOPENED') {
    state.totalProjectReopens += 1;
  } else {
    state.totalQaRejections += 1;
  }

  ticket.findings.push({
    id: `FND-${String(ticket.findings.length + 1).padStart(2, '0')}`,
    reviewerWorkerId: workerId,
    summary,
    evidence,
    fingerprint,
    createdAt: now
  });
  ticket.activeLease = undefined;

  const maxCorrectionAttempts = state.config.structuralLimits.maxCorrectionAttempts;
  const maxProjectReopens =
    state.config.structuralLimits.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens;

  let escalationReason: EscalationReason | null = null;
  if (repeated) {
    escalationReason = 'repeated_identical_failure';
  } else if (perIssueAttempts > maxCorrectionAttempts) {
    escalationReason = 'max_correction_attempts_reached';
  } else if (nonEscalatedStatus === 'REOPENED' && state.totalProjectReopens > maxProjectReopens) {
    escalationReason = 'max_project_reopens_reached';
  }

  const nextStatus: TicketStatus = escalationReason ? 'ESCALATED' : nonEscalatedStatus;
  ticket.status = nextStatus;
  if (escalationReason) {
    setHoldState(
      state,
      'STOPPED_LIMIT',
      now,
      `Ticket ${ticket.id} escalated (${escalationReason}); human approval via sn_project_control(unblockTicketId, humanApprovalNote) required.`
    );
  }

  return {
    status: nextStatus,
    escalated: escalationReason !== null,
    issueKey,
    perIssueAttempts,
    maxProjectReopens,
    escalationReason
  };
}

function buildFailureResponse(
  state: ProjectState,
  ticket: TicketRecord,
  failure: RecordedTicketFailure
): Record<string, unknown> {
  return {
    ticketId: ticket.id,
    status: failure.status,
    issueKey: failure.issueKey,
    perIssueAttempts: failure.perIssueAttempts,
    attemptCount: ticket.attemptCount,
    maxCorrectionAttempts: state.config.structuralLimits.maxCorrectionAttempts,
    totalProjectReopens: state.totalProjectReopens ?? 0,
    totalQaRejections: state.totalQaRejections ?? 0,
    maxProjectReopens: failure.maxProjectReopens,
    escalated: failure.escalated,
    stopReason: failure.escalationReason,
    reason: failure.escalationReason ?? undefined
  };
}

export function ticketTransition(input: TicketTransitionInput): Record<string, unknown> {
  return withLockedProject(input, 'ticket transition evidence', (state, paths, workspacePath) => {
    assertNotHeld(state, 'transition or reopen tickets');
    const workerId = normalizeWorkerId(input.workerId, 'workerId');
    const workerKey = canonicalWorkerId(workerId);

    const ticket = state.tickets.find((t) => t.id === input.ticketId);
    if (!ticket || ticket.status === 'WITHDRAWN') {
      throw new SecondnatureError('TICKET_NOT_FOUND', 'Ticket does not exist or has been withdrawn.', {
        ticketId: input.ticketId
      });
    }

    const now = new Date().toISOString();

    if (state.phase === 'AWAITING_APPROVAL') {
      throw new SecondnatureError(
        'APPROVAL_REQUIRED',
        'Tickets cannot transition while awaiting proposal approval.'
      );
    }

    const latestProposal = getLatestProposal(state);
    if (!latestProposal || !latestProposal.approvedAt) {
      throw new SecondnatureError(
        'APPROVAL_REQUIRED',
        'Tickets cannot transition without an active approved proposal.'
      );
    }
    if (latestProposal.invalidatedReason) {
      throw new SecondnatureError(
        'PROPOSAL_INVALIDATED',
        'Active proposal is invalidated; create and approve a fresh proposal before transitioning tickets.',
        { invalidatedReason: latestProposal.invalidatedReason }
      );
    }
    const effectiveConfig = computeLiveEffectiveConfig(workspacePath, state);
    assertProposalInputsFresh(workspacePath, state, latestProposal, effectiveConfig);

    if (input.targetStatus === 'REOPENED') {
      if (ticket.status !== 'INTEGRATED' && ticket.status !== 'VERIFIED' && ticket.status !== 'ACCEPTED') {
        throw new SecondnatureError(
          'INVALID_TRANSITION',
          `Only ACCEPTED, INTEGRATED, or VERIFIED tickets can be reopened (current: ${ticket.status}).`
        );
      }
      if (!input.summary?.trim() || !input.evidence?.trim()) {
        throw new SecondnatureError('MISSING_EVIDENCE', 'Reopening a ticket requires summary and concrete evidence.');
      }

      const reopenScope: ReopenScope = input.reopenScope ?? 'full';
      let computedTargetedPlan:
        | {
            priorManifestToken?: string;
            priorRevisionId?: string;
            priorWorkspaceDigest?: string;
            priorArtifactPaths?: string[];
            priorSnapshot?: SnapshotDiffBase;
            activeProposalHash?: string;
            activePreviewHash?: string;
            invalidatedSet: Set<VerificationGate>;
            invalidatedGates: VerificationGate[];
            reopenedTicketIds: string[];
          }
        | undefined;

      if (reopenScope === 'targeted') {
        const activeProposalHash =
          latestProposal && latestProposal.approvedAt && !latestProposal.invalidatedReason
            ? latestProposal.proposalHash
            : undefined;
        const activePreviewHash =
          latestProposal && latestProposal.approvedAt && !latestProposal.invalidatedReason
            ? latestProposal.previewHash
            : undefined;
        const chainingUnboundTargeted = Boolean(
          !state.deliveryManifest &&
            state.targetedReopen &&
            !state.targetedReopen.targetManifestToken &&
            !state.targetedReopen.consumedAt &&
            state.targetedReopen.proposalHash === activeProposalHash &&
            state.targetedReopen.previewHash === activePreviewHash
        );
        const priorManifestToken = chainingUnboundTargeted
          ? state.targetedReopen?.priorManifestToken
          : state.deliveryManifest?.manifestToken;
        const priorRevisionId = chainingUnboundTargeted
          ? state.targetedReopen?.priorRevisionId
          : state.deliveryManifest?.revisionId;
        const priorWorkspaceDigest = chainingUnboundTargeted
          ? state.targetedReopen?.priorWorkspaceDigest
          : state.deliveryManifest?.workspaceDigest;
        const priorArtifactPaths = chainingUnboundTargeted
          ? state.targetedReopen?.priorArtifactPaths
          : state.deliveryManifest?.artifactPaths;
        const priorSnapshot = chainingUnboundTargeted
          ? state.targetedReopen?.priorSnapshot
          : state.deliveryManifest?.snapshotDiffBase;
        const priorProposalMatches = chainingUnboundTargeted
          ? true
          : state.deliveryManifest?.proposalHash === activeProposalHash;
        const invalidatedSet = new Set<VerificationGate>(input.invalidateGates ?? []);
        if (chainingUnboundTargeted && state.targetedReopen) {
          for (const gate of state.targetedReopen.invalidatedGates) {
            invalidatedSet.add(gate);
          }
        }
        if (
          !priorProposalMatches ||
          !isFinalReviewPassing(
            state,
            state.finalReviews.maintainer,
            priorRevisionId,
            priorWorkspaceDigest,
            activeProposalHash,
            priorManifestToken
          )
        ) {
          invalidatedSet.add('maintainer');
        }
        if (
          !priorProposalMatches ||
          !isFinalReviewPassing(
            state,
            state.finalReviews.edge_cases,
            priorRevisionId,
            priorWorkspaceDigest,
            activeProposalHash,
            priorManifestToken
          )
        ) {
          invalidatedSet.add('edge_cases');
        }
        if (
          state.hasUi &&
          (!priorProposalMatches ||
            !isVisualQaPassing(
              state,
              state.visualQa,
              priorRevisionId,
              priorWorkspaceDigest,
              activeProposalHash,
              activePreviewHash,
              priorManifestToken
            ))
        ) {
          invalidatedSet.add('visual_qa');
        }
        const orderedGates: VerificationGate[] = ['maintainer', 'edge_cases', 'visual_qa'];
        const applicableGates: VerificationGate[] = state.hasUi
          ? ['maintainer', 'edge_cases', 'visual_qa']
          : ['maintainer', 'edge_cases'];
        const invalidatedGates = orderedGates.filter((gate) => invalidatedSet.has(gate));
        const effectiveInvalidatedGates = applicableGates.filter((gate) => invalidatedSet.has(gate));
        if (effectiveInvalidatedGates.length === 0) {
          throw new SecondnatureError(
            'INVALID_TARGETED_REOPEN',
            state.hasUi
              ? 'A targeted code reopen must invalidate at least one applicable final review or visual QA gate; provide non-empty invalidateGates or use reopenScope="full".'
              : 'A targeted code reopen on a non-UI project must invalidate at least one applicable final review gate (maintainer or edge_cases); visual_qa alone is not an applicable gate when hasUi is false.'
          );
        }
        const reopenedTicketSet = new Set<string>(
          chainingUnboundTargeted ? (state.targetedReopen?.reopenedTicketIds ?? []) : []
        );
        reopenedTicketSet.add(ticket.id);
        computedTargetedPlan = {
          priorManifestToken,
          priorRevisionId,
          priorWorkspaceDigest,
          priorArtifactPaths,
          priorSnapshot,
          activeProposalHash,
          activePreviewHash,
          invalidatedSet,
          invalidatedGates,
          reopenedTicketIds: [...reopenedTicketSet]
        };
      }

      const releasedSiblingLeases: Array<{ ticketId: string; leaseId: string }> = [];
      const holdsIntegratorLease =
        (ticket.activeLease?.role === 'integrator' && canonicalWorkerId(ticket.activeLease.workerId) === workerKey) ||
        state.tickets.some(
          (other) =>
            other.id !== ticket.id &&
            other.activeLease?.role === 'integrator' &&
            canonicalWorkerId(other.activeLease.workerId) === workerKey
        );
      if (holdsIntegratorLease) {
        for (const other of state.tickets) {
          if (
            other.id !== ticket.id &&
            other.activeLease &&
            other.activeLease.role === 'integrator' &&
            canonicalWorkerId(other.activeLease.workerId) === workerKey
          ) {
            releasedSiblingLeases.push({
              ticketId: other.id,
              leaseId: other.activeLease.leaseId
            });
            other.activeLease = undefined;
            other.updatedAt = now;
          }
        }
      }
      const failure = recordTicketFailure(
        state,
        ticket,
        workerId,
        input.summary,
        input.evidence,
        now,
        'REOPENED',
        input.issueId,
        input.failureSignature
      );
      if (reopenScope === 'targeted' && computedTargetedPlan) {
        state.deliveryManifest = undefined;
        state.endOfPhaseTests = undefined;
        if (computedTargetedPlan.invalidatedSet.has('maintainer')) {
          delete state.finalReviews.maintainer;
        }
        if (computedTargetedPlan.invalidatedSet.has('edge_cases')) {
          delete state.finalReviews.edge_cases;
        }
        if (computedTargetedPlan.invalidatedSet.has('visual_qa')) {
          state.visualQa = undefined;
        }
        state.targetedReopen = {
          priorManifestToken: computedTargetedPlan.priorManifestToken,
          priorRevisionId: computedTargetedPlan.priorRevisionId,
          priorWorkspaceDigest: computedTargetedPlan.priorWorkspaceDigest,
          ...(computedTargetedPlan.priorArtifactPaths
            ? { priorArtifactPaths: [...computedTargetedPlan.priorArtifactPaths] }
            : {}),
          ...(computedTargetedPlan.priorSnapshot ? { priorSnapshot: computedTargetedPlan.priorSnapshot } : {}),
          proposalHash: computedTargetedPlan.activeProposalHash,
          previewHash: computedTargetedPlan.activePreviewHash,
          invalidatedGates: computedTargetedPlan.invalidatedGates,
          reopenedTicketIds: computedTargetedPlan.reopenedTicketIds
        };
      } else {
        clearDeliveryEvidence(state);
      }
      demoteVerifiedTickets(state, now);
      if (!failure.escalated) {
        state.phase = 'IMPLEMENTING';
      }
      ticket.updatedAt = now;
      saveProjectState(paths, state);
      return {
        ...buildFailureResponse(state, ticket, failure),
        reopenScope,
        targetedReopen: formatTargetedReopen(state.targetedReopen),
        releasedSiblingLeases
      };
    }

    if (!ticket.activeLease || !input.leaseId || ticket.activeLease.leaseId !== input.leaseId) {
      throw new SecondnatureError('INVALID_LEASE', 'Active leaseId matching this ticket is required for transition.', {
        expectedLeaseId: ticket.activeLease?.leaseId ?? null,
        receivedLeaseId: input.leaseId ?? null
      });
    }
    if (canonicalWorkerId(ticket.activeLease.workerId) !== workerKey) {
      throw new SecondnatureError('LEASE_WORKER_MISMATCH', 'workerId does not match the active lease holder.');
    }
    const leaseExpiresMs = Date.parse(ticket.activeLease.expiresAt);
    if (Number.isFinite(leaseExpiresMs) && leaseExpiresMs <= Date.now()) {
      throw new SecondnatureError(
        'EXPIRED_LEASE_NEEDS_RECONCILIATION',
        'Active lease has expired; reconcile via sn_project_control(reconcileExpiredLeases=true) and reclaim before submitting.',
        { leaseId: ticket.activeLease.leaseId, ticketId: ticket.id }
      );
    }
    if (ticket.activeLease.proposalHash !== latestProposal.proposalHash) {
      throw new SecondnatureError(
        'STALE_LEASE_PROPOSAL',
        'Active lease belongs to an older or superseded proposal revision; reclaim against the current approved proposal.',
        {
          leaseId: ticket.activeLease.leaseId,
          leaseProposalHash: ticket.activeLease.proposalHash ?? null,
          currentProposalHash: latestProposal.proposalHash
        }
      );
    }

    if (input.targetStatus === 'IN_QA') {
      if (ticket.status !== 'IN_PROGRESS' || ticket.activeLease.role !== 'specialist') {
        throw new SecondnatureError('INVALID_TRANSITION', 'Only an IN_PROGRESS specialist lease can submit to IN_QA.');
      }
      const resolvedWorktree =
        input.worktreePath !== undefined ? resolveAndValidateWorktreePath(paths, input.worktreePath) : undefined;
      const scanRoot = resolvedWorktree?.worktreePath ?? ticket.activeLease.worktreePath ?? workspacePath;
      if (resolvedWorktree) {
        ticket.lastWorktreePath = resolvedWorktree.worktreePath;
        ticket.lastBranchName = resolvedWorktree.branchName;
      } else if (ticket.activeLease.worktreePath) {
        ticket.lastWorktreePath = ticket.activeLease.worktreePath;
        ticket.lastBranchName = ticket.activeLease.branchName;
      }
      const hygiene = runHygieneScan(
        scanRoot,
        state.baseline,
        effectiveConfig.commentPolicy,
        effectiveConfig.structuralLimits.maxDiskGrowthMb,
        ticket.ownedPaths,
        true
      );
      ticket.status = 'IN_QA';
      ticket.activeLease = undefined;
      ticket.updatedAt = now;
      saveProjectState(paths, state);
      return {
        ticketId: ticket.id,
        status: ticket.status,
        scannedPath: scanRoot,
        ...(ticket.lastWorktreePath ? { lastWorktreePath: ticket.lastWorktreePath } : {}),
        ...(ticket.lastBranchName ? { lastBranchName: ticket.lastBranchName } : {}),
        hygienePreview: hygiene
      };
    }

    if (input.targetStatus === 'ACCEPTED') {
      if (ticket.status !== 'IN_QA' || ticket.activeLease.role !== 'qa') {
        throw new SecondnatureError('INVALID_TRANSITION', 'Only an IN_QA independent QA lease can accept a ticket.');
      }
      const ticketAuthorKeys = new Set(ticket.authorWorkerIds.map((id) => canonicalWorkerId(id)));
      const ticketIntegratorKeys = new Set((ticket.integratorWorkerIds ?? []).map((id) => canonicalWorkerId(id)));
      if (ticketAuthorKeys.has(workerKey) || ticketIntegratorKeys.has(workerKey)) {
        throw new SecondnatureError(
          'SELF_REVIEW_FORBIDDEN',
          'Authors and code-writing integrators cannot accept their own ticket.'
        );
      }
      const checkout = input.worktreePath ?? ticket.activeLease.worktreePath;
      const scanRoot = checkout === undefined ? workspacePath : resolveAndValidateWorktreePath(paths, checkout).worktreePath;
      const hygiene = runHygieneScan(
        scanRoot,
        state.baseline,
        effectiveConfig.commentPolicy,
        effectiveConfig.structuralLimits.maxDiskGrowthMb,
        ticket.ownedPaths,
        true
      );
      if (effectiveConfig.commentPolicy === 'none' && hygiene.commentViolations.length > 0) {
        throw new SecondnatureError(
          'COMMENT_VIOLATIONS_PRESENT',
          'Cannot accept ticket while stray code comments remain in owned source files.',
          { violations: hygiene.commentViolations.slice(0, 20) }
        );
      }
      ticket.status = 'ACCEPTED';
      ticket.lastQaWorkerId = workerId;
      ticket.qaWorkerIds = ticket.qaWorkerIds ?? [];
      if (!ticket.qaWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.qaWorkerIds.push(workerId);
      }
      ticket.activeLease = undefined;
      ticket.updatedAt = now;
      refreshReadyTickets(state);
      saveProjectState(paths, state);
      return {
        ticketId: ticket.id,
        status: ticket.status,
        newlyReadyTickets: state.tickets.filter((t) => t.status === 'READY').map((t) => t.id)
      };
    }

    if (input.targetStatus === 'REJECTED') {
      if (ticket.status !== 'IN_QA' || ticket.activeLease.role !== 'qa') {
        throw new SecondnatureError('INVALID_TRANSITION', 'Only an IN_QA independent QA lease can reject a ticket.');
      }
      const ticketAuthorKeys = new Set(ticket.authorWorkerIds.map((id) => canonicalWorkerId(id)));
      const ticketIntegratorKeys = new Set((ticket.integratorWorkerIds ?? []).map((id) => canonicalWorkerId(id)));
      if (ticketAuthorKeys.has(workerKey) || ticketIntegratorKeys.has(workerKey)) {
        throw new SecondnatureError(
          'SELF_REVIEW_FORBIDDEN',
          'Authors and code-writing integrators cannot perform QA on their own ticket.'
        );
      }
      if (!input.summary?.trim() || !input.evidence?.trim()) {
        throw new SecondnatureError('MISSING_EVIDENCE', 'QA rejection requires summary and concrete evidence.');
      }

      ticket.lastQaWorkerId = workerId;
      ticket.qaWorkerIds = ticket.qaWorkerIds ?? [];
      if (!ticket.qaWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.qaWorkerIds.push(workerId);
      }
      const failure = recordTicketFailure(
        state,
        ticket,
        workerId,
        input.summary,
        input.evidence,
        now,
        'REJECTED',
        input.issueId,
        input.failureSignature
      );

      ticket.updatedAt = now;
      saveProjectState(paths, state);
      return buildFailureResponse(state, ticket, failure);
    }

    if (input.targetStatus === 'INTEGRATED') {
      const qaMode = effectiveTicketQaMode(state);
      const directSingleTicketQaBypass = qaMode === 'optional_single_ticket' && ticket.status === 'IN_QA';
      if (
        (ticket.status !== 'ACCEPTED' && !directSingleTicketQaBypass) ||
        ticket.activeLease.role !== 'integrator'
      ) {
        throw new SecondnatureError(
          'INVALID_TRANSITION',
          qaMode === 'optional_single_ticket'
            ? 'Only an IN_QA or ACCEPTED single-ticket build leased by an integrator can transition to INTEGRATED.'
            : 'Only an ACCEPTED ticket leased by an integrator can transition to INTEGRATED.'
        );
      }
      if (directSingleTicketQaBypass) {
        const hygiene = runHygieneScan(
          workspacePath,
          state.baseline,
          effectiveConfig.commentPolicy,
          effectiveConfig.structuralLimits.maxDiskGrowthMb,
          ticket.ownedPaths,
          true
        );
        if (effectiveConfig.commentPolicy === 'none' && hygiene.commentViolations.length > 0) {
          throw new SecondnatureError(
            'COMMENT_VIOLATIONS_PRESENT',
            'Cannot integrate ticket while stray code comments remain in owned source files.',
            { violations: hygiene.commentViolations.slice(0, 20) }
          );
        }
      }
      ticket.integratorWorkerIds = ticket.integratorWorkerIds ?? [];
      if (!ticket.integratorWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.integratorWorkerIds.push(workerId);
      }
      ticket.status = 'INTEGRATED';
      ticket.activeLease = undefined;
      ticket.lastWorktreePath = undefined;
      ticket.lastBranchName = undefined;
      ticket.updatedAt = now;

      const allIntegrated = state.tickets
        .filter((t) => t.status !== 'WITHDRAWN')
        .every((t) => t.status === 'INTEGRATED' || t.status === 'VERIFIED');
      state.phase = allIntegrated ? 'TESTING' : 'INTEGRATING';

      saveProjectState(paths, state);
      return {
        ticketId: ticket.id,
        status: ticket.status,
        projectPhase: state.phase,
        allTicketsIntegrated: allIntegrated
      };
    }

    throw new SecondnatureError('UNSUPPORTED_TRANSITION', `Unsupported target status: ${input.targetStatus}`);
  });
}

