export type AssignmentType =
  | 'full_build'
  | 'research'
  | 'design'
  | 'review'
  | 'optimize';

export type WorkflowMode = 'full' | 'focused';

export type ReviewTopology = 'dual_parallel' | 'combined_single';

export type TicketQaMode = 'required_multi_ticket' | 'optional_single_ticket';

export type TestReceiptFormat = 'auto' | 'tap' | 'junit' | 'vitest_json' | 'jest_json' | 'node_test_tap';

export interface ParsedTestReceipt {
  format: Exclude<TestReceiptFormat, 'auto'>;
  command: string;
  exitCode: number;
  outputFile?: string;
  outputSha256: string;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  parsedPassed: boolean;
  warnings: string[];
}

export type BrowserHostSurface =
  | 'host_browser_subagent'
  | 'desktop_app_browser'
  | 'host_mcp_browser'
  | 'local_unsandboxed_browser'
  | 'native_app_window'
  | 'unverified_sandboxed_cli'
  | 'unverified_headless'
  | 'non_ui_product';

export interface BrowserViewportFact {
  label: string;
  width: number;
  height: number;
  theme?: 'light' | 'dark' | 'system';
  horizontalOverflow?: boolean;
}

export interface BrowserFacts {
  hostSurface: BrowserHostSurface;
  inspectedUrls: string[];
  viewports: BrowserViewportFact[];
  consoleErrors: number;
  pageErrors: number;
  failedNetworkRequests: number;
  screenshots: string[];
  sandboxBlockedReason?: string;
  capturedAt?: string;
}

export type RewardHackingFindingCode =
  | 'SKIPPED_OR_FOCUSED_TEST'
  | 'ADDED_SUPPRESSION_DIRECTIVE'
  | 'DELETED_TEST_FILE'
  | 'ADDED_TARGETED_SUPPRESSION'
  | 'REMOVED_TEST_ASSERTIONS';

export interface RewardHackingFinding {
  code: RewardHackingFindingCode;
  severity: 'blocking' | 'warning';
  file: string;
  line?: number;
  snippet: string;
  reason: string;
  waived?: boolean;
  waiverReason?: string;
}

export interface AuditWaiver {
  code: RewardHackingFindingCode;
  path: string;
  reason: string;
  recordedAt?: string;
}

export interface AntiRewardHackingReport {
  scannedFiles: number;
  findings: RewardHackingFinding[];
  blockingCount: number;
  warningCount: number;
  waivedCount: number;
  passed: boolean;
  scannedAt: string;
}

export type ProjectPhase =
  | 'REQUESTED'
  | 'RESEARCHING'
  | 'CLARIFYING'
  | 'PLANNING'
  | 'PREVIEW_READY'
  | 'AWAITING_APPROVAL'
  | 'IMPLEMENTING'
  | 'INTEGRATING'
  | 'TESTING'
  | 'FINAL_REVIEW'
  | 'VISUAL_QA'
  | 'VERIFIED'
  | 'DELIVERED'
  | 'PAUSED_USER'
  | 'CHANGE_REVIEW'
  | 'STOPPED_LIMIT'
  | 'BLOCKED_PERMISSION'
  | 'RECOVERING'
  | 'UNVERIFIED';

export type HoldReason =
  | 'PAUSED_USER'
  | 'BLOCKED_PERMISSION'
  | 'STOPPED_LIMIT'
  | 'CHANGE_REVIEW';

export interface ProjectHoldState {
  reason: HoldReason;
  setAt: string;
  note?: string;
  priorPhase: ProjectPhase;
}

export type SensitiveInputHandling = 'warn' | 'redact' | 'reject';

export type ResearchScope = 'brief' | 'standalone';

export type TicketStatus =
  | 'PENDING'
  | 'READY'
  | 'IN_PROGRESS'
  | 'IN_QA'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'ESCALATED'
  | 'INTEGRATED'
  | 'REOPENED'
  | 'VERIFIED'
  | 'WITHDRAWN';

