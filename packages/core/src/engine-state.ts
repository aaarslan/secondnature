import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  canonicalWorkerId,
  effectiveReviewTopology,
  effectiveTicketQaMode,
  evidenceFileKey
} from './evidence.js';
import { loadProjectConfig, mergeStructuralLimits } from './config.js';
import {
  findContainingGitRoots,
  hashWorkspacePathForDigest,
  isPathInsideDir,
  resolveRealOrNormalized,
  runWithGitContextCache,
  sha256Hex
} from './hygiene.js';
import type { ProjectStatusInput } from './engine-inputs.js';
import { assertNoSensitiveDataInToolInput } from './privacy.js';
import { computeLivePreviewHash, PreviewIsolationCheck } from './preview.js';
import { getProjectPaths, loadProjectState, ProjectPaths, withProjectLock } from './storage.js';
import {
  DeliveryManifest,
  HoldReason,
  PlanReview,
  ProjectConfig,
  ProjectHoldState,
  ProjectState,
  ProposalRecord,
  RequirementRecord,
  SealedPlan,
  SecondnatureError,
  StructuralLimits,
  TicketRecord,
  TicketStatus
} from './types.js';


export {
  canonicalWorkerId,
  collectCodeContributorWorkerIds,
  collectTicketQaWorkerIds,
  effectiveReviewTopology,
  effectiveTicketQaMode
} from './evidence.js';

export function canonicalHash(value: unknown): string {
  return sha256Hex(JSON.stringify(value));
}

export function normalizeWorkerId(raw: string, fieldName = 'workerId'): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new SecondnatureError('INVALID_WORKER_ID', `${fieldName} must be a non-empty, non-whitespace string.`);
  }
  return trimmed;
}

export function canonicalRequirementId(raw: string): string {
  return raw.trim().toLowerCase();
}

function assertWorkspaceDir(workspacePath: string): string {
  const resolved = path.resolve(workspacePath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new SecondnatureError('INVALID_WORKSPACE', 'Workspace path does not exist or is not a directory.', {
      workspacePath: resolved
    });
  }
  return fs.realpathSync(resolved);
}

export function withProjectContext<T>(
  input: ProjectStatusInput,
  run: (paths: ProjectPaths, workspacePath: string) => T
): T {
  return runWithGitContextCache(() => {
    const workspacePath = assertWorkspaceDir(input.workspacePath);
    return run(getProjectPaths(workspacePath, input.dataRoot), workspacePath);
  });
}

export function withLockedProject<T>(
  input: ProjectStatusInput,
  sensitiveInputLabel: string | null,
  run: (state: ProjectState, paths: ProjectPaths, workspacePath: string) => T
): T {
  return withProjectContext(input, (paths, workspacePath) => {
    if (sensitiveInputLabel !== null) assertNoSensitiveDataInToolInput(input, sensitiveInputLabel);
    return withProjectLock(paths, () => run(requireState(paths), paths, workspacePath));
  });
}

export function requireState(paths: ProjectPaths): ProjectState {
  const state = loadProjectState(paths);
  if (!state) {
    throw new SecondnatureError(
      'PROJECT_NOT_INITIALIZED',
      'No Secondnature project found for this workspace. Call sn_project_init first.',
      { tasksPath: paths.tasksPath }
    );
  }
  return state;
}

export function computeBriefHash(state: ProjectState): string {
  return canonicalHash({
    originalRequest: state.originalRequest,
    requirements: state.requirements.map((r) => ({
      id: r.id,
      text: r.text,
      status: r.status,
      revision: r.revision,
      acceptanceCriteria: r.acceptanceCriteria
    })),
    amendments: state.amendments.map((am) => ({
      id: am.id,
      summary: am.summary,
      verbatimText: am.verbatimText,
      affectedRequirementIds: [...am.affectedRequirementIds].sort()
    })),
    decisions: state.decisions
      .filter((d) => d.scope !== 'operational')
      .map((d) => ({
        id: d.id,
        question: d.question,
        chosen: d.chosen,
        decidedBy: d.decidedBy
      })),
    research: state.research
      .filter((f) => f.scope !== 'standalone')
      .map((f) => ({
        id: f.id,
        topic: f.topic,
        conclusion: f.conclusion
      }))
  });
}

export function computeConfigPolicyHash(config: ProjectConfig): string {
  return canonicalHash({
    commentPolicy: config.commentPolicy,
    testingTiming: config.testingTiming,
    requireIndependentPlans: config.requireIndependentPlans,
    requireVisualPreview: config.requireVisualPreview,
    structuralLimits: config.structuralLimits
  });
}

