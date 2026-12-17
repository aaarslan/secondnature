import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectConfig, mergeStructuralLimits } from './config.js';
import {
  captureDeliverySnapshot,
  captureGitBaseline,
  findContainingGitRoots,
  isPathInsideDir,
  measureWorkspaceFootprint,
  normalizeRepoPath,
  pathsOverlap,
  resolveRealOrNormalized,
  runHygieneScan,
  sha256Hex
} from './hygiene.js';
import {
  archiveCurrentRun,
  computeProjectId,
  ensureProjectLayout,
  getProjectPaths,
  loadProjectState,
  ProjectPaths,
  saveProjectState,
  withProjectLock
} from './storage.js';
import {
  AssignmentType,
  DecisionRecord,
  DEFAULT_STRUCTURAL_LIMITS,
  DeliveryManifest,
  DeliverySnapshot,
  EndOfPhaseTestEvidence,
  FinalReviewEvidence,
  HygieneReport,
  PlanDecision,
  PlanReview,
  PreviewArtifact,
  PreviewVerificationMode,
  ProjectConfig,
  ProjectPhase,
  ProjectState,
  ProposalRecord,
  ReopenScope,
  RequirementRecord,
  ResearchSource,
  SealedPlan,
  SecondnatureError,
  StructuralLimits,
  TargetedReopenState,
  TicketRecord,
  TicketStatus,
  VerificationGate,
  VisualQaEvidence,
  VisualRubric
} from './types.js';

export interface ProjectInitInput {
  workspacePath: string;
  originalRequest: string;
  assignmentType?: AssignmentType;
  hasUi?: boolean;
  startNewRun?: boolean;
  initialRequirements?: Array<{
    id?: string;
    text: string;
    acceptanceCriteria?: string[];
  }>;
  limitOverrides?: Partial<StructuralLimits>;
  dataRoot?: string;
}

export interface ProjectStatusInput {
  workspacePath: string;
  reconcileExpiredLeases?: boolean;
  releaseLeaseId?: string;
  pausePhase?: 'PAUSED_USER' | 'STOPPED_LIMIT' | 'BLOCKED_PERMISSION';
  resume?: boolean;
  unblockTicketId?: string;
  humanApprovalNote?: string;
  dataRoot?: string;
}

export interface RecordResearchInput {
  workspacePath: string;
  topic: string;
  conclusion: string;
  sources: Array<{ url: string; title?: string; retrievedAt?: string }>;
  alternatives?: string[];
  constraints?: string[];
  dataRoot?: string;
}

export interface UpdateBriefInput {
  workspacePath: string;
  mode: 'clarify' | 'amend';
  requirements?: Array<{
    id: string;
    text: string;
    status?: 'active' | 'amended' | 'removed';
    acceptanceCriteria?: string[];
  }>;
  decisions?: Array<{
    question: string;
    recommendation: string;
    chosen: string;
    alternatives?: string[];
    consequences: string;
    decidedBy: 'user' | 'engineering';
  }>;
  openQuestions?: string[];
  amendment?: {
    summary: string;
    verbatimText: string;
    affectedRequirementIds: string[];
  };
  dataRoot?: string;
}

export interface PlanSubmitInput {
  workspacePath: string;
  slot: 'A' | 'B';
  workerId: string;
  title: string;
  summary: string;
  architecture: string;
  tradeOffs: string[];
  risks: string[];
  dependencies: string[];
  dataRoot?: string;
}

export interface PlanFinalizeInput {
  workspacePath: string;
  action: 'unlock' | 'record_review';
  reviewerWorkerId: string;
  decision?: PlanDecision;
  selectedTitle?: string;
  selectedArchitecture?: string;
  rationale?: string;
  criteriaAssessment?: Record<string, string>;
  tradeOffs?: string[];
  dataRoot?: string;
}

export interface TicketUpsertItem {
  id: string;
  title: string;
  description: string;
  discipline: string;
  requirementIds: string[];
  isTechnicalDependency?: boolean;
  technicalJustification?: string;
  dependencies?: string[];
  ownedPaths: string[];
  interfaces?: string[];
  acceptanceCriteria: string[];
  withdraw?: boolean;
}

export interface TicketUpsertInput {
  workspacePath: string;
  tickets: TicketUpsertItem[];
  dataRoot?: string;
}

export interface ProposalCreateInput {
  workspacePath: string;
  scopeSummary: string;
  exclusions: string[];
  risks: string[];
  preview: {
    kind: 'interactive_ui' | 'nonvisual_demo';
    location: string;
    summary: string;
    journeys: string[];
    simulationsLabeled: boolean;
    isolatedFromProduction: boolean;
    contentHash?: string;
  };
  dataRoot?: string;
}

export interface ProposalApproveInput {
  workspacePath: string;
  proposalHash: string;
  approved: boolean;
  approvalNote?: string;
  dataRoot?: string;
}

export interface TicketClaimInput {
  workspacePath: string;
  ticketId: string;
  workerId: string;
  role: 'specialist' | 'qa' | 'integrator';
  parentLeaseId?: string;
  dataRoot?: string;
}

export interface TicketTransitionInput {
  workspacePath: string;
  ticketId: string;
  leaseId?: string;
  workerId: string;
  targetStatus: 'IN_QA' | 'ACCEPTED' | 'REJECTED' | 'INTEGRATED' | 'REOPENED';
  summary?: string;
  evidence?: string;
  issueId?: string;
  failureSignature?: string;
  reopenScope?: ReopenScope;
  invalidateGates?: VerificationGate[];
  dataRoot?: string;
}

export interface VerifyDeliveryInput {
  workspacePath: string;
  action: 'record_manifest' | 'record_tests' | 'record_review' | 'record_visual_qa' | 'evaluate';
  manifest?: {
    revisionId: string;
    gitHead?: string;
    changedFiles: string[];
    artifactPaths: string[];
    environment: string;
  };
  tests?: {
    testerWorkerId: string;
    revisionId: string;
    summary: string;
    suites: Array<{
      name: string;
      kind: 'e2e' | 'integration' | 'regression';
      requirementIds: string[];
      passed: boolean;
      details: string;
    }>;
  };
  review?: {
    reviewType: 'maintainer' | 'edge_cases';
    reviewerWorkerId: string;
    revisionId: string;
    verdict: 'approve' | 'block';
    productFidelityChecked: boolean;
    engineeringEconomyChecked: boolean;
    usabilityChecked: boolean;
    findings: Array<{
      severity: 'blocking' | 'non_blocking' | 'theoretical';
      summary: string;
      evidence: string;
      preconditions?: string;
      executionPath?: string;
      resolved: boolean;
    }>;
  };
  visualQa?: {
    reviewerWorkerId: string;
    revisionId: string;
    surface: string;
    applicable: boolean;
    rubric: VisualRubric;
    findings: string[];
  };
  hygieneFiles?: string[];
  dataRoot?: string;
}