export type CommentPolicy = 'none' | 'minimal' | 'allowed';

export type TestingTiming = 'end_of_initial_phase' | 'continuous';

export type EngineeringProfile = 'strict' | 'adaptive' | 'custom';

export interface StructuralLimits {
  maxConcurrentWorkers: number;
  maxDelegationDepth: number;
  maxCorrectionAttempts: number;
  maxProjectReopens: number;
  maxDiskGrowthMb: number;
  maxPreviewMb: number;
  leaseTtlSeconds: number;
}

export interface ProjectConfig {
  sourcePath?: string;
  sourceHash?: string;
  profile: EngineeringProfile;
  commentPolicy: CommentPolicy;
  testingTiming: TestingTiming;
  requireIndependentPlans: boolean;
  requireVisualPreview: boolean;
  structuralLimits: StructuralLimits;
  stackPreferences: string[];
  rawNotes: string[];
}

export interface RequirementRecord {
  id: string;
  text: string;
  status: 'active' | 'amended' | 'removed';
  revision: number;
  source: 'original_request' | 'clarification' | 'amendment';
  acceptanceCriteria: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AmendmentRecord {
  id: string;
  summary: string;
  verbatimText: string;
  affectedRequirementIds: string[];
  affectedTicketIds: string[];
  createdAt: string;
}

export interface ResearchSource {
  url: string;
  title?: string;
  retrievedAt: string;
}

export interface ResearchFinding {
  id: string;
  topic: string;
  conclusion: string;
  sources: ResearchSource[];
  alternatives: string[];
  constraints: string[];
  scope?: ResearchScope;
  createdAt: string;
}

export interface DecisionRecord {
  id: string;
  question: string;
  recommendation: string;
  chosen: string;
  alternatives: string[];
  consequences: string;
  decidedBy: 'user' | 'engineering';
  scope?: 'brief' | 'operational';
  createdAt: string;
}

export interface SealedPlan {
  slot: 'A' | 'B';
  workerId: string;
  briefHash: string;
  amendmentCountAtSubmit?: number;
  title: string;
  summary: string;
  architecture: string;
  tradeOffs: string[];
  risks: string[];
  dependencies: string[];
  submittedAt: string;
}

export type PlanDecision = 'select_A' | 'select_B' | 'combine' | 'reject_both' | 'single_plan';

export interface PlanReview {
  reviewerWorkerId: string;
  briefHash: string;
  amendmentCountAtReview?: number;
  planAHash?: string;
  planBHash?: string;
  planningMode?: 'independent_dual' | 'single_plan' | 'reaffirmed';
  reaffirmedFromBriefHash?: string;
  reaffirmationNote?: string;
  decision: PlanDecision;
  selectedTitle: string;
  selectedArchitecture: string;
  rationale: string;
  criteriaAssessment: Record<string, string>;
  tradeOffs: string[];
  reviewedAt: string;
}

export type PreviewVerificationMode =
  | 'file_bytes'
  | 'url_metadata_only'
  | 'inline_metadata_only';

export interface PreviewArtifact {
  kind: 'interactive_ui' | 'nonvisual_demo';
  location: string;
  summary: string;
  journeys: string[];
  simulationsLabeled: boolean;
  isolatedFromProduction: boolean;
  contentHash: string;
  verificationMode?: PreviewVerificationMode;
  verificationNote?: string;
  createdAt: string;
}

export interface ProposalRecord {
  revision: number;
  proposalHash: string;
  briefHash: string;
  planHash: string;
  previewHash: string;
  ticketsHash: string;
  scopeSummary: string;
  exclusions: string[];
  risks: string[];
  structuralLimits: StructuralLimits;
  commentPolicy?: CommentPolicy;
  testingTiming?: TestingTiming;
  requireIndependentPlans?: boolean;
  requireVisualPreview?: boolean;
  workflowMode?: WorkflowMode;
  reviewTopology?: ReviewTopology;
  ticketQaMode?: TicketQaMode;
  declaredArtifactPaths?: string[];
  createdAt: string;
  approvedAt?: string;
  withdrawnAt?: string;
  approvalNote?: string;
  invalidatedReason?: string;
  supersededByRevision?: number;
}

export interface WorkerLease {
  leaseId: string;
  workerId: string;
  role: string;
  ticketId: string;
  proposalHash?: string;
  parentLeaseId?: string;
  worktreePath?: string;
  branchName?: string;
  depth: number;
  claimedAt: string;
  expiresAt: string;
}

export interface TicketFinding {
  id: string;
  reviewerWorkerId: string;
  summary: string;
  evidence: string;
  fingerprint: string;
  createdAt: string;
}

export interface TicketRecord {
  id: string;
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
  status: TicketStatus;
  activeLease?: WorkerLease;
  authorWorkerIds: string[];
  integratorWorkerIds?: string[];
  qaWorkerIds?: string[];
  lastQaWorkerId?: string;
  lastWorktreePath?: string;
  lastBranchName?: string;
  attemptCount: number;
  issueAttempts: Record<string, number>;
  failureFingerprints: string[];
  findings: TicketFinding[];
  revisionInvalidated: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GitBaseline {
  isGitRepo: boolean;
  headCommit?: string;
  dirtyFiles: Record<string, string>;
  dirtyFileLineHashes?: Record<string, string[]>;
  dirtyFileContents?: Record<string, string>;
  diskUsageMb: number;
  capturedAt: string;
}

export interface ArtifactIssue {
  path: string;
  resolvedPath: string;
  code:
    | 'ARTIFACT_MISSING'
    | 'ARTIFACT_UNREADABLE'
    | 'ARTIFACT_BROKEN_SYMLINK'
    | 'ARTIFACT_DEPTH_LIMIT_EXCEEDED'
    | 'ARTIFACT_UNSUPPORTED_TYPE';
  reason: string;
}

export interface SnapshotDiffBase {
  workspaceDigest?: string;
  isGitRepo: boolean;
  gitWorktreeRoot?: string;
  workspaceSubpath?: string;
  gitHead?: string;
  headTree?: string;
  dirtyFileHashes?: Record<string, string>;
  stagedIndexEntries?: Record<string, string>;
  workspaceFileHashes?: Record<string, string>;
  declaredChangedHashes?: Record<string, string>;
  artifactHashes: Record<string, string>;
}

export interface DeliverySnapshot {
  digest: string;
  artifactDigest: string;
  isGitRepo: boolean;
  gitWorktreeRoot?: string;
  workspaceSubpath?: string;
  gitHead?: string;
  headTree?: string;
  dirty: boolean;
  dirtyPaths: string[];
  dirtyFileHashes?: Record<string, string>;
  stagedIndexEntries?: Record<string, string>;
  workspaceFileHashes?: Record<string, string>;
  declaredChangedHashes?: Record<string, string>;
  artifactHashes: Record<string, string>;
  artifactIssues: ArtifactIssue[];
  capturedAt: string;
}

export interface ArtifactRemovalAudit {
  removedPaths: string[];
  reason: string;
  recordedAt: string;
}

export interface DeliveryManifest {
  manifestToken?: string;
  runId?: string;
  revisionId: string;
  baseRef?: string;
  gitHead?: string;
  changedFiles: string[];
  artifactPaths: string[];
  environment: string;
  proposalHash?: string;
  previewHash?: string;
  previewContentHash?: string;
  workspaceDigest?: string;
  artifactDigest?: string;
  artifactHashes?: Record<string, string>;
  artifactRemovals?: ArtifactRemovalAudit[];
  auditWaivers?: AuditWaiver[];
  snapshotDiffBase?: SnapshotDiffBase;
  isGitRepo?: boolean;
  dirtyAtRecord?: boolean;
  recordedAt: string;
}

export interface EvaluatedHygieneScope {
  manifestToken: string;
  hygieneFiles: string[];
}

export interface VerifiedDeliveryRecord {
  runId?: string;
  manifestToken?: string;
  revisionId: string;
  proposalHash?: string;
  previewHash?: string;
  workspaceDigest?: string;
  artifactDigest?: string;
  gitHead?: string;
  configPolicyHash?: string;
  evidenceFingerprint?: string;
  hygieneScopeHash?: string;
  supersededAt?: string;
  supersededReason?: string;
  verifiedAt: string;
}

export interface TestSuiteEvidence {
  name: string;
  kind: 'e2e' | 'integration' | 'regression';
  requirementIds: string[];
  criteria?: Array<{ requirementId: string; criterion: string }>;
  passed: boolean;
  details: string;
}

export interface EndOfPhaseTestEvidence {
  testerWorkerId: string;
  manifestToken?: string;
  revisionId: string;
  proposalHash?: string;
  workspaceDigest?: string;
  summary: string;
  suites: TestSuiteEvidence[];
  parsedReceipt?: ParsedTestReceipt;
  evidenceFileHashes?: Record<string, string>;
  passed: boolean;
  recordedAt: string;
}

export interface ReviewFinding {
  severity: 'blocking' | 'non_blocking' | 'theoretical';
  lens?: 'maintainer' | 'edge_cases';
  summary: string;
  evidence: string;
  preconditions?: string;
  executionPath?: string;
  refutationAttempted?: boolean;
  empiricalCheck?: string;
  resolved: boolean;
}

export interface FinalReviewEvidence {
  reviewType: 'maintainer' | 'edge_cases';
  reviewerWorkerId: string;
  combinedReview?: boolean;
  manifestToken?: string;
  revisionId: string;
  proposalHash?: string;
  workspaceDigest?: string;
  verdict: 'approve' | 'block';
  productFidelityChecked: boolean;
  engineeringEconomyChecked: boolean;
  usabilityChecked: boolean;
  findings: ReviewFinding[];
  evidenceFileHashes?: Record<string, string>;
  recordedAt: string;
}

export interface VisualRubric {
  previewFidelity: boolean;
  visualHierarchyLayout: boolean;
  typographyContrast: boolean;
  realisticContentEdgeLengths: boolean;
  completeUiStates: boolean;
  responsiveKeyboardAccess: boolean;
  responsivenessPlatformFit: boolean;
}

export interface VisualQaEvidence {
  reviewerWorkerId: string;
  manifestToken?: string;
  revisionId: string;
  proposalHash?: string;
  previewHash?: string;
  previewContentHash?: string;
  workspaceDigest?: string;
  surface: string;
  hostSurface?: BrowserHostSurface;
  browserFacts?: BrowserFacts;
  browserFactsFile?: string;
  applicable: boolean;
  rubric: VisualRubric;
  findings: string[];
  evidenceFileHashes?: Record<string, string>;
  passed: boolean;
  recordedAt: string;
}

export type ReopenScope = 'full' | 'targeted';

export type VerificationGate = 'maintainer' | 'edge_cases' | 'visual_qa';

export interface CarryoverAudit {
  changedWorkspacePaths: string[];
  changedArtifactPaths: string[];
  outOfScopePaths: string[];
  nonVisualChangedPaths: string[];
  autoInvalidatedGates: VerificationGate[];
  carryoverRevoked: boolean;
  reasons: string[];
}

export interface TargetedReopenState {
  priorManifestToken?: string;
  priorRevisionId?: string;
  priorWorkspaceDigest?: string;
  priorArtifactPaths?: string[];
  priorSnapshot?: SnapshotDiffBase;
  proposalHash?: string;
  previewHash?: string;
  targetManifestToken?: string;
  targetRevisionId?: string;
  targetWorkspaceDigest?: string;
  consumedAt?: string;
  invalidatedGates: VerificationGate[];
  reopenedTicketIds: string[];
  carryoverAudit?: CarryoverAudit;
}

export interface StandaloneReviewState {
  deliveryManifest?: DeliveryManifest;
  finalReviews: {
    maintainer?: FinalReviewEvidence;
    edge_cases?: FinalReviewEvidence;
  };
  visualQa?: VisualQaEvidence;
  lastHygieneReport?: HygieneReport;
  lastVerifiedEvaluation?: VerifiedDeliveryRecord;
  evaluatedHygieneScope?: EvaluatedHygieneScope;
  updatedAt: string;
}

export interface CommentViolation {
  file: string;
  line: number;
  snippet: string;
}

export type HygieneScanStatus = 'scanned' | 'no_changes' | 'diff_unavailable';

export interface HygieneReport {
  scannedFiles: number;
  scanStatus?: HygieneScanStatus;
  baseRef?: string;
  scanNote?: string;
  commentViolations: CommentViolation[];
  duplicateRepoDirs: string[];
  diskDeltaMb: number;
  antiRewardHacking?: AntiRewardHackingReport;
  passed: boolean;
  scannedAt: string;
}

export interface AcceptedRunRequestRecord {
  runRequestId: string;
  runId: string;
  fingerprint: string;
  archivedPreviousRunPath?: string;
  createdAt: string;
}

export const CURRENT_STATE_SCHEMA_VERSION = 1;

export interface ProjectState {
  schemaVersion: 1;
  stateEpoch?: number;
  strictCriterionCoverage?: boolean;
  projectId: string;
  runId?: string;
  runRequestId?: string;
  lastStartNewRunFingerprint?: string;
  lastArchivedRunPath?: string;
  manifestSequence?: number;
  workspacePath: string;
  assignmentType: AssignmentType;
  workflowMode?: WorkflowMode;
  hasUi: boolean;
  phase: ProjectPhase;
  holdState?: ProjectHoldState;
  originalRequest: string;
  originalRequestRedacted?: boolean;
  redactedSensitiveCount?: number;
  createdAt: string;
  updatedAt: string;
  config: ProjectConfig;
  limitOverrides?: Partial<StructuralLimits>;
  baseline: GitBaseline;
  requirements: RequirementRecord[];
  openQuestions: string[];
  amendments: AmendmentRecord[];
  research: ResearchFinding[];
  decisions: DecisionRecord[];
  sealedPlans: {
    A?: SealedPlan;
    B?: SealedPlan;
  };
  planReview?: PlanReview;
  preview?: PreviewArtifact;
  proposals: ProposalRecord[];
  tickets: TicketRecord[];
  deliveryManifest?: DeliveryManifest;
  endOfPhaseTests?: EndOfPhaseTestEvidence;
  finalReviews: {
    maintainer?: FinalReviewEvidence;
    edge_cases?: FinalReviewEvidence;
  };
  visualQa?: VisualQaEvidence;
  targetedReopen?: TargetedReopenState;
  standaloneReview?: StandaloneReviewState;
  lastVerifiedDelivery?: VerifiedDeliveryRecord;
  evaluatedHygieneScope?: EvaluatedHygieneScope;
  lastHygieneReport?: HygieneReport;
  totalWorkersClaimed: number;
  totalProjectReopens: number;
  totalQaRejections: number;
}

export class SecondnatureError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'SecondnatureError';
    this.code = code;
    this.details = details;
  }
}

export const DEFAULT_STRUCTURAL_LIMITS: StructuralLimits = {
  maxConcurrentWorkers: 3,
  maxDelegationDepth: 2,
  maxCorrectionAttempts: 2,
  maxProjectReopens: 3,
  maxDiskGrowthMb: 512,
  maxPreviewMb: 25,
  leaseTtlSeconds: 1800
};

export const HARD_SAFETY_CEILINGS: StructuralLimits = {
  maxConcurrentWorkers: 10,
  maxDelegationDepth: 4,
  maxCorrectionAttempts: 5,
  maxProjectReopens: 15,
  maxDiskGrowthMb: 2048,
  maxPreviewMb: 100,
  leaseTtlSeconds: 7200
};
