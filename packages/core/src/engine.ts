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
  ArtifactRemovalAudit,
  AssignmentType,
  DecisionRecord,
  DEFAULT_STRUCTURAL_LIMITS,
  DeliveryManifest,
  DeliverySnapshot,
  EndOfPhaseTestEvidence,
  FinalReviewEvidence,
  HoldReason,
  HygieneReport,
  PlanDecision,
  PlanReview,
  PreviewArtifact,
  PreviewVerificationMode,
  ProjectConfig,
  ProjectHoldState,
  ProjectPhase,
  ProjectState,
  ProposalRecord,
  ReopenScope,
  RequirementRecord,
  ResearchScope,
  ResearchSource,
  SealedPlan,
  SecondnatureError,
  SensitiveInputHandling,
  StandaloneReviewState,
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
  runRequestId?: string;
  sensitiveInputHandling?: SensitiveInputHandling;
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
  scope?: 'build' | 'standalone';
  attachToBuild?: boolean;
  sensitiveInputHandling?: SensitiveInputHandling;
  dataRoot?: string;
}

export interface UpdateBriefInput {
  workspacePath: string;
  mode: 'clarify' | 'amend';
  sensitiveInputHandling?: SensitiveInputHandling;
  reconcileDuplicateRequirementIds?: Array<{
    index: number;
    newId: string;
  }>;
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
  action: 'unlock' | 'record_review' | 'reaffirm';
  reviewerWorkerId: string;
  decision?: PlanDecision;
  selectedTitle?: string;
  selectedArchitecture?: string;
  rationale?: string;
  criteriaAssessment?: Record<string, string>;
  tradeOffs?: string[];
  expectedBriefHash?: string;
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
  scope?: 'build' | 'standalone';
  action: 'record_manifest' | 'record_tests' | 'record_review' | 'record_visual_qa' | 'evaluate';
  manifest?: {
    revisionId: string;
    gitHead?: string;
    changedFiles: string[];
    artifactPaths?: string[];
    allowArtifactRemoval?: boolean;
    artifactRemovalReason?: string;
    environment: string;
  };
  tests?: {
    testerWorkerId: string;
    manifestToken: string;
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
    manifestToken: string;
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
    manifestToken: string;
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

function normalizeWorkerId(raw: string, fieldName = 'workerId'): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new SecondnatureError('INVALID_WORKER_ID', `${fieldName} must be a non-empty, non-whitespace string.`);
  }
  return trimmed;
}

function canonicalWorkerId(raw: string): string {
  return raw.trim().toLowerCase();
}