function canonicalHash(value: unknown): string {
  return sha256Hex(JSON.stringify(value));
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

function requireState(paths: ProjectPaths): ProjectState {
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

function computeBriefHash(state: ProjectState): string {
  return canonicalHash({
    originalRequest: state.originalRequest,
    requirements: state.requirements.map((r) => ({
      id: r.id,
      text: r.text,
      status: r.status,
      revision: r.revision,
      acceptanceCriteria: r.acceptanceCriteria
    })),
    decisions: state.decisions
      .filter((d) => d.scope !== 'operational')
      .map((d) => ({
        id: d.id,
        question: d.question,
        chosen: d.chosen,
        decidedBy: d.decidedBy
      })),
    research: state.research.map((f) => ({
      id: f.id,
      topic: f.topic,
      conclusion: f.conclusion
    }))
  });
}

function computeTicketsHash(tickets: TicketRecord[]): string {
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

function isDependencySatisfied(status: TicketStatus): boolean {
  return status === 'ACCEPTED' || status === 'INTEGRATED' || status === 'VERIFIED';
}

function refreshReadyTickets(state: ProjectState): void {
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

function detectDependencyCycles(tickets: TicketRecord[]): string[] | undefined {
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

function findAffectedTicketsTransitively(tickets: TicketRecord[], requirementIds: Set<string>): Set<string> {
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

function activeLeases(state: ProjectState): Array<{ ticketId: string; lease: NonNullable<TicketRecord['activeLease']>; expired: boolean }> {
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

function getLatestProposal(state: ProjectState): ProposalRecord | undefined {
  return state.proposals[state.proposals.length - 1];
}

function hashFileOrDirectory(
  targetPath: string,
  maxMb: number,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED'
): { hash: string; sizeMb: number } {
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
  const parts: string[] = [];
  const visitedDirs = new Set<string>();

  function walk(current: string, base: string, depth: number): void {
    if (depth > 40) {
      throw new SecondnatureError(missingCode, 'Symbolic link loop detected while reading preview.', {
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
      parts.push(`${rel}:symlink:${linkTarget}`);
      walk(resolvedReal, base, depth + 1);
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
      parts.push(`${rel}:file:${sha256Hex(bytes)}`);
      return;
    }

    if (lstat.isDirectory()) {
      const realDir = fs.realpathSync(current);
      if (visitedDirs.has(realDir)) {
        throw new SecondnatureError(missingCode, 'Preview directory contains a cyclic symbolic link.', {
          targetPath: current
        });
      }
      visitedDirs.add(realDir);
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
        walk(path.join(current, name), base, depth + 1);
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
    walk(targetPath, path.dirname(targetPath), 0);
  } else if (effectiveStat.isDirectory()) {
    walk(targetPath, targetPath, 0);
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
  return { hash: sha256Hex(parts.join('\n')), sizeMb };
}

function buildRecordPaths(paths: ProjectPaths): {
  brief: string;
  decisions: string;
  plan: string;
  tasks: string;
  previewsDir: string;
} {
  return {
    brief: paths.briefPath,
    decisions: paths.decisionsPath,
    plan: paths.planPath,
    tasks: paths.tasksPath,
    previewsDir: paths.previewsDir
  };
}

function allocateNextRequirementId(existing: RequirementRecord[]): string {
  const used = new Set(existing.map((r) => r.id));
  let idx = existing.length + 1;
  while (used.has(`REQ-${String(idx).padStart(2, '0')}`)) {
    idx += 1;
  }
  return `REQ-${String(idx).padStart(2, '0')}`;
}

function resolvePreviewLocationCandidate(
  workspacePath: string,
  location: string
): { fsPath: string; isExplicitPath: boolean; isUrl: boolean } {
  const trimmed = location.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return { fsPath: trimmed, isExplicitPath: false, isUrl: true };
  }
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return { fsPath: fileURLToPath(trimmed), isExplicitPath: true, isUrl: false };
    } catch {
      return { fsPath: trimmed, isExplicitPath: true, isUrl: false };
    }
  }
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(workspacePath, trimmed);
  let exists = false;
  try {
    fs.lstatSync(candidate);
    exists = true;
  } catch {}
  const looksLikePath =
    path.isAbsolute(trimmed) ||
    trimmed === '.' ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    path.extname(trimmed).length > 0;
  return { fsPath: candidate, isExplicitPath: exists || looksLikePath, isUrl: false };
}

function computeLivePreviewHash(
  workspacePath: string,
  preview: { location: string; summary: string },
  maxPreviewMb: number,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED'
): {
  contentHash: string;
  isFileBacked: boolean;
  verificationMode: PreviewVerificationMode;
  verificationNote?: string;
  resolvedPath?: string;
} {
  const candidate = resolvePreviewLocationCandidate(workspacePath, preview.location);
  if (candidate.isExplicitPath) {
    const checked = hashFileOrDirectory(candidate.fsPath, maxPreviewMb, missingCode);
    return {
      contentHash: checked.hash,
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

function demoteVerifiedTickets(state: ProjectState, now: string): void {
  for (const ticket of state.tickets) {
    if (ticket.status === 'VERIFIED') {
      ticket.status = 'INTEGRATED';
      ticket.updatedAt = now;
    }
  }
}

function releaseAllActiveLeases(state: ProjectState, now: string): string[] {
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

function clearDeliveryEvidence(state: ProjectState): void {
  state.deliveryManifest = undefined;
  state.endOfPhaseTests = undefined;
  state.finalReviews = {};
  state.visualQa = undefined;
  state.targetedReopen = undefined;
}

function invalidateLatestProposalIfDrifted(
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
    state.phase = 'CHANGE_REVIEW';
  } else if (preApprovalPhase) {
    state.phase = preApprovalPhase;
  }
  return { invalidatedRevision: latest.revision, releasedLeases };
}

function reloadEffectiveConfig(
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
  const loaded = loadProjectConfig(workspacePath);
  const latestProposal = getLatestProposal(state);
  const hasActiveProposal = Boolean(latestProposal && !latestProposal.invalidatedReason);

  if (state.limitOverrides) {
    loaded.structuralLimits = mergeStructuralLimits(loaded.structuralLimits, state.limitOverrides);
  } else if (
    hasActiveProposal &&
    latestProposal?.approvedAt &&
    state.config.sourceHash === undefined &&
    !loaded.sourcePath &&
    !state.config.sourcePath
  ) {
    loaded.structuralLimits = mergeStructuralLimits(latestProposal.structuralLimits);
  }

  const limitsChangedFromApprovedProposal = Boolean(
    hasActiveProposal &&
      latestProposal &&
      canonicalHash(loaded.structuralLimits) !== canonicalHash(latestProposal.structuralLimits)
  );
  const craftPolicyChangedFromApprovedProposal = Boolean(
    hasActiveProposal &&
      latestProposal &&
      ((latestProposal.commentPolicy !== undefined && loaded.commentPolicy !== latestProposal.commentPolicy) ||
        (latestProposal.testingTiming !== undefined && loaded.testingTiming !== latestProposal.testingTiming))
  );

  return { config: loaded, limitsChangedFromApprovedProposal, craftPolicyChangedFromApprovedProposal };
}

interface ProposalDriftIssue {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

function collectProposalDriftIssues(
  workspacePath: string,
  state: ProjectState,
  proposal: ProposalRecord,
  checkPreviewDisk: boolean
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
  const currentPlanHash = canonicalHash(state.planReview ?? null);
  if (currentPlanHash !== proposal.planHash) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Architecture plan review changed since this proposal was created; create and approve a fresh proposal.',
      details: { expectedPlanHash: proposal.planHash, currentPlanHash }
    });
  }
  const currentTicketsHash = computeTicketsHash(state.tickets);
  if (currentTicketsHash !== proposal.ticketsHash) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Ticket scope changed since this proposal was created; create and approve a fresh proposal.',
      details: { expectedTicketsHash: proposal.ticketsHash, currentTicketsHash }
    });
  }
  const currentLimitsHash = canonicalHash(state.config.structuralLimits);
  const proposalLimitsHash = canonicalHash(proposal.structuralLimits);
  if (currentLimitsHash !== proposalLimitsHash) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Structural limits changed since this proposal was approved; create and approve a fresh proposal.',
      details: {
        expectedStructuralLimits: proposal.structuralLimits,
        currentStructuralLimits: state.config.structuralLimits
      }
    });
  }
  if (
    (proposal.commentPolicy !== undefined && state.config.commentPolicy !== proposal.commentPolicy) ||
    (proposal.testingTiming !== undefined && state.config.testingTiming !== proposal.testingTiming)
  ) {
    issues.push({
      code: 'PROPOSAL_INVALIDATED',
      message: 'Engineering craft policy changed since this proposal was approved; create and approve a fresh proposal.',
      details: {
        expectedCommentPolicy: proposal.commentPolicy ?? null,
        currentCommentPolicy: state.config.commentPolicy,
        expectedTestingTiming: proposal.testingTiming ?? null,
        currentTestingTiming: state.config.testingTiming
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
        const livePreview = computeLivePreviewHash(
          workspacePath,
          state.preview,
          state.config.structuralLimits.maxPreviewMb,
          'PREVIEW_CHANGED'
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

function assertProposalInputsFresh(
  workspacePath: string,
  state: ProjectState,
  proposal: ProposalRecord,
  checkPreviewDisk: boolean
): void {
  const issues = collectProposalDriftIssues(workspacePath, state, proposal, checkPreviewDisk);
  const first = issues[0];
  if (first) {
    throw new SecondnatureError(first.code, first.message, first.details);
  }
}

function assertWorkspaceMatchesManifest(workspacePath: string, manifest: DeliveryManifest): DeliverySnapshot {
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

function isUnverifiedVisualSurface(surface: string): boolean {
  return /\bunverified_visual\b/i.test(surface.trim());
}

function getFailedVisualRubricDimensions(rubric: VisualRubric): string[] {
  return Object.entries(rubric)
    .filter(([, ok]) => !ok)
    .map(([dim]) => dim);
}

interface DeliveryEligibilityAssessment {
  eligible: boolean;
  unmetConditions: string[];
  workspaceMatchesManifest: boolean | null;
  currentWorkspace: Record<string, unknown> | null;
  snapshotError?: string;
}

function assessDeliveryEligibility(
  workspacePath: string,
  state: ProjectState
): DeliveryEligibilityAssessment {
  const unmetConditions: string[] = [];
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
      for (const issue of collectProposalDriftIssues(workspacePath, state, latestProposal, true)) {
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

  if (!manifest) {
    unmetConditions.push('Delivery manifest has not been recorded.');
  } else {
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

    const authors = collectAuthorWorkerIds(state);
    const tests = state.endOfPhaseTests;
    if (
      !tests ||
      tests.revisionId !== manifest.revisionId ||
      !manifest.workspaceDigest ||
      tests.workspaceDigest !== manifest.workspaceDigest ||
      (proposalRequired && (!tests.proposalHash || tests.proposalHash !== activeProposalHash))
    ) {
      unmetConditions.push('End-of-phase high-value tests have not been recorded for the delivered revision.');
    } else {
      if (authors.has(tests.testerWorkerId)) {
        unmetConditions.push('End-of-phase tester cannot be an implementing author from this build.');
      }
      if (!tests.passed) {
        unmetConditions.push('End-of-phase tests did not pass.');
      }
      const testedReqs = new Set<string>();
      for (const s of tests.suites) {
        if (s.passed) {
          for (const reqId of s.requirementIds) {
            testedReqs.add(reqId);
          }
        }
      }
      const untestedReqs = activeReqs.filter((r) => !testedReqs.has(r.id)).map((r) => r.id);
      if (untestedReqs.length > 0) {
        unmetConditions.push(`Requirements lacking passing end-of-phase test evidence: ${untestedReqs.join(', ')}.`);
      }
    }

    const acceptedReviews: Partial<Record<'maintainer' | 'edge_cases', FinalReviewEvidence>> = {};
    for (const reviewKey of ['maintainer', 'edge_cases'] as const) {
      const review = state.finalReviews[reviewKey];
      const accepted = isReviewAcceptedForRevision(
        state,
        reviewKey,
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined
      );
      if (!review || !accepted) {
        unmetConditions.push(
          state.targetedReopen?.invalidatedGates.includes(reviewKey)
            ? `Independent final review (${reviewKey}) was invalidated by targeted reopen and is missing for delivered revision.`
            : `Independent final review (${reviewKey}) missing for delivered revision.`
        );
      } else {
        acceptedReviews[reviewKey] = review;
        if (authors.has(review.reviewerWorkerId)) {
          unmetConditions.push(
            `Independent final review (${reviewKey}) cannot be performed by an implementing author.`
          );
        }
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
      }
    }
    if (
      acceptedReviews.maintainer &&
      acceptedReviews.edge_cases &&
      acceptedReviews.maintainer.reviewerWorkerId === acceptedReviews.edge_cases.reviewerWorkerId
    ) {
      unmetConditions.push(
        'Maintainer review and edge-case discovery review must be performed by two distinct independent reviewers.'
      );
    }

    if (state.hasUi) {
      const visual = state.visualQa;
      const visualAccepted = isVisualQaAcceptedForRevision(
        state,
        manifest.revisionId,
        manifest.workspaceDigest,
        proposalRequired ? activeProposalHash : undefined,
        proposalRequired ? activePreviewHash : undefined
      );
      if (!visual || !visualAccepted) {
        unmetConditions.push(
          state.targetedReopen?.invalidatedGates.includes('visual_qa')
            ? 'Running-app Visual UX/UI inspection was invalidated by targeted reopen and is missing for delivered revision (UNVERIFIED_VISUAL).'
            : 'Running-app Visual UX/UI inspection missing for delivered revision (UNVERIFIED_VISUAL).'
        );
      } else {
        if (!visual.applicable) {
          unmetConditions.push(
            'Visual UX/UI inspection was marked inapplicable on a UI project (hasUi=true); run live visual inspection.'
          );
        }
        if (authors.has(visual.reviewerWorkerId)) {
          unmetConditions.push(
            'Visual UX/UI reviewer cannot be an implementing author from this build.'
          );
        }
        if (isUnverifiedVisualSurface(visual.surface)) {
          unmetConditions.push(
            'Running-app Visual UX/UI inspection recorded UNVERIFIED_VISUAL surface without live graphical inspection.'
          );
        }
        const failedDims = getFailedVisualRubricDimensions(visual.rubric);
        if (failedDims.length > 0 || !visual.passed) {
          unmetConditions.push(
            failedDims.length > 0
              ? `Visual UX/UI rubric failed dimensions: ${failedDims.join(', ')}.`
              : 'Visual UX/UI inspection did not pass.'
          );
        }
      }
    }
  }

  return {
    eligible: unmetConditions.length === 0,
    unmetConditions,
    workspaceMatchesManifest,
    currentWorkspace,
    snapshotError
  };
}

function buildCompactStatus(state: ProjectState, paths: ProjectPaths): Record<string, unknown> {
  const leases = activeLeases(state);
  const expired = leases.filter((l) => l.expired);
  const latestProposal = getLatestProposal(state);
  const footprint = measureWorkspaceFootprint(state.workspacePath);
  const diskDeltaMb = Math.max(0, Math.round((footprint.diskUsageMb - state.baseline.diskUsageMb) * 100) / 100);
  const assessment = assessDeliveryEligibility(state.workspacePath, state);
  const hygieneCurrentlyFailed =
    footprint.duplicateRepoDirs.length > 0 ||
    diskDeltaMb > state.config.structuralLimits.maxDiskGrowthMb ||
    (state.config.commentPolicy === 'none' &&
      (state.lastHygieneReport?.commentViolations.length ?? 0) > 0);
  const currentlyVerified = assessment.eligible && !hygieneCurrentlyFailed;

  const effectivePhase: ProjectPhase =
    (state.phase === 'VERIFIED' || state.phase === 'DELIVERED') && !currentlyVerified
      ? 'UNVERIFIED'
      : state.phase;

  const counts: Record<string, number> = {};
  for (const t of state.tickets) {
    const presentedStatus: TicketStatus =
      t.status === 'VERIFIED' && !currentlyVerified ? 'INTEGRATED' : t.status;
    counts[presentedStatus] = (counts[presentedStatus] ?? 0) + 1;
  }

  const proposalDrift =
    latestProposal && !latestProposal.invalidatedReason
      ? collectProposalDriftIssues(state.workspacePath, state, latestProposal, true)
      : [];

  return {
    projectId: state.projectId,
    workspacePath: state.workspacePath,
    assignmentType: state.assignmentType,
    hasUi: state.hasUi,
    phase: effectivePhase,
    originalRequest: state.originalRequest,
    briefHash: computeBriefHash(state),
    recordPaths: buildRecordPaths(paths),
    deliveryManifestChangedFiles: state.deliveryManifest?.changedFiles ?? [],
    config: {
      sourcePath: state.config.sourcePath ?? null,
      profile: state.config.profile,
      commentPolicy: state.config.commentPolicy,
      testingTiming: state.config.testingTiming,
      structuralLimits: state.config.structuralLimits
    },
    requirementsCount: state.requirements.filter((r) => r.status === 'active').length,
    openQuestionsCount: state.openQuestions.length,
    researchCount: state.research.length,
    decisionsCount: state.decisions.length,
    plans: {
      slotASubmitted: Boolean(state.sealedPlans.A),
      slotBSubmitted: Boolean(state.sealedPlans.B),
      criticReviewed: Boolean(state.planReview),
      selectedTitle: state.planReview?.selectedTitle ?? null
    },
    proposal: latestProposal
      ? {
          revision: latestProposal.revision,
          proposalHash: latestProposal.proposalHash,
          approved:
            Boolean(latestProposal.approvedAt) &&
            !latestProposal.invalidatedReason &&
            proposalDrift.length === 0,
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
        state.config.structuralLimits.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens
    },
    leases: {
      activeCount: leases.length,
      maxConcurrentWorkers: state.config.structuralLimits.maxConcurrentWorkers,
      expiredCount: expired.length,
      items: leases.map((l) => ({
        leaseId: l.lease.leaseId,
        ticketId: l.ticketId,
        workerId: l.lease.workerId,
        role: l.lease.role,
        proposalHash: l.lease.proposalHash ?? null,
        depth: l.lease.depth,
        expired: l.expired
      }))
    },
    storage: {
      baselineDiskMb: state.baseline.diskUsageMb,
      diskDeltaMb,
      maxDiskGrowthMb: state.config.structuralLimits.maxDiskGrowthMb,
      duplicateRepoDirs: footprint.duplicateRepoDirs,
      recordsDir: paths.projectDir
    },
    verification: {
      currentlyVerified,
      deliveryRevision: state.deliveryManifest?.revisionId ?? null,
      workspaceDigest: state.deliveryManifest?.workspaceDigest ?? null,
      workspaceMatchesManifest: assessment.workspaceMatchesManifest,
      driftDetected: Boolean(state.deliveryManifest && assessment.workspaceMatchesManifest === false),
      snapshotError: assessment.snapshotError ?? null,
      unmetConditions: assessment.unmetConditions,
      testsRecorded: Boolean(state.endOfPhaseTests),
      testsPassed: state.endOfPhaseTests?.passed ?? false,
      maintainerReviewRecorded: Boolean(state.finalReviews.maintainer),
      edgeCasesReviewRecorded: Boolean(state.finalReviews.edge_cases),
      visualQaPassed: state.visualQa?.passed ?? false,
      targetedReopen: formatTargetedReopen(state.targetedReopen),
      lastVerifiedDelivery: state.lastVerifiedDelivery ?? null
    }
  };
}

export function projectInit(input: ProjectInitInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    ensureProjectLayout(paths);
    const existing = loadProjectState(paths);
    let archivedPreviousRunPath: string | undefined;

    if (existing && input.startNewRun) {
      if (!input.originalRequest || input.originalRequest.trim().length === 0) {
        throw new SecondnatureError('EMPTY_REQUEST', 'originalRequest must be a non-empty string.');
      }
      archivedPreviousRunPath = archiveCurrentRun(paths);
    } else if (existing) {
      const now = new Date().toISOString();
      existing.totalProjectReopens = existing.totalProjectReopens ?? 0;
      existing.totalQaRejections = existing.totalQaRejections ?? 0;
      const reloaded = reloadEffectiveConfig(workspacePath, existing, input.limitOverrides);
      existing.config = reloaded.config;
      if (reloaded.limitsChangedFromApprovedProposal) {
        invalidateLatestProposalIfDrifted(
          existing,
          'Structural limits changed in configuration after proposal creation; fresh approval required.',
          now,
          'PLANNING'
        );
      }

      const isCompletedPriorRun =
        (existing.phase === 'VERIFIED' || existing.phase === 'DELIVERED') &&
        input.originalRequest.trim().length > 0 &&
        input.originalRequest.trim() !== existing.originalRequest.trim();
      if (isCompletedPriorRun) {
        saveProjectState(paths, existing);
        return {
          existing: true,
          completedPriorRun: true,
          hint: `The existing project run is already ${existing.phase}. Pass startNewRun: true to archive the finished run and initialize a new build.`,
          status: buildCompactStatus(existing, paths),
          recordPaths: buildRecordPaths(paths)
        };
      }

      const isStandalone = existing.assignmentType !== 'full_build';
      const upgradingAssignment = isStandalone && input.assignmentType === 'full_build';
      const upgradingHasUi = input.hasUi === true && !existing.hasUi;
      if (upgradingAssignment || upgradingHasUi) {
        const prevAssignment = existing.assignmentType;
        const prevHasUi = existing.hasUi;
        const prevRequest = existing.originalRequest;

        if (upgradingAssignment) {
          existing.assignmentType = 'full_build';
          if (input.hasUi !== undefined) {
            existing.hasUi = input.hasUi;
          }
        } else if (upgradingHasUi) {
          existing.hasUi = true;
        }
        if (upgradingHasUi) {
          invalidateLatestProposalIfDrifted(
            existing,
            'Project upgraded to include a UI surface (hasUi=true); fresh preview and approval required.',
            now,
            'PLANNING'
          );
          clearDeliveryEvidence(existing);
          demoteVerifiedTickets(existing, now);
        }

        const requestChanged =
          input.originalRequest.trim().length > 0 &&
          input.originalRequest.trim() !== prevRequest.trim();
        if (requestChanged) {
          if (upgradingAssignment) {
            existing.originalRequest = input.originalRequest;
          } else {
            existing.originalRequest = `${prevRequest}\n\nUpgrade context: ${input.originalRequest}`;
          }
        }

        const addedReqIds: string[] = [];
        for (const item of input.initialRequirements ?? []) {
          const duplicate = existing.requirements.some(
            (r) => (item.id && r.id === item.id) || r.text.trim() === item.text.trim()
          );
          if (duplicate) {
            continue;
          }
          const reqId = item.id ?? allocateNextRequirementId(existing.requirements);
          existing.requirements.push({
            id: reqId,
            text: item.text,
            status: 'active',
            revision: 1,
            source: 'original_request',
            acceptanceCriteria: item.acceptanceCriteria ?? [],
            createdAt: now,
            updatedAt: now
          });
          addedReqIds.push(reqId);
        }

        const priorResearchCount = existing.research.length;
        const priorDecisionCount = existing.decisions.length;
        const provenanceNote = requestChanged
          ? ` Original ${prevAssignment} request preserved verbatim: "${prevRequest}". Upgraded request: "${input.originalRequest}".`
          : '';
        const reqsNote = addedReqIds.length > 0 ? ` Appended requirements: ${addedReqIds.join(', ')}.` : '';
        existing.decisions.push({
          id: `DEC-${String(existing.decisions.length + 1).padStart(2, '0')}`,
          question: `Upgrade run from ${prevAssignment} (hasUi=${prevHasUi}) to ${existing.assignmentType} (hasUi=${existing.hasUi})`,
          recommendation: 'Upgrade in place so prior research findings and decisions carry directly into the build.',
          chosen: `Upgraded to ${existing.assignmentType} (hasUi=${existing.hasUi}) while preserving ${priorResearchCount} research finding(s) and ${priorDecisionCount} prior decision(s).`,
          alternatives: ['Archive previous run with startNewRun: true and start fresh'],
          consequences: `Prior research and decisions preserved in place.${reqsNote}${provenanceNote}`,
          decidedBy: 'user',
          createdAt: now
        });

        saveProjectState(paths, existing);
        return {
          existing: true,
          upgraded: true,
          upgradedFrom: {
            assignmentType: prevAssignment,
            hasUi: prevHasUi
          },
          status: buildCompactStatus(existing, paths),
          recordPaths: buildRecordPaths(paths)
        };
      }

      saveProjectState(paths, existing);
      return {
        existing: true,
        status: buildCompactStatus(existing, paths),
        recordPaths: buildRecordPaths(paths)
      };
    }

    const request = input.originalRequest;
    if (!request || request.trim().length === 0) {
      throw new SecondnatureError('EMPTY_REQUEST', 'originalRequest must be a non-empty string.');
    }

    const config = loadProjectConfig(workspacePath);
    if (input.limitOverrides) {
      config.structuralLimits = mergeStructuralLimits(config.structuralLimits, input.limitOverrides);
    }

    const now = new Date().toISOString();
    const requirements: RequirementRecord[] = (input.initialRequirements ?? []).map((item, idx) => ({
      id: item.id ?? `REQ-${String(idx + 1).padStart(2, '0')}`,
      text: item.text,
      status: 'active',
      revision: 1,
      source: 'original_request',
      acceptanceCriteria: item.acceptanceCriteria ?? [],
      createdAt: now,
      updatedAt: now
    }));

    const state: ProjectState = {
      schemaVersion: 1,
      projectId: computeProjectId(workspacePath),
      workspacePath,
      assignmentType: input.assignmentType ?? 'full_build',
      hasUi: input.hasUi ?? true,
      phase: 'REQUESTED',
      originalRequest: request,
      createdAt: now,
      updatedAt: now,
      config,
      ...(input.limitOverrides ? { limitOverrides: { ...input.limitOverrides } } : {}),
      baseline: captureGitBaseline(workspacePath),
      requirements,
      openQuestions: [],
      amendments: [],
      research: [],
      decisions: [],
      sealedPlans: {},
      proposals: [],
      tickets: [],
      finalReviews: {},
      totalWorkersClaimed: 0,
      totalProjectReopens: 0,
      totalQaRejections: 0
    };

    saveProjectState(paths, state);
    return {
      existing: false,
      ...(archivedPreviousRunPath ? { archivedPreviousRunPath } : {}),
      status: buildCompactStatus(state, paths),
      recordPaths: buildRecordPaths(paths)
    };
  });
}

export function projectStatus(input: ProjectStatusInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const releasedLeases: string[] = [];
    let unblockedTicketId: string | undefined;

    if (input.reconcileExpiredLeases) {
      for (const item of activeLeases(state)) {
        if (item.expired) {
          const ticket = state.tickets.find((t) => t.id === item.ticketId);
          if (ticket && ticket.activeLease) {
            releasedLeases.push(ticket.activeLease.leaseId);
            ticket.activeLease = undefined;
            if (ticket.status === 'IN_PROGRESS') {
              ticket.status = 'REOPENED';
            }
          }
        }
      }
    }

    if (input.releaseLeaseId) {
      for (const ticket of state.tickets) {
        if (ticket.activeLease?.leaseId === input.releaseLeaseId) {
          releasedLeases.push(ticket.activeLease.leaseId);
          ticket.activeLease = undefined;
          if (ticket.status === 'IN_PROGRESS') {
            ticket.status = 'REOPENED';
          }
        }
      }
    }

    if (input.unblockTicketId) {
      const approvalNote = input.humanApprovalNote?.trim();
      if (!approvalNote) {
        throw new SecondnatureError(
          'HUMAN_APPROVAL_REQUIRED',
          'Unblocking an ESCALATED ticket requires a non-empty humanApprovalNote.',
          { ticketId: input.unblockTicketId }
        );
      }
      const ticket = state.tickets.find((t) => t.id === input.unblockTicketId);
      if (!ticket || ticket.status === 'WITHDRAWN') {
        throw new SecondnatureError('TICKET_NOT_FOUND', 'Ticket does not exist or has been withdrawn.', {
          ticketId: input.unblockTicketId
        });
      }
      if (ticket.status !== 'ESCALATED') {
        throw new SecondnatureError(
          'TICKET_NOT_ESCALATED',
          `Only ESCALATED tickets can be unblocked (current: ${ticket.status}).`,
          { ticketId: ticket.id, status: ticket.status }
        );
      }
      const now = new Date().toISOString();
      ticket.status = 'READY';
      ticket.activeLease = undefined;
      ticket.issueAttempts = {};
      ticket.failureFingerprints = [];
      ticket.updatedAt = now;
      if (state.phase === 'STOPPED_LIMIT' && !input.pausePhase) {
        state.phase = 'IMPLEMENTING';
      }
      state.decisions.push({
        id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
        question: `Unblock ESCALATED ticket ${ticket.id} (${ticket.title})`,
        recommendation: 'Require explicit human review and approval before resetting bounded retry locks.',
        chosen: `Unblocked ${ticket.id} back to READY: ${approvalNote}`,
        alternatives: ['Keep ticket escalated', 'Withdraw or restructure ticket'],
        consequences: 'Per-issue attempt counters and identical-failure locks cleared for a fresh correction cycle.',
        decidedBy: 'user',
        scope: 'operational',
        createdAt: now
      });
      unblockedTicketId = ticket.id;
    }

    if (input.pausePhase) {
      state.phase = input.pausePhase;
    } else if (input.resume) {
      const now = new Date().toISOString();
      const reloaded = reloadEffectiveConfig(workspacePath, state);
      state.config = reloaded.config;
      if (reloaded.limitsChangedFromApprovedProposal || reloaded.craftPolicyChangedFromApprovedProposal) {
        invalidateLatestProposalIfDrifted(
          state,
          reloaded.limitsChangedFromApprovedProposal
            ? 'Structural limits changed in configuration while paused; fresh approval required.'
            : 'Engineering craft policy changed in configuration while paused; fresh approval required.',
          now,
          'PLANNING'
        );
      }
      const latest = getLatestProposal(state);
      if (latest && !latest.invalidatedReason) {
        const driftIssues = collectProposalDriftIssues(workspacePath, state, latest, true);
        if (driftIssues.length > 0) {
          invalidateLatestProposalIfDrifted(
            state,
            driftIssues[0]?.message ?? 'Proposal inputs changed while paused.',
            now,
            'PLANNING'
          );
        }
      }
      if (latest?.invalidatedReason) {
        state.phase = 'CHANGE_REVIEW';
      } else if (latest && !latest.approvedAt) {
        state.phase = 'AWAITING_APPROVAL';
      } else if (latest && latest.approvedAt) {
        const allIntegrated =
          state.tickets.length > 0 &&
          state.tickets
            .filter((t) => t.status !== 'WITHDRAWN')
            .every((t) => t.status === 'INTEGRATED' || t.status === 'VERIFIED');
        if (allIntegrated && state.deliveryManifest) {
          const check = assessDeliveryEligibility(workspacePath, state);
          const footprint = measureWorkspaceFootprint(workspacePath);
          const diskDeltaMb = Math.max(0, Math.round((footprint.diskUsageMb - state.baseline.diskUsageMb) * 100) / 100);
          const alreadyVerifiedThisDelivery = Boolean(
            state.lastVerifiedDelivery &&
              state.lastVerifiedDelivery.revisionId === state.deliveryManifest.revisionId &&
              state.lastVerifiedDelivery.workspaceDigest === state.deliveryManifest.workspaceDigest &&
              state.lastVerifiedDelivery.proposalHash === state.deliveryManifest.proposalHash &&
              state.lastHygieneReport?.passed &&
              footprint.duplicateRepoDirs.length === 0 &&
              diskDeltaMb <= state.config.structuralLimits.maxDiskGrowthMb
          );
          state.phase = check.eligible && alreadyVerifiedThisDelivery ? 'VERIFIED' : 'TESTING';
        } else {
          state.phase = allIntegrated ? 'TESTING' : 'IMPLEMENTING';
        }
      } else if (state.planReview) {
        state.phase = 'PLANNING';
      } else if (state.research.length > 0) {
        state.phase = 'CLARIFYING';
      } else {
        state.phase = 'REQUESTED';
      }
    }

    if (releasedLeases.length > 0 || input.pausePhase || input.resume || Boolean(unblockedTicketId)) {
      saveProjectState(paths, state);
    }

    return {
      releasedLeases,
      ...(unblockedTicketId ? { unblockedTicketId } : {}),
      status: buildCompactStatus(state, paths)
    };
  });
}

export function recordResearch(input: RecordResearchInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    if (!input.sources || input.sources.length === 0) {
      throw new SecondnatureError('MISSING_SOURCES', 'Research findings must cite at least one primary source.');
    }

    const now = new Date().toISOString();
    const sources: ResearchSource[] = input.sources.map((s) => ({
      url: s.url,
      title: s.title,
      retrievedAt: s.retrievedAt ?? now
    }));

    const id = `RES-${String(state.research.length + 1).padStart(2, '0')}`;
    state.research.push({
      id,
      topic: input.topic,
      conclusion: input.conclusion,
      sources,
      alternatives: input.alternatives ?? [],
      constraints: input.constraints ?? [],
      createdAt: now
    });

    if (state.phase === 'REQUESTED') {
      state.phase = 'RESEARCHING';
    }

    const latestProposal = getLatestProposal(state);
    const nextBriefHash = computeBriefHash(state);
    if (latestProposal && !latestProposal.invalidatedReason && latestProposal.briefHash !== nextBriefHash) {
      invalidateLatestProposalIfDrifted(state, 'Research findings updated after proposal creation.', now, 'CLARIFYING');
    }

    saveProjectState(paths, state);
    return {
      findingId: id,
      researchCount: state.research.length,
      phase: state.phase,
      briefHash: nextBriefHash
    };
  });
}

export function updateBrief(input: UpdateBriefInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const now = new Date().toISOString();

    if (input.mode === 'amend') {
      if (!input.amendment || !input.amendment.summary.trim() || !input.amendment.verbatimText.trim()) {
        throw new SecondnatureError(
          'INVALID_AMENDMENT',
          'Amendment mode requires amendment.summary and amendment.verbatimText.'
        );
      }
    }

    if (input.requirements) {
      for (const req of input.requirements) {
        const existing = state.requirements.find((r) => r.id === req.id);
        if (existing) {
          existing.text = req.text;
          existing.status = req.status === 'removed' ? 'removed' : 'active';
          existing.revision += 1;
          existing.source = input.mode === 'amend' ? 'amendment' : 'clarification';
          if (req.acceptanceCriteria) {
            existing.acceptanceCriteria = req.acceptanceCriteria;
          }
          existing.updatedAt = now;
        } else {
          state.requirements.push({
            id: req.id,
            text: req.text,
            status: req.status === 'removed' ? 'removed' : 'active',
            revision: 1,
            source: input.mode === 'amend' ? 'amendment' : 'clarification',
            acceptanceCriteria: req.acceptanceCriteria ?? [],
            createdAt: now,
            updatedAt: now
          });
        }
      }
    }

    if (input.decisions) {
      for (const dec of input.decisions) {
        const record: DecisionRecord = {
          id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
          question: dec.question,
          recommendation: dec.recommendation,
          chosen: dec.chosen,
          alternatives: dec.alternatives ?? [],
          consequences: dec.consequences,
          decidedBy: dec.decidedBy,
          createdAt: now
        };
        state.decisions.push(record);
      }
    }

    if (input.openQuestions !== undefined) {
      state.openQuestions = input.openQuestions;
    }

    let affectedTicketIds: string[] = [];
    let invalidatedProposalRevision: number | null = null;

    if (input.mode === 'amend' && input.amendment) {
      const affectedReqs = new Set(input.amendment.affectedRequirementIds);
      const affectedTickets = findAffectedTicketsTransitively(state.tickets, affectedReqs);
      affectedTicketIds = [...affectedTickets];

      for (const ticket of state.tickets) {
        if (affectedTickets.has(ticket.id)) {
          ticket.revisionInvalidated = true;
          ticket.activeLease = undefined;
          if (
            ticket.status === 'ACCEPTED' ||
            ticket.status === 'INTEGRATED' ||
            ticket.status === 'VERIFIED' ||
            ticket.status === 'IN_PROGRESS' ||
            ticket.status === 'IN_QA'
          ) {
            ticket.status = 'REOPENED';
          }
          ticket.updatedAt = now;
        }
      }

      const latest = getLatestProposal(state);
      if (latest && !latest.invalidatedReason) {
        latest.invalidatedReason = `Amended: ${input.amendment.summary}`;
        latest.approvedAt = undefined;
        invalidatedProposalRevision = latest.revision;
      }

      releaseAllActiveLeases(state, now);
      clearDeliveryEvidence(state);
      demoteVerifiedTickets(state, now);
      state.phase = 'CHANGE_REVIEW';

      state.amendments.push({
        id: `AMD-${String(state.amendments.length + 1).padStart(2, '0')}`,
        summary: input.amendment.summary,
        verbatimText: input.amendment.verbatimText,
        affectedRequirementIds: [...affectedReqs],
        affectedTicketIds,
        createdAt: now
      });
    } else {
      const latest = getLatestProposal(state);
      const nextBriefHash = computeBriefHash(state);
      if (latest && !latest.invalidatedReason && latest.briefHash !== nextBriefHash) {
        const invalidated = invalidateLatestProposalIfDrifted(
          state,
          'Brief updated via clarify after proposal creation.',
          now,
          'CLARIFYING'
        );
        invalidatedProposalRevision = invalidated.invalidatedRevision;
      } else if (state.phase === 'REQUESTED' || state.phase === 'RESEARCHING') {
        state.phase = 'CLARIFYING';
      }
    }

    saveProjectState(paths, state);
    return {
      mode: input.mode,
      phase: state.phase,
      briefHash: computeBriefHash(state),
      affectedTicketIds,
      invalidatedProposalRevision
    };
  });
}

export function planSubmit(input: PlanSubmitInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const otherSlot = input.slot === 'A' ? 'B' : 'A';
    const sibling = state.sealedPlans[otherSlot];

    if (sibling && sibling.workerId === input.workerId) {
      throw new SecondnatureError(
        'PLANNER_NOT_INDEPENDENT',
        'Planner A and Planner B must have distinct worker identities.',
        { slot: input.slot, workerId: input.workerId }
      );
    }

    const briefHash = computeBriefHash(state);
    const plan: SealedPlan = {
      slot: input.slot,
      workerId: input.workerId,
      briefHash,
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
      state.phase === 'REQUESTED' ||
      state.phase === 'RESEARCHING' ||
      state.phase === 'CLARIFYING' ||
      state.phase === 'CHANGE_REVIEW'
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
}

export function planFinalize(input: PlanFinalizeInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const currentBriefHash = computeBriefHash(state);
    const planA = state.sealedPlans.A;
    const planB = state.sealedPlans.B;

    if (state.config.requireIndependentPlans) {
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
      if (input.reviewerWorkerId === planA.workerId || input.reviewerWorkerId === planB.workerId) {
        throw new SecondnatureError(
          'CRITIC_NOT_INDEPENDENT',
          'The plan critic must be distinct from both Planner A and Planner B.',
          { reviewerWorkerId: input.reviewerWorkerId }
        );
      }
    }

    if (input.action === 'unlock') {
      return {
        briefHash: currentBriefHash,
        planA: planA ?? null,
        planB: planB ?? null
      };
    }

    if (
      !input.decision ||
      !input.selectedTitle ||
      !input.selectedArchitecture ||
      !input.rationale ||
      !input.criteriaAssessment ||
      Object.keys(input.criteriaAssessment).length === 0
    ) {
      throw new SecondnatureError(
        'INCOMPLETE_PLAN_REVIEW',
        'record_review requires decision, selectedTitle, selectedArchitecture, rationale, and criteriaAssessment.'
      );
    }

    const reviewNow = new Date().toISOString();
    const review: PlanReview = {
      reviewerWorkerId: input.reviewerWorkerId,
      briefHash: currentBriefHash,
      decision: input.decision,
      selectedTitle: input.selectedTitle,
      selectedArchitecture: input.selectedArchitecture,
      rationale: input.rationale,
      criteriaAssessment: input.criteriaAssessment,
      tradeOffs: input.tradeOffs ?? [],
      reviewedAt: reviewNow
    };

    if (input.decision === 'reject_both') {
      state.sealedPlans = {};
    }
    state.planReview = review;

    const latestProposal = getLatestProposal(state);
    const nextPlanHash = canonicalHash(state.planReview ?? null);
    if (latestProposal && !latestProposal.invalidatedReason && latestProposal.planHash !== nextPlanHash) {
      invalidateLatestProposalIfDrifted(state, 'Architecture plan review updated after proposal creation.', reviewNow, 'PLANNING');
    } else {
      state.phase = 'PLANNING';
    }

    saveProjectState(paths, state);
    return {
      decision: review.decision,
      selectedTitle: review.selectedTitle,
      briefHash: currentBriefHash,
      requiresReplan: review.decision === 'reject_both'
    };
  });
}

export function ticketUpsert(input: TicketUpsertInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const now = new Date().toISOString();
    const activeReqIds = new Set(
      state.requirements.filter((r) => r.status === 'active').map((r) => r.id)
    );

    const nextTickets = state.tickets.map((t) => ({
      ...t,
      issueAttempts: { ...(t.issueAttempts ?? {}) }
    }));
    const byId = new Map<string, TicketRecord>();
    for (const t of nextTickets) {
      byId.set(t.id, t);
    }

    for (const item of input.tickets) {
      const existing = byId.get(item.id);
      if (item.withdraw) {
        if (existing) {
          existing.status = 'WITHDRAWN';
          existing.activeLease = undefined;
          existing.updatedAt = now;
        }
        continue;
      }

      const validReqs = item.requirementIds.filter((id) => activeReqIds.has(id));
      const invalidReqs = item.requirementIds.filter((id) => !activeReqIds.has(id));
      if (invalidReqs.length > 0) {
        throw new SecondnatureError('UNKNOWN_REQUIREMENT', 'Ticket references unknown or inactive requirement IDs.', {
          ticketId: item.id,
          invalidReqs
        });
      }

      if (validReqs.length === 0 && !(item.isTechnicalDependency && item.technicalJustification?.trim())) {
        throw new SecondnatureError(
          'UNTRACED_TICKET',
          'Every ticket must reference an active requirement ID or declare isTechnicalDependency with technicalJustification.',
          { ticketId: item.id }
        );
      }

      if (!item.ownedPaths || item.ownedPaths.length === 0) {
        throw new SecondnatureError('MISSING_OWNED_PATHS', 'Every ticket must declare ownedPaths to prevent edit conflicts.', {
          ticketId: item.id
        });
      }

      const normalizedPaths = item.ownedPaths.map((p) => {
        const normalized = normalizeRepoPath(workspacePath, p);
        if (normalized.startsWith('..')) {
          throw new SecondnatureError('PATH_OUTSIDE_WORKSPACE', 'ownedPaths cannot escape the project workspace.', {
            ticketId: item.id,
            path: p
          });
        }
        return normalized;
      });

      if (existing) {
        existing.title = item.title;
        existing.description = item.description;
        existing.discipline = item.discipline;
        existing.requirementIds = validReqs;
        existing.isTechnicalDependency = Boolean(item.isTechnicalDependency);
        existing.technicalJustification = item.technicalJustification;
        existing.dependencies = item.dependencies ?? [];
        existing.ownedPaths = normalizedPaths;
        existing.interfaces = item.interfaces ?? [];
        existing.acceptanceCriteria = item.acceptanceCriteria;
        if (existing.status === 'WITHDRAWN') {
          existing.status = 'PENDING';
        }
        existing.updatedAt = now;
      } else {
        const created: TicketRecord = {
          id: item.id,
          title: item.title,
          description: item.description,
          discipline: item.discipline,
          requirementIds: validReqs,
          isTechnicalDependency: Boolean(item.isTechnicalDependency),
          technicalJustification: item.technicalJustification,
          dependencies: item.dependencies ?? [],
          ownedPaths: normalizedPaths,
          interfaces: item.interfaces ?? [],
          acceptanceCriteria: item.acceptanceCriteria,
          status: 'PENDING',
          authorWorkerIds: [],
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

    state.tickets = nextTickets;
    refreshReadyTickets(state);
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
      ticketsHash,
      proposalInvalidated: invalidatedProposalRevision !== null,
      invalidatedProposalRevision
    };
  });
}

export function proposalCreate(input: ProposalCreateInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    if (state.assignmentType === 'full_build' && (!state.planReview || state.planReview.decision === 'reject_both')) {
      throw new SecondnatureError(
        'PLAN_REVIEW_REQUIRED',
        'A finalized Critic plan review is required before creating a build proposal.'
      );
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

    if (state.hasUi && state.config.requireVisualPreview) {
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

    const previewCandidate = resolvePreviewLocationCandidate(workspacePath, input.preview.location);
    if (input.preview.isolatedFromProduction && previewCandidate.isExplicitPath) {
      const realCandidate = resolveRealOrNormalized(previewCandidate.fsPath);
      const realPreviewsDir = resolveRealOrNormalized(paths.previewsDir);
      const gitRoots = findContainingGitRoots(workspacePath);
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

    const computedPreview = computeLivePreviewHash(
      workspacePath,
      input.preview,
      state.config.structuralLimits.maxPreviewMb,
      'PREVIEW_NOT_FOUND'
    );
    if (input.preview.contentHash && input.preview.contentHash !== computedPreview.contentHash) {
      throw new SecondnatureError(
        'STALE_PREVIEW',
        'Supplied preview contentHash does not match the actual preview contents on disk.',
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

    const briefHash = computeBriefHash(state);
    const planHash = canonicalHash(state.planReview ?? null);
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
      structuralLimits: state.config.structuralLimits,
      commentPolicy: state.config.commentPolicy,
      testingTiming: state.config.testingTiming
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
      structuralLimits: { ...state.config.structuralLimits },
      commentPolicy: state.config.commentPolicy,
      testingTiming: state.config.testingTiming,
      createdAt: now
    };

    state.preview = preview;
    state.proposals.push(proposal);
    state.phase = 'AWAITING_APPROVAL';
    saveProjectState(paths, state);

    return {
      revision,
      proposalHash,
      briefHash,
      ticketsHash,
      previewVerificationMode: computedPreview.verificationMode,
      ...(computedPreview.verificationNote ? { previewVerificationNote: computedPreview.verificationNote } : {}),
      ...(releasedLeases.length > 0 ? { releasedLeases } : {}),
      phase: state.phase
    };
  });
}

export function proposalApprove(input: ProposalApproveInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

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
      state.phase = 'AWAITING_APPROVAL';
      saveProjectState(paths, state);
      return {
        approved: false,
        withdrawn: wasApproved,
        releasedLeases,
        revision: latest.revision,
        phase: state.phase
      };
    }

    assertProposalInputsFresh(workspacePath, state, latest, true);

    latest.approvedAt = new Date().toISOString();
    latest.withdrawnAt = undefined;
    latest.approvalNote = input.approvalNote;
    for (const ticket of state.tickets) {
      ticket.revisionInvalidated = false;
    }
    refreshReadyTickets(state);
    state.phase = 'IMPLEMENTING';
    saveProjectState(paths, state);

    return {
      approved: true,
      revision: latest.revision,
      proposalHash: latest.proposalHash,
      phase: state.phase,
      readyTickets: state.tickets.filter((t) => t.status === 'READY' || t.status === 'REOPENED').map((t) => t.id)
    };
  });
}

export function ticketClaim(input: TicketClaimInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);

    if (
      state.phase === 'PAUSED_USER' ||
      state.phase === 'STOPPED_LIMIT' ||
      state.phase === 'CHANGE_REVIEW' ||
      state.phase === 'BLOCKED_PERMISSION'
    ) {
      throw new SecondnatureError('PROJECT_PAUSED_OR_BLOCKED', `Cannot claim tickets while project is in phase ${state.phase}.`, {
        phase: state.phase
      });
    }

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
    assertProposalInputsFresh(workspacePath, state, latestProposal, true);

    const ticket = state.tickets.find((t) => t.id === input.ticketId);
    if (!ticket || ticket.status === 'WITHDRAWN') {
      throw new SecondnatureError('TICKET_NOT_FOUND', 'Ticket does not exist or has been withdrawn.', {
        ticketId: input.ticketId
      });
    }

    const leases = activeLeases(state);
    if (ticket.activeLease) {
      const leaseInfo = leases.find((l) => l.ticketId === ticket.id);
      if (leaseInfo?.expired) {
        throw new SecondnatureError(
          'EXPIRED_LEASE_NEEDS_RECONCILIATION',
          'Ticket has an expired lease from an interrupted run. Reconcile via sn_project_status before claiming.',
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
      depth = parent.lease.depth + 1;
    }

    if (depth > state.config.structuralLimits.maxDelegationDepth) {
      throw new SecondnatureError('DEPTH_LIMIT_EXCEEDED', 'Delegation depth exceeds configured structural limit.', {
        depth,
        maxDelegationDepth: state.config.structuralLimits.maxDelegationDepth
      });
    }

    if (leases.length >= state.config.structuralLimits.maxConcurrentWorkers) {
      throw new SecondnatureError(
        'CONCURRENCY_LIMIT_EXCEEDED',
        'Active concurrent worker limit reached.',
        {
          activeWorkers: leases.length,
          maxConcurrentWorkers: state.config.structuralLimits.maxConcurrentWorkers
        }
      );
    }

    const footprint = measureWorkspaceFootprint(workspacePath);
    const diskDeltaMb = Math.max(0, Math.round((footprint.diskUsageMb - state.baseline.diskUsageMb) * 100) / 100);
    if (footprint.duplicateRepoDirs.length > 0) {
      throw new SecondnatureError(
        'DUPLICATE_REPO_DETECTED',
        'Nested .git directory detected inside workspace. Remove duplicate clones before dispatching new work.',
        { duplicateRepoDirs: footprint.duplicateRepoDirs }
      );
    }
    if (diskDeltaMb > state.config.structuralLimits.maxDiskGrowthMb) {
      throw new SecondnatureError(
        'DISK_LIMIT_EXCEEDED',
        'Workspace storage growth exceeds configured structural limit.',
        { diskDeltaMb, maxDiskGrowthMb: state.config.structuralLimits.maxDiskGrowthMb }
      );
    }

    if (input.role === 'specialist') {
      if (ticket.status === 'ESCALATED') {
        throw new SecondnatureError(
          'TICKET_ESCALATED',
          'Ticket hit its bounded correction limit and is escalated for human/lead intervention.',
          {
            attemptCount: ticket.attemptCount,
            issueAttempts: ticket.issueAttempts ?? {},
            totalProjectReopens: state.totalProjectReopens ?? 0,
            maxProjectReopens:
              state.config.structuralLimits.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens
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

      const byId = new Map(state.tickets.map((t) => [t.id, t]));
      const unmetDeps = ticket.dependencies.filter((depId) => {
        const dep = byId.get(depId);
        return !dep || !isDependencySatisfied(dep.status);
      });
      if (unmetDeps.length > 0) {
        throw new SecondnatureError('UNMET_DEPENDENCIES', 'Prerequisite tickets are not yet accepted.', {
          unmetDeps
        });
      }

      for (const active of leases) {
        const other = byId.get(active.ticketId);
        if (!other) {
          continue;
        }
        for (const p1 of ticket.ownedPaths) {
          for (const p2 of other.ownedPaths) {
            if (pathsOverlap(p1, p2)) {
              throw new SecondnatureError(
                'OWNERSHIP_CONFLICT',
                'Ticket ownedPaths overlap with another actively leased ticket.',
                { conflictingTicketId: other.id, pathA: p1, pathB: p2 }
              );
            }
          }
        }
      }

      if (!ticket.authorWorkerIds.includes(input.workerId)) {
        ticket.authorWorkerIds.push(input.workerId);
      }
      ticket.status = 'IN_PROGRESS';
    } else if (input.role === 'qa') {
      if (ticket.status !== 'IN_QA') {
        throw new SecondnatureError('TICKET_NOT_IN_QA', `QA can only claim tickets in IN_QA (current: ${ticket.status}).`);
      }
      if (ticket.authorWorkerIds.includes(input.workerId)) {
        throw new SecondnatureError(
          'SELF_REVIEW_FORBIDDEN',
          'An implementing author cannot claim independent QA on their own ticket.',
          { ticketId: ticket.id, workerId: input.workerId }
        );
      }
    } else if (input.role === 'integrator') {
      if (ticket.status !== 'ACCEPTED') {
        throw new SecondnatureError(
          'TICKET_NOT_ACCEPTED',
          `Integrator can only claim tickets in ACCEPTED status (current: ${ticket.status}).`
        );
      }
    }

    const nowMs = Date.now();
    const lease = {
      leaseId: `lease_${crypto.randomBytes(6).toString('hex')}`,
      workerId: input.workerId,
      role: input.role,
      ticketId: ticket.id,
      proposalHash: latestProposal.proposalHash,
      parentLeaseId: input.parentLeaseId,
      depth,
      claimedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + state.config.structuralLimits.leaseTtlSeconds * 1000).toISOString()
    };

    ticket.activeLease = lease;
    ticket.updatedAt = lease.claimedAt;
    state.totalWorkersClaimed += 1;
    saveProjectState(paths, state);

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
        maxCorrectionAttempts: state.config.structuralLimits.maxCorrectionAttempts
      },
      craftPolicy: {
        profile: state.config.profile,
        commentPolicy: state.config.commentPolicy,
        testingTiming: state.config.testingTiming
      }
    };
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

function formatTargetedReopen(
  targeted: TargetedReopenState | undefined
): {
  priorRevisionId: string | null;
  invalidatedGates: VerificationGate[];
  reopenedTicketIds: string[];
} | null {
  if (!targeted) {
    return null;
  }
  return {
    priorRevisionId: targeted.priorRevisionId ?? null,
    invalidatedGates: [...targeted.invalidatedGates],
    reopenedTicketIds: [...targeted.reopenedTicketIds]
  };
}

function isFinalReviewPassing(
  state: ProjectState,
  review: FinalReviewEvidence | undefined,
  revisionId: string | undefined,
  workspaceDigest?: string,
  proposalHash?: string
): boolean {
  if (!review || !revisionId || !workspaceDigest || review.revisionId !== revisionId) {
    return false;
  }
  if (!review.workspaceDigest || review.workspaceDigest !== workspaceDigest) {
    return false;
  }
  if (proposalHash !== undefined && review.proposalHash !== proposalHash) {
    return false;
  }
  if (collectAuthorWorkerIds(state).has(review.reviewerWorkerId)) {
    return false;
  }
  if (review.verdict !== 'approve') {
    return false;
  }
  if (review.findings.some((f) => f.severity === 'blocking' && !f.resolved)) {
    return false;
  }
  return (
    review.productFidelityChecked &&
    review.engineeringEconomyChecked &&
    review.usabilityChecked
  );
}

function isVisualQaPassing(
  state: ProjectState,
  visualQa: VisualQaEvidence | undefined,
  revisionId: string | undefined,
  workspaceDigest?: string,
  proposalHash?: string,
  previewHash?: string
): boolean {
  if (!visualQa || !revisionId || !workspaceDigest || visualQa.revisionId !== revisionId || !visualQa.passed) {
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
  if (collectAuthorWorkerIds(state).has(visualQa.reviewerWorkerId)) {
    return false;
  }
  if (state.hasUi) {
    if (!visualQa.applicable || isUnverifiedVisualSurface(visualQa.surface)) {
      return false;
    }
    if (getFailedVisualRubricDimensions(visualQa.rubric).length > 0) {
      return false;
    }
  }
  return true;
}

function isReviewAcceptedForRevision(
  state: ProjectState,
  gate: 'maintainer' | 'edge_cases',
  currentRevisionId: string,
  currentWorkspaceDigest?: string,
  currentProposalHash?: string
): boolean {
  const review = state.finalReviews[gate];
  if (!review || !currentWorkspaceDigest) {
    return false;
  }
  if (
    review.revisionId === currentRevisionId &&
    review.workspaceDigest === currentWorkspaceDigest &&
    (currentProposalHash === undefined || review.proposalHash === currentProposalHash)
  ) {
    return true;
  }
  const targeted = state.targetedReopen;
  return Boolean(
    targeted?.priorRevisionId &&
      targeted.priorWorkspaceDigest &&
      targeted.targetRevisionId === currentRevisionId &&
      targeted.targetWorkspaceDigest === currentWorkspaceDigest &&
      (currentProposalHash === undefined || targeted.proposalHash === currentProposalHash) &&
      !targeted.invalidatedGates.includes(gate) &&
      review.revisionId === targeted.priorRevisionId &&
      review.workspaceDigest === targeted.priorWorkspaceDigest &&
      (currentProposalHash === undefined || review.proposalHash === currentProposalHash)
  );
}

function isVisualQaAcceptedForRevision(
  state: ProjectState,
  currentRevisionId: string,
  currentWorkspaceDigest?: string,
  currentProposalHash?: string,
  currentPreviewHash?: string
): boolean {
  const visual = state.visualQa;
  if (!visual || !currentWorkspaceDigest) {
    return false;
  }
  if (
    visual.revisionId === currentRevisionId &&
    visual.workspaceDigest === currentWorkspaceDigest &&
    (currentProposalHash === undefined || visual.proposalHash === currentProposalHash) &&
    (currentPreviewHash === undefined || visual.previewHash === currentPreviewHash)
  ) {
    return true;
  }
  const targeted = state.targetedReopen;
  return Boolean(
    targeted?.priorRevisionId &&
      targeted.priorWorkspaceDigest &&
      targeted.targetRevisionId === currentRevisionId &&
      targeted.targetWorkspaceDigest === currentWorkspaceDigest &&
      (currentProposalHash === undefined || targeted.proposalHash === currentProposalHash) &&
      (currentPreviewHash === undefined || targeted.previewHash === currentPreviewHash) &&
      !targeted.invalidatedGates.includes('visual_qa') &&
      visual.revisionId === targeted.priorRevisionId &&
      visual.workspaceDigest === targeted.priorWorkspaceDigest &&
      (currentProposalHash === undefined || visual.proposalHash === currentProposalHash) &&
      (currentPreviewHash === undefined || visual.previewHash === currentPreviewHash)
  );
}

function collectAuthorWorkerIds(state: ProjectState): Set<string> {
  const authors = new Set<string>();
  for (const ticket of state.tickets) {
    for (const author of ticket.authorWorkerIds) {
      authors.add(author);
    }
  }
  return authors;
}

export function ticketTransition(input: TicketTransitionInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const ticket = state.tickets.find((t) => t.id === input.ticketId);
    if (!ticket || ticket.status === 'WITHDRAWN') {
      throw new SecondnatureError('TICKET_NOT_FOUND', 'Ticket does not exist or has been withdrawn.', {
        ticketId: input.ticketId
      });
    }

    const now = new Date().toISOString();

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
      const releasedSiblingLeases: Array<{ ticketId: string; leaseId: string }> = [];
      const holdsIntegratorLease =
        (ticket.activeLease?.role === 'integrator' && ticket.activeLease.workerId === input.workerId) ||
        state.tickets.some(
          (other) =>
            other.id !== ticket.id &&
            other.activeLease?.role === 'integrator' &&
            other.activeLease.workerId === input.workerId
        );
      if (holdsIntegratorLease) {
        for (const other of state.tickets) {
          if (
            other.id !== ticket.id &&
            other.activeLease &&
            other.activeLease.role === 'integrator' &&
            other.activeLease.workerId === input.workerId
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
        input.workerId,
        input.summary,
        input.evidence,
        now,
        'REOPENED',
        input.issueId,
        input.failureSignature
      );
      const reopenScope: ReopenScope = input.reopenScope ?? 'full';
      if (reopenScope === 'targeted') {
        const latestProposal = getLatestProposal(state);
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
            !state.targetedReopen.targetRevisionId &&
            !state.targetedReopen.consumedAt &&
            state.targetedReopen.proposalHash === activeProposalHash &&
            state.targetedReopen.previewHash === activePreviewHash
        );
        const priorRevisionId = chainingUnboundTargeted
          ? state.targetedReopen?.priorRevisionId
          : state.deliveryManifest?.revisionId;
        const priorWorkspaceDigest = chainingUnboundTargeted
          ? state.targetedReopen?.priorWorkspaceDigest
          : state.deliveryManifest?.workspaceDigest;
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
            activeProposalHash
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
            activeProposalHash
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
              activePreviewHash
            ))
        ) {
          invalidatedSet.add('visual_qa');
        }
        const orderedGates: VerificationGate[] = ['maintainer', 'edge_cases', 'visual_qa'];
        const invalidatedGates = orderedGates.filter((gate) => invalidatedSet.has(gate));
        const reopenedTicketSet = new Set<string>(
          chainingUnboundTargeted ? (state.targetedReopen?.reopenedTicketIds ?? []) : []
        );
        reopenedTicketSet.add(ticket.id);

        state.deliveryManifest = undefined;
        state.endOfPhaseTests = undefined;
        if (invalidatedSet.has('maintainer')) {
          delete state.finalReviews.maintainer;
        }
        if (invalidatedSet.has('edge_cases')) {
          delete state.finalReviews.edge_cases;
        }
        if (invalidatedSet.has('visual_qa')) {
          state.visualQa = undefined;
        }
        state.targetedReopen = {
          priorRevisionId,
          priorWorkspaceDigest,
          proposalHash: activeProposalHash,
          previewHash: activePreviewHash,
          invalidatedGates,
          reopenedTicketIds: [...reopenedTicketSet]
        };
      } else {
        clearDeliveryEvidence(state);
      }
      demoteVerifiedTickets(state, now);
      state.phase = 'IMPLEMENTING';
      ticket.updatedAt = now;
      saveProjectState(paths, state);
      return {
        ...buildFailureResponse(state, ticket, failure),
        reopenScope,
        targetedReopen: formatTargetedReopen(state.targetedReopen),
        releasedSiblingLeases
      };
    }

    if (
      state.phase === 'PAUSED_USER' ||
      state.phase === 'STOPPED_LIMIT' ||
      state.phase === 'CHANGE_REVIEW' ||
      state.phase === 'BLOCKED_PERMISSION'
    ) {
      throw new SecondnatureError('PROJECT_PAUSED_OR_BLOCKED', `Cannot transition tickets while project is in phase ${state.phase}.`, {
        phase: state.phase
      });
    }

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
    assertProposalInputsFresh(workspacePath, state, latestProposal, true);

    if (!ticket.activeLease || !input.leaseId || ticket.activeLease.leaseId !== input.leaseId) {
      throw new SecondnatureError('INVALID_LEASE', 'Active leaseId matching this ticket is required for transition.', {
        expectedLeaseId: ticket.activeLease?.leaseId ?? null,
        receivedLeaseId: input.leaseId ?? null
      });
    }
    if (ticket.activeLease.workerId !== input.workerId) {
      throw new SecondnatureError('LEASE_WORKER_MISMATCH', 'workerId does not match the active lease holder.');
    }
    const leaseExpiresMs = Date.parse(ticket.activeLease.expiresAt);
    if (Number.isFinite(leaseExpiresMs) && leaseExpiresMs <= Date.now()) {
      throw new SecondnatureError(
        'EXPIRED_LEASE_NEEDS_RECONCILIATION',
        'Active lease has expired; reconcile via sn_project_status and reclaim before submitting.',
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
      const hygiene = runHygieneScan(
        workspacePath,
        state.baseline,
        state.config.commentPolicy,
        state.config.structuralLimits.maxDiskGrowthMb,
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
        hygienePreview: hygiene
      };
    }

    if (input.targetStatus === 'ACCEPTED') {
      if (ticket.status !== 'IN_QA' || ticket.activeLease.role !== 'qa') {
        throw new SecondnatureError('INVALID_TRANSITION', 'Only an IN_QA independent QA lease can accept a ticket.');
      }
      if (ticket.authorWorkerIds.includes(input.workerId)) {
        throw new SecondnatureError(
          'SELF_REVIEW_FORBIDDEN',
          'Authors cannot accept their own ticket.'
        );
      }
      const hygiene = runHygieneScan(
        workspacePath,
        state.baseline,
        state.config.commentPolicy,
        state.config.structuralLimits.maxDiskGrowthMb,
        ticket.ownedPaths,
        true
      );
      if (state.config.commentPolicy === 'none' && hygiene.commentViolations.length > 0) {
        throw new SecondnatureError(
          'COMMENT_VIOLATIONS_PRESENT',
          'Cannot accept ticket while stray code comments remain in owned source files.',
          { violations: hygiene.commentViolations.slice(0, 20) }
        );
      }
      ticket.status = 'ACCEPTED';
      ticket.lastQaWorkerId = input.workerId;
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
      if (ticket.authorWorkerIds.includes(input.workerId)) {
        throw new SecondnatureError('SELF_REVIEW_FORBIDDEN', 'Authors cannot perform QA on their own ticket.');
      }
      if (!input.summary?.trim() || !input.evidence?.trim()) {
        throw new SecondnatureError('MISSING_EVIDENCE', 'QA rejection requires summary and concrete evidence.');
      }

      ticket.lastQaWorkerId = input.workerId;
      const failure = recordTicketFailure(
        state,
        ticket,
        input.workerId,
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
      if (ticket.status !== 'ACCEPTED' || ticket.activeLease.role !== 'integrator') {
        throw new SecondnatureError(
          'INVALID_TRANSITION',
          'Only an ACCEPTED ticket leased by an integrator can transition to INTEGRATED.'
        );
      }
      ticket.status = 'INTEGRATED';
      ticket.activeLease = undefined;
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

function requireActiveApprovedProposalForVerification(
  workspacePath: string,
  state: ProjectState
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
  assertProposalInputsFresh(workspacePath, state, latestProposal, true);
  return latestProposal;
}

export function verifyDelivery(input: VerifyDeliveryInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const now = new Date().toISOString();

    if (input.action === 'record_manifest') {
      if (!input.manifest) {
        throw new SecondnatureError('MISSING_MANIFEST', 'manifest payload is required for record_manifest.');
      }
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state);
      const changedFiles = input.manifest.changedFiles.map((f) => normalizeRepoPath(workspacePath, f));
      const artifactPaths = input.manifest.artifactPaths.map((p) => p.trim()).filter((p) => p.length > 0);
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

      if (state.targetedReopen) {
        const proposalMatches =
          state.targetedReopen.proposalHash === activeProposal?.proposalHash &&
          state.targetedReopen.previewHash === activeProposal?.previewHash;
        if (!proposalMatches) {
          state.targetedReopen = undefined;
        } else if (!state.targetedReopen.targetRevisionId) {
          state.targetedReopen.targetRevisionId = input.manifest.revisionId;
          state.targetedReopen.targetWorkspaceDigest = snapshot.digest;
        } else if (
          state.targetedReopen.targetRevisionId !== input.manifest.revisionId ||
          state.targetedReopen.targetWorkspaceDigest !== snapshot.digest
        ) {
          state.targetedReopen = undefined;
        }
      }

      const manifest: DeliveryManifest = {
        revisionId: input.manifest.revisionId,
        gitHead: snapshot.gitHead ?? input.manifest.gitHead,
        changedFiles,
        artifactPaths,
        environment: input.manifest.environment,
        proposalHash: activeProposal?.proposalHash,
        previewHash: activeProposal?.previewHash,
        previewContentHash: state.preview?.contentHash,
        workspaceDigest: snapshot.digest,
        artifactDigest: snapshot.artifactDigest,
        artifactHashes: snapshot.artifactHashes,
        isGitRepo: snapshot.isGitRepo,
        dirtyAtRecord: snapshot.dirty,
        recordedAt: now
      };
      state.deliveryManifest = manifest;
      if (state.phase === 'INTEGRATING' || state.phase === 'IMPLEMENTING') {
        state.phase = 'TESTING';
      }
      saveProjectState(paths, state);
      return {
        recorded: 'manifest',
        revisionId: manifest.revisionId,
        gitHead: manifest.gitHead ?? null,
        proposalHash: manifest.proposalHash ?? null,
        workspaceDigest: snapshot.digest,
        artifactDigest: snapshot.artifactDigest,
        dirty: snapshot.dirty,
        phase: state.phase
      };
    }

    if (input.action === 'record_tests') {
      if (!input.tests) {
        throw new SecondnatureError('MISSING_TESTS', 'tests payload is required for record_tests.');
      }
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state);
      if (!state.deliveryManifest || state.deliveryManifest.revisionId !== input.tests.revisionId) {
        throw new SecondnatureError(
          'REVISION_MISMATCH',
          'End-of-phase tests must reference the currently recorded deliveryManifest revisionId.'
        );
      }
      if (activeProposal && state.deliveryManifest.proposalHash !== activeProposal.proposalHash) {
        throw new SecondnatureError(
          'PROPOSAL_MISMATCH',
          'Delivery manifest does not match the current approved proposal; record a fresh deliveryManifest first.'
        );
      }
      assertWorkspaceMatchesManifest(workspacePath, state.deliveryManifest);
      if (collectAuthorWorkerIds(state).has(input.tests.testerWorkerId)) {
        throw new SecondnatureError(
          'TESTER_NOT_INDEPENDENT',
          'End-of-phase tester must be independent of the implementing authors.',
          { testerWorkerId: input.tests.testerWorkerId }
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
      const passed = input.tests.suites.every((s) => s.passed);
      const evidence: EndOfPhaseTestEvidence = {
        testerWorkerId: input.tests.testerWorkerId,
        revisionId: input.tests.revisionId,
        proposalHash: activeProposal?.proposalHash,
        workspaceDigest: state.deliveryManifest.workspaceDigest,
        summary: input.tests.summary,
        suites: input.tests.suites,
        passed,
        recordedAt: now
      };
      state.endOfPhaseTests = evidence;
      if (passed) {
        const currentRev = state.deliveryManifest.revisionId;
        const currentDigest = state.deliveryManifest.workspaceDigest;
        const currentPropHash = activeProposal?.proposalHash;
        const currentPreviewHash = activeProposal?.previewHash;
        const maintainerApproved =
          isReviewAcceptedForRevision(state, 'maintainer', currentRev, currentDigest, currentPropHash) &&
          state.finalReviews.maintainer?.verdict === 'approve';
        const edgeCasesApproved =
          isReviewAcceptedForRevision(state, 'edge_cases', currentRev, currentDigest, currentPropHash) &&
          state.finalReviews.edge_cases?.verdict === 'approve';
        const visualQaAlreadyPassed =
          isVisualQaAcceptedForRevision(
            state,
            currentRev,
            currentDigest,
            currentPropHash,
            currentPreviewHash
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
        revisionId: evidence.revisionId,
        workspaceDigest: evidence.workspaceDigest ?? null,
        passed,
        phase: state.phase
      };
    }

    if (input.action === 'record_review') {
      if (!input.review) {
        throw new SecondnatureError('MISSING_REVIEW', 'review payload is required for record_review.');
      }
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state);
      if (!state.deliveryManifest || state.deliveryManifest.revisionId !== input.review.revisionId) {
        throw new SecondnatureError(
          'REVISION_MISMATCH',
          'Final review must reference the currently recorded deliveryManifest revisionId.'
        );
      }
      if (activeProposal && state.deliveryManifest.proposalHash !== activeProposal.proposalHash) {
        throw new SecondnatureError(
          'PROPOSAL_MISMATCH',
          'Delivery manifest does not match the current approved proposal; record a fresh deliveryManifest first.'
        );
      }
      assertWorkspaceMatchesManifest(workspacePath, state.deliveryManifest);

      if (collectAuthorWorkerIds(state).has(input.review.reviewerWorkerId)) {
        throw new SecondnatureError(
          'REVIEWER_NOT_INDEPENDENT',
          'Final reviewer cannot be an implementing author from this build.',
          { reviewerWorkerId: input.review.reviewerWorkerId }
        );
      }

      const currentRev = state.deliveryManifest.revisionId;
      const currentDigest = state.deliveryManifest.workspaceDigest;
      const currentPropHash = activeProposal?.proposalHash;
      const currentPreviewHash = activeProposal?.previewHash;
      const otherType = input.review.reviewType === 'maintainer' ? 'edge_cases' : 'maintainer';
      const otherReview = state.finalReviews[otherType];
      if (
        otherReview &&
        isReviewAcceptedForRevision(state, otherType, currentRev, currentDigest, currentPropHash) &&
        otherReview.reviewerWorkerId === input.review.reviewerWorkerId
      ) {
        throw new SecondnatureError(
          'REVIEWS_NOT_DISTINCT',
          'Maintainer review and edge-case discovery review must be performed by two distinct independent reviewers.'
        );
      }

      const evidence: FinalReviewEvidence = {
        ...input.review,
        proposalHash: currentPropHash,
        workspaceDigest: currentDigest,
        recordedAt: now
      };
      state.finalReviews[input.review.reviewType] = evidence;

      const maintainerReview = isReviewAcceptedForRevision(
        state,
        'maintainer',
        currentRev,
        currentDigest,
        currentPropHash
      )
        ? state.finalReviews.maintainer
        : undefined;
      const edgeCasesReview = isReviewAcceptedForRevision(
        state,
        'edge_cases',
        currentRev,
        currentDigest,
        currentPropHash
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
          currentPreviewHash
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
        verdict: evidence.verdict,
        workspaceDigest: evidence.workspaceDigest ?? null,
        bothReviewsRecorded,
        phase: state.phase
      };
    }

    if (input.action === 'record_visual_qa') {
      if (!input.visualQa) {
        throw new SecondnatureError('MISSING_VISUAL_QA', 'visualQa payload is required for record_visual_qa.');
      }
      const activeProposal = requireActiveApprovedProposalForVerification(workspacePath, state);
      if (!state.deliveryManifest || state.deliveryManifest.revisionId !== input.visualQa.revisionId) {
        throw new SecondnatureError(
          'REVISION_MISMATCH',
          'Visual QA must reference the currently recorded deliveryManifest revisionId.'
        );
      }
      if (activeProposal && state.deliveryManifest.proposalHash !== activeProposal.proposalHash) {
        throw new SecondnatureError(
          'PROPOSAL_MISMATCH',
          'Delivery manifest does not match the current approved proposal; record a fresh deliveryManifest first.'
        );
      }
      assertWorkspaceMatchesManifest(workspacePath, state.deliveryManifest);
      if (collectAuthorWorkerIds(state).has(input.visualQa.reviewerWorkerId)) {
        throw new SecondnatureError(
          'VISUAL_REVIEWER_NOT_INDEPENDENT',
          'Visual UX/UI reviewer cannot be an implementing author from this build.',
          { reviewerWorkerId: input.visualQa.reviewerWorkerId }
        );
      }
      if (state.hasUi && !input.visualQa.applicable) {
        throw new SecondnatureError(
          'VISUAL_QA_REQUIRED_FOR_UI',
          'Visual UX/UI inspection is required for UI projects (hasUi=true) and cannot be marked applicable=false.',
          { hasUi: true }
        );
      }
      const rubric = input.visualQa.rubric;
      const passed =
        !state.hasUi && !input.visualQa.applicable
          ? true
          : !isUnverifiedVisualSurface(input.visualQa.surface) &&
            getFailedVisualRubricDimensions(rubric).length === 0;

      const evidence: VisualQaEvidence = {
        reviewerWorkerId: input.visualQa.reviewerWorkerId,
        revisionId: input.visualQa.revisionId,
        proposalHash: activeProposal?.proposalHash,
        previewHash: activeProposal?.previewHash,
        previewContentHash: state.preview?.contentHash,
        workspaceDigest: state.deliveryManifest.workspaceDigest,
        surface: input.visualQa.surface,
        applicable: state.hasUi ? true : input.visualQa.applicable,
        rubric,
        findings: input.visualQa.findings,
        passed,
        recordedAt: now
      };
      state.visualQa = evidence;
      saveProjectState(paths, state);
      return {
        recorded: 'visual_qa',
        revisionId: evidence.revisionId,
        workspaceDigest: evidence.workspaceDigest ?? null,
        passed,
        phase: state.phase
      };
    }

    const assessment = assessDeliveryEligibility(workspacePath, state);
    const unmetConditions = [...assessment.unmetConditions];
    const currentWorkspace = assessment.currentWorkspace;
    const manifest = state.deliveryManifest;
    const nonWithdrawn = state.tickets.filter((t) => t.status !== 'WITHDRAWN');

    const mandatoryTargets = state.baseline.isGitRepo
      ? undefined
      : [
          ...new Set([
            ...(manifest?.changedFiles ?? []),
            ...nonWithdrawn.flatMap((t) => t.ownedPaths)
          ])
        ];
    const baseHygiene = runHygieneScan(
      workspacePath,
      state.baseline,
      state.config.commentPolicy,
      state.config.structuralLimits.maxDiskGrowthMb,
      mandatoryTargets && mandatoryTargets.length > 0 ? mandatoryTargets : undefined,
      state.baseline.isGitRepo
    );
    let hygieneReport: HygieneReport = baseHygiene;
    if (input.hygieneFiles && input.hygieneFiles.length > 0) {
      const extraHygiene = runHygieneScan(
        workspacePath,
        state.baseline,
        state.config.commentPolicy,
        state.config.structuralLimits.maxDiskGrowthMb,
        input.hygieneFiles,
        false
      );
      const violationMap = new Map<string, HygieneReport['commentViolations'][number]>();
      for (const v of [...baseHygiene.commentViolations, ...extraHygiene.commentViolations]) {
        violationMap.set(`${v.file}\0${v.line}\0${v.snippet}`, v);
      }
      const mergedViolations = [...violationMap.values()];
      hygieneReport = {
        scannedFiles: Math.max(baseHygiene.scannedFiles, extraHygiene.scannedFiles),
        commentViolations: mergedViolations,
        duplicateRepoDirs: baseHygiene.duplicateRepoDirs,
        diskDeltaMb: baseHygiene.diskDeltaMb,
        passed:
          mergedViolations.length === 0 &&
          baseHygiene.duplicateRepoDirs.length === 0 &&
          baseHygiene.diskDeltaMb <= state.config.structuralLimits.maxDiskGrowthMb,
        scannedAt: baseHygiene.scannedAt
      };
    }
    state.lastHygieneReport = hygieneReport;

    if (state.config.commentPolicy === 'none' && hygieneReport.commentViolations.length > 0) {
      unmetConditions.push(
        `Stray code comments detected in ${hygieneReport.commentViolations.length} location(s) under zero-comment policy.`
      );
    }
    if (hygieneReport.duplicateRepoDirs.length > 0) {
      unmetConditions.push(
        `Duplicate nested .git directories found: ${hygieneReport.duplicateRepoDirs.join(', ')}.`
      );
    }
    if (hygieneReport.diskDeltaMb > state.config.structuralLimits.maxDiskGrowthMb) {
      unmetConditions.push(
        `Disk growth (${hygieneReport.diskDeltaMb} MB) exceeds limit (${state.config.structuralLimits.maxDiskGrowthMb} MB).`
      );
    }

    if (unmetConditions.length === 0) {
      for (const ticket of nonWithdrawn) {
        ticket.status = 'VERIFIED';
        ticket.updatedAt = now;
      }
      state.phase = 'VERIFIED';
      if (manifest) {
        if (
          state.targetedReopen &&
          state.targetedReopen.targetRevisionId === manifest.revisionId &&
          state.targetedReopen.targetWorkspaceDigest === manifest.workspaceDigest
        ) {
          state.targetedReopen.consumedAt = state.targetedReopen.consumedAt ?? now;
        }
        state.lastVerifiedDelivery = {
          revisionId: manifest.revisionId,
          proposalHash: manifest.proposalHash,
          previewHash: manifest.previewHash,
          workspaceDigest: manifest.workspaceDigest,
          gitHead: manifest.gitHead,
          verifiedAt: now
        };
      }
      saveProjectState(paths, state);
      return {
        verdict: 'VERIFIED',
        phase: state.phase,
        unmetConditions: [],
        hygieneReport,
        deliveryManifest: state.deliveryManifest,
        currentWorkspace,
        lastVerifiedDelivery: state.lastVerifiedDelivery ?? null,
        targetedReopen: formatTargetedReopen(state.targetedReopen)
      };
    }

    state.phase = 'UNVERIFIED';
    demoteVerifiedTickets(state, now);
    saveProjectState(paths, state);
    return {
      verdict: 'OPEN',
      phase: state.phase,
      unmetConditions,
      hygieneReport,
      deliveryManifest: state.deliveryManifest ?? null,
      currentWorkspace,
      lastVerifiedDelivery: state.lastVerifiedDelivery ?? null,
      targetedReopen: formatTargetedReopen(state.targetedReopen)
    };
  });
}