export function canonicalPlanReviewPayload(review: PlanReview): Record<string, unknown> {
  return {
    reviewerWorkerId: review.reviewerWorkerId,
    briefHash: review.briefHash,
    amendmentCountAtReview: review.amendmentCountAtReview,
    ...(review.planAHash !== undefined ? { planAHash: review.planAHash } : {}),
    ...(review.planBHash !== undefined ? { planBHash: review.planBHash } : {}),
    planningMode: review.planningMode,
    decision: review.decision,
    selectedTitle: review.selectedTitle,
    selectedArchitecture: review.selectedArchitecture,
    rationale: review.rationale,
    criteriaAssessment: review.criteriaAssessment,
    tradeOffs: review.tradeOffs
  };
}

export function computePlanReviewHash(state: ProjectState): string {
  if (state.planReview) {
    return canonicalHash(canonicalPlanReviewPayload(state.planReview));
  }
  if (!state.config.requireIndependentPlans) {
    return canonicalHash({
      mode: 'independent_plans_disabled',
      briefHash: computeBriefHash(state)
    });
  }
  return canonicalHash(null);
}

const HOLD_REASON_SET = new Set<HoldReason>([
  'PAUSED_USER',
  'BLOCKED_PERMISSION',
  'STOPPED_LIMIT',
  'CHANGE_REVIEW'
]);

export function getActiveHold(state: ProjectState): ProjectHoldState | undefined {
  if (state.holdState) {
    return state.holdState;
  }
  if (HOLD_REASON_SET.has(state.phase as HoldReason)) {
    return {
      reason: state.phase as HoldReason,
      setAt: state.updatedAt ?? state.createdAt,
      priorPhase: 'IMPLEMENTING'
    };
  }
  return undefined;
}

export function setHoldState(state: ProjectState, reason: HoldReason, now: string, note?: string): void {
  const existing = getActiveHold(state);
  const priorPhase =
    existing?.priorPhase ??
    (HOLD_REASON_SET.has(state.phase as HoldReason) ? 'IMPLEMENTING' : state.phase);
  state.holdState = {
    reason,
    setAt: now,
    ...(note ? { note } : {}),
    priorPhase
  };
  state.phase = reason;
}

export function clearHoldState(state: ProjectState): void {
  const prior = state.holdState?.priorPhase;
  state.holdState = undefined;
  if (HOLD_REASON_SET.has(state.phase as HoldReason)) {
    state.phase = prior && !HOLD_REASON_SET.has(prior as HoldReason) ? prior : 'IMPLEMENTING';
  }
}

export function assertNotHeld(
  state: ProjectState,
  operation: string,
  allowedReasons: readonly HoldReason[] = []
): void {
  const hold = getActiveHold(state);
  if (hold && !allowedReasons.includes(hold.reason)) {
    throw new SecondnatureError(
      'PROJECT_PAUSED_OR_BLOCKED',
      `Cannot ${operation} while project is held in ${hold.reason}. Complete the authorized recovery action first.`,
      {
        phase: hold.reason,
        holdReason: hold.reason,
        setAt: hold.setAt
      }
    );
  }
}

export function findDuplicateRequirementIds(requirements: RequirementRecord[]): string[] {
  const seen = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const req of requirements) {
    const key = canonicalRequirementId(req.id);
    const firstId = seen.get(key);
    if (firstId !== undefined) {
      duplicates.add(firstId);
      duplicates.add(req.id);
    } else {
      seen.set(key, req.id);
    }
  }
  return [...duplicates].sort();
}

export function assertNoAmbiguousRequirementIds(state: ProjectState, context: string): void {
  const duplicates = findDuplicateRequirementIds(state.requirements);
  if (duplicates.length > 0) {
    throw new SecondnatureError(
      'AMBIGUOUS_REQUIREMENT_IDS',
      `Duplicate requirement ID(s) detected in project records (${duplicates.join(', ')}) during ${context}. Reconcile duplicate IDs via sn_update_brief(reconcileDuplicateRequirementIds) before proceeding.`,
      { duplicateRequirementIds: duplicates }
    );
  }
}

export function mintRunId(): string {
  return `run_${crypto.randomBytes(8).toString('hex')}`;
}

export function mintManifestToken(
  scope: 'build' | 'standalone',
  runId: string,
  sequence: number,
  proposalHash: string | undefined,
  previewHash: string | undefined,
  workspaceDigest: string,
  artifactDigest: string
): string {
  const prefix = scope === 'standalone' ? 'smf_' : 'mf_';
  const nonce = crypto.randomBytes(12).toString('hex');
  return `${prefix}${sha256Hex(
    JSON.stringify({
      scope,
      runId,
      sequence,
      proposalHash: proposalHash ?? null,
      previewHash: previewHash ?? null,
      workspaceDigest,
      artifactDigest,
      nonce
    })
  ).slice(0, 32)}`;
}

export function normalizeArtifactKey(workspacePath: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
  const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
  return rel === '' ? '.' : rel.startsWith('..') || path.isAbsolute(rel) ? resolved : rel;
}