function canonicalRequirementId(raw: string): string {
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

function computeConfigPolicyHash(config: ProjectConfig): string {
  return canonicalHash({
    commentPolicy: config.commentPolicy,
    testingTiming: config.testingTiming,
    requireIndependentPlans: config.requireIndependentPlans,
    requireVisualPreview: config.requireVisualPreview,
    structuralLimits: config.structuralLimits
  });
}

function computePlanReviewHash(state: ProjectState): string {
  if (state.planReview) {
    return canonicalHash(state.planReview);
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

function getActiveHold(state: ProjectState): ProjectHoldState | undefined {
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

function setHoldState(state: ProjectState, reason: HoldReason, now: string, note?: string): void {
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

function clearHoldState(state: ProjectState): void {
  const prior = state.holdState?.priorPhase;
  state.holdState = undefined;
  if (HOLD_REASON_SET.has(state.phase as HoldReason)) {
    state.phase = prior && !HOLD_REASON_SET.has(prior as HoldReason) ? prior : 'IMPLEMENTING';
  }
}

function assertNotHeld(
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

const SENSITIVE_TEXT_RULES: Array<{
  kind: string;
  pattern: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}> = [
  {
    kind: 'private_key_block',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED_PRIVATE_KEY]'
  },
  {
    kind: 'api_key_assignment',
    pattern:
      /(?<![A-Za-z0-9_])(['"]?)([A-Za-z0-9_]*?(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|ACCESS_KEY|PASSWORD|PASSWD))\1(\s*[:=]\s*)(['"]?)([^\s'",;{}()[\]]{4,})\4/gi,
    replace: (_m, keyQuote, key, sep, valQuote) =>
      `${keyQuote}${key}${keyQuote}${sep}${valQuote}[REDACTED]${valQuote}`
  },
  {
    kind: 'credentialed_uri',
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]*):([^\s@/?#[\]]+)@/gi,
    replace: (_m, scheme, user) => `${scheme}${user}:[REDACTED]@`
  },
  {
    kind: 'bearer_token',
    pattern: /\b(Bearer)\s+([A-Za-z0-9._~+/=-]{8,})/gi,
    replace: (_m, scheme) => `${scheme} [REDACTED]`
  },
  {
    kind: 'provider_token',
    pattern: /\b(?:ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|sk-[A-Za-z0-9_-]{16,}|cfat_[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})\b/g,
    replace: () => '[REDACTED_TOKEN]'
  }
];

function applySensitiveTextPolicy(
  text: string,
  handling: SensitiveInputHandling
): { text: string; detectedKinds: string[]; redactedCount: number } {
  const detectedKinds = new Set<string>();
  let redactedCount = 0;
  let result = text;

  for (const rule of SENSITIVE_TEXT_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(result)) {
      detectedKinds.add(rule.kind);
      if (handling === 'redact') {
        rule.pattern.lastIndex = 0;
        result = result.replace(rule.pattern, (...args) => {
          redactedCount += 1;
          return rule.replace(args[0] as string, ...(args.slice(1) as string[]));
        });
      }
    }
  }

  return {
    text: result,
    detectedKinds: [...detectedKinds].sort(),
    redactedCount
  };
}

function buildPrivacyWarning(detectedKinds: string[]): Record<string, unknown> {
  return {
    detectedKinds,
    message:
      'Input appears to contain credential-shaped text and is stored locally in brief.md/tasks.json because verbatim retention is active. Pass sensitiveInputHandling: "redact" to mask detected values explicitly, pass sensitiveInputHandling: "reject" to block persistence before writing, or remove sensitive text first. To delete only this project\'s records later, delete the confirmed path in status.storage.recordsDir rather than the shared root.'
  };
}

function findDuplicateRequirementIds(requirements: RequirementRecord[]): string[] {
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

function assertNoAmbiguousRequirementIds(state: ProjectState, context: string): void {
  const duplicates = findDuplicateRequirementIds(state.requirements);
  if (duplicates.length > 0) {
    throw new SecondnatureError(
      'AMBIGUOUS_REQUIREMENT_IDS',
      `Duplicate requirement ID(s) detected in project records (${duplicates.join(', ')}) during ${context}. Reconcile duplicate IDs via sn_update_brief(reconcileDuplicateRequirementIds) before proceeding.`,
      { duplicateRequirementIds: duplicates }
    );
  }
}

function mintRunId(): string {
  return `run_${crypto.randomBytes(8).toString('hex')}`;
}

function mintManifestToken(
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

function normalizeArtifactKey(workspacePath: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
  const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
  return rel === '' ? '.' : rel.startsWith('..') || path.isAbsolute(rel) ? resolved : rel;
}

function formatDeliveryManifestSummary(manifest: DeliveryManifest | undefined): Record<string, unknown> | null {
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

function findDownstreamDependentTickets(tickets: TicketRecord[], seedIds: Set<string>): Set<string> {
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

interface PreviewIsolationCheck {
  protectedRoots: string[];
  allowedRoot?: string;
}

function assertPreviewPathIsolated(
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

function hashFileOrDirectory(
  targetPath: string,
  maxMb: number,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED',
  isolationCheck?: PreviewIsolationCheck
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

function allocateNextRequirementIdFromSet(reservedCanonical: Set<string>): string {
  let idx = 1;
  while (reservedCanonical.has(canonicalRequirementId(`REQ-${String(idx).padStart(2, '0')}`))) {
    idx += 1;
  }
  const allocated = `REQ-${String(idx).padStart(2, '0')}`;
  reservedCanonical.add(canonicalRequirementId(allocated));
  return allocated;
}

function buildUniqueIncomingRequirements(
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
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED',
  isolationCheck?: PreviewIsolationCheck
): {
  contentHash: string;
  isFileBacked: boolean;
  verificationMode: PreviewVerificationMode;
  verificationNote?: string;
  resolvedPath?: string;
} {
  const candidate = resolvePreviewLocationCandidate(workspacePath, preview.location);
  if (candidate.isExplicitPath) {
    const checked = hashFileOrDirectory(candidate.fsPath, maxPreviewMb, missingCode, isolationCheck);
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
    setHoldState(state, 'CHANGE_REVIEW', now, reason);
  } else if (preApprovalPhase && !getActiveHold(state)) {
    state.phase = preApprovalPhase;
  }
  return { invalidatedRevision: latest.revision, releasedLeases };
}

function computeLiveEffectiveConfig(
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

  return loaded;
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

function hasNewerAmendmentAfterReview(state: ProjectState, review: PlanReview): string | undefined {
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

function hasNewerAmendmentAfterPlan(state: ProjectState, plan: SealedPlan): string | undefined {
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

function getPlanReviewFreshnessError(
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

function assertPlanReviewFresh(state: ProjectState, config: ProjectConfig = state.config): void {
  const err = getPlanReviewFreshnessError(state, config);
  if (err) {
    throw new SecondnatureError(err.code, err.message, err.details);
  }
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

function assertProposalInputsFresh(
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

function computeCurrentHygieneReport(
  workspacePath: string,
  state: ProjectState,
  effectiveConfig: ProjectConfig,
  _manifest: DeliveryManifest | undefined,
  extraHygieneFiles?: string[]
): HygieneReport {
  const baseHygiene = runHygieneScan(
    workspacePath,
    state.baseline,
    effectiveConfig.commentPolicy,
    effectiveConfig.structuralLimits.maxDiskGrowthMb,
    undefined,
    state.baseline.isGitRepo
  );
  if (!extraHygieneFiles || extraHygieneFiles.length === 0) {
    return baseHygiene;
  }
  const extraHygiene = runHygieneScan(
    workspacePath,
    state.baseline,
    effectiveConfig.commentPolicy,
    effectiveConfig.structuralLimits.maxDiskGrowthMb,
    extraHygieneFiles,
    false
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
    passed:
      mergedViolations.length === 0 &&
      baseHygiene.duplicateRepoDirs.length === 0 &&
      baseHygiene.diskDeltaMb <= effectiveConfig.structuralLimits.maxDiskGrowthMb,
    scannedAt: baseHygiene.scannedAt
  };
}

function collectHygieneUnmetConditions(hygieneReport: HygieneReport, effectiveConfig: ProjectConfig): string[] {
  const unmet: string[] = [];
  if (effectiveConfig.commentPolicy === 'none' && hygieneReport.commentViolations.length > 0) {
    unmet.push(
      `Stray code comments detected in ${hygieneReport.commentViolations.length} location(s) under zero-comment policy.`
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
  state: ProjectState,
  effectiveConfig: ProjectConfig = state.config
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
      for (const issue of collectProposalDriftIssues(workspacePath, state, latestProposal, true, effectiveConfig)) {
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

    const contributors = collectCodeContributorWorkerIds(state);
    const qaWorkers = collectTicketQaWorkerIds(state);
    const tests = state.endOfPhaseTests;
    let acceptedTesterId: string | undefined;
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
      const testerKey = canonicalWorkerId(tests.testerWorkerId);
      if (!testerKey) {
        unmetConditions.push('End-of-phase tester workerId is blank or invalid.');
      } else {
        acceptedTesterId = testerKey;
        if (contributors.has(testerKey)) {
          unmetConditions.push(
            'End-of-phase tester cannot be a code-writing author or integrator from this build.'
          );
        }
        if (qaWorkers.has(testerKey)) {
          unmetConditions.push(
            'End-of-phase tester must be distinct from Ticket QA reviewers on this build.'
          );
        }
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
        const revKey = canonicalWorkerId(review.reviewerWorkerId);
        if (!revKey) {
          unmetConditions.push(`Independent final review (${reviewKey}) has a blank or invalid reviewerWorkerId.`);
        } else {
          if (contributors.has(revKey)) {
            unmetConditions.push(
              `Independent final review (${reviewKey}) cannot be performed by a code-writing author or integrator.`
            );
          }
          if (qaWorkers.has(revKey)) {
            unmetConditions.push(
              `Independent final review (${reviewKey}) must be distinct from Ticket QA reviewers on this build.`
            );
          }
          if (acceptedTesterId && revKey === acceptedTesterId) {
            unmetConditions.push(
              `Independent final review (${reviewKey}) must be distinct from the end-of-phase tester.`
            );
          }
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
      canonicalWorkerId(acceptedReviews.maintainer.reviewerWorkerId) ===
        canonicalWorkerId(acceptedReviews.edge_cases.reviewerWorkerId)
    ) {
      unmetConditions.push(
        'Maintainer review and edge-case discovery review must be performed by two distinct independent reviewers.'
      );
    }

    let acceptedVisual: VisualQaEvidence | undefined;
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
      const visKey = canonicalWorkerId(acceptedVisual.reviewerWorkerId);
      if (!visKey) {
        unmetConditions.push('Visual UX/UI inspection has a blank or invalid reviewerWorkerId.');
      } else {
        if (contributors.has(visKey)) {
          unmetConditions.push(
            'Visual UX/UI reviewer cannot be a code-writing author or integrator from this build.'
          );
        }
        if (qaWorkers.has(visKey)) {
          unmetConditions.push(
            'Visual UX/UI reviewer must be distinct from Ticket QA reviewers on this build.'
          );
        }
        if (acceptedTesterId && visKey === acceptedTesterId) {
          unmetConditions.push(
            'Visual UX/UI reviewer must be distinct from the end-of-phase tester.'
          );
        }
      }
      if (acceptedVisual.applicable) {
        if (isUnverifiedVisualSurface(acceptedVisual.surface)) {
          unmetConditions.push(
            'Running-app Visual UX/UI inspection recorded UNVERIFIED_VISUAL surface without live graphical inspection.'
          );
        }
        const failedDims = getFailedVisualRubricDimensions(acceptedVisual.rubric);
        if (failedDims.length > 0 || !acceptedVisual.passed) {
          unmetConditions.push(
            failedDims.length > 0
              ? `Visual UX/UI rubric failed dimensions: ${failedDims.join(', ')}.`
              : 'Visual UX/UI inspection did not pass.'
          );
        }
        if (
          acceptedReviews.maintainer &&
          canonicalWorkerId(acceptedReviews.maintainer.reviewerWorkerId) === visKey
        ) {
          unmetConditions.push(
            'Visual UX/UI reviewer must be distinct from the independent maintainer reviewer.'
          );
        }
        if (
          acceptedReviews.edge_cases &&
          canonicalWorkerId(acceptedReviews.edge_cases.reviewerWorkerId) === visKey
        ) {
          unmetConditions.push(
            'Visual UX/UI reviewer must be distinct from the independent edge-case discovery reviewer.'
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
  const effectiveConfig = computeLiveEffectiveConfig(state.workspacePath, state);
  const effectivePolicyHash = computeConfigPolicyHash(effectiveConfig);
  const activeHold = getActiveHold(state);
  const assessment = assessDeliveryEligibility(state.workspacePath, state, effectiveConfig);
  const liveHygiene = computeCurrentHygieneReport(
    state.workspacePath,
    state,
    effectiveConfig,
    state.deliveryManifest
  );
  const hygieneUnmet = collectHygieneUnmetConditions(liveHygiene, effectiveConfig);
  const allUnmetConditions = [...assessment.unmetConditions, ...hygieneUnmet];
  const readyToEvaluate = !activeHold && allUnmetConditions.length === 0;

  const manifest = state.deliveryManifest;
  const lastVerified = state.lastVerifiedDelivery;
  const proposalRequired = state.assignmentType === 'full_build' || state.proposals.length > 0;
  const verifiedMatchesCurrent = Boolean(
    readyToEvaluate &&
      lastVerified &&
      manifest &&
      manifest.manifestToken &&
      lastVerified.manifestToken === manifest.manifestToken &&
      lastVerified.revisionId === manifest.revisionId &&
      lastVerified.workspaceDigest === manifest.workspaceDigest &&
      lastVerified.artifactDigest === manifest.artifactDigest &&
      (!proposalRequired ||
        (lastVerified.proposalHash === manifest.proposalHash &&
          lastVerified.previewHash === manifest.previewHash)) &&
      lastVerified.configPolicyHash === effectivePolicyHash
  );
  const currentlyVerified = verifiedMatchesCurrent;

  const effectivePhase: ProjectPhase = activeHold
    ? activeHold.reason
    : (state.phase === 'VERIFIED' || state.phase === 'DELIVERED') && !currentlyVerified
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
      ? collectProposalDriftIssues(state.workspacePath, state, latestProposal, true, effectiveConfig)
      : [];

  const activeApprovedProposalHash =
    latestProposal && latestProposal.approvedAt && !latestProposal.invalidatedReason
      ? latestProposal.proposalHash
      : undefined;
  const activeApprovedPreviewHash =
    latestProposal && latestProposal.approvedAt && !latestProposal.invalidatedReason
      ? latestProposal.previewHash
      : undefined;
  const currentTestsRecorded = Boolean(
    manifest &&
      manifest.manifestToken &&
      state.endOfPhaseTests &&
      state.endOfPhaseTests.manifestToken === manifest.manifestToken &&
      state.endOfPhaseTests.revisionId === manifest.revisionId &&
      manifest.workspaceDigest &&
      state.endOfPhaseTests.workspaceDigest === manifest.workspaceDigest &&
      (!proposalRequired ||
        (state.endOfPhaseTests.proposalHash && state.endOfPhaseTests.proposalHash === activeApprovedProposalHash))
  );
  const currentTestsPassed = currentTestsRecorded && Boolean(state.endOfPhaseTests?.passed);
  const pendingCarryover =
    !manifest &&
    state.targetedReopen &&
    !state.targetedReopen.consumedAt &&
    state.targetedReopen.priorManifestToken
      ? state.targetedReopen
      : undefined;
  const currentMaintainerRecorded = manifest
    ? Boolean(
        manifest.manifestToken &&
          isReviewAcceptedForRevision(
            state,
            'maintainer',
            manifest.revisionId,
            manifest.workspaceDigest,
            proposalRequired ? activeApprovedProposalHash : undefined,
            manifest.manifestToken
          )
      )
    : Boolean(
        pendingCarryover &&
          !pendingCarryover.invalidatedGates.includes('maintainer') &&
          state.finalReviews.maintainer?.manifestToken === pendingCarryover.priorManifestToken
      );
  const currentEdgeCasesRecorded = manifest
    ? Boolean(
        manifest.manifestToken &&
          isReviewAcceptedForRevision(
            state,
            'edge_cases',
            manifest.revisionId,
            manifest.workspaceDigest,
            proposalRequired ? activeApprovedProposalHash : undefined,
            manifest.manifestToken
          )
      )
    : Boolean(
        pendingCarryover &&
          !pendingCarryover.invalidatedGates.includes('edge_cases') &&
          state.finalReviews.edge_cases?.manifestToken === pendingCarryover.priorManifestToken
      );
  const currentVisualQaPassed = manifest
    ? Boolean(
        manifest.manifestToken &&
          state.visualQa &&
          isVisualQaAcceptedForRevision(
            state,
            manifest.revisionId,
            manifest.workspaceDigest,
            proposalRequired ? activeApprovedProposalHash : undefined,
            proposalRequired ? activeApprovedPreviewHash : undefined,
            manifest.manifestToken
          ) &&
          state.visualQa.passed
      )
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
        expired: l.expired
      }))
    },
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
          maintainerReviewRecorded: Boolean(state.standaloneReview.finalReviews.maintainer),
          edgeCasesReviewRecorded: Boolean(state.standaloneReview.finalReviews.edge_cases),
          visualQaPassed: state.standaloneReview.visualQa?.passed ?? false,
          updatedAt: state.standaloneReview.updatedAt
        }
      : null
  };
}

function processSensitiveProjectInitInputs(input: ProjectInitInput): {
  originalRequest: string;
  initialRequirements: Array<{ id?: string; text: string; acceptanceCriteria?: string[] }>;
  detectedKinds: string[];
  redactedCount: number;
  privacyWarning?: Record<string, unknown>;
} {
  const handling: SensitiveInputHandling = input.sensitiveInputHandling ?? 'warn';
  const detectedKinds = new Set<string>();
  let redactedCount = 0;

  const reqResult = applySensitiveTextPolicy(input.originalRequest ?? '', handling);
  for (const kind of reqResult.detectedKinds) {
    detectedKinds.add(kind);
  }
  redactedCount += reqResult.redactedCount;

  const processedReqs = (input.initialRequirements ?? []).map((item) => {
    const textResult = applySensitiveTextPolicy(item.text, handling);
    for (const kind of textResult.detectedKinds) {
      detectedKinds.add(kind);
    }
    redactedCount += textResult.redactedCount;

    const processedCriteria = item.acceptanceCriteria?.map((criterion) => {
      const critResult = applySensitiveTextPolicy(criterion, handling);
      for (const kind of critResult.detectedKinds) {
        detectedKinds.add(kind);
      }
      redactedCount += critResult.redactedCount;
      return critResult.text;
    });

    return {
      ...(item.id !== undefined ? { id: item.id } : {}),
      text: textResult.text,
      ...(processedCriteria !== undefined ? { acceptanceCriteria: processedCriteria } : {})
    };
  });

  const sortedKinds = [...detectedKinds].sort();
  if (handling === 'reject' && sortedKinds.length > 0) {
    throw new SecondnatureError(
      'SENSITIVE_INPUT_DETECTED',
      'Refused to persist input containing credential-shaped text under sensitiveInputHandling="reject". Remove sensitive values or pass sensitiveInputHandling="redact" to mask them explicitly.',
      { detectedKinds: sortedKinds }
    );
  }

  return {
    originalRequest: reqResult.text,
    initialRequirements: processedReqs,
    detectedKinds: sortedKinds,
    redactedCount,
    ...(handling === 'warn' && sortedKinds.length > 0 ? { privacyWarning: buildPrivacyWarning(sortedKinds) } : {})
  };
}

function isFreshUntouchedRun(state: ProjectState): boolean {
  return (
    state.phase === 'REQUESTED' &&
    !getActiveHold(state) &&
    state.research.length === 0 &&
    state.decisions.length === 0 &&
    state.amendments.length === 0 &&
    !state.sealedPlans.A &&
    !state.sealedPlans.B &&
    !state.planReview &&
    state.proposals.length === 0 &&
    state.tickets.length === 0 &&
    !state.deliveryManifest &&
    !state.standaloneReview
  );
}

export function projectInit(input: ProjectInitInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  const processed = processSensitiveProjectInitInputs(input);

  return withProjectLock(paths, () => {
    const now = new Date().toISOString();
    const existing = loadProjectState(paths);
    let archivedPreviousRunPath: string | undefined;
    const startNewRunFingerprint = canonicalHash({
      originalRequest: processed.originalRequest,
      assignmentType: input.assignmentType ?? 'full_build',
      hasUi: input.hasUi ?? true,
      initialRequirements: processed.initialRequirements,
      limitOverrides: input.limitOverrides ?? null
    });

    if (existing && input.startNewRun) {
      assertNotHeld(existing, 'start a new run');
      if (!processed.originalRequest || processed.originalRequest.trim().length === 0) {
        throw new SecondnatureError('EMPTY_REQUEST', 'originalRequest must be a non-empty string.');
      }
      buildUniqueIncomingRequirements([], processed.initialRequirements, now, false);

      const matchesRequestId = Boolean(
        input.runRequestId && existing.runRequestId && existing.runRequestId === input.runRequestId
      );
      if (
        matchesRequestId &&
        existing.lastStartNewRunFingerprint &&
        existing.lastStartNewRunFingerprint !== startNewRunFingerprint
      ) {
        throw new SecondnatureError(
          'RUN_REQUEST_ID_CONFLICT',
          `runRequestId "${input.runRequestId}" was already used for a different startNewRun request payload.`,
          { runRequestId: input.runRequestId }
        );
      }
      const matchesUntouchedRetry = Boolean(
        isFreshUntouchedRun(existing) &&
          existing.lastStartNewRunFingerprint &&
          existing.lastStartNewRunFingerprint === startNewRunFingerprint
      );
      if (matchesRequestId || matchesUntouchedRetry) {
        return {
          existing: true,
          deduplicatedStartNewRun: true,
          ...(existing.lastArchivedRunPath ? { archivedPreviousRunPath: existing.lastArchivedRunPath } : {}),
          ...(processed.privacyWarning ? { privacyWarning: processed.privacyWarning } : {}),
          status: buildCompactStatus(existing, paths),
          recordPaths: buildRecordPaths(paths)
        };
      }

      ensureProjectLayout(paths);
      archivedPreviousRunPath = archiveCurrentRun(paths);
    } else if (existing) {
      if (
        existing.assignmentType === 'full_build' &&
        (input.assignmentType === 'research' || input.assignmentType === 'review')
      ) {
        return {
          existing: true,
          standaloneIsolatedAvailable: true,
          hint:
            input.assignmentType === 'research'
              ? 'An active or existing full_build run already exists in this workspace. Record standalone research with sn_record_research(scope: "standalone") to keep the active build untouched.'
              : 'An active or existing full_build run already exists in this workspace. Run standalone review with sn_verify_delivery(scope: "standalone") to keep the active build untouched.',
          status: buildCompactStatus(existing, paths),
          recordPaths: buildRecordPaths(paths)
        };
      }

      let mutated = false;
      if (existing.totalProjectReopens === undefined) {
        existing.totalProjectReopens = 0;
        mutated = true;
      }
      if (existing.totalQaRejections === undefined) {
        existing.totalQaRejections = 0;
        mutated = true;
      }
      if (input.limitOverrides) {
        assertNotHeld(existing, 'update structural limit overrides', ['CHANGE_REVIEW']);
      }
      const reloaded = reloadEffectiveConfig(workspacePath, existing, input.limitOverrides);
      if (canonicalHash(existing.config) !== canonicalHash(reloaded.config)) {
        existing.config = reloaded.config;
        mutated = true;
      }
      const existingHold = getActiveHold(existing);
      if (
        (reloaded.limitsChangedFromApprovedProposal || reloaded.craftPolicyChangedFromApprovedProposal) &&
        (!existingHold || existingHold.reason === 'CHANGE_REVIEW')
      ) {
        invalidateLatestProposalIfDrifted(
          existing,
          reloaded.limitsChangedFromApprovedProposal
            ? 'Structural limits changed in configuration after proposal creation; fresh approval required.'
            : 'Engineering craft or workflow policy changed in configuration after proposal creation; fresh approval required.',
          now,
          'PLANNING'
        );
        mutated = true;
      }

      const isCompletedPriorRun =
        (existing.phase === 'VERIFIED' || existing.phase === 'DELIVERED') &&
        processed.originalRequest.trim().length > 0 &&
        processed.originalRequest.trim() !== existing.originalRequest.trim();
      if (isCompletedPriorRun) {
        if (mutated) {
          saveProjectState(paths, existing);
        }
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
        assertNotHeld(existing, 'upgrade the project run', ['CHANGE_REVIEW']);
        const prevAssignment = existing.assignmentType;
        const prevHasUi = existing.hasUi;
        const prevRequest = existing.originalRequest;

        const newRequirements = buildUniqueIncomingRequirements(
          existing.requirements,
          processed.initialRequirements,
          now,
          true
        );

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
          processed.originalRequest.trim().length > 0 &&
          processed.originalRequest.trim() !== prevRequest.trim();
        if (requestChanged) {
          if (upgradingAssignment) {
            existing.originalRequest = processed.originalRequest;
          } else {
            existing.originalRequest = `${prevRequest}\n\nUpgrade context: ${processed.originalRequest}`;
          }
        }
        if (processed.redactedCount > 0) {
          existing.originalRequestRedacted = true;
          existing.redactedSensitiveCount = (existing.redactedSensitiveCount ?? 0) + processed.redactedCount;
        }

        for (const req of newRequirements) {
          existing.requirements.push(req);
        }
        const addedReqIds = newRequirements.map((r) => r.id);

        const priorResearchCount = existing.research.length;
        const priorDecisionCount = existing.decisions.length;
        const provenanceNote = requestChanged
          ? ` Original ${prevAssignment} request preserved verbatim: "${prevRequest}". Upgraded request: "${processed.originalRequest}".`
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
          ...(processed.privacyWarning ? { privacyWarning: processed.privacyWarning } : {}),
          status: buildCompactStatus(existing, paths),
          recordPaths: buildRecordPaths(paths)
        };
      }

      if (mutated) {
        saveProjectState(paths, existing);
      }
      return {
        existing: true,
        status: buildCompactStatus(existing, paths),
        recordPaths: buildRecordPaths(paths)
      };
    }

    const request = processed.originalRequest;
    if (!request || request.trim().length === 0) {
      throw new SecondnatureError('EMPTY_REQUEST', 'originalRequest must be a non-empty string.');
    }

    const requirements = buildUniqueIncomingRequirements([], processed.initialRequirements, now, false);
    ensureProjectLayout(paths);

    const config = loadProjectConfig(workspacePath);
    if (input.limitOverrides) {
      config.structuralLimits = mergeStructuralLimits(config.structuralLimits, input.limitOverrides);
    }

    const state: ProjectState = {
      schemaVersion: 1,
      projectId: computeProjectId(workspacePath),
      runId: mintRunId(),
      ...(input.runRequestId ? { runRequestId: input.runRequestId } : {}),
      ...(input.startNewRun || input.runRequestId ? { lastStartNewRunFingerprint: startNewRunFingerprint } : {}),
      ...(archivedPreviousRunPath ? { lastArchivedRunPath: archivedPreviousRunPath } : {}),
      manifestSequence: 0,
      workspacePath,
      assignmentType: input.assignmentType ?? 'full_build',
      hasUi: input.hasUi ?? true,
      phase: 'REQUESTED',
      originalRequest: request,
      ...(processed.redactedCount > 0
        ? { originalRequestRedacted: true, redactedSensitiveCount: processed.redactedCount }
        : {}),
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
      ...(processed.privacyWarning ? { privacyWarning: processed.privacyWarning } : {}),
      status: buildCompactStatus(state, paths),
      recordPaths: buildRecordPaths(paths)
    };
  });
}

export function projectStatus(input: ProjectStatusInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  if (!fs.existsSync(paths.tasksPath)) {
    throw new SecondnatureError(
      'PROJECT_NOT_INITIALIZED',
      'No Secondnature project found for this workspace. Call sn_project_init first.',
      { tasksPath: paths.tasksPath }
    );
  }

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const releasedLeases: string[] = [];
    let unblockedTicketId: string | undefined;
    let resumeBlockedReason: string | undefined;
    let enteredChangeReviewOnResume = false;
    const now = new Date().toISOString();

    if (input.pausePhase && input.resume) {
      throw new SecondnatureError(
        'CONFLICTING_STATUS_OPTIONS',
        'Cannot combine pausePhase with resume in the same sn_project_status call.'
      );
    }
    if (input.pausePhase && input.unblockTicketId) {
      throw new SecondnatureError(
        'CONFLICTING_STATUS_OPTIONS',
        'Cannot combine pausePhase with unblockTicketId in the same sn_project_status call.'
      );
    }
    if (input.pausePhase && (input.reconcileExpiredLeases || input.releaseLeaseId)) {
      throw new SecondnatureError(
        'CONFLICTING_STATUS_OPTIONS',
        'Cannot combine pausePhase with reconcileExpiredLeases or releaseLeaseId in the same sn_project_status call.'
      );
    }

    if (input.unblockTicketId) {
      assertNotHeld(state, 'unblock escalated tickets', ['STOPPED_LIMIT']);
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
      ticket.status = 'PENDING';
      ticket.activeLease = undefined;
      ticket.issueAttempts = {};
      ticket.failureFingerprints = [];
      ticket.updatedAt = now;
      refreshReadyTickets(state);
      const activeHold = getActiveHold(state);
      const remainingEscalated = state.tickets.some((t) => t.status === 'ESCALATED');
      if (activeHold?.reason === 'STOPPED_LIMIT' && !remainingEscalated && !input.pausePhase) {
        clearHoldState(state);
        state.phase = 'IMPLEMENTING';
      }
      state.decisions.push({
        id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
        question: `Unblock ESCALATED ticket ${ticket.id} (${ticket.title})`,
        recommendation: 'Require explicit human review and approval before resetting bounded retry locks.',
        chosen: `Unblocked ${ticket.id} back to ${ticket.status}: ${approvalNote}`,
        alternatives: ['Keep ticket escalated', 'Withdraw or restructure ticket'],
        consequences: 'Per-issue attempt counters and identical-failure locks cleared for a fresh correction cycle.',
        decidedBy: 'user',
        scope: 'operational',
        createdAt: now
      });
      unblockedTicketId = ticket.id;
    }

    if (input.pausePhase) {
      const currentHold = getActiveHold(state);
      if (currentHold && currentHold.reason !== input.pausePhase) {
        if (currentHold.reason === 'CHANGE_REVIEW') {
          throw new SecondnatureError(
            'HOLD_STATE_CONFLICT',
            `Cannot replace active CHANGE_REVIEW hold with ${input.pausePhase}; create and explicitly approve a fresh proposal first.`,
            { currentHoldReason: currentHold.reason, requestedPausePhase: input.pausePhase }
          );
        }
        if (currentHold.reason === 'STOPPED_LIMIT') {
          throw new SecondnatureError(
            'HOLD_STATE_CONFLICT',
            `Cannot replace active STOPPED_LIMIT hold with ${input.pausePhase}; complete the authorized limit recovery action first.`,
            { currentHoldReason: currentHold.reason, requestedPausePhase: input.pausePhase }
          );
        }
        if (currentHold.reason === 'BLOCKED_PERMISSION' && input.pausePhase === 'PAUSED_USER') {
          throw new SecondnatureError(
            'HOLD_STATE_CONFLICT',
            'Cannot downgrade active BLOCKED_PERMISSION hold to PAUSED_USER; resolve permission hold via resume with humanApprovalNote first.',
            { currentHoldReason: currentHold.reason, requestedPausePhase: input.pausePhase }
          );
        }
      }
      setHoldState(state, input.pausePhase, now, input.humanApprovalNote?.trim());
    } else if (input.resume) {
      const activeHold = getActiveHold(state);
      const resumedPriorPhase = activeHold?.priorPhase;
      if (activeHold?.reason === 'CHANGE_REVIEW') {
        setHoldState(state, 'CHANGE_REVIEW', activeHold.setAt, activeHold.note);
        resumeBlockedReason =
          'CHANGE_REVIEW cannot be cleared with resume; create and explicitly approve a fresh proposal.';
      } else if (activeHold?.reason === 'STOPPED_LIMIT' && state.tickets.some((t) => t.status === 'ESCALATED')) {
        setHoldState(state, 'STOPPED_LIMIT', activeHold.setAt, activeHold.note);
        resumeBlockedReason =
          'STOPPED_LIMIT cannot be cleared with resume while ESCALATED tickets remain; unblock each escalated ticket with unblockTicketId and humanApprovalNote.';
      } else {
        if (
          activeHold &&
          (activeHold.reason === 'BLOCKED_PERMISSION' || activeHold.reason === 'STOPPED_LIMIT')
        ) {
          const approvalNote = input.humanApprovalNote?.trim();
          if (!approvalNote) {
            throw new SecondnatureError(
              'HUMAN_APPROVAL_REQUIRED',
              `Resuming from ${activeHold.reason} requires a non-empty humanApprovalNote confirming the hold was resolved.`,
              { holdReason: activeHold.reason }
            );
          }
          state.decisions.push({
            id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
            question: `Resume project from ${activeHold.reason}`,
            recommendation: 'Require explicit human authorization note before clearing permission or structural limit holds.',
            chosen: `Authorized resume from ${activeHold.reason}: ${approvalNote}`,
            alternatives: [`Keep project held in ${activeHold.reason}`],
            consequences: 'Project hold cleared and workflow restored to live verification/execution checks.',
            decidedBy: 'user',
            scope: 'operational',
            createdAt: now
          });
        }
        clearHoldState(state);
        const reloaded = reloadEffectiveConfig(workspacePath, state);
        state.config = reloaded.config;
        if (reloaded.limitsChangedFromApprovedProposal || reloaded.craftPolicyChangedFromApprovedProposal) {
          const driftResult = invalidateLatestProposalIfDrifted(
            state,
            reloaded.limitsChangedFromApprovedProposal
              ? 'Structural limits changed in configuration while paused; fresh approval required.'
              : 'Engineering craft policy changed in configuration while paused; fresh approval required.',
            now,
            'PLANNING'
          );
          releasedLeases.push(...driftResult.releasedLeases);
        }
        const latest = getLatestProposal(state);
        if (latest && !latest.invalidatedReason) {
          const driftIssues = collectProposalDriftIssues(workspacePath, state, latest, true, state.config);
          if (driftIssues.length > 0) {
            const driftResult = invalidateLatestProposalIfDrifted(
              state,
              driftIssues[0]?.message ?? 'Proposal inputs changed while paused.',
              now,
              'PLANNING'
            );
            releasedLeases.push(...driftResult.releasedLeases);
          }
        }
        if (getActiveHold(state)?.reason === 'CHANGE_REVIEW') {
          enteredChangeReviewOnResume = true;
          setHoldState(
            state,
            'CHANGE_REVIEW',
            now,
            getActiveHold(state)?.note ?? latest?.invalidatedReason ?? 'Proposal invalidated while paused; fresh approval required.'
          );
        } else if (latest && !latest.invalidatedReason && !latest.approvedAt) {
          state.phase = 'AWAITING_APPROVAL';
        } else if (latest && !latest.invalidatedReason && latest.approvedAt) {
          const nonWithdrawn = state.tickets.filter((t) => t.status !== 'WITHDRAWN');
          const allIntegrated =
            nonWithdrawn.length > 0 &&
            nonWithdrawn.every((t) => t.status === 'INTEGRATED' || t.status === 'VERIFIED');
          if (allIntegrated && state.deliveryManifest) {
            const check = assessDeliveryEligibility(workspacePath, state, state.config);
            const liveHygiene = computeCurrentHygieneReport(
              workspacePath,
              state,
              state.config,
              state.deliveryManifest
            );
            const policyHash = computeConfigPolicyHash(state.config);
            const alreadyVerifiedThisDelivery = Boolean(
              state.lastVerifiedDelivery &&
                state.deliveryManifest.manifestToken &&
                state.lastVerifiedDelivery.manifestToken === state.deliveryManifest.manifestToken &&
                state.lastVerifiedDelivery.revisionId === state.deliveryManifest.revisionId &&
                state.lastVerifiedDelivery.workspaceDigest === state.deliveryManifest.workspaceDigest &&
                state.lastVerifiedDelivery.artifactDigest === state.deliveryManifest.artifactDigest &&
                state.lastVerifiedDelivery.proposalHash === state.deliveryManifest.proposalHash &&
                state.lastVerifiedDelivery.previewHash === state.deliveryManifest.previewHash &&
                state.lastVerifiedDelivery.configPolicyHash === policyHash &&
                liveHygiene.passed
            );
            state.phase = check.eligible && alreadyVerifiedThisDelivery ? 'VERIFIED' : 'TESTING';
          } else {
            state.phase = allIntegrated ? 'TESTING' : 'IMPLEMENTING';
          }
        } else if (
          resumedPriorPhase === 'REQUESTED' ||
          resumedPriorPhase === 'RESEARCHING' ||
          resumedPriorPhase === 'CLARIFYING' ||
          resumedPriorPhase === 'PLANNING'
        ) {
          state.phase = resumedPriorPhase;
        } else if (state.planReview) {
          state.phase = 'PLANNING';
        } else if (state.research.some((f) => f.scope !== 'standalone')) {
          state.phase = 'CLARIFYING';
        } else {
          state.phase = 'REQUESTED';
        }
      }
    }

    if (input.reconcileExpiredLeases || input.releaseLeaseId) {
      if (!enteredChangeReviewOnResume || input.releaseLeaseId) {
        assertNotHeld(state, 'reconcile or release worker leases');
      }
    }

    if (input.reconcileExpiredLeases && !enteredChangeReviewOnResume) {
      for (const item of activeLeases(state)) {
        if (item.expired) {
          const ticket = state.tickets.find((t) => t.id === item.ticketId);
          if (ticket && ticket.activeLease) {
            releasedLeases.push(ticket.activeLease.leaseId);
            ticket.activeLease = undefined;
            if (ticket.status === 'IN_PROGRESS') {
              ticket.status = 'REOPENED';
            }
            ticket.updatedAt = now;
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
          ticket.updatedAt = now;
        }
      }
    }

    if (releasedLeases.length > 0 || input.pausePhase || input.resume || Boolean(unblockedTicketId)) {
      saveProjectState(paths, state);
    }

    return {
      releasedLeases,
      ...(unblockedTicketId ? { unblockedTicketId } : {}),
      ...(resumeBlockedReason ? { resumeBlockedReason } : {}),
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

    const latestProposal = getLatestProposal(state);
    const hasActiveProposal = Boolean(latestProposal && !latestProposal.invalidatedReason);
    let effectiveScope: ResearchScope;
    if (input.scope === 'standalone' || input.attachToBuild === false) {
      effectiveScope = 'standalone';
    } else if (input.scope === 'build' || input.attachToBuild === true) {
      effectiveScope = 'brief';
    } else {
      effectiveScope = hasActiveProposal ? 'standalone' : 'brief';
    }

    if (effectiveScope === 'brief') {
      assertNotHeld(state, 'record build research', ['CHANGE_REVIEW']);
    }

    const handling: SensitiveInputHandling = input.sensitiveInputHandling ?? 'warn';
    const detectedKinds = new Set<string>();
    let redactedCount = 0;

    const scanText = (raw: string): string => {
      const res = applySensitiveTextPolicy(raw, handling);
      for (const kind of res.detectedKinds) {
        detectedKinds.add(kind);
      }
      redactedCount += res.redactedCount;
      return res.text;
    };

    const processedTopic = scanText(input.topic);
    const processedConclusion = scanText(input.conclusion);
    const processedAlternatives = (input.alternatives ?? []).map((item) => scanText(item));
    const processedConstraints = (input.constraints ?? []).map((item) => scanText(item));
    const now = new Date().toISOString();
    const sources: ResearchSource[] = input.sources.map((s) => ({
      url: scanText(s.url),
      ...(s.title !== undefined ? { title: scanText(s.title) } : {}),
      retrievedAt: s.retrievedAt ?? now
    }));

    const sortedKinds = [...detectedKinds].sort();
    if (handling === 'reject' && sortedKinds.length > 0) {
      throw new SecondnatureError(
        'SENSITIVE_INPUT_DETECTED',
        'Refused to persist research finding containing credential-shaped text under sensitiveInputHandling="reject".',
        { detectedKinds: sortedKinds }
      );
    }

    if (redactedCount > 0) {
      state.redactedSensitiveCount = (state.redactedSensitiveCount ?? 0) + redactedCount;
    }

    const id = `RES-${String(state.research.length + 1).padStart(2, '0')}`;
    state.research.push({
      id,
      topic: processedTopic,
      conclusion: processedConclusion,
      sources,
      alternatives: processedAlternatives,
      constraints: processedConstraints,
      scope: effectiveScope,
      createdAt: now
    });

    const nextBriefHash = computeBriefHash(state);
    let proposalInvalidated = false;

    if (effectiveScope === 'brief') {
      if (state.phase === 'REQUESTED' && !getActiveHold(state)) {
        state.phase = 'RESEARCHING';
      }
      if (latestProposal && !latestProposal.invalidatedReason && latestProposal.briefHash !== nextBriefHash) {
        const invalidated = invalidateLatestProposalIfDrifted(
          state,
          'Research findings updated after proposal creation.',
          now,
          'CLARIFYING'
        );
        proposalInvalidated = invalidated.invalidatedRevision !== null;
      }
    }

    saveProjectState(paths, state);
    return {
      findingId: id,
      scope: effectiveScope,
      isolatedFromBuild: effectiveScope === 'standalone',
      researchCount: state.research.filter((f) => f.scope !== 'standalone').length,
      standaloneResearchCount: state.research.filter((f) => f.scope === 'standalone').length,
      proposalInvalidated,
      phase: state.phase,
      briefHash: nextBriefHash,
      ...(handling === 'warn' && sortedKinds.length > 0 ? { privacyWarning: buildPrivacyWarning(sortedKinds) } : {})
    };
  });
}

export function updateBrief(input: UpdateBriefInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    assertNotHeld(state, 'update the project brief', ['CHANGE_REVIEW']);
    const now = new Date().toISOString();

    let normalizedAmendmentAffectedIds: string[] = [];
    if (input.mode === 'amend') {
      if (!input.amendment || !input.amendment.summary.trim() || !input.amendment.verbatimText.trim()) {
        throw new SecondnatureError(
          'INVALID_AMENDMENT',
          'Amendment mode requires amendment.summary and amendment.verbatimText.'
        );
      }
      const rawAffected = input.amendment.affectedRequirementIds ?? [];
      if (rawAffected.length === 0 || rawAffected.some((id) => id.trim().length === 0)) {
        throw new SecondnatureError(
          'INVALID_AMENDMENT',
          'Amendment mode requires non-empty affectedRequirementIds without blank entries.'
        );
      }
      normalizedAmendmentAffectedIds = [...new Set(rawAffected.map((id) => id.trim()))];
    }

    const handling: SensitiveInputHandling = input.sensitiveInputHandling ?? 'warn';
    const detectedKinds = new Set<string>();
    let redactedCount = 0;

    const processedReqs = input.requirements?.map((req) => {
      const textRes = applySensitiveTextPolicy(req.text, handling);
      for (const kind of textRes.detectedKinds) {
        detectedKinds.add(kind);
      }
      redactedCount += textRes.redactedCount;
      const criteria = req.acceptanceCriteria?.map((criterion) => {
        const critRes = applySensitiveTextPolicy(criterion, handling);
        for (const kind of critRes.detectedKinds) {
          detectedKinds.add(kind);
        }
        redactedCount += critRes.redactedCount;
        return critRes.text;
      });
      return {
        ...req,
        id: req.id.trim(),
        text: textRes.text,
        ...(criteria !== undefined ? { acceptanceCriteria: criteria } : {})
      };
    });

    let processedAmendment = input.amendment;
    if (input.amendment) {
      const summaryRes = applySensitiveTextPolicy(input.amendment.summary, handling);
      const verbatimRes = applySensitiveTextPolicy(input.amendment.verbatimText, handling);
      for (const kind of [...summaryRes.detectedKinds, ...verbatimRes.detectedKinds]) {
        detectedKinds.add(kind);
      }
      redactedCount += summaryRes.redactedCount + verbatimRes.redactedCount;
      processedAmendment = {
        ...input.amendment,
        summary: summaryRes.text,
        verbatimText: verbatimRes.text
      };
    }

    const processedDecisions = input.decisions?.map((dec) => {
      const qRes = applySensitiveTextPolicy(dec.question, handling);
      const rRes = applySensitiveTextPolicy(dec.recommendation, handling);
      const cRes = applySensitiveTextPolicy(dec.chosen, handling);
      const consRes = applySensitiveTextPolicy(dec.consequences, handling);
      for (const kind of [
        ...qRes.detectedKinds,
        ...rRes.detectedKinds,
        ...cRes.detectedKinds,
        ...consRes.detectedKinds
      ]) {
        detectedKinds.add(kind);
      }
      redactedCount += qRes.redactedCount + rRes.redactedCount + cRes.redactedCount + consRes.redactedCount;
      const alts = dec.alternatives?.map((alt) => {
        const altRes = applySensitiveTextPolicy(alt, handling);
        for (const kind of altRes.detectedKinds) {
          detectedKinds.add(kind);
        }
        redactedCount += altRes.redactedCount;
        return altRes.text;
      });
      return {
        ...dec,
        question: qRes.text,
        recommendation: rRes.text,
        chosen: cRes.text,
        consequences: consRes.text,
        ...(alts !== undefined ? { alternatives: alts } : {})
      };
    });

    const processedOpenQuestions = input.openQuestions?.map((q) => {
      const qRes = applySensitiveTextPolicy(q, handling);
      for (const kind of qRes.detectedKinds) {
        detectedKinds.add(kind);
      }
      redactedCount += qRes.redactedCount;
      return qRes.text;
    });

    const sortedKinds = [...detectedKinds].sort();
    if (handling === 'reject' && sortedKinds.length > 0) {
      throw new SecondnatureError(
        'SENSITIVE_INPUT_DETECTED',
        'Refused to persist brief update containing credential-shaped text under sensitiveInputHandling="reject".',
        { detectedKinds: sortedKinds }
      );
    }

    const reconciledRenames: Array<{ index: number; oldId: string; newId: string }> = [];
    if (input.reconcileDuplicateRequirementIds && input.reconcileDuplicateRequirementIds.length > 0) {
      const seenIndices = new Set<number>();
      const proposedIds = state.requirements.map((r) => r.id);
      for (const rename of input.reconcileDuplicateRequirementIds) {
        if (!Number.isInteger(rename.index) || rename.index < 0 || rename.index >= state.requirements.length) {
          throw new SecondnatureError(
            'INVALID_REQUIREMENT_INDEX',
            `Requirement index ${rename.index} is out of range (0..${Math.max(0, state.requirements.length - 1)}).`,
            { index: rename.index }
          );
        }
        if (seenIndices.has(rename.index)) {
          throw new SecondnatureError(
            'DUPLICATE_RECONCILE_INDEX',
            `Duplicate requirement index ${rename.index} in reconcileDuplicateRequirementIds.`
          );
        }
        seenIndices.add(rename.index);
        const trimmedNewId = rename.newId.trim();
        if (!trimmedNewId) {
          throw new SecondnatureError('INVALID_REQUIREMENT_ID', 'Reconciled requirement ID must be non-empty.');
        }
        proposedIds[rename.index] = trimmedNewId;
      }
      const remainingDupes = new Set<string>();
      const idCounts = new Map<string, { first: string; count: number }>();
      for (const id of proposedIds) {
        const key = canonicalRequirementId(id);
        const entry = idCounts.get(key);
        if (entry) {
          entry.count += 1;
        } else {
          idCounts.set(key, { first: id, count: 1 });
        }
      }
      for (const entry of idCounts.values()) {
        if (entry.count > 1) {
          remainingDupes.add(entry.first);
        }
      }
      if (remainingDupes.size > 0) {
        throw new SecondnatureError(
          'DUPLICATE_REQUIREMENT_ID',
          `Reconciled requirement IDs still contain duplicates: ${[...remainingDupes].sort().join(', ')}.`,
          { duplicateRequirementIds: [...remainingDupes].sort() }
        );
      }
      for (const rename of input.reconcileDuplicateRequirementIds) {
        const req = state.requirements[rename.index];
        if (req) {
          const oldId = req.id;
          const newId = rename.newId.trim();
          if (oldId !== newId) {
            req.id = newId;
            req.updatedAt = now;
            reconciledRenames.push({ index: rename.index, oldId, newId });
          }
        }
      }
      if (reconciledRenames.length > 0) {
        state.decisions.push({
          id: `DEC-${String(state.decisions.length + 1).padStart(2, '0')}`,
          question: 'Reconcile ambiguous duplicate requirement IDs in legacy project records',
          recommendation: 'Assign unique IDs in place while preserving all existing requirement text and history.',
          chosen: reconciledRenames.map((r) => `index ${r.index}: ${r.oldId} -> ${r.newId}`).join('; '),
          alternatives: ['Leave duplicate IDs unresolved (blocks proposal and verification)'],
          consequences: 'Every requirement now has a distinct ID for ticket coverage and test verification.',
          decidedBy: 'user',
          scope: 'operational',
          createdAt: now
        });
      }
    }

    const materiallyChangedReqIds = new Set<string>();
    if (processedReqs) {
      const seenIncomingIds = new Set<string>();
      for (const req of processedReqs) {
        if (!req.id) {
          throw new SecondnatureError('INVALID_REQUIREMENT_ID', 'Requirement ID must be non-empty.');
        }
        const key = canonicalRequirementId(req.id);
        if (seenIncomingIds.has(key)) {
          throw new SecondnatureError(
            'DUPLICATE_REQUIREMENT_ID',
            `Duplicate requirement ID "${req.id}" supplied in updateBrief requirements.`,
            { requirementId: req.id }
          );
        }
        seenIncomingIds.add(key);
        const matches = state.requirements.filter((r) => canonicalRequirementId(r.id) === key);
        if (matches.length > 1) {
          throw new SecondnatureError(
            'AMBIGUOUS_REQUIREMENT_IDS',
            `Cannot update requirement "${req.id}" because ${matches.length} records share that ID. Reconcile duplicates with reconcileDuplicateRequirementIds first.`,
            { requirementId: req.id, matchCount: matches.length }
          );
        }
        if (matches.length === 1 && matches[0] && matches[0].id !== req.id) {
          throw new SecondnatureError(
            'DUPLICATE_REQUIREMENT_ID',
            `Requirement ID "${req.id}" conflicts case-insensitively with existing requirement "${matches[0].id}". Use the exact existing ID "${matches[0].id}" to update it or choose a distinct ID.`,
            { requirementId: req.id, existingRequirementId: matches[0].id }
          );
        }
      }

      for (const req of processedReqs) {
        const existing = state.requirements.find((r) => r.id === req.id);
        if (existing) {
          const nextStatus = req.status === 'removed' ? 'removed' : 'active';
          const nextCriteria = req.acceptanceCriteria ?? existing.acceptanceCriteria;
          const materiallyChanged =
            existing.text !== req.text ||
            existing.status !== nextStatus ||
            JSON.stringify(existing.acceptanceCriteria) !== JSON.stringify(nextCriteria);
          existing.text = req.text;
          existing.status = nextStatus;
          existing.revision += 1;
          existing.source = input.mode === 'amend' ? 'amendment' : 'clarification';
          if (req.acceptanceCriteria) {
            existing.acceptanceCriteria = req.acceptanceCriteria;
          }
          existing.updatedAt = now;
          if (materiallyChanged) {
            materiallyChangedReqIds.add(existing.id);
          }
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

    if (processedDecisions) {
      for (const dec of processedDecisions) {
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

    if (processedOpenQuestions !== undefined) {
      state.openQuestions = processedOpenQuestions;
    }

    if (redactedCount > 0) {
      state.redactedSensitiveCount = (state.redactedSensitiveCount ?? 0) + redactedCount;
    }

    let affectedTicketIds: string[] = [];
    let invalidatedProposalRevision: number | null = null;

    const resolveStoredReqIds = (rawIds: Iterable<string>): Set<string> => {
      const byCanonical = new Map<string, string>();
      for (const r of state.requirements) {
        byCanonical.set(canonicalRequirementId(r.id), r.id);
      }
      const resolved = new Set<string>();
      for (const raw of rawIds) {
        const trimmed = raw.trim();
        if (!trimmed) {
          continue;
        }
        resolved.add(byCanonical.get(canonicalRequirementId(trimmed)) ?? trimmed);
      }
      return resolved;
    };

    const reopenTicketsForChangedReqs = (reqIds: Set<string>): string[] => {
      const affectedTickets = findAffectedTicketsTransitively(state.tickets, reqIds);
      const directlyAffected = new Set<string>();
      for (const ticket of state.tickets) {
        if (ticket.status !== 'WITHDRAWN' && ticket.requirementIds.some((id) => reqIds.has(id))) {
          directlyAffected.add(ticket.id);
        }
      }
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
            ticket.status = directlyAffected.has(ticket.id) ? 'REOPENED' : 'PENDING';
          }
          ticket.updatedAt = now;
        }
      }
      const ticketById = new Map(state.tickets.map((t) => [t.id, t]));
      for (const ticket of state.tickets) {
        if (ticket.status === 'REOPENED' || ticket.status === 'READY') {
          const depsSatisfied = ticket.dependencies.every((depId) => {
            const dep = ticketById.get(depId);
            return dep !== undefined && isDependencySatisfied(dep.status);
          });
          if (!depsSatisfied) {
            ticket.status = 'PENDING';
            ticket.updatedAt = now;
          }
        }
      }
      refreshReadyTickets(state);
      return [...affectedTickets];
    };

    if (input.mode === 'amend' && processedAmendment) {
      const affectedReqs = resolveStoredReqIds([
        ...normalizedAmendmentAffectedIds,
        ...materiallyChangedReqIds
      ]);
      affectedTicketIds = reopenTicketsForChangedReqs(affectedReqs);

      const latest = getLatestProposal(state);
      if (latest && !latest.invalidatedReason) {
        latest.invalidatedReason = `Amended: ${processedAmendment.summary}`;
        latest.approvedAt = undefined;
        invalidatedProposalRevision = latest.revision;
      }

      releaseAllActiveLeases(state, now);
      clearDeliveryEvidence(state);
      demoteVerifiedTickets(state, now);
      setHoldState(state, 'CHANGE_REVIEW', now, `Amended: ${processedAmendment.summary}`);

      state.amendments.push({
        id: `AMD-${String(state.amendments.length + 1).padStart(2, '0')}`,
        summary: processedAmendment.summary,
        verbatimText: processedAmendment.verbatimText,
        affectedRequirementIds: [...affectedReqs],
        affectedTicketIds,
        createdAt: now
      });
    } else {
      if (materiallyChangedReqIds.size > 0) {
        affectedTicketIds = reopenTicketsForChangedReqs(materiallyChangedReqIds);
        if (affectedTicketIds.length > 0) {
          clearDeliveryEvidence(state);
          demoteVerifiedTickets(state, now);
        }
      }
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
      } else if ((state.phase === 'REQUESTED' || state.phase === 'RESEARCHING') && !getActiveHold(state)) {
        state.phase = 'CLARIFYING';
      }
    }

    saveProjectState(paths, state);
    return {
      mode: input.mode,
      phase: state.phase,
      briefHash: computeBriefHash(state),
      affectedTicketIds,
      invalidatedProposalRevision,
      ...(reconciledRenames.length > 0 ? { reconciledRequirements: reconciledRenames } : {}),
      duplicateRequirementIds: findDuplicateRequirementIds(state.requirements),
      ...(handling === 'warn' && sortedKinds.length > 0 ? { privacyWarning: buildPrivacyWarning(sortedKinds) } : {})
    };
  });
}

export function planSubmit(input: PlanSubmitInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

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
}

export function planFinalize(input: PlanFinalizeInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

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
      criteriaAssessment: input.criteriaAssessment,
      tradeOffs: input.tradeOffs ?? [],
      reviewedAt: reviewNow
    };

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
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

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
            'ESCALATED tickets cannot be withdrawn via sn_ticket_upsert; unblock via sn_project_status(unblockTicketId, humanApprovalNote) first.',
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
            'ESCALATED tickets cannot be modified via sn_ticket_upsert; unblock via sn_project_status(unblockTicketId, humanApprovalNote) first.',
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
}

export function proposalCreate(input: ProposalCreateInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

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

    const previewCandidate = resolvePreviewLocationCandidate(workspacePath, input.preview.location);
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
      requireVisualPreview: effectiveConfig.requireVisualPreview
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

    latest.approvedAt = new Date().toISOString();
    latest.withdrawnAt = undefined;
    latest.approvalNote = input.approvalNote;
    for (const ticket of state.tickets) {
      ticket.revisionInvalidated = false;
    }
    refreshReadyTickets(state);
    clearHoldState(state);
    state.phase = 'IMPLEMENTING';
    saveProjectState(paths, state);

    const byId = new Map(state.tickets.map((t) => [t.id, t]));
    return {
      approved: true,
      revision: latest.revision,
      proposalHash: latest.proposalHash,
      phase: state.phase,
      readyTickets: state.tickets
        .filter(
          (t) =>
            (t.status === 'READY' || t.status === 'REOPENED') &&
            t.dependencies.every((depId) => {
              const dep = byId.get(depId);
              return dep !== undefined && isDependencySatisfied(dep.status);
            })
        )
        .map((t) => t.id)
    };
  });
}

function roleMayWrite(role: string): boolean {
  return role === 'specialist' || role === 'integrator';
}

function collectCodeContributorWorkerIds(state: ProjectState): Set<string> {
  const contributors = new Set<string>();
  for (const ticket of state.tickets) {
    for (const author of ticket.authorWorkerIds) {
      const key = canonicalWorkerId(author);
      if (key) {
        contributors.add(key);
      }
    }
    for (const integrator of ticket.integratorWorkerIds ?? []) {
      const key = canonicalWorkerId(integrator);
      if (key) {
        contributors.add(key);
      }
    }
  }
  return contributors;
}

function collectTicketQaWorkerIds(state: ProjectState): Set<string> {
  const qaWorkers = new Set<string>();
  for (const ticket of state.tickets) {
    for (const qaId of ticket.qaWorkerIds ?? []) {
      const key = canonicalWorkerId(qaId);
      if (key) {
        qaWorkers.add(key);
      }
    }
    if (ticket.lastQaWorkerId) {
      const key = canonicalWorkerId(ticket.lastQaWorkerId);
      if (key) {
        qaWorkers.add(key);
      }
    }
  }
  return qaWorkers;
}

export function ticketClaim(input: TicketClaimInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
    const workerId = normalizeWorkerId(input.workerId, 'workerId');
    const workerKey = canonicalWorkerId(workerId);
    const activeHold = getActiveHold(state);
    const requestedTicket = state.tickets.find((t) => t.id === input.ticketId);
    if (
      activeHold?.reason === 'STOPPED_LIMIT' &&
      input.role === 'specialist' &&
      requestedTicket?.status === 'ESCALATED'
    ) {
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
    assertProposalInputsFresh(workspacePath, state, latestProposal, true, effectiveConfig);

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
      if (parent.expired) {
        throw new SecondnatureError(
          'EXPIRED_LEASE_NEEDS_RECONCILIATION',
          'Parent lease has expired. Reconcile via sn_project_status before delegating child work.',
          { parentLeaseId: input.parentLeaseId, ticketId: parent.ticketId }
        );
      }
      depth = parent.lease.depth + 1;
    }

    if (depth > effectiveConfig.structuralLimits.maxDelegationDepth) {
      throw new SecondnatureError('DEPTH_LIMIT_EXCEEDED', 'Delegation depth exceeds configured structural limit.', {
        depth,
        maxDelegationDepth: effectiveConfig.structuralLimits.maxDelegationDepth
      });
    }

    if (leases.length >= effectiveConfig.structuralLimits.maxConcurrentWorkers) {
      throw new SecondnatureError(
        'CONCURRENCY_LIMIT_EXCEEDED',
        'Active concurrent worker limit reached.',
        {
          activeWorkers: leases.length,
          maxConcurrentWorkers: effectiveConfig.structuralLimits.maxConcurrentWorkers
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

    const byId = new Map(state.tickets.map((t) => [t.id, t]));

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
    } else if (input.role === 'qa') {
      if (ticket.status !== 'IN_QA') {
        throw new SecondnatureError('TICKET_NOT_IN_QA', `QA can only claim tickets in IN_QA (current: ${ticket.status}).`);
      }
      const ticketAuthorKeys = new Set(ticket.authorWorkerIds.map((id) => canonicalWorkerId(id)));
      const ticketIntegratorKeys = new Set((ticket.integratorWorkerIds ?? []).map((id) => canonicalWorkerId(id)));
      if (ticketAuthorKeys.has(workerKey) || ticketIntegratorKeys.has(workerKey)) {
        throw new SecondnatureError(
          'SELF_REVIEW_FORBIDDEN',
          'An implementing author or code-writing integrator cannot claim independent QA on their own ticket.',
          { ticketId: ticket.id, workerId }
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

    for (const active of leases) {
      if (!roleMayWrite(input.role) && !roleMayWrite(active.lease.role)) {
        continue;
      }
      const other = byId.get(active.ticketId);
      if (!other) {
        continue;
      }
      for (const p1 of ticket.ownedPaths) {
        for (const p2 of other.ownedPaths) {
          if (pathsOverlap(p1, p2, workspacePath)) {
            throw new SecondnatureError(
              'OWNERSHIP_CONFLICT',
              'Ticket ownedPaths overlap with another actively leased ticket while a writing role is active.',
              {
                conflictingTicketId: other.id,
                claimingRole: input.role,
                activeRole: active.lease.role,
                pathA: p1,
                pathB: p2
              }
            );
          }
        }
      }
    }

    if (input.role === 'specialist') {
      if (!ticket.authorWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.authorWorkerIds.push(workerId);
      }
      ticket.status = 'IN_PROGRESS';
    } else if (input.role === 'integrator') {
      ticket.integratorWorkerIds = ticket.integratorWorkerIds ?? [];
      if (!ticket.integratorWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.integratorWorkerIds.push(workerId);
      }
    }

    const nowMs = Date.now();
    const lease = {
      leaseId: `lease_${crypto.randomBytes(6).toString('hex')}`,
      workerId,
      role: input.role,
      ticketId: ticket.id,
      proposalHash: latestProposal.proposalHash,
      parentLeaseId: input.parentLeaseId,
      depth,
      claimedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + effectiveConfig.structuralLimits.leaseTtlSeconds * 1000).toISOString()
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
        maxCorrectionAttempts: effectiveConfig.structuralLimits.maxCorrectionAttempts
      },
      craftPolicy: {
        profile: effectiveConfig.profile,
        commentPolicy: effectiveConfig.commentPolicy,
        testingTiming: effectiveConfig.testingTiming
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
  if (escalationReason) {
    setHoldState(
      state,
      'STOPPED_LIMIT',
      now,
      `Ticket ${ticket.id} escalated (${escalationReason}); human approval via sn_project_status(unblockTicketId, humanApprovalNote) required.`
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

function formatTargetedReopen(
  targeted: TargetedReopenState | undefined
): {
  priorManifestToken: string | null;
  priorRevisionId: string | null;
  targetManifestToken: string | null;
  targetRevisionId: string | null;
  invalidatedGates: VerificationGate[];
  reopenedTicketIds: string[];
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
    reopenedTicketIds: [...targeted.reopenedTicketIds]
  };
}

function isFinalReviewPassing(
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

function isVisualQaAcceptedForRevision(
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

export function ticketTransition(input: TicketTransitionInput): Record<string, unknown> {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  return withProjectLock(paths, () => {
    const state = requireState(paths);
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
    assertProposalInputsFresh(workspacePath, state, latestProposal, true, effectiveConfig);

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
      if (ticket.status !== 'ACCEPTED' || ticket.activeLease.role !== 'integrator') {
        throw new SecondnatureError(
          'INVALID_TRANSITION',
          'Only an ACCEPTED ticket leased by an integrator can transition to INTEGRATED.'
        );
      }
      ticket.integratorWorkerIds = ticket.integratorWorkerIds ?? [];
      if (!ticket.integratorWorkerIds.some((id) => canonicalWorkerId(id) === workerKey)) {
        ticket.integratorWorkerIds.push(workerId);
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

    const evidence: FinalReviewEvidence = {
      ...input.review,
      reviewerWorkerId,
      manifestToken: manifest.manifestToken,
      workspaceDigest: manifest.workspaceDigest,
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
    standalone.visualQa = {
      reviewerWorkerId,
      manifestToken: manifest.manifestToken,
      revisionId: input.visualQa.revisionId,
      workspaceDigest: manifest.workspaceDigest,
      surface: input.visualQa.surface,
      applicable: input.visualQa.applicable,
      rubric: input.visualQa.rubric,
      findings: input.visualQa.findings,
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
          state.targetedReopen.targetManifestToken = manifestToken;
          state.targetedReopen.targetRevisionId = input.manifest.revisionId;
          state.targetedReopen.targetWorkspaceDigest = snapshot.digest;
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
      const passed = input.tests.suites.every((s) => s.passed);
      const evidence: EndOfPhaseTestEvidence = {
        testerWorkerId,
        manifestToken: manifest.manifestToken,
        revisionId: input.tests.revisionId,
        proposalHash: activeProposal?.proposalHash,
        workspaceDigest: manifest.workspaceDigest,
        summary: input.tests.summary,
        suites: input.tests.suites,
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

      const evidence: FinalReviewEvidence = {
        ...input.review,
        reviewerWorkerId,
        manifestToken: currentToken,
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
      return {
        verdict: 'VERIFIED',
        phase: state.phase,
        holdState: null,
        unmetConditions: [],
        hygieneReport,
        deliveryManifest: state.deliveryManifest,
        currentWorkspace: assessment.currentWorkspace,
        lastVerifiedDelivery: state.lastVerifiedDelivery ?? null,
        targetedReopen: formatTargetedReopen(state.targetedReopen)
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
    return {
      verdict: 'OPEN',
      phase: state.phase,
      holdState: activeHold ?? null,
      unmetConditions,
      hygieneReport,
      deliveryManifest: state.deliveryManifest ?? null,
      currentWorkspace: assessment.currentWorkspace,
      lastVerifiedDelivery: state.lastVerifiedDelivery ?? null,
      targetedReopen: formatTargetedReopen(state.targetedReopen)
    };
  });
}
