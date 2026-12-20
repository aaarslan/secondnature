import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateBrowserFactFailures,
  isUnverifiedHostSurfaceValue,
  runAntiRewardHackingAudit
} from './audit.js';
import {
  assessRequirementCoverage,
  assessWorkerIndependence,
  canonicalWorkerId,
  collectCodeContributorWorkerIds,
  collectTicketQaWorkerIds,
  effectiveReviewTopology,
  effectiveTicketQaMode,
  IndependenceAssessment,
  reviewApproved,
  testReferenceError
} from './evidence.js';
import { loadProjectConfig, mergeStructuralLimits } from './config.js';
import {
  captureDeliverySnapshot,
  findContainingGitRoots,
  hashWorkspacePathForDigest,
  isPathInsideDir,
  measureWorkspaceFootprint,
  resolveRealOrNormalized,
  runHygieneScan,
  runStandaloneDiffHygieneScan,
  runWithGitContextCache,
  sha256Hex
} from './hygiene.js';
import { loadProjectState, ProjectPaths } from './storage.js';
import {
  CarryoverAudit,
  DEFAULT_STRUCTURAL_LIMITS,
  DeliveryManifest,
  DeliverySnapshot,
  FinalReviewEvidence,
  HoldReason,
  HygieneReport,
  PlanReview,
  PreviewArtifact,
  PreviewVerificationMode,
  ProjectConfig,
  ProjectHoldState,
  ProjectPhase,
  ProjectState,
  ProposalRecord,
  RequirementRecord,
  SealedPlan,
  SecondnatureError,
  StandaloneReviewState,
  StructuralLimits,
  TargetedReopenState,
  TicketRecord,
  TicketStatus,
  VerificationGate,
  VisualQaEvidence,
  VisualRubric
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

export function assertWorkspaceDir(workspacePath: string): string {
  const resolved = path.resolve(workspacePath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new SecondnatureError('INVALID_WORKSPACE', 'Workspace path does not exist or is not a directory.', {
      workspacePath: resolved
    });
  }
  return fs.realpathSync(resolved);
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

export const HOLD_REASON_SET = new Set<HoldReason>([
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
    if (seen.has(key)) {
      duplicates.add(seen.get(key) as string);
      if (req.id !== seen.get(key)) {
        duplicates.add(req.id);
      }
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

export function refreshReadyTickets(state: ProjectState): void {
  const byId = new Map<string, TicketRecord>();
  for (const ticket of state.tickets) {
    byId.set(ticket.id, ticket);
  }
  for (const ticket of state.tickets) {
    if (ticket.status !== 'PENDING') {
      continue;
    }
    const depsReady = ticket.dependencies.every((depId) => {
      const dep = byId.get(depId);
      return dep !== undefined && isDependencySatisfied(dep.status);
    });
    if (depsReady) {
      ticket.status = 'READY';
    }
  }
}

export function detectDependencyCycles(tickets: TicketRecord[]): string[] | undefined {
  const active = new Map<string, TicketRecord>();
  for (const t of tickets) {
    if (t.status !== 'WITHDRAWN') {
      active.set(t.id, t);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();

  function dfs(id: string, stack: string[]): string[] | undefined {
    if (visiting.has(id)) {
      const idx = stack.indexOf(id);
      return [...stack.slice(idx), id];
    }
    if (visited.has(id)) {
      return undefined;
    }
    visiting.add(id);
    const ticket = active.get(id);
    if (ticket) {
      for (const dep of ticket.dependencies) {
        const cycle = dfs(dep, [...stack, id]);
        if (cycle) {
          return cycle;
        }
      }
    }
    visiting.delete(id);
    visited.add(id);
    return undefined;
  }

  for (const id of active.keys()) {
    const cycle = dfs(id, []);
    if (cycle) {
      return cycle;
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

export function findAffectedTicketsTransitively(tickets: TicketRecord[], requirementIds: Set<string>): Set<string> {
  const affected = new Set<string>();
  for (const t of tickets) {
    if (t.status === 'WITHDRAWN') {
      continue;
    }
    if (t.requirementIds.some((reqId) => requirementIds.has(reqId))) {
      affected.add(t.id);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const t of tickets) {
      if (t.status === 'WITHDRAWN' || affected.has(t.id)) {
        continue;
      }
      if (t.dependencies.some((depId) => affected.has(depId))) {
        affected.add(t.id);
        changed = true;
      }
    }
  }
  return affected;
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

export interface PreviewIsolationCheck {
  protectedRoots: string[];
  allowedRoot?: string;
}

export function assertPreviewPathIsolated(
  resolvedReal: string,
  targetPath: string,
  isolationCheck?: PreviewIsolationCheck
): void {
  if (!isolationCheck) {
    return;
  }
  const insideProtected = isolationCheck.protectedRoots.some((root) => isPathInsideDir(resolvedReal, root));
  const insideAllowed = Boolean(
    isolationCheck.allowedRoot && isPathInsideDir(resolvedReal, isolationCheck.allowedRoot)
  );
  if (insideProtected && !insideAllowed) {
    throw new SecondnatureError(
      'PREVIEW_NOT_ISOLATED',
      'Isolated preview location or nested symbolic link cannot point inside the workspace source tree or containing Git worktree.',
      {
        targetPath,
        resolvedPath: resolvedReal
      }
    );
  }
}

export function hashFileOrDirectory(
  targetPath: string,
  maxMb: number,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED',
  isolationCheck?: PreviewIsolationCheck
): { hash: string; sizeMb: number; rawFileSha256?: string } {
  let rootLstat: fs.Stats;
  try {
    rootLstat = fs.lstatSync(targetPath);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    throw new SecondnatureError(
      missingCode,
      missingCode === 'PREVIEW_NOT_FOUND'
        ? `Preview file or directory is not accessible at the specified location (${err.code ?? err.message}).`
        : `Preview file or directory was removed or became unreadable since proposal creation (${err.code ?? err.message}).`,
      { targetPath, errno: err.code ?? null }
    );
  }

  let totalBytes = 0;
  let rawFileSha256: string | undefined;
  const parts: string[] = [];

  function walk(
    current: string,
    base: string,
    visitedDirs: Set<string>,
    dirDepth: number,
    symlinkDepth: number
  ): void {
    if (symlinkDepth > 40) {
      throw new SecondnatureError(missingCode, 'Symbolic link loop detected while reading preview.', {
        targetPath: current
      });
    }
    if (dirDepth > 256) {
      throw new SecondnatureError(missingCode, 'Preview directory nesting exceeds maximum traversal depth.', {
        targetPath: current
      });
    }
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(current);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      throw new SecondnatureError(
        missingCode,
        `Unable to inspect preview entry (${err.code ?? err.message}).`,
        { targetPath: current, errno: err.code ?? null }
      );
    }

    const rel = path.relative(base, current).replace(/\\/g, '/') || path.basename(current);
    if (lstat.isSymbolicLink()) {
      let linkTarget: string;
      let resolvedReal: string;
      try {
        linkTarget = fs.readlinkSync(current);
        fs.statSync(current);
        resolvedReal = fs.realpathSync(current);
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        throw new SecondnatureError(
          missingCode,
          `Preview contains a broken or unreadable symbolic link (${err.code ?? err.message}).`,
          { targetPath: current, errno: err.code ?? null }
        );
      }
      assertPreviewPathIsolated(resolvedReal, current, isolationCheck);
      parts.push(`${rel}:symlink:${linkTarget}`);
      walk(resolvedReal, base, new Set(visitedDirs), dirDepth, symlinkDepth + 1);
      return;
    }

    if (lstat.isFile()) {
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(current);
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        throw new SecondnatureError(
          missingCode,
          `Unable to read preview file bytes (${err.code ?? err.message}).`,
          { targetPath: current, errno: err.code ?? null }
        );
      }
      totalBytes += bytes.length;
      const digest = sha256Hex(bytes);
      if (current === targetPath) {
        rawFileSha256 = digest;
      }
      parts.push(`${rel}:file:${digest}`);
      return;
    }

    if (lstat.isDirectory()) {
      const realDir = fs.realpathSync(current);
      if (visitedDirs.has(realDir)) {
        throw new SecondnatureError(missingCode, 'Preview directory contains a cyclic symbolic link.', {
          targetPath: current
        });
      }
      const nextVisited = new Set(visitedDirs);
      nextVisited.add(realDir);
      let entries: string[];
      try {
        entries = fs.readdirSync(current).sort();
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        throw new SecondnatureError(
          missingCode,
          `Unable to read preview directory (${err.code ?? err.message}).`,
          { targetPath: current, errno: err.code ?? null }
        );
      }
      parts.push(`${rel}:dir`);
      for (const name of entries) {
        walk(path.join(current, name), base, nextVisited, dirDepth + 1, symlinkDepth);
      }
      return;
    }

    throw new SecondnatureError(missingCode, 'Preview location must be a readable file or directory.', {
      targetPath: current
    });
  }

  let effectiveStat: fs.Stats;
  try {
    effectiveStat = rootLstat.isSymbolicLink() ? fs.statSync(targetPath) : rootLstat;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    throw new SecondnatureError(
      missingCode,
      `Preview symbolic link target is broken or unreadable (${err.code ?? err.message}).`,
      { targetPath, errno: err.code ?? null }
    );
  }

  if (effectiveStat.isFile()) {
    walk(targetPath, path.dirname(targetPath), new Set(), 0, 0);
  } else if (effectiveStat.isDirectory()) {
    walk(targetPath, targetPath, new Set(), 0, 0);
  } else {
    throw new SecondnatureError(missingCode, 'Preview location must be a readable file or directory.', {
      targetPath
    });
  }

  const sizeMb = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
  if (sizeMb > maxMb) {
    throw new SecondnatureError('PREVIEW_TOO_LARGE', 'Preview artifact exceeds configured size limit.', {
      sizeMb,
      maxPreviewMb: maxMb,
      targetPath
    });
  }
  return { hash: sha256Hex(parts.join('\n')), sizeMb, ...(rawFileSha256 ? { rawFileSha256 } : {}) };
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

export function allocateNextRequirementIdFromSet(reservedCanonical: Set<string>): string {
  let idx = 1;
  while (reservedCanonical.has(canonicalRequirementId(`REQ-${String(idx).padStart(2, '0')}`))) {
    idx += 1;
  }
  const allocated = `REQ-${String(idx).padStart(2, '0')}`;
  reservedCanonical.add(canonicalRequirementId(allocated));
  return allocated;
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
    const id = explicitId ?? allocateNextRequirementIdFromSet(reservedCanonical);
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

export interface PreviewLocationCandidate {
  fsPath: string;
  isExplicitPath: boolean;
  isUrl: boolean;
  isForeignWindowsDrivePath: boolean;
  isInvalidFileUrl: boolean;
}

export function resolvePreviewLocationCandidate(
  workspacePath: string,
  location: string,
  kind?: PreviewArtifact['kind']
): PreviewLocationCandidate {
  const trimmed = location.trim();
  const isWindowsDrivePath = /^[A-Za-z]:[\\/]/.test(trimmed);
  const isForeignWindowsDrivePath = isWindowsDrivePath && process.platform !== 'win32';
  if (isForeignWindowsDrivePath) {
    return {
      fsPath: trimmed,
      isExplicitPath: true,
      isUrl: false,
      isForeignWindowsDrivePath: true,
      isInvalidFileUrl: false
    };
  }
  const isNativeAbsolute = path.isAbsolute(trimmed);
  if (!isWindowsDrivePath && !isNativeAbsolute) {
    if (/^https?:\/\//i.test(trimmed)) {
      return {
        fsPath: trimmed,
        isExplicitPath: false,
        isUrl: true,
        isForeignWindowsDrivePath: false,
        isInvalidFileUrl: false
      };
    }
    if (/^file:\/\//i.test(trimmed)) {
      try {
        return {
          fsPath: fileURLToPath(trimmed),
          isExplicitPath: true,
          isUrl: false,
          isForeignWindowsDrivePath: false,
          isInvalidFileUrl: false
        };
      } catch {
        return {
          fsPath: trimmed,
          isExplicitPath: true,
          isUrl: false,
          isForeignWindowsDrivePath: false,
          isInvalidFileUrl: true
        };
      }
    }
    if (/^(?:inline|chat):\/\//i.test(trimmed)) {
      return {
        fsPath: trimmed,
        isExplicitPath: false,
        isUrl: false,
        isForeignWindowsDrivePath: false,
        isInvalidFileUrl: false
      };
    }
  }
  const candidate = isNativeAbsolute ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
  let exists = false;
  try {
    fs.lstatSync(candidate);
    exists = true;
  } catch {}
  const extension = path.extname(trimmed);
  const mayBeDemoText = kind === 'nonvisual_demo' && /\s/.test(trimmed);
  const looksLikeBareFilename = mayBeDemoText
    ? /^\.html?$/i.test(extension)
    : /^\.[A-Za-z0-9_-]{1,12}$/.test(extension);
  const looksLikePath =
    isWindowsDrivePath ||
    isNativeAbsolute ||
    trimmed === '.' ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    looksLikeBareFilename;
  return {
    fsPath: candidate,
    isExplicitPath: exists || looksLikePath,
    isUrl: false,
    isForeignWindowsDrivePath: false,
    isInvalidFileUrl: false
  };
}

export function assertValidPreviewLocationCandidate(
  location: string,
  candidate: PreviewLocationCandidate,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED'
): void {
  if (candidate.isForeignWindowsDrivePath) {
    throw new SecondnatureError(
      'PREVIEW_NOT_ISOLATED',
      'Windows drive preview paths are not valid local filesystem paths on this non-Windows host; provide a native local preview path inside previewsDir.',
      {
        location,
        platform: process.platform
      }
    );
  }
  if (candidate.isInvalidFileUrl) {
    throw new SecondnatureError(
      missingCode,
      'Preview file:// URI is not a valid local file path on this host.',
      { location }
    );
  }
}

export function computeLivePreviewHash(
  workspacePath: string,
  preview: { location: string; summary: string; kind?: PreviewArtifact['kind'] },
  maxPreviewMb: number,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED',
  isolationCheck?: PreviewIsolationCheck
): {
  contentHash: string;
  rawFileSha256?: string;
  isFileBacked: boolean;
  verificationMode: PreviewVerificationMode;
  verificationNote?: string;
  resolvedPath?: string;
} {
  const candidate = resolvePreviewLocationCandidate(workspacePath, preview.location, preview.kind);
  assertValidPreviewLocationCandidate(preview.location, candidate, missingCode);
  if (candidate.isExplicitPath) {
    const checked = hashFileOrDirectory(candidate.fsPath, maxPreviewMb, missingCode, isolationCheck);
    return {
      contentHash: checked.hash,
      ...(checked.rawFileSha256 ? { rawFileSha256: checked.rawFileSha256 } : {}),
      isFileBacked: true,
      verificationMode: 'file_bytes',
      resolvedPath: candidate.fsPath
    };
  }
  if (candidate.isUrl) {
    return {
      contentHash: sha256Hex(`${preview.location}:${preview.summary}`),
      isFileBacked: false,
      verificationMode: 'url_metadata_only',
      verificationNote:
        'URL-only preview: secondnature-core hashes location and summary metadata only and does not fetch or verify live remote URL bytes.'
    };
  }
  return {
    contentHash: sha256Hex(`${preview.location}:${preview.summary}`),
    isFileBacked: false,
    verificationMode: 'inline_metadata_only',
    verificationNote:
      'Inline metadata-only preview: no local preview file bytes exist on disk to hash.'
  };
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
    const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
    const key = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : resolved;
    hashes[key] = hashWorkspacePathForDigest(resolved);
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
  checkPreviewDisk: boolean,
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
    } else if (checkPreviewDisk) {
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
  checkPreviewDisk: boolean,
  effectiveConfig: ProjectConfig = state.config
): void {
  const issues = collectProposalDriftIssues(workspacePath, state, proposal, checkPreviewDisk, effectiveConfig);
  const first = issues[0];
  if (first) {
    throw new SecondnatureError(first.code, first.message, first.details);
  }
}

export function computeCurrentHygieneReport(
  workspacePath: string,
  state: ProjectState,
  effectiveConfig: ProjectConfig,
  manifest: DeliveryManifest | undefined,
  extraHygieneFiles?: string[]
): HygieneReport {
  const hasExtraFiles = Boolean(extraHygieneFiles && extraHygieneFiles.length > 0);
  const sharedFootprint = hasExtraFiles ? measureWorkspaceFootprint(workspacePath) : undefined;
  const baseHygiene = runHygieneScan(
    workspacePath,
    state.baseline,
    effectiveConfig.commentPolicy,
    effectiveConfig.structuralLimits.maxDiskGrowthMb,
    undefined,
    state.baseline.isGitRepo,
    sharedFootprint
  );
  const antiRewardHacking = runAntiRewardHackingAudit(
    workspacePath,
    state.baseline,
    'build',
    manifest
  );
  if (!hasExtraFiles) {
    return {
      ...baseHygiene,
      antiRewardHacking,
      passed: baseHygiene.passed && antiRewardHacking.passed
    };
  }
  const extraHygiene = runHygieneScan(
    workspacePath,
    state.baseline,
    effectiveConfig.commentPolicy,
    effectiveConfig.structuralLimits.maxDiskGrowthMb,
    extraHygieneFiles,
    false,
    sharedFootprint
  );
  const violationMap = new Map<string, HygieneReport['commentViolations'][number]>();
  for (const v of [...baseHygiene.commentViolations, ...extraHygiene.commentViolations]) {
    violationMap.set(`${v.file}\0${v.line}\0${v.snippet}`, v);
  }
  const mergedViolations = [...violationMap.values()];
  return {
    scannedFiles: Math.max(baseHygiene.scannedFiles, extraHygiene.scannedFiles),
    commentViolations: mergedViolations,
    duplicateRepoDirs: baseHygiene.duplicateRepoDirs,
    diskDeltaMb: baseHygiene.diskDeltaMb,
    antiRewardHacking,
    passed:
      mergedViolations.length === 0 &&
      baseHygiene.duplicateRepoDirs.length === 0 &&
      baseHygiene.diskDeltaMb <= effectiveConfig.structuralLimits.maxDiskGrowthMb &&
      antiRewardHacking.passed,
    scannedAt: baseHygiene.scannedAt
  };
}

export function collectHygieneUnmetConditions(hygieneReport: HygieneReport, effectiveConfig: ProjectConfig): string[] {
  const unmet: string[] = [];
  if (hygieneReport.scanStatus === 'diff_unavailable') {
    unmet.push(
      hygieneReport.scanNote ?? 'Hygiene diff comparison could not be computed for the requested review scope.'
    );
  }
  if (effectiveConfig.commentPolicy === 'none' && hygieneReport.commentViolations.length > 0) {
    unmet.push(
      `Stray code comments detected in ${hygieneReport.commentViolations.length} location(s) under zero-comment policy.`
    );
  }
  if (hygieneReport.antiRewardHacking && !hygieneReport.antiRewardHacking.passed) {
    const blocking = hygieneReport.antiRewardHacking.findings.filter(
      (f) => f.severity === 'blocking' && !f.waived
    );
    const details = blocking
      .slice(0, 10)
      .map((f) => `${f.code}(${f.file}${f.line ? `:${f.line}` : ''})`)
      .join(', ');
    unmet.push(
      `Anti-reward-hacking diff audit found ${blocking.length} blocking issue(s): ${details}.`
    );
  }
  if (hygieneReport.duplicateRepoDirs.length > 0) {
    unmet.push(`Duplicate nested .git directories found: ${hygieneReport.duplicateRepoDirs.join(', ')}.`);
  }
  if (hygieneReport.diskDeltaMb > effectiveConfig.structuralLimits.maxDiskGrowthMb) {
    unmet.push(
      `Disk growth (${hygieneReport.diskDeltaMb} MB) exceeds limit (${effectiveConfig.structuralLimits.maxDiskGrowthMb} MB).`
    );
  }
  return unmet;
}

export function assertWorkspaceMatchesManifest(workspacePath: string, manifest: DeliveryManifest): DeliverySnapshot {
  const liveSnapshot = captureDeliverySnapshot(workspacePath, manifest.changedFiles, manifest.artifactPaths);
  if (liveSnapshot.artifactIssues.length > 0) {
    throw new SecondnatureError(
      'WORKSPACE_DRIFT',
      `Declared delivery artifact(s) are missing or unreadable since deliveryManifest was recorded: ${liveSnapshot.artifactIssues.map((i) => `${i.path} (${i.reason})`).join('; ')}.`,
      {
        revisionId: manifest.revisionId,
        artifactIssues: liveSnapshot.artifactIssues
      }
    );
  }
  if (manifest.workspaceDigest && liveSnapshot.digest !== manifest.workspaceDigest) {
    throw new SecondnatureError(
      'WORKSPACE_DRIFT',
      'Workspace files or delivery artifacts changed since deliveryManifest was recorded. Record a fresh deliveryManifest and rerun verification.',
      {
        revisionId: manifest.revisionId,
        recordedDigest: manifest.workspaceDigest,
        currentDigest: liveSnapshot.digest,
        recordedGitHead: manifest.gitHead ?? null,
        currentGitHead: liveSnapshot.gitHead ?? null,
        dirty: liveSnapshot.dirty,
        dirtyPaths: liveSnapshot.dirtyPaths
      }
    );
  }
  return liveSnapshot;
}

export function isUnverifiedVisualSurface(surface: string): boolean {
  return /\bunverified_visual\b/i.test(surface.trim());
}

export function getFailedVisualRubricDimensions(rubric: VisualRubric): string[] {
  return Object.entries(rubric)
    .filter(([, ok]) => !ok)
    .map(([dim]) => dim);
}

export interface DeliveryEligibilityAssessment {
  eligible: boolean;
  workerIndependence: IndependenceAssessment;
  testsBound: boolean;
  testsEvidenceFilesValid: boolean;
  testsPassed: boolean;
  unmetConditions: string[];
  workspaceMatchesManifest: boolean | null;
  currentWorkspace: Record<string, unknown> | null;
  snapshotError?: string;
}

export function assessDeliveryEligibility(
  workspacePath: string,
  state: ProjectState,
  effectiveConfig: ProjectConfig = state.config,
  options?: {
    evidenceValidCache?: Map<Record<string, string>, boolean>;
    proposalDrift?: ProposalDriftIssue[];
  }
): DeliveryEligibilityAssessment {
  const unmetConditions: string[] = [];
  const activeHold = getActiveHold(state);
  if (activeHold) {
    unmetConditions.push(
      `Project is currently held in ${activeHold.reason}; complete the authorized recovery action before verifying delivery.`
    );
  }

  const duplicateReqIds = findDuplicateRequirementIds(state.requirements);
  if (duplicateReqIds.length > 0) {
    unmetConditions.push(
      `Ambiguous duplicate requirement ID(s) detected in project records (${duplicateReqIds.join(', ')}); reconcile duplicate IDs via sn_update_brief before delivery can be verified.`
    );
  }

  const latestProposal = getLatestProposal(state);
  const proposalRequired = state.assignmentType === 'full_build' || state.proposals.length > 0;
  let activeProposalHash: string | undefined;
  let activePreviewHash: string | undefined;

  if (proposalRequired) {
    if (!latestProposal || !latestProposal.approvedAt || latestProposal.invalidatedReason) {
      unmetConditions.push('Active approved proposal is missing or invalidated.');
    } else {
      activeProposalHash = latestProposal.proposalHash;
      activePreviewHash = latestProposal.previewHash;
      const proposalDriftIssues =
        options?.proposalDrift ??
        collectProposalDriftIssues(workspacePath, state, latestProposal, true, effectiveConfig);
      for (const issue of proposalDriftIssues) {
        unmetConditions.push(issue.message);
      }
    }
  }

  const nonWithdrawn = state.tickets.filter((t) => t.status !== 'WITHDRAWN');
  const unfinished = nonWithdrawn.filter((t) => t.status !== 'INTEGRATED' && t.status !== 'VERIFIED');
  if (nonWithdrawn.length === 0) {
    unmetConditions.push('No tickets exist for this build.');
  }
  if (unfinished.length > 0) {
    unmetConditions.push(
      `Unfinished tickets remain: ${unfinished.map((t) => `${t.id}(${t.status})`).join(', ')}.`
    );
  }

  const activeReqs = state.requirements.filter((r) => r.status === 'active');
  const integratedReqs = new Set<string>();
  for (const t of nonWithdrawn) {
    if (t.status === 'INTEGRATED' || t.status === 'VERIFIED') {
      for (const reqId of t.requirementIds) {
        integratedReqs.add(reqId);
      }
    }
  }
  const missingReqTickets = activeReqs.filter((r) => !integratedReqs.has(r.id)).map((r) => r.id);
  if (missingReqTickets.length > 0) {
    unmetConditions.push(`Active requirements without integrated tickets: ${missingReqTickets.join(', ')}.`);
  }

  const leases = activeLeases(state);
  if (leases.length > 0) {
    unmetConditions.push(`Active worker leases still open: ${leases.map((l) => l.lease.leaseId).join(', ')}.`);
  }

  const manifest = state.deliveryManifest;
  let currentWorkspace: Record<string, unknown> | null = null;
  let workspaceMatchesManifest: boolean | null = null;
  let snapshotError: string | undefined;

  const acceptedReviews: ProjectState['finalReviews'] = {};
  let acceptedVisual: VisualQaEvidence | undefined;
  let acceptedTests: ProjectState['endOfPhaseTests'];
  let testsBound = false;
  let testsEvidenceFilesValid = true;
  let testsPassed = false;

  if (!manifest) {
    unmetConditions.push('Delivery manifest has not been recorded.');
  } else {
    if (!manifest.manifestToken) {
      unmetConditions.push(
        'Delivery manifest is missing an immutable manifestToken binding (legacy record); record a fresh deliveryManifest and re-verify.'
      );
    }
    if (proposalRequired && (!manifest.proposalHash || manifest.proposalHash !== activeProposalHash)) {
      unmetConditions.push(
        manifest.proposalHash
          ? 'Delivery manifest belongs to an older or superseded proposal revision; record a fresh deliveryManifest.'
          : 'Delivery manifest is missing proposal binding (legacy record); record a fresh deliveryManifest and re-verify.'
      );
    }

    let liveSnapshot: DeliverySnapshot | undefined;
    try {
      liveSnapshot = captureDeliverySnapshot(workspacePath, manifest.changedFiles, manifest.artifactPaths);
    } catch (error) {
      snapshotError = error instanceof Error ? error.message : String(error);
      workspaceMatchesManifest = false;
      currentWorkspace = {
        matchesManifest: false,
        recordedDigest: manifest.workspaceDigest ?? null,
        currentDigest: null,
        recordedGitHead: manifest.gitHead ?? null,
        currentGitHead: null,
        dirty: false,
        dirtyPaths: [],
        snapshotError
      };
      unmetConditions.push(`Unable to verify live workspace snapshot: ${snapshotError}`);
    }

    if (liveSnapshot) {
      const legacyMissingArtifact =
        manifest.artifactPaths.length > 0 &&
        manifest.artifactHashes !== undefined &&
        Object.values(manifest.artifactHashes).some(
          (val) => val === 'missing' || val.startsWith('invalid:')
        );
      const artifactsValid = liveSnapshot.artifactIssues.length === 0 && !legacyMissingArtifact;
      const digestMatches = Boolean(
        manifest.workspaceDigest &&
          liveSnapshot.digest === manifest.workspaceDigest &&
          artifactsValid
      );
      workspaceMatchesManifest = digestMatches;
      currentWorkspace = {
        matchesManifest: digestMatches,
        recordedDigest: manifest.workspaceDigest ?? null,
        currentDigest: liveSnapshot.digest,
        recordedGitHead: manifest.gitHead ?? null,
        currentGitHead: liveSnapshot.gitHead ?? null,
        dirty: liveSnapshot.dirty,
        dirtyPaths: liveSnapshot.dirtyPaths,
        artifactIssues: liveSnapshot.artifactIssues
      };

      if (!manifest.workspaceDigest) {
        unmetConditions.push('Delivery manifest is missing a workspace content digest; record a fresh deliveryManifest.');
      } else {
        if (liveSnapshot.artifactIssues.length > 0) {
          unmetConditions.push(
            `Declared delivery artifact(s) missing or unreadable: ${liveSnapshot.artifactIssues.map((i) => `${i.path} (${i.reason})`).join('; ')}.`
          );
        } else if (legacyMissingArtifact) {
          unmetConditions.push(
            'Delivery manifest recorded missing or invalid artifacts; rebuild deliverables and record a fresh deliveryManifest.'
          );
        }
        if (liveSnapshot.digest !== manifest.workspaceDigest) {
          if (manifest.isGitRepo && manifest.gitHead && liveSnapshot.gitHead && manifest.gitHead !== liveSnapshot.gitHead) {
            unmetConditions.push(
              `Git HEAD moved since deliveryManifest was recorded (recorded ${manifest.gitHead.slice(0, 12)}, current ${liveSnapshot.gitHead.slice(0, 12)}).`
            );
          }
          if (liveSnapshot.dirty) {
            unmetConditions.push(
              `Uncommitted workspace changes detected after deliveryManifest (${liveSnapshot.dirtyPaths.slice(0, 8).join(', ')}).`
            );
          }
          if (manifest.artifactDigest && liveSnapshot.artifactDigest !== manifest.artifactDigest) {
            unmetConditions.push('Declared delivery artifacts changed since deliveryManifest was recorded.');
          }
          unmetConditions.push(
            'Workspace content digest no longer matches the recorded deliveryManifest; record a fresh manifest and rerun verification.'
          );
        }
      }
    }

    const tests = state.endOfPhaseTests;
    if (
      !tests ||
      !manifest.manifestToken ||
      tests.manifestToken !== manifest.manifestToken ||
      tests.revisionId !== manifest.revisionId ||
      !manifest.workspaceDigest ||
      tests.workspaceDigest !== manifest.workspaceDigest ||
      (proposalRequired && (!tests.proposalHash || tests.proposalHash !== activeProposalHash))
    ) {
      unmetConditions.push('End-of-phase high-value tests have not been recorded for the delivered revision.');
    } else {
      acceptedTests = tests;
      const referenceError = testReferenceError(activeReqs, tests.suites);
      testsBound = !referenceError;
      if (referenceError) {
        unmetConditions.push(referenceError.message);
      }
      const driftedTestEvidence = findDriftedEvidenceFiles(workspacePath, tests.evidenceFileHashes);
      testsEvidenceFilesValid = driftedTestEvidence.length === 0;
      if (driftedTestEvidence.length > 0) {
        unmetConditions.push(
          `Referenced end-of-phase test evidence file(s) changed or are missing: ${driftedTestEvidence.join(', ')}.`
        );
      }
      const coverage = assessRequirementCoverage(
        activeReqs,
        tests.suites,
        'current',
        Boolean(state.strictCriterionCoverage)
      );
      const untestedReqs = coverage.filter(row => row.testStatus !== 'passed').map(row => row.id);
      const receiptFailed = Boolean(tests.parsedReceipt && !tests.parsedReceipt.parsedPassed);
      const failed =
        tests.suites.some(suite => !suite.passed) || receiptFailed || (!tests.passed && !untestedReqs.length);
      testsPassed = testsBound && testsEvidenceFilesValid && !failed && !untestedReqs.length;
      if (receiptFailed) {
        unmetConditions.push(
          `Attached test receipt did not pass (exitCode=${tests.parsedReceipt?.exitCode}, total=${tests.parsedReceipt?.totalTests}, failed=${tests.parsedReceipt?.failedTests}).`
        );
      } else if (failed) {
        unmetConditions.push('End-of-phase tests did not pass.');
      }
      if (untestedReqs.length > 0) {
        unmetConditions.push(
          state.strictCriterionCoverage
            ? `Requirements lacking passing criterion-level test evidence (strictCriterionCoverage=true): ${untestedReqs.join(', ')}.`
            : `Requirements lacking passing end-of-phase test evidence: ${untestedReqs.join(', ')}.`
        );
      }
    }

    for (const reviewKey of ['maintainer', 'edge_cases'] as const) {
      const review = state.finalReviews[reviewKey];
      const accepted = isReviewAcceptedForRevision(
        state,
        reviewKey,
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined,
        manifest.manifestToken
      );
      if (!review || !accepted) {
        unmetConditions.push(
          state.targetedReopen?.invalidatedGates.includes(reviewKey)
            ? `Independent final review (${reviewKey}) was invalidated by targeted reopen and is missing for delivered revision.`
            : `Independent final review (${reviewKey}) missing for delivered revision.`
        );
      } else {
        acceptedReviews[reviewKey] = review;
        if (review.verdict !== 'approve') {
          unmetConditions.push(`Independent final review (${reviewKey}) returned block verdict.`);
        }
        const openBlocking = review.findings.filter((f) => f.severity === 'blocking' && !f.resolved);
        if (openBlocking.length > 0) {
          unmetConditions.push(
            `Independent final review (${reviewKey}) has ${openBlocking.length} unresolved blocking finding(s).`
          );
        }
        if (!review.productFidelityChecked || !review.engineeringEconomyChecked || !review.usabilityChecked) {
          unmetConditions.push(
            `Independent final review (${reviewKey}) did not complete fidelity/economy/usability checks.`
          );
        }
        const driftedReviewEvidence = findDriftedEvidenceFiles(workspacePath, review.evidenceFileHashes);
        if (review.evidenceFileHashes && options?.evidenceValidCache) {
          options.evidenceValidCache.set(review.evidenceFileHashes, driftedReviewEvidence.length === 0);
        }
        if (driftedReviewEvidence.length > 0) {
          unmetConditions.push(
            `Referenced ${reviewKey} review evidence file(s) changed or are missing: ${driftedReviewEvidence.join(', ')}.`
          );
        }
      }
    }
    if (state.hasUi) {
      const visual = state.visualQa;
      const visualAccepted = isVisualQaAcceptedForRevision(
        state,
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined,
        proposalRequired ? activePreviewHash : undefined,
        manifest.manifestToken
      );
      if (!visual || !visualAccepted) {
        unmetConditions.push(
          state.targetedReopen?.invalidatedGates.includes('visual_qa')
            ? 'Running-app Visual UX/UI inspection was invalidated by targeted reopen and is missing for delivered revision (UNVERIFIED_VISUAL).'
            : 'Running-app Visual UX/UI inspection missing for delivered revision (UNVERIFIED_VISUAL).'
        );
      } else {
        acceptedVisual = visual;
        if (!visual.applicable) {
          unmetConditions.push(
            'Visual UX/UI inspection was marked inapplicable on a UI project (hasUi=true); run live visual inspection.'
          );
        }
      }
    } else if (
      state.visualQa &&
      state.visualQa.applicable &&
      isVisualQaAcceptedForRevision(
        state,
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined,
        proposalRequired ? activePreviewHash : undefined,
        manifest.manifestToken
      )
    ) {
      acceptedVisual = state.visualQa;
    }

    if (acceptedVisual && (state.hasUi || acceptedVisual.applicable)) {
      const driftedVisualEvidence = findDriftedEvidenceFiles(workspacePath, acceptedVisual.evidenceFileHashes);
      if (acceptedVisual.evidenceFileHashes && options?.evidenceValidCache) {
        options.evidenceValidCache.set(acceptedVisual.evidenceFileHashes, driftedVisualEvidence.length === 0);
      }
      if (driftedVisualEvidence.length > 0) {
        unmetConditions.push(
          `Referenced visual QA evidence file(s) changed or are missing: ${driftedVisualEvidence.join(', ')}.`
        );
      }
      if (acceptedVisual.applicable) {
        if (isUnverifiedVisualSurface(acceptedVisual.surface) || isUnverifiedHostSurfaceValue(acceptedVisual.hostSurface)) {
          unmetConditions.push(
            acceptedVisual.browserFacts?.sandboxBlockedReason
              ? `Running-app Visual UX/UI inspection recorded unverified surface (${acceptedVisual.hostSurface ?? acceptedVisual.surface}): ${acceptedVisual.browserFacts.sandboxBlockedReason}`
              : 'Running-app Visual UX/UI inspection recorded UNVERIFIED_VISUAL surface without live graphical inspection.'
          );
        }
        for (const factFailure of evaluateBrowserFactFailures(
          acceptedVisual.browserFacts,
          acceptedVisual.applicable,
          acceptedVisual.hostSurface
        )) {
          unmetConditions.push(factFailure);
        }
        const failedDims = getFailedVisualRubricDimensions(acceptedVisual.rubric);
        if (failedDims.length > 0 || !acceptedVisual.passed) {
          unmetConditions.push(
            failedDims.length > 0
              ? `Visual UX/UI rubric failed dimensions: ${failedDims.join(', ')}.`
              : 'Visual UX/UI inspection did not pass.'
          );
        }
      }
    }
  }

  const workerIndependence = assessWorkerIndependence(state, 'build', acceptedTests, acceptedReviews, acceptedVisual);
  unmetConditions.push(...workerIndependence.conflicts);
  return {
    eligible: unmetConditions.length === 0,
    workerIndependence,
    testsBound,
    testsEvidenceFilesValid,
    testsPassed,
    unmetConditions,
    workspaceMatchesManifest,
    currentWorkspace,
    snapshotError
  };
}

export interface EvaluatedBuildSnapshot {
  activeHold: ProjectHoldState | null;
  assessment: ReturnType<typeof assessDeliveryEligibility>;
  hygieneReport: HygieneReport;
  effectiveHygieneFiles: string[] | undefined;
  hygieneScopeHash: string;
  evidenceFingerprint: string;
  unmetConditions: string[];
  readyToEvaluate: boolean;
  currentlyVerified: boolean;
  effectivePhase: ProjectPhase;
  proposalRequired: boolean;
  proposalApproved: boolean;
  previewIntegrityValid: boolean;
  activeProposalHash: string | undefined;
  activePreviewHash: string | undefined;
  latestProposal: ProposalRecord | undefined;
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
}

export interface EvaluatedStandaloneSnapshot {
  workerIndependence: IndependenceAssessment;
  activeHold: ProjectHoldState | null;
  manifest: DeliveryManifest | undefined;
  currentWorkspace: Record<string, unknown> | null;
  workspaceMatchesManifest: boolean | null;
  hygieneReport: HygieneReport;
  effectiveHygieneFiles: string[] | undefined;
  hygieneScopeHash: string;
  evidenceFingerprint: string;
  unmetConditions: string[];
  readyToEvaluate: boolean;
  currentlyVerified: boolean;
  maintainerAccepted: boolean;
  maintainerEvidenceFilesValid: boolean;
  edgeCasesAccepted: boolean;
  edgeCasesEvidenceFilesValid: boolean;
  visualAccepted: boolean;
  visualEvidenceFilesValid: boolean;
  visualApplicableSatisfied: boolean;
  visualRubricPassed: boolean;
  visualSurfaceUnverified: boolean;
}

export function computeHygieneScopeHash(hygieneFiles: string[] | undefined): string {
  const normalized = hygieneFiles ? [...new Set(hygieneFiles.map((f) => f.trim()).filter(Boolean))].sort() : [];
  return sha256Hex(JSON.stringify(normalized));
}

export function computeBuildEvidenceFingerprint(state: ProjectState): string {
  return sha256Hex(
    JSON.stringify({
      tests: state.endOfPhaseTests ?? null,
      maintainer: state.finalReviews.maintainer ?? null,
      edge_cases: state.finalReviews.edge_cases ?? null,
      visualQa: state.visualQa ?? null
    })
  );
}

export function computeStandaloneEvidenceFingerprint(standalone: StandaloneReviewState | undefined): string {
  return sha256Hex(
    JSON.stringify({
      maintainer: standalone?.finalReviews.maintainer ?? null,
      edge_cases: standalone?.finalReviews.edge_cases ?? null,
      visualQa: standalone?.visualQa ?? null
    })
  );
}

export function isBuildCurrentlyVerified(
  state: ProjectState,
  effectivePolicyHash: string,
  manifest: DeliveryManifest | undefined,
  proposalRequired: boolean,
  readyToEvaluate: boolean,
  evidenceFingerprint: string,
  hygieneScopeHash: string
): boolean {
  const lastVerified = state.lastVerifiedDelivery;
  return Boolean(
    readyToEvaluate &&
      lastVerified &&
      !lastVerified.supersededAt &&
      manifest &&
      manifest.manifestToken &&
      lastVerified.manifestToken === manifest.manifestToken &&
      lastVerified.revisionId === manifest.revisionId &&
      lastVerified.workspaceDigest === manifest.workspaceDigest &&
      lastVerified.artifactDigest === manifest.artifactDigest &&
      (!proposalRequired ||
        (lastVerified.proposalHash === manifest.proposalHash &&
          lastVerified.previewHash === manifest.previewHash)) &&
      lastVerified.configPolicyHash === effectivePolicyHash &&
      (!lastVerified.evidenceFingerprint || lastVerified.evidenceFingerprint === evidenceFingerprint) &&
      (!lastVerified.hygieneScopeHash || lastVerified.hygieneScopeHash === hygieneScopeHash)
  );
}

export function computeEffectiveBuildPhase(
  state: ProjectState,
  activeHold: ProjectHoldState | null,
  currentlyVerified: boolean
): ProjectPhase {
  return activeHold
    ? activeHold.reason
    : (state.phase === 'VERIFIED' || state.phase === 'DELIVERED') && !currentlyVerified
      ? 'UNVERIFIED'
      : state.phase;
}

export function isStandaloneCurrentlyVerified(
  state: ProjectState,
  effectivePolicyHash: string,
  manifest: DeliveryManifest | undefined,
  readyToEvaluate: boolean,
  evidenceFingerprint: string,
  hygieneScopeHash: string
): boolean {
  const lastVerified = state.standaloneReview?.lastVerifiedEvaluation;
  return Boolean(
    readyToEvaluate &&
      lastVerified &&
      !lastVerified.supersededAt &&
      manifest &&
      manifest.manifestToken &&
      lastVerified.manifestToken === manifest.manifestToken &&
      lastVerified.revisionId === manifest.revisionId &&
      lastVerified.workspaceDigest === manifest.workspaceDigest &&
      lastVerified.artifactDigest === manifest.artifactDigest &&
      lastVerified.configPolicyHash === effectivePolicyHash &&
      (!lastVerified.evidenceFingerprint || lastVerified.evidenceFingerprint === evidenceFingerprint) &&
      (!lastVerified.hygieneScopeHash || lastVerified.hygieneScopeHash === hygieneScopeHash)
  );
}

export function evaluateBuildSnapshot(
  workspacePath: string,
  state: ProjectState,
  effectiveConfig: ProjectConfig,
  hygieneFiles?: string[]
): EvaluatedBuildSnapshot {
  const effectivePolicyHash = computeConfigPolicyHash(effectiveConfig);
  const activeHold = getActiveHold(state) ?? null;
  const latestProposal = getLatestProposal(state);
  const proposalDrift =
    latestProposal && !latestProposal.invalidatedReason
      ? collectProposalDriftIssues(workspacePath, state, latestProposal, true, effectiveConfig)
      : [];
  const evidenceValidCache = new Map<Record<string, string>, boolean>();
  const assessment = assessDeliveryEligibility(workspacePath, state, effectiveConfig, {
    evidenceValidCache,
    proposalDrift
  });
  const manifest = state.deliveryManifest;
  const savedHygieneFiles =
    state.evaluatedHygieneScope &&
    manifest?.manifestToken &&
    state.evaluatedHygieneScope.manifestToken === manifest.manifestToken
      ? state.evaluatedHygieneScope.hygieneFiles
      : [];
  const effectiveHygieneFiles =
    hygieneFiles !== undefined || savedHygieneFiles.length > 0
      ? [...new Set([...savedHygieneFiles, ...(hygieneFiles ?? [])])]
      : undefined;
  const hygieneScopeHash = computeHygieneScopeHash(effectiveHygieneFiles);
  const evidenceFingerprint = computeBuildEvidenceFingerprint(state);
  const hygieneReport = computeCurrentHygieneReport(
    workspacePath,
    state,
    effectiveConfig,
    manifest,
    effectiveHygieneFiles
  );
  const hygieneUnmet = collectHygieneUnmetConditions(hygieneReport, effectiveConfig);
  const unmetConditions = [...assessment.unmetConditions, ...hygieneUnmet];
  const readyToEvaluate = !activeHold && unmetConditions.length === 0;

  const proposalApproved = Boolean(
    latestProposal && latestProposal.approvedAt && !latestProposal.invalidatedReason && proposalDrift.length === 0
  );
  const previewHasDrift = proposalDrift.some(
    (issue) => /preview/i.test(issue.code) || /preview/i.test(issue.message)
  );
  const previewIntegrityValid = Boolean(state.preview && !previewHasDrift);
  const proposalRequired = state.assignmentType === 'full_build' || state.proposals.length > 0;
  const activeProposalHash = proposalApproved ? latestProposal?.proposalHash : undefined;
  const activePreviewHash = proposalApproved ? latestProposal?.previewHash : undefined;

  const currentlyVerified = isBuildCurrentlyVerified(
    state,
    effectivePolicyHash,
    manifest,
    proposalRequired,
    readyToEvaluate,
    evidenceFingerprint,
    hygieneScopeHash
  );
  const effectivePhase = computeEffectiveBuildPhase(state, activeHold, currentlyVerified);

  const live = assessment.workspaceMatchesManifest && (!proposalRequired || proposalApproved);
  const testsCurrent = Boolean(live && assessment.testsBound);
  const testsEvidenceFilesValid = assessment.testsEvidenceFilesValid;

  const maint = state.finalReviews.maintainer;
  const edge = state.finalReviews.edge_cases;
  const vis = state.visualQa;

  const isEvidenceHashesValid = (hashes: Record<string, string> | undefined): boolean => {
    if (!hashes) {
      return true;
    }
    const cached = evidenceValidCache.get(hashes);
    if (cached !== undefined) {
      return cached;
    }
    const valid = findDriftedEvidenceFiles(workspacePath, hashes).length === 0;
    evidenceValidCache.set(hashes, valid);
    return valid;
  };

  const maintainerAccepted = Boolean(
    live && manifest?.manifestToken &&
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
  const maintainerEvidenceFilesValid = isEvidenceHashesValid(maint?.evidenceFileHashes);

  const edgeCasesAccepted = Boolean(
    live && manifest?.manifestToken &&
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
  const edgeCasesEvidenceFilesValid = isEvidenceHashesValid(edge?.evidenceFileHashes);

  const visualAccepted = Boolean(
    live && manifest?.manifestToken &&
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
  const visualEvidenceFilesValid = isEvidenceHashesValid(vis?.evidenceFileHashes);
  const visualApplicableSatisfied = !state.hasUi || Boolean(vis?.applicable);
  const visualRubricPassed = Boolean(
    vis &&
      getFailedVisualRubricDimensions(vis.rubric).length === 0 &&
      evaluateBrowserFactFailures(vis.browserFacts, vis.applicable, vis.hostSurface).length === 0
  );
  const visualSurfaceUnverified = Boolean(
    vis && (isUnverifiedVisualSurface(vis.surface) || isUnverifiedHostSurfaceValue(vis.hostSurface))
  );

  return {
    activeHold,
    assessment,
    hygieneReport,
    effectiveHygieneFiles,
    hygieneScopeHash,
    evidenceFingerprint,
    unmetConditions,
    readyToEvaluate,
    currentlyVerified,
    effectivePhase,
    proposalRequired,
    proposalApproved,
    previewIntegrityValid,
    activeProposalHash,
    activePreviewHash,
    latestProposal,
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
    visualSurfaceUnverified
  };
}

export function evaluateStandaloneSnapshot(
  workspacePath: string,
  state: ProjectState,
  effectiveConfig: ProjectConfig,
  hygieneFiles?: string[]
): EvaluatedStandaloneSnapshot {
  const effectivePolicyHash = computeConfigPolicyHash(effectiveConfig);
  const standaloneOnlyProject =
    state.assignmentType === 'review' && state.proposals.length === 0 && state.tickets.length === 0;
  const activeHold = standaloneOnlyProject ? (getActiveHold(state) ?? null) : null;
  const standalone = state.standaloneReview;
  const manifest = standalone?.deliveryManifest;
  const unmetConditions: string[] = [];
  let currentWorkspace: Record<string, unknown> | null = null;
  let workspaceMatchesManifest: boolean | null = null;

  if (activeHold) {
    unmetConditions.push(
      `Standalone review project is currently held (${activeHold.reason}); resume via sn_project_control(resume=true) before verifying.`
    );
  }

  const token = manifest?.manifestToken;
  const maint = token && standalone?.finalReviews.maintainer?.manifestToken === token
    ? standalone.finalReviews.maintainer : undefined;
  const edge = token && standalone?.finalReviews.edge_cases?.manifestToken === token
    ? standalone.finalReviews.edge_cases : undefined;
  const vis = token && standalone?.visualQa?.manifestToken === token ? standalone.visualQa : undefined;
  const workerIndependence = assessWorkerIndependence(state, 'standalone', undefined, { maintainer: maint, edge_cases: edge }, vis);
  unmetConditions.push(...workerIndependence.conflicts);
  const maintEvidenceDrift = findDriftedEvidenceFiles(workspacePath, maint?.evidenceFileHashes);
  const edgeEvidenceDrift = findDriftedEvidenceFiles(workspacePath, edge?.evidenceFileHashes);
  const visEvidenceDrift = findDriftedEvidenceFiles(workspacePath, vis?.evidenceFileHashes);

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
      const rev = reviewKey === 'maintainer' ? maint : edge;
      if (!rev) {
        unmetConditions.push(`Standalone review (${reviewKey}) missing for current standalone manifest.`);
      } else {
        if (rev.verdict !== 'approve') {
          unmetConditions.push(`Standalone review (${reviewKey}) returned block verdict.`);
        }
        if (rev.findings.some((f) => f.severity === 'blocking' && !f.resolved)) {
          unmetConditions.push(`Standalone review (${reviewKey}) has unresolved blocking findings.`);
        }
        if (!rev.productFidelityChecked || !rev.engineeringEconomyChecked || !rev.usabilityChecked) {
          unmetConditions.push(`Standalone review (${reviewKey}) did not complete fidelity/economy/usability checks.`);
        }
        const driftedRevEvidence = reviewKey === 'maintainer' ? maintEvidenceDrift : edgeEvidenceDrift;
        if (driftedRevEvidence.length > 0) {
          unmetConditions.push(
            `Referenced standalone ${reviewKey} review evidence file(s) changed or are missing: ${driftedRevEvidence.join(', ')}.`
          );
        }
      }
    }

    if (state.hasUi && !vis) {
      unmetConditions.push('Standalone visual QA missing for UI review (hasUi=true).');
    } else if (state.hasUi && vis && !vis.applicable) {
      unmetConditions.push('Standalone visual QA was marked inapplicable on a UI project (hasUi=true).');
    }

    if (vis?.applicable) {
      const factFailures = evaluateBrowserFactFailures(vis.browserFacts, vis.applicable, vis.hostSurface);
      if (
        !vis.passed ||
        isUnverifiedVisualSurface(vis.surface) ||
        isUnverifiedHostSurfaceValue(vis.hostSurface) ||
        getFailedVisualRubricDimensions(vis.rubric).length > 0 ||
        factFailures.length > 0
      ) {
        unmetConditions.push(
          factFailures.length > 0
            ? `Standalone visual QA failed browser facts: ${factFailures.join(' ')}`
            : 'Standalone visual QA did not pass.'
        );
      }
      if (visEvidenceDrift.length > 0) {
        unmetConditions.push(
          `Referenced standalone visual QA evidence file(s) changed or are missing: ${visEvidenceDrift.join(', ')}.`
        );
      }
    }
  }

  const savedStandaloneHygieneFiles =
    standalone?.evaluatedHygieneScope &&
    manifest?.manifestToken &&
    standalone.evaluatedHygieneScope.manifestToken === manifest.manifestToken
      ? standalone.evaluatedHygieneScope.hygieneFiles
      : [];
  const effectiveHygieneFiles =
    hygieneFiles !== undefined || savedStandaloneHygieneFiles.length > 0
      ? [...new Set([...savedStandaloneHygieneFiles, ...(hygieneFiles ?? [])])]
      : undefined;
  const hygieneScopeHash = computeHygieneScopeHash(effectiveHygieneFiles);
  const evidenceFingerprint = computeStandaloneEvidenceFingerprint(standalone);
  const rawHygieneReport = runStandaloneDiffHygieneScan(
    workspacePath,
    state.baseline,
    effectiveConfig.commentPolicy,
    effectiveConfig.structuralLimits.maxDiskGrowthMb,
    manifest,
    effectiveHygieneFiles
  );
  const antiRewardHacking = runAntiRewardHackingAudit(
    workspacePath,
    state.baseline,
    'standalone',
    manifest,
    effectiveHygieneFiles
  );
  const hygieneReport: HygieneReport = {
    ...rawHygieneReport,
    antiRewardHacking,
    passed: rawHygieneReport.passed && antiRewardHacking.passed
  };
  unmetConditions.push(...collectHygieneUnmetConditions(hygieneReport, effectiveConfig));

  const readyToEvaluate = !activeHold && unmetConditions.length === 0;
  const currentlyVerified = isStandaloneCurrentlyVerified(
    state,
    effectivePolicyHash,
    manifest,
    readyToEvaluate,
    evidenceFingerprint,
    hygieneScopeHash
  );
  const visualApplicableSatisfied = !state.hasUi || Boolean(vis?.applicable);

  return {
    activeHold,
    manifest,
    currentWorkspace,
    workspaceMatchesManifest,
    hygieneReport,
    effectiveHygieneFiles,
    hygieneScopeHash,
    evidenceFingerprint,
    unmetConditions,
    readyToEvaluate,
    currentlyVerified,
    workerIndependence,
    maintainerAccepted: Boolean(workspaceMatchesManifest && maint),
    maintainerEvidenceFilesValid: !maintEvidenceDrift.length,
    edgeCasesAccepted: Boolean(workspaceMatchesManifest && edge),
    edgeCasesEvidenceFilesValid: !edgeEvidenceDrift.length,
    visualAccepted: Boolean(workspaceMatchesManifest && vis),
    visualEvidenceFilesValid: !visEvidenceDrift.length,
    visualApplicableSatisfied,
    visualRubricPassed: Boolean(
      vis &&
        getFailedVisualRubricDimensions(vis.rubric).length === 0 &&
        evaluateBrowserFactFailures(vis.browserFacts, vis.applicable, vis.hostSurface).length === 0
    ),
    visualSurfaceUnverified: Boolean(
      vis && (isUnverifiedVisualSurface(vis.surface) || isUnverifiedHostSurfaceValue(vis.hostSurface))
    )
  };
}

export function buildCompactStatus(state: ProjectState, paths: ProjectPaths): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const leases = activeLeases(state);
  const expired = leases.filter((l) => l.expired);
  const effectiveConfig = computeLiveEffectiveConfig(state.workspacePath, state);
  const evaluated = evaluateBuildSnapshot(state.workspacePath, state, effectiveConfig);
  const {
    activeHold,
    assessment,
    hygieneReport: liveHygiene,
    unmetConditions: allUnmetConditions,
    readyToEvaluate,
    currentlyVerified,
    effectivePhase,
    latestProposal
  } = evaluated;
  const manifest = state.deliveryManifest;
  const standaloneEval = state.standaloneReview
    ? evaluateStandaloneSnapshot(state.workspacePath, state, effectiveConfig)
    : null;

  const counts: Record<string, number> = {};
  for (const t of state.tickets) {
    const presentedStatus: TicketStatus =
      t.status === 'VERIFIED' && !currentlyVerified ? 'INTEGRATED' : t.status;
    counts[presentedStatus] = (counts[presentedStatus] ?? 0) + 1;
  }

  const currentTestsRecorded = evaluated.testsCurrent && evaluated.testsEvidenceFilesValid;
  const currentTestsPassed = currentTestsRecorded && assessment.testsPassed;
  const pendingCarryover =
    !manifest &&
    state.targetedReopen &&
    !state.targetedReopen.consumedAt &&
    state.targetedReopen.priorManifestToken
      ? state.targetedReopen
      : undefined;
  const currentMaintainerRecorded = manifest
    ? evaluated.maintainerAccepted && evaluated.maintainerEvidenceFilesValid
    : Boolean(
        pendingCarryover &&
          !pendingCarryover.invalidatedGates.includes('maintainer') &&
          state.finalReviews.maintainer?.manifestToken === pendingCarryover.priorManifestToken
      );
  const currentEdgeCasesRecorded = manifest
    ? evaluated.edgeCasesAccepted && evaluated.edgeCasesEvidenceFilesValid
    : Boolean(
        pendingCarryover &&
          !pendingCarryover.invalidatedGates.includes('edge_cases') &&
          state.finalReviews.edge_cases?.manifestToken === pendingCarryover.priorManifestToken
      );
  const currentVisualQaPassed = manifest
    ? evaluated.visualAccepted &&
      evaluated.visualApplicableSatisfied &&
      evaluated.visualEvidenceFilesValid &&
      evaluated.visualRubricPassed &&
      !evaluated.visualSurfaceUnverified &&
      Boolean(state.visualQa?.passed)
    : Boolean(
        pendingCarryover &&
          !pendingCarryover.invalidatedGates.includes('visual_qa') &&
          state.visualQa?.manifestToken === pendingCarryover.priorManifestToken &&
          Boolean(state.visualQa?.passed)
      );

  const duplicateReqIds = findDuplicateRequirementIds(state.requirements);
  const planFreshErr = getPlanReviewFreshnessError(state, effectiveConfig);

  return {
    projectId: state.projectId,
    runId: state.runId ?? null,
    workspacePath: state.workspacePath,
    assignmentType: state.assignmentType,
    workflowMode: state.workflowMode ?? 'full',
    reviewTopology: effectiveReviewTopology(state, 'build'),
    ticketQaMode: effectiveTicketQaMode(state),
    hasUi: state.hasUi,
    phase: effectivePhase,
    holdState: activeHold ?? null,
    originalRequest: state.originalRequest,
    privacy: {
      originalRequestRedacted: Boolean(state.originalRequestRedacted),
      redactedSensitiveCount: state.redactedSensitiveCount ?? 0,
      workerIdentityBasis: 'host_reported_worker_ids'
    },
    briefHash: computeBriefHash(state),
    recordPaths: buildRecordPaths(paths),
    deliveryManifestChangedFiles: manifest?.changedFiles ?? [],
    deliveryManifestArtifactPaths: manifest?.artifactPaths ?? [],
    deliveryManifest: formatDeliveryManifestSummary(manifest),
    config: {
      sourcePath: effectiveConfig.sourcePath ?? null,
      profile: effectiveConfig.profile,
      commentPolicy: effectiveConfig.commentPolicy,
      testingTiming: effectiveConfig.testingTiming,
      requireIndependentPlans: effectiveConfig.requireIndependentPlans,
      requireVisualPreview: effectiveConfig.requireVisualPreview,
      structuralLimits: effectiveConfig.structuralLimits
    },
    requirementsCount: state.requirements.filter((r) => r.status === 'active').length,
    duplicateRequirementIds: duplicateReqIds,
    openQuestionsCount: state.openQuestions.length,
    researchCount: state.research.filter((f) => f.scope !== 'standalone').length,
    standaloneResearchCount: state.research.filter((f) => f.scope === 'standalone').length,
    decisionsCount: state.decisions.length,
    plans: {
      requireIndependentPlans: effectiveConfig.requireIndependentPlans,
      mode: effectiveConfig.requireIndependentPlans ? 'independent_dual' : 'single_plan',
      slotASubmitted: Boolean(state.sealedPlans.A),
      slotBSubmitted: Boolean(state.sealedPlans.B),
      criticReviewed: Boolean(state.planReview),
      criticReviewFresh: planFreshErr === undefined,
      staleReason: planFreshErr?.message ?? null,
      selectedTitle: state.planReview?.selectedTitle ?? null
    },
    proposal: latestProposal
      ? {
          revision: latestProposal.revision,
          proposalHash: latestProposal.proposalHash,
          approved: evaluated.proposalApproved,
          approvedAt: latestProposal.approvedAt ?? null,
          withdrawnAt: latestProposal.withdrawnAt ?? null,
          invalidatedReason: latestProposal.invalidatedReason ?? null,
          previewVerificationMode: state.preview?.verificationMode ?? null,
          previewVerificationNote: state.preview?.verificationNote ?? null
        }
      : null,
    tickets: {
      total: state.tickets.length,
      byStatus: counts,
      escalatedIds: state.tickets.filter((t) => t.status === 'ESCALATED').map((t) => t.id),
      readyIds: state.tickets.filter((t) => t.status === 'READY').map((t) => t.id),
      totalProjectReopens: state.totalProjectReopens ?? 0,
      totalQaRejections: state.totalQaRejections ?? 0,
      maxProjectReopens:
        effectiveConfig.structuralLimits.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens
    },
    leases: {
      activeCount: leases.length,
      maxConcurrentWorkers: effectiveConfig.structuralLimits.maxConcurrentWorkers,
      expiredCount: expired.length,
      items: leases.map((l) => ({
        leaseId: l.lease.leaseId,
        ticketId: l.ticketId,
        workerId: l.lease.workerId,
        role: l.lease.role,
        proposalHash: l.lease.proposalHash ?? null,
        depth: l.lease.depth,
        expired: l.expired,
        ...(l.lease.worktreePath ? { worktreePath: l.lease.worktreePath } : {}),
        ...(l.lease.branchName ? { branchName: l.lease.branchName } : {})
      }))
    },
    activeWorkerLeases: leases.map((l) => {
      const isolatedWorktree = Boolean(
        l.lease.worktreePath && l.lease.worktreePath !== paths.workspacePath
      );
      const baseAction = l.expired
        ? 'sn_project_control({ workspacePath, reconcileExpiredLeases: true })'
        : `sn_project_control({ workspacePath, releaseLeaseId: "${l.lease.leaseId}" })`;
      return {
        leaseId: l.lease.leaseId,
        ticketId: l.ticketId,
        workerId: l.lease.workerId,
        role: l.lease.role,
        expired: l.expired,
        claimedAt: l.lease.claimedAt,
        expiresAt: l.lease.expiresAt,
        ...(l.lease.worktreePath ? { worktreePath: l.lease.worktreePath } : {}),
        ...(l.lease.branchName ? { branchName: l.lease.branchName } : {}),
        recoveryAction: isolatedWorktree
          ? `Merge branch edits from "${l.lease.worktreePath}" into canonical workspace before killing the subagent, then run ${baseAction}`
          : baseAction
      };
    }),
    storage: {
      baselineDiskMb: state.baseline.diskUsageMb,
      diskDeltaMb: liveHygiene.diskDeltaMb,
      maxDiskGrowthMb: effectiveConfig.structuralLimits.maxDiskGrowthMb,
      duplicateRepoDirs: liveHygiene.duplicateRepoDirs,
      recordsDir: paths.projectDir,
      sharedDataRoot: paths.dataRoot ?? null
    },
    verification: {
      currentlyVerified,
      readyToEvaluate,
      manifestToken: manifest?.manifestToken ?? null,
      deliveryRevision: manifest?.revisionId ?? null,
      workspaceDigest: manifest?.workspaceDigest ?? null,
      artifactDigest: manifest?.artifactDigest ?? null,
      artifactPaths: manifest?.artifactPaths ?? [],
      workspaceMatchesManifest: assessment.workspaceMatchesManifest,
      driftDetected: Boolean(manifest && assessment.workspaceMatchesManifest === false),
      snapshotError: assessment.snapshotError ?? null,
      hygienePassed: liveHygiene.passed,
      commentViolationsCount: liveHygiene.commentViolations.length,
      antiRewardHacking: liveHygiene.antiRewardHacking ?? null,
      unmetConditions: allUnmetConditions,
      testsRecorded: currentTestsRecorded,
      testsPassed: currentTestsPassed,
      maintainerReviewRecorded: currentMaintainerRecorded,
      edgeCasesReviewRecorded: currentEdgeCasesRecorded,
      visualQaPassed: currentVisualQaPassed,
      targetedReopen: formatTargetedReopen(state.targetedReopen),
      lastVerifiedDelivery: state.lastVerifiedDelivery ?? null
    },
    standaloneReview: state.standaloneReview
      ? {
          deliveryManifest: formatDeliveryManifestSummary(state.standaloneReview.deliveryManifest),
          readyToEvaluate: standaloneEval?.readyToEvaluate ?? false,
          currentlyVerified: standaloneEval?.currentlyVerified ?? false,
          unmetConditions: standaloneEval?.unmetConditions ?? [],
          maintainerReviewRecorded: Boolean(
            standaloneEval?.maintainerAccepted && standaloneEval?.maintainerEvidenceFilesValid
          ),
          edgeCasesReviewRecorded: Boolean(
            standaloneEval?.edgeCasesAccepted && standaloneEval?.edgeCasesEvidenceFilesValid
          ),
          visualQaPassed: Boolean(
            standaloneEval?.visualAccepted &&
              standaloneEval?.visualEvidenceFilesValid &&
              standaloneEval?.visualApplicableSatisfied &&
              standaloneEval?.visualRubricPassed &&
              !standaloneEval?.visualSurfaceUnverified &&
              state.standaloneReview.visualQa?.passed
          ),
          updatedAt: state.standaloneReview.updatedAt
        }
      : null
  };
  });
}


export function roleMayWrite(role: string): boolean {
  return role === 'specialist' || role === 'integrator';
}

export function formatTargetedReopen(
  targeted: TargetedReopenState | undefined
): {
  priorManifestToken: string | null;
  priorRevisionId: string | null;
  targetManifestToken: string | null;
  targetRevisionId: string | null;
  invalidatedGates: VerificationGate[];
  reopenedTicketIds: string[];
  carryoverAudit?: CarryoverAudit;
} | null {
  if (!targeted) {
    return null;
  }
  return {
    priorManifestToken: targeted.priorManifestToken ?? null,
    priorRevisionId: targeted.priorRevisionId ?? null,
    targetManifestToken: targeted.targetManifestToken ?? null,
    targetRevisionId: targeted.targetRevisionId ?? null,
    invalidatedGates: [...targeted.invalidatedGates],
    reopenedTicketIds: [...targeted.reopenedTicketIds],
    ...(targeted.carryoverAudit ? { carryoverAudit: targeted.carryoverAudit } : {})
  };
}

export function isFinalReviewPassing(
  state: ProjectState,
  review: FinalReviewEvidence | undefined,
  revisionId: string | undefined,
  workspaceDigest?: string,
  proposalHash?: string,
  manifestToken?: string
): boolean {
  if (!review || !revisionId || !workspaceDigest || review.revisionId !== revisionId) {
    return false;
  }
  if (!manifestToken || !review.manifestToken || review.manifestToken !== manifestToken) {
    return false;
  }
  if (!review.workspaceDigest || review.workspaceDigest !== workspaceDigest) {
    return false;
  }
  if (proposalHash !== undefined && review.proposalHash !== proposalHash) {
    return false;
  }
  const revKey = canonicalWorkerId(review.reviewerWorkerId);
  if (!revKey) {
    return false;
  }
  if (collectCodeContributorWorkerIds(state).has(revKey) || collectTicketQaWorkerIds(state).has(revKey)) {
    return false;
  }
  return reviewApproved(review);
}

export function isVisualQaPassing(
  state: ProjectState,
  visualQa: VisualQaEvidence | undefined,
  revisionId: string | undefined,
  workspaceDigest?: string,
  proposalHash?: string,
  previewHash?: string,
  manifestToken?: string
): boolean {
  if (!visualQa || !revisionId || !workspaceDigest || visualQa.revisionId !== revisionId || !visualQa.passed) {
    return false;
  }
  if (!manifestToken || !visualQa.manifestToken || visualQa.manifestToken !== manifestToken) {
    return false;
  }
  if (!visualQa.workspaceDigest || visualQa.workspaceDigest !== workspaceDigest) {
    return false;
  }
  if (proposalHash !== undefined && visualQa.proposalHash !== proposalHash) {
    return false;
  }
  if (previewHash !== undefined && visualQa.previewHash !== previewHash) {
    return false;
  }
  const visKey = canonicalWorkerId(visualQa.reviewerWorkerId);
  if (!visKey) {
    return false;
  }
  if (collectCodeContributorWorkerIds(state).has(visKey) || collectTicketQaWorkerIds(state).has(visKey)) {
    return false;
  }
  if (state.hasUi || visualQa.applicable) {
    if (
      !visualQa.applicable ||
      isUnverifiedVisualSurface(visualQa.surface) ||
      isUnverifiedHostSurfaceValue(visualQa.hostSurface)
    ) {
      return false;
    }
    if (
      getFailedVisualRubricDimensions(visualQa.rubric).length > 0 ||
      evaluateBrowserFactFailures(visualQa.browserFacts, visualQa.applicable, visualQa.hostSurface).length > 0
    ) {
      return false;
    }
  }
  return true;
}

export function isReviewAcceptedForRevision(
  state: ProjectState,
  gate: 'maintainer' | 'edge_cases',
  currentRevisionId: string,
  currentWorkspaceDigest?: string,
  currentProposalHash?: string,
  currentManifestToken?: string
): boolean {
  const review = state.finalReviews[gate];
  if (!review || !currentWorkspaceDigest || !currentManifestToken) {
    return false;
  }
  if (
    review.manifestToken === currentManifestToken &&
    review.revisionId === currentRevisionId &&
    review.workspaceDigest === currentWorkspaceDigest &&
    (currentProposalHash === undefined || review.proposalHash === currentProposalHash)
  ) {
    return true;
  }
  const targeted = state.targetedReopen;
  return Boolean(
    targeted?.priorManifestToken &&
      targeted.priorRevisionId &&
      targeted.priorWorkspaceDigest &&
      targeted.targetManifestToken === currentManifestToken &&
      targeted.targetRevisionId === currentRevisionId &&
      targeted.targetWorkspaceDigest === currentWorkspaceDigest &&
      (currentProposalHash === undefined || targeted.proposalHash === currentProposalHash) &&
      !targeted.invalidatedGates.includes(gate) &&
      review.manifestToken === targeted.priorManifestToken &&
      review.revisionId === targeted.priorRevisionId &&
      review.workspaceDigest === targeted.priorWorkspaceDigest &&
      (currentProposalHash === undefined || review.proposalHash === currentProposalHash)
  );
}

export function isVisualQaAcceptedForRevision(
  state: ProjectState,
  currentRevisionId: string,
  currentWorkspaceDigest?: string,
  currentProposalHash?: string,
  currentPreviewHash?: string,
  currentManifestToken?: string
): boolean {
  const visual = state.visualQa;
  if (!visual || !currentWorkspaceDigest || !currentManifestToken) {
    return false;
  }
  if (
    visual.manifestToken === currentManifestToken &&
    visual.revisionId === currentRevisionId &&
    visual.workspaceDigest === currentWorkspaceDigest &&
    (currentProposalHash === undefined || visual.proposalHash === currentProposalHash) &&
    (currentPreviewHash === undefined || visual.previewHash === currentPreviewHash)
  ) {
    return true;
  }
  const targeted = state.targetedReopen;
  return Boolean(
    targeted?.priorManifestToken &&
      targeted.priorRevisionId &&
      targeted.priorWorkspaceDigest &&
      targeted.targetManifestToken === currentManifestToken &&
      targeted.targetRevisionId === currentRevisionId &&
      targeted.targetWorkspaceDigest === currentWorkspaceDigest &&
      (currentProposalHash === undefined || targeted.proposalHash === currentProposalHash) &&
      (currentPreviewHash === undefined || targeted.previewHash === currentPreviewHash) &&
      !targeted.invalidatedGates.includes('visual_qa') &&
      visual.manifestToken === targeted.priorManifestToken &&
      visual.revisionId === targeted.priorRevisionId &&
      visual.workspaceDigest === targeted.priorWorkspaceDigest &&
      (currentProposalHash === undefined || visual.proposalHash === currentProposalHash) &&
      (currentPreviewHash === undefined || visual.previewHash === currentPreviewHash)
  );
}