export function formatDeliveryManifestSummary(manifest: DeliveryManifest | undefined): Record<string, unknown> | null {
  if (!manifest) {
    return null;
  }
  return {
    manifestToken: manifest.manifestToken ?? null,
    runId: manifest.runId ?? null,
    revisionId: manifest.revisionId,
    gitHead: manifest.gitHead ?? null,
    changedFiles: [...manifest.changedFiles],
    artifactPaths: [...manifest.artifactPaths],
    environment: manifest.environment,
    proposalHash: manifest.proposalHash ?? null,
    workspaceDigest: manifest.workspaceDigest ?? null,
    artifactDigest: manifest.artifactDigest ?? null,
    recordedAt: manifest.recordedAt
  };
}

export function computeTicketsHash(tickets: TicketRecord[]): string {
  const active = tickets
    .filter((t) => t.status !== 'WITHDRAWN')
    .map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      discipline: t.discipline,
      requirementIds: [...t.requirementIds].sort(),
      isTechnicalDependency: t.isTechnicalDependency,
      technicalJustification: t.technicalJustification ?? '',
      dependencies: [...t.dependencies].sort(),
      ownedPaths: [...t.ownedPaths].sort(),
      interfaces: [...t.interfaces].sort(),
      acceptanceCriteria: t.acceptanceCriteria
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return canonicalHash(active);
}

export function isDependencySatisfied(status: TicketStatus): boolean {
  return status === 'ACCEPTED' || status === 'INTEGRATED' || status === 'VERIFIED';
}

export function dependenciesSatisfied(ticket: TicketRecord, byId: ReadonlyMap<string, TicketRecord>): boolean {
  return ticket.dependencies.every(id => {
    const dependency = byId.get(id);
    return dependency !== undefined && isDependencySatisfied(dependency.status);
  });
}

export function refreshReadyTickets(
  state: ProjectState,
  options: { byId?: ReadonlyMap<string, TicketRecord>; invalidatedAt?: string } = {}
): void {
  const byId = options.byId ?? new Map(state.tickets.map(ticket => [ticket.id, ticket]));
  for (const ticket of state.tickets) {
    if (ticket.status === 'PENDING') {
      if (dependenciesSatisfied(ticket, byId)) ticket.status = 'READY';
    } else if (
      options.invalidatedAt && (ticket.status === 'READY' || ticket.status === 'REOPENED') &&
      !dependenciesSatisfied(ticket, byId)
    ) {
      ticket.status = 'PENDING';
      ticket.updatedAt = options.invalidatedAt;
    }
  }
}

export function detectDependencyCycles(
  tickets: ReadonlyArray<Pick<TicketRecord, 'id' | 'dependencies' | 'status'>>
): string[] | undefined {
  const dependencies = new Map<string, string[]>();
  for (const ticket of tickets) {
    if (ticket.status !== 'WITHDRAWN') dependencies.set(ticket.id, ticket.dependencies);
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  for (const root of dependencies.keys()) {
    if (visited.has(root)) continue;
    const stack = [{ id: root, next: 0 }];
    visiting.add(root);
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const dependency = dependencies.get(frame.id)?.[frame.next++];
      if (dependency === undefined) {
        stack.pop();
        visiting.delete(frame.id);
        visited.add(frame.id);
      } else if (visiting.has(dependency)) {
        const start = stack.findIndex(entry => entry.id === dependency);
        return [...stack.slice(start).map(entry => entry.id), dependency];
      } else if (!visited.has(dependency)) {
        visiting.add(dependency);
        stack.push({ id: dependency, next: 0 });
      }
    }
  }
  return undefined;
}

export function findDownstreamDependentTickets(tickets: TicketRecord[], seedIds: Set<string>): Set<string> {
  const dependents = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const t of tickets) {
      if (t.status === 'WITHDRAWN' || seedIds.has(t.id) || dependents.has(t.id)) {
        continue;
      }
      if (t.dependencies.some((depId) => seedIds.has(depId) || dependents.has(depId))) {
        dependents.add(t.id);
        changed = true;
      }
    }
  }
  return dependents;
}

export function activeLeases(state: ProjectState): Array<{ ticketId: string; lease: NonNullable<TicketRecord['activeLease']>; expired: boolean }> {
  const now = Date.now();
  const result: Array<{ ticketId: string; lease: NonNullable<TicketRecord['activeLease']>; expired: boolean }> = [];
  for (const ticket of state.tickets) {
    if (ticket.activeLease) {
      const expiresAtMs = Date.parse(ticket.activeLease.expiresAt);
      result.push({
        ticketId: ticket.id,
        lease: ticket.activeLease,
        expired: Number.isFinite(expiresAtMs) && expiresAtMs <= now
      });
    }
  }
  return result;
}

