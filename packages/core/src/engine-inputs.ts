import {
  AssignmentType,
  BrowserFacts,
  BrowserHostSurface,
  PlanDecision,
  ReopenScope,
  RewardHackingFindingCode,
  SensitiveInputHandling,
  StructuralLimits,
  TestReceiptFormat,
  TestSuiteEvidence,
  VerificationGate,
  VisualRubric,
  WorkflowMode
} from './types.js';

export interface InitialResearchInput {
  topic: string;
  conclusion: string;
  sources?: Array<{ url: string; title?: string; retrievedAt?: string }>;
  localEvidence?: string[];
  alternatives?: string[];
  constraints?: string[];
}

export interface InitialDecisionInput {
  question: string;
  recommendation: string;
  chosen: string;
  alternatives?: string[];
  consequences: string;
  decidedBy: 'user' | 'engineering';
}

export interface ProjectInitInput {
  workspacePath: string;
  originalRequest: string;
  assignmentType?: AssignmentType;
  workflowMode?: WorkflowMode;
  hasUi?: boolean;
  startNewRun?: boolean;
  runRequestId?: string;
  expectedCurrentRunId?: string;
  strictCriterionCoverage?: boolean;
  sensitiveInputHandling?: SensitiveInputHandling;
  initialRequirements?: Array<{
    id?: string;
    text: string;
    acceptanceCriteria?: string[];
  }>;
  initialResearch?: InitialResearchInput;
  initialDecisions?: InitialDecisionInput[];
  allowDestructiveMutation?: boolean;
  limitOverrides?: Partial<StructuralLimits>;
  dataRoot?: string;
}

export interface ProjectStatusInput {
  workspacePath: string;
  dataRoot?: string;
}

export interface ProjectControlInput {
  workspacePath: string;
  reconcileExpiredLeases?: boolean;
  releaseLeaseId?: string;
  pausePhase?: 'PAUSED_USER' | 'STOPPED_LIMIT' | 'BLOCKED_PERMISSION';
  resume?: boolean;
  unblockTicketId?: string;
  humanApprovalNote?: string;
  dataRoot?: string;
}

export interface DeliveryReceiptInput {
  workspacePath: string;
  scope?: 'build' | 'standalone';
  format?: 'both' | 'json' | 'markdown';
  dataRoot?: string;
}

export interface RecordResearchInput {
  workspacePath: string;
  topic: string;
  conclusion: string;
  sources?: Array<{ url: string; title?: string; retrievedAt?: string }>;
  localEvidence?: string[];
  alternatives?: string[];
  constraints?: string[];
  scope?: 'build' | 'standalone';
  attachToBuild?: boolean;
  allowProposalInvalidation?: boolean;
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
    text?: string;
    status?: 'active' | 'amended' | 'removed';
    acceptanceCriteria?: string[];
  }>;
  decisions?: InitialDecisionInput[];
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
  allowOverwrite?: boolean;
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

export interface TicketClaimItem {
  ticketId: string;
  workerId: string;
  role: 'specialist' | 'qa' | 'integrator';
  parentLeaseId?: string;
  worktreePath?: string;
}

export interface TicketClaimInput extends TicketClaimItem {
  workspacePath: string;
  dataRoot?: string;
}

export interface TicketClaimBatchInput {
  workspacePath: string;
  claims: TicketClaimItem[];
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
  worktreePath?: string;
  dataRoot?: string;
}

export interface VerifyDeliveryInput {
  workspacePath: string;
  scope?: 'build' | 'standalone';
  action: 'record_manifest' | 'record_tests' | 'record_review' | 'record_visual_qa' | 'evaluate';
  allowOverwrite?: boolean;
  manifest?: {
    revisionId: string;
    baseRef?: string;
    gitHead?: string;
    changedFiles: string[];
    artifactPaths?: string[];
    allowArtifactRemoval?: boolean;
    artifactRemovalReason?: string;
    auditWaivers?: Array<{
      code: RewardHackingFindingCode;
      path: string;
      reason: string;
    }>;
    environment: string;
  };
  tests?: {
    testerWorkerId: string;
    manifestToken: string;
    revisionId: string;
    summary: string;
    suites: TestSuiteEvidence[];
    testReceipt?: {
      format?: TestReceiptFormat;
      command: string;
      exitCode: number;
      rawOutput?: string;
      outputFile?: string;
    };
    evidenceFiles?: string[];
  };
  review?: {
    reviewType: 'maintainer' | 'edge_cases' | 'combined';
    reviewerWorkerId: string;
    manifestToken: string;
    revisionId: string;
    verdict: 'approve' | 'block';
    maintainerVerdict?: 'approve' | 'block';
    edgeCasesVerdict?: 'approve' | 'block';
    productFidelityChecked: boolean;
    engineeringEconomyChecked: boolean;
    usabilityChecked: boolean;
    findings: Array<{
      severity: 'blocking' | 'non_blocking' | 'theoretical';
      lens?: 'maintainer' | 'edge_cases';
      summary: string;
      evidence: string;
      preconditions?: string;
      executionPath?: string;
      refutationAttempted?: boolean;
      empiricalCheck?: string;
      resolved: boolean;
    }>;
    evidenceFiles?: string[];
  };
  visualQa?: {
    reviewerWorkerId: string;
    manifestToken: string;
    revisionId: string;
    surface: string;
    hostSurface?: BrowserHostSurface;
    browserFacts?: BrowserFacts;
    browserFactsFile?: string;
    applicable: boolean;
    rubric: VisualRubric;
    findings: string[];
    evidenceFiles?: string[];
  };
  hygieneFiles?: string[];
  dataRoot?: string;
}
