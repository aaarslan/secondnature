import {
  AssignmentType,
  PlanDecision,
  ReopenScope,
  SensitiveInputHandling,
  StructuralLimits,
  VerificationGate,
  VisualRubric,
  WorkflowMode
} from './types.js';

export interface ProjectInitInput {
  workspacePath: string;
  originalRequest: string;
  assignmentType?: AssignmentType;
  workflowMode?: WorkflowMode;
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
    evidenceFiles?: string[];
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
    evidenceFiles?: string[];
  };
  visualQa?: {
    reviewerWorkerId: string;
    manifestToken: string;
    revisionId: string;
    surface: string;
    applicable: boolean;
    rubric: VisualRubric;
    findings: string[];
    evidenceFiles?: string[];
  };
  hygieneFiles?: string[];
  dataRoot?: string;
}