export function getLatestProposal(state: ProjectState): ProposalRecord | undefined {
  return state.proposals[state.proposals.length - 1];
}


export function buildRecordPaths(paths: ProjectPaths): {
  brief: string;
  decisions: string;
  plan: string;
  tasks: string;
  receipt: string;
  previewsDir: string;
  visualQaDir: string;
} {
  return {
    brief: paths.briefPath,
    decisions: paths.decisionsPath,
    plan: paths.planPath,
    tasks: paths.tasksPath,
    receipt: paths.receiptPath,
    previewsDir: paths.previewsDir,
    visualQaDir: paths.visualQaDir
  };
}

export function buildUniqueIncomingRequirements(
  existing: RequirementRecord[],
  incoming: Array<{ id?: string; text: string; acceptanceCriteria?: string[] }>,
  now: string,
  skipExistingMatches: boolean
): RequirementRecord[] {
  const seenIncomingExplicit = new Set<string>();
  const reservedCanonical = new Set<string>(existing.map((r) => canonicalRequirementId(r.id)));

  for (const item of incoming) {
    if (item.id !== undefined) {
      const trimmed = item.id.trim();
      if (!trimmed) {
        throw new SecondnatureError('INVALID_REQUIREMENT_ID', 'Explicit requirement ID must be a non-empty string.');
      }
      const key = canonicalRequirementId(trimmed);
      if (seenIncomingExplicit.has(key)) {
        throw new SecondnatureError(
          'DUPLICATE_REQUIREMENT_ID',
          `Duplicate explicit requirement ID "${trimmed}" supplied in requirements list.`,
          { requirementId: trimmed }
        );
      }
      seenIncomingExplicit.add(key);
      reservedCanonical.add(key);
    }
  }

  let nextIndex = 1;
  const allocateId = (): string => {
    let id: string;
    do {
      id = `REQ-${String(nextIndex++).padStart(2, '0')}`;
    } while (reservedCanonical.has(canonicalRequirementId(id)));
    return id;
  };

  const created: RequirementRecord[] = [];
  for (const item of incoming) {
    const explicitId = item.id?.trim();
    if (skipExistingMatches) {
      if (explicitId !== undefined) {
        const explicitKey = canonicalRequirementId(explicitId);
        const conflicting = existing.find((r) => canonicalRequirementId(r.id) === explicitKey);
        if (conflicting) {
          if (conflicting.id !== explicitId || conflicting.text.trim() !== item.text.trim()) {
            throw new SecondnatureError(
              'DUPLICATE_REQUIREMENT_ID',
              `Explicit requirement ID "${explicitId}" conflicts with existing requirement "${conflicting.id}".`,
              { requirementId: explicitId, existingRequirementId: conflicting.id }
            );
          }
          continue;
        }
      }
      if (existing.some((r) => r.text.trim() === item.text.trim())) {
        continue;
      }
    }
    const id = explicitId ?? allocateId();
    created.push({
      id,
      text: item.text,
      status: 'active',
      revision: 1,
      source: 'original_request',
      acceptanceCriteria: item.acceptanceCriteria ?? [],
      createdAt: now,
      updatedAt: now
    });
  }

  return created;
}


export function demoteVerifiedTickets(state: ProjectState, now: string): void {
  for (const ticket of state.tickets) {
    if (ticket.status === 'VERIFIED') {
      ticket.status = 'INTEGRATED';
      ticket.updatedAt = now;
    }
  }
}

export function releaseAllActiveLeases(state: ProjectState, now: string): string[] {
  const released: string[] = [];
  for (const ticket of state.tickets) {
    if (ticket.activeLease) {
      released.push(ticket.activeLease.leaseId);
      ticket.activeLease = undefined;
      if (ticket.status === 'IN_PROGRESS') {
        ticket.status = 'REOPENED';
      }
      ticket.updatedAt = now;
    }
  }
  return released;
}

export function clearDeliveryEvidence(state: ProjectState): void {
  state.deliveryManifest = undefined;
  state.endOfPhaseTests = undefined;
  state.finalReviews = {};
  state.visualQa = undefined;
  state.targetedReopen = undefined;
}

export function invalidateLatestProposalIfDrifted(
  state: ProjectState,
  reason: string,
  now: string,
  preApprovalPhase?: 'CLARIFYING' | 'PLANNING'
): { invalidatedRevision: number | null; releasedLeases: string[] } {
  const latest = getLatestProposal(state);
  if (!latest || latest.invalidatedReason) {
    return { invalidatedRevision: null, releasedLeases: [] };
  }
  const wasApproved = Boolean(latest.approvedAt);
  latest.invalidatedReason = reason;
  latest.approvedAt = undefined;
  const releasedLeases = releaseAllActiveLeases(state, now);
  clearDeliveryEvidence(state);
  demoteVerifiedTickets(state, now);
  if (wasApproved) {
    setHoldState(state, 'CHANGE_REVIEW', now, reason);
  } else if (preApprovalPhase && !getActiveHold(state)) {
    state.phase = preApprovalPhase;
  }
  return { invalidatedRevision: latest.revision, releasedLeases };
}

export function computeLiveEffectiveConfig(
  workspacePath: string,
  state: ProjectState,
  overrides?: Partial<StructuralLimits>
): ProjectConfig {
  const loaded = loadProjectConfig(workspacePath);
  const latestProposal = getLatestProposal(state);
  const hasActiveProposal = Boolean(latestProposal && !latestProposal.invalidatedReason);
  const effectiveOverrides = overrides ?? state.limitOverrides;

  if (effectiveOverrides) {
    loaded.structuralLimits = mergeStructuralLimits(loaded.structuralLimits, effectiveOverrides);
  } else if (
    hasActiveProposal &&
    latestProposal?.approvedAt &&
    state.config.sourceHash === undefined &&
    !loaded.sourcePath &&
    !state.config.sourcePath
  ) {
    loaded.structuralLimits = mergeStructuralLimits(latestProposal.structuralLimits);
  }

  if (state.workflowMode === 'focused') {
    loaded.requireIndependentPlans = false;
    loaded.requireVisualPreview = false;
  }

  return loaded;
}

export function assertEvidenceFilesOutsidePreviewsDir(
  workspacePath: string,
  paths: ProjectPaths,
  rawPaths: string[] | undefined
): void {
  if (!rawPaths || rawPaths.length === 0) {
    return;
  }
  const realPreviewsDir = resolveRealOrNormalized(paths.previewsDir);
  for (const raw of rawPaths) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
    const realCandidate = resolveRealOrNormalized(resolved);
    if (isPathInsideDir(realCandidate, realPreviewsDir)) {
      throw new SecondnatureError(
        'EVIDENCE_INSIDE_PREVIEW_DIR',
        'Visual QA evidence files cannot reside inside the approved previewsDir because writing there invalidates the locked preview hash. Store captures in recordPaths.visualQaDir instead.',
        {
          path: trimmed,
          resolvedPath: realCandidate,
          previewsDir: paths.previewsDir,
          visualQaDir: paths.visualQaDir
        }
      );
    }
  }
}

export function captureEvidenceFileHashes(
  workspacePath: string,
  rawPaths: string[] | undefined
): Record<string, string> | undefined {
  if (!rawPaths || rawPaths.length === 0) {
    return undefined;
  }
  const hashes: Record<string, string> = {};
  for (const raw of rawPaths) {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new SecondnatureError('INVALID_EVIDENCE_FILE', 'Evidence file path must be a non-empty string.');
    }
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new SecondnatureError(
        'INVALID_EVIDENCE_FILE',
        `Referenced evidence file does not exist or is unreadable: "${trimmed}".`,
        { path: trimmed, resolvedPath: resolved }
      );
    }
    if (!stat.isFile()) {
      throw new SecondnatureError(
        'INVALID_EVIDENCE_FILE',
        `Referenced evidence path must be a regular file: "${trimmed}".`,
        { path: trimmed, resolvedPath: resolved }
      );
    }
    hashes[evidenceFileKey(workspacePath, resolved)] = hashWorkspacePathForDigest(resolved);
  }
  return hashes;
}

export function findDriftedEvidenceFiles(
  workspacePath: string,
  evidenceFileHashes: Record<string, string> | undefined
): string[] {
  if (!evidenceFileHashes) {
    return [];
  }
  const drifted: string[] = [];
  for (const [key, recordedHash] of Object.entries(evidenceFileHashes)) {
    const resolved = path.isAbsolute(key) ? path.resolve(key) : path.resolve(workspacePath, key);
    if (hashWorkspacePathForDigest(resolved) !== recordedHash) {
      drifted.push(key);
    }
  }
  return drifted.sort();
}

export function reloadEffectiveConfig(
  workspacePath: string,
  state: ProjectState,
  additionalOverrides?: Partial<StructuralLimits>
): {
  config: ProjectConfig;
  limitsChangedFromApprovedProposal: boolean;
  craftPolicyChangedFromApprovedProposal: boolean;
} {
  if (additionalOverrides) {
    state.limitOverrides = {
      ...(state.limitOverrides ?? {}),
      ...additionalOverrides
    };
  }
  const loaded = computeLiveEffectiveConfig(workspacePath, state);
  const latestProposal = getLatestProposal(state);
  const hasActiveProposal = Boolean(latestProposal && !latestProposal.invalidatedReason);

  const limitsChangedFromApprovedProposal = Boolean(
    hasActiveProposal &&
      latestProposal &&
      canonicalHash(loaded.structuralLimits) !== canonicalHash(latestProposal.structuralLimits)
  );
  const craftPolicyChangedFromApprovedProposal = Boolean(
    hasActiveProposal &&
      latestProposal &&
      ((latestProposal.commentPolicy !== undefined && loaded.commentPolicy !== latestProposal.commentPolicy) ||
        (latestProposal.testingTiming !== undefined && loaded.testingTiming !== latestProposal.testingTiming) ||
        (latestProposal.requireIndependentPlans !== undefined &&
          loaded.requireIndependentPlans !== latestProposal.requireIndependentPlans) ||
        (latestProposal.requireVisualPreview !== undefined &&
          loaded.requireVisualPreview !== latestProposal.requireVisualPreview))
  );

  return { config: loaded, limitsChangedFromApprovedProposal, craftPolicyChangedFromApprovedProposal };
}

export function hasNewerAmendmentAfterReview(state: ProjectState, review: PlanReview): string | undefined {
  if (review.amendmentCountAtReview !== undefined) {
    if (state.amendments.length > review.amendmentCountAtReview) {
      return state.amendments[state.amendments.length - 1]?.id;
    }
    return undefined;
  }
  const reviewMs = Date.parse(review.reviewedAt);
  const newer = state.amendments.find((am) => {
    const amMs = Date.parse(am.createdAt);
    return Number.isFinite(amMs) && Number.isFinite(reviewMs) && amMs > reviewMs;
  });
  return newer?.id;
}

export function hasNewerAmendmentAfterPlan(state: ProjectState, plan: SealedPlan): string | undefined {
  if (plan.amendmentCountAtSubmit !== undefined) {
    if (state.amendments.length > plan.amendmentCountAtSubmit) {
      return state.amendments[state.amendments.length - 1]?.id;
    }
    return undefined;
  }
  const submittedMs = Date.parse(plan.submittedAt);
  const newer = state.amendments.find((am) => {
    const amMs = Date.parse(am.createdAt);
    return Number.isFinite(amMs) && Number.isFinite(submittedMs) && amMs > submittedMs;
  });
  return newer?.id;
}

export function getPlanReviewFreshnessError(
  state: ProjectState,
  config: ProjectConfig = state.config
): { code: string; message: string; details?: Record<string, unknown> } | undefined {
  const currentBriefHash = computeBriefHash(state);
  const review = state.planReview;
  const planA = state.sealedPlans.A;
  const planB = state.sealedPlans.B;

  if (config.requireIndependentPlans) {
    if (!review || review.decision === 'reject_both') {
      return {
        code: 'PLAN_REVIEW_REQUIRED',
        message: 'A finalized Critic plan review is required before creating a build proposal.'
      };
    }
    if (review.decision === 'single_plan' || review.planningMode === 'single_plan') {
      return {
        code: 'INDEPENDENT_PLANS_REQUIRED',
        message:
          'Independent dual plans and a Critic review (select_A, select_B, or combine) are required when requireIndependentPlans is enabled.'
      };
    }
    if (review.briefHash !== currentBriefHash) {
      return {
        code: 'PLAN_REVIEW_STALE',
        message:
          'Architecture plan review was recorded against an older brief hash; submit fresh independent plans and Critic review (or explicitly reaffirm if no material amendment occurred).',
        details: { currentBriefHash, reviewedBriefHash: review.briefHash }
      };
    }
    if (!planA || !planB) {
      return {
        code: 'PLAN_REVIEW_STALE',
        message: 'Both sealed independent plans must be present and match the finalized Critic review.',
        details: { slotASubmitted: Boolean(planA), slotBSubmitted: Boolean(planB) }
      };
    }
    if (canonicalWorkerId(planA.workerId) === canonicalWorkerId(planB.workerId)) {
      return {
        code: 'PLANNER_NOT_INDEPENDENT',
        message: 'Planner A and Planner B must have distinct worker identities.'
      };
    }
    const reviewerKey = canonicalWorkerId(review.reviewerWorkerId);
    if (reviewerKey === canonicalWorkerId(planA.workerId) || reviewerKey === canonicalWorkerId(planB.workerId)) {
      return {
        code: 'CRITIC_NOT_INDEPENDENT',
        message: 'The plan critic must be distinct from both Planner A and Planner B.',
        details: { reviewerWorkerId: review.reviewerWorkerId }
      };
    }
    const currentPlanAHash = canonicalHash(planA);
    const currentPlanBHash = canonicalHash(planB);
    if (review.planAHash ? review.planAHash !== currentPlanAHash : planA.submittedAt > review.reviewedAt) {
      return {
        code: 'PLAN_REVIEW_STALE',
        message: 'Plan A was replaced after Critic review; run a fresh Critic review against the updated plan pair.',
        details: { expectedPlanAHash: review.planAHash ?? null, currentPlanAHash }
      };
    }
    if (review.planBHash ? review.planBHash !== currentPlanBHash : planB.submittedAt > review.reviewedAt) {
      return {
        code: 'PLAN_REVIEW_STALE',
        message: 'Plan B was replaced after Critic review; run a fresh Critic review against the updated plan pair.',
        details: { expectedPlanBHash: review.planBHash ?? null, currentPlanBHash }
      };
    }
    if (review.planningMode !== 'reaffirmed') {
      if (planA.briefHash !== currentBriefHash || planB.briefHash !== currentBriefHash) {
        return {
          code: 'PLAN_REVIEW_STALE',
          message: 'One or both sealed plans were written against an older brief hash; refresh plans and Critic review.',
          details: { currentBriefHash, planABriefHash: planA.briefHash, planBBriefHash: planB.briefHash }
        };
      }
    } else {
      const newerAmendmentId =
        hasNewerAmendmentAfterReview(state, review) ??
        hasNewerAmendmentAfterPlan(state, planA) ??
        hasNewerAmendmentAfterPlan(state, planB);
      if (newerAmendmentId) {
        return {
          code: 'PLAN_REVIEW_STALE',
          message: 'A material brief amendment occurred after planning; submit fresh plans and Critic review.',
          details: { amendmentId: newerAmendmentId }
        };
      }
    }
    return undefined;
  }

  if (!review || review.decision === 'reject_both') {
    return {
      code: 'PLAN_REVIEW_REQUIRED',
      message:
        'A recorded architecture plan (via sn_plan_finalize with action="record_review" and decision="single_plan" or selecting a submitted plan) is required before creating a proposal.'
    };
  }
  if (review.briefHash !== currentBriefHash) {
    return {
      code: 'PLAN_REVIEW_STALE',
      message: 'Recorded architecture plan belongs to an older brief hash; record a fresh plan review.',
      details: { currentBriefHash, reviewedBriefHash: review.briefHash }
    };
  }
  if (planA && (!review.planAHash || review.planAHash !== canonicalHash(planA))) {
    return {
      code: 'PLAN_REVIEW_STALE',
      message: 'Plan A was submitted or replaced after plan review; record a fresh plan review.'
    };
  }
  if (!planA && review.planAHash) {
    return {
      code: 'PLAN_REVIEW_STALE',
      message: 'Plan A referenced by the plan review is no longer present; record a fresh plan review.'
    };
  }
  if (planB && (!review.planBHash || review.planBHash !== canonicalHash(planB))) {
    return {
      code: 'PLAN_REVIEW_STALE',
      message: 'Plan B was submitted or replaced after plan review; record a fresh plan review.'
    };
  }
  if (!planB && review.planBHash) {
    return {
      code: 'PLAN_REVIEW_STALE',
      message: 'Plan B referenced by the plan review is no longer present; record a fresh plan review.'
    };
  }
  if (review.planningMode === 'reaffirmed') {
    const newerAmendmentId =
      hasNewerAmendmentAfterReview(state, review) ??
      (planA ? hasNewerAmendmentAfterPlan(state, planA) : undefined) ??
      (planB ? hasNewerAmendmentAfterPlan(state, planB) : undefined);
    if (newerAmendmentId) {
      return {
        code: 'PLAN_REVIEW_STALE',
        message: 'A material brief amendment occurred after planning; record a fresh plan review.',
        details: { amendmentId: newerAmendmentId }
      };
    }
  }
  return undefined;
}

export function assertPlanReviewFresh(state: ProjectState, config: ProjectConfig = state.config): void {
  const err = getPlanReviewFreshnessError(state, config);
  if (err) {
    throw new SecondnatureError(err.code, err.message, err.details);
  }
}

export interface ProposalDriftIssue {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export function collectProposalDriftIssues(
  workspacePath: string,
  state: ProjectState,
  proposal: ProposalRecord,
  effectiveConfig: ProjectConfig = state.config
): ProposalDriftIssue[] {
  const issues: ProposalDriftIssue[] = [];
  const currentBriefHash = computeBriefHash(state);
  if (currentBriefHash !== proposal.briefHash) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Project brief changed since this proposal was created; create and approve a fresh proposal.',
      details: { expectedBriefHash: proposal.briefHash, currentBriefHash }
    });
  }
  const currentPlanHash = computePlanReviewHash(state);
  if (currentPlanHash !== proposal.planHash) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Architecture plan review changed since this proposal was created; create and approve a fresh proposal.',
      details: { expectedPlanHash: proposal.planHash, currentPlanHash }
    });
  } else if (state.assignmentType === 'full_build' || state.planReview !== undefined) {
    const planFreshErr = getPlanReviewFreshnessError(state, effectiveConfig);
    if (planFreshErr) {
      issues.push({
        code: planFreshErr.code,
        message: planFreshErr.message,
        details: planFreshErr.details
      });
    }
  }
  const currentTicketsHash = computeTicketsHash(state.tickets);
  if (currentTicketsHash !== proposal.ticketsHash) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Ticket scope changed since this proposal was created; create and approve a fresh proposal.',
      details: { expectedTicketsHash: proposal.ticketsHash, currentTicketsHash }
    });
  }
  const currentLimitsHash = canonicalHash(effectiveConfig.structuralLimits);
  const proposalLimitsHash = canonicalHash(proposal.structuralLimits);
  if (currentLimitsHash !== proposalLimitsHash) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Structural limits changed since this proposal was approved; create and approve a fresh proposal.',
      details: {
        expectedStructuralLimits: proposal.structuralLimits,
        currentStructuralLimits: effectiveConfig.structuralLimits
      }
    });
  }
  if (
    (proposal.commentPolicy !== undefined && effectiveConfig.commentPolicy !== proposal.commentPolicy) ||
    (proposal.testingTiming !== undefined && effectiveConfig.testingTiming !== proposal.testingTiming) ||
    (proposal.requireIndependentPlans !== undefined &&
      effectiveConfig.requireIndependentPlans !== proposal.requireIndependentPlans) ||
    (proposal.requireVisualPreview !== undefined &&
      effectiveConfig.requireVisualPreview !== proposal.requireVisualPreview)
  ) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Engineering craft or workflow policy changed since this proposal was approved; create and approve a fresh proposal.',
      details: {
        expectedCommentPolicy: proposal.commentPolicy ?? null,
        currentCommentPolicy: effectiveConfig.commentPolicy,
        expectedTestingTiming: proposal.testingTiming ?? null,
        currentTestingTiming: effectiveConfig.testingTiming,
        expectedRequireIndependentPlans: proposal.requireIndependentPlans ?? null,
        currentRequireIndependentPlans: effectiveConfig.requireIndependentPlans,
        expectedRequireVisualPreview: proposal.requireVisualPreview ?? null,
        currentRequireVisualPreview: effectiveConfig.requireVisualPreview
      }
    });
  }
  const currentReviewTopology = effectiveReviewTopology(state, 'build');
  const currentTicketQaMode = effectiveTicketQaMode(state);
  if (proposal.reviewTopology !== undefined && proposal.reviewTopology !== currentReviewTopology) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Review topology changed since this proposal was created; create and approve a fresh proposal.',
      details: {
        expectedReviewTopology: proposal.reviewTopology,
        currentReviewTopology
      }
    });
  }
  if (proposal.ticketQaMode !== undefined && proposal.ticketQaMode !== currentTicketQaMode) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Ticket QA mode changed since this proposal was created; create and approve a fresh proposal.',
      details: {
        expectedTicketQaMode: proposal.ticketQaMode,
        currentTicketQaMode
      }
    });
  }
  if (state.preview) {
    const currentPreviewHash = canonicalHash(state.preview);
    if (currentPreviewHash !== proposal.previewHash) {
      issues.push({
        code: 'PROPOSAL_INVALIDATED',
        message: 'Preview metadata changed since this proposal was created; create and approve a fresh proposal.',
        details: { expectedPreviewHash: proposal.previewHash, currentPreviewHash }
      });
    } else {
      try {
        const isolationCheck: PreviewIsolationCheck | undefined = state.preview.isolatedFromProduction
          ? { protectedRoots: findContainingGitRoots(workspacePath).protectedRoots }
          : undefined;
        const livePreview = computeLivePreviewHash(
          workspacePath,
          state.preview,
          effectiveConfig.structuralLimits.maxPreviewMb,
          'PREVIEW_CHANGED',
          isolationCheck
        );
        if (livePreview.contentHash !== state.preview.contentHash) {
          issues.push({
            code: 'PREVIEW_CHANGED',
            message: 'Preview file contents changed since this proposal was created; create and approve a fresh proposal.',
            details: {
              location: state.preview.location,
              expectedContentHash: state.preview.contentHash,
              currentContentHash: livePreview.contentHash
            }
          });
        }
      } catch (error) {
        if (error instanceof SecondnatureError) {
          issues.push({
            code: error.code,
            message: error.message,
            details: error.details
          });
        } else {
          throw error;
        }
      }
    }
  }
  return issues;
}

export function assertProposalInputsFresh(
  workspacePath: string,
  state: ProjectState,
  proposal: ProposalRecord,
  effectiveConfig: ProjectConfig = state.config
): void {
  const issues = collectProposalDriftIssues(workspacePath, state, proposal, effectiveConfig);
  const first = issues[0];
  if (first) {
    throw new SecondnatureError(first.code, first.message, first.details);
  }
}

