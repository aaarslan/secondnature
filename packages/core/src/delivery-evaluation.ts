import fs from 'node:fs';
import path from 'node:path';
import { evaluateBrowserFactFailures, isUnverifiedHostSurfaceValue, runAntiRewardHackingAudit } from './audit.js';
import { isPureTestPath, isPureVisualAssetPath } from './carryover.js';
import {
  assessRequirementCoverage,
  assessWorkerIndependence,
  canonicalWorkerId,
  collectCodeContributorWorkerIds,
  collectTicketQaWorkerIds,
  effectiveReviewTopology,
  effectiveTicketQaMode,
  IndependenceAssessment,
  matchesParsedOutput,
  receiptReportsPass,
  reviewApproved,
  testReferenceError
} from './evidence.js';
import {
  captureDeliverySnapshot,
  isPathInsideDir,
  measureWorkspaceFootprint,
  resolveRealOrNormalized,
  runHygieneScan,
  runStandaloneDiffHygieneScan,
  runWithGitContextCache,
  sha256Hex
} from './hygiene.js';
import {
  activeLeases,
  buildRecordPaths,
  collectProposalDriftIssues,
  computeBriefHash,
  computeConfigPolicyHash,
  computeLiveEffectiveConfig,
  findDriftedEvidenceFiles,
  findDuplicateRequirementIds,
  formatDeliveryManifestSummary,
  getActiveHold,
  getLatestProposal,
  getPlanReviewFreshnessError,
  ProposalDriftIssue
} from './engine-state.js';
import type { ProjectPaths } from './storage.js';
import {
  CarryoverAudit,
  DEFAULT_STRUCTURAL_LIMITS,
  DeliveryManifest,
  DeliverySnapshot,
  FinalReviewEvidence,
  HygieneReport,
  ProjectConfig,
  ProjectHoldState,
  ProjectPhase,
  ProjectState,
  ProposalRecord,
  SecondnatureError,
  StandaloneReviewState,
  TargetedReopenState,
  TicketStatus,
  VerificationGate,
  VisualQaEvidence,
  VisualRubric
} from './types.js';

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

function collectHygieneUnmetConditions(hygieneReport: HygieneReport, effectiveConfig: ProjectConfig): string[] {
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

function normalizeRelativeWorkspacePath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  const replaced = trimmed.replace(/\\/g, '/');
  if (!replaced || path.isAbsolute(trimmed) || path.posix.isAbsolute(replaced) || /^[a-zA-Z]:\//.test(replaced)) {
    return null;
  }
  const normalized = path.posix.normalize(replaced).replace(/^\.\//, '');
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    path.posix.isAbsolute(normalized)
  ) {
    return null;
  }
  return normalized;
}

function getCarryoverExemptWorkspacePaths(
  state: ProjectState,
  manifest: DeliveryManifest,
  gate: VerificationGate,
  evidence: Pick<FinalReviewEvidence | VisualQaEvidence, 'manifestToken' | 'revisionId' | 'workspaceDigest'>,
  workspaceMatchesManifest: boolean | null
): Set<string> | undefined {
  if (workspaceMatchesManifest !== true || !manifest.manifestToken || evidence.manifestToken === manifest.manifestToken) {
    return undefined;
  }
  const targeted = state.targetedReopen;
  const audit = targeted?.carryoverAudit;
  if (
    !targeted ||
    !audit ||
    !targeted.priorManifestToken ||
    evidence.manifestToken !== targeted.priorManifestToken ||
    evidence.revisionId !== targeted.priorRevisionId ||
    evidence.workspaceDigest !== targeted.priorWorkspaceDigest ||
    targeted.targetManifestToken !== manifest.manifestToken ||
    targeted.targetRevisionId !== manifest.revisionId ||
    targeted.targetWorkspaceDigest !== manifest.workspaceDigest ||
    targeted.invalidatedGates.includes(gate) ||
    audit.carryoverRevoked ||
    audit.nonVisualChangedPaths.length > 0 ||
    audit.outOfScopePaths.length > 0
  ) {
    return undefined;
  }
  const exempt = new Set<string>();
  for (const relPath of audit.changedWorkspacePaths) {
    const normalized = normalizeRelativeWorkspacePath(relPath);
    if (!normalized) {
      continue;
    }
    if (gate === 'visual_qa' ? isPureTestPath(normalized) : isPureVisualAssetPath(normalized) || isPureTestPath(normalized)) {
      exempt.add(normalized);
    }
  }
  if (gate !== 'visual_qa') {
    for (const artPath of audit.changedArtifactPaths) {
      const normalized = normalizeRelativeWorkspacePath(artPath);
      if (normalized && isPureVisualAssetPath(normalized)) {
        exempt.add(normalized);
      }
    }
  }
  return exempt.size > 0 ? exempt : undefined;
}

function findDriftedCarriedOverEvidenceFiles(
  workspacePath: string,
  state: ProjectState,
  manifest: DeliveryManifest,
  gate: VerificationGate,
  evidence: Pick<
    FinalReviewEvidence | VisualQaEvidence,
    'manifestToken' | 'revisionId' | 'workspaceDigest' | 'evidenceFileHashes'
  >,
  workspaceMatchesManifest: boolean | null
): string[] {
  const drifted = findDriftedEvidenceFiles(workspacePath, evidence.evidenceFileHashes);
  if (drifted.length === 0) {
    return drifted;
  }
  const exemptPaths = getCarryoverExemptWorkspacePaths(state, manifest, gate, evidence, workspaceMatchesManifest);
  if (!exemptPaths) {
    return drifted;
  }
  const realWorkspace = resolveRealOrNormalized(workspacePath);
  return drifted.filter((key) => {
    let resolved: string;
    if (path.isAbsolute(key)) {
      resolved = path.resolve(key);
    } else {
      const normalized = normalizeRelativeWorkspacePath(key);
      if (!normalized || !exemptPaths.has(normalized)) {
        return true;
      }
      resolved = path.resolve(workspacePath, normalized);
    }
    try {
      const lstat = fs.lstatSync(resolved);
      if (!lstat.isFile()) {
        return true;
      }
      const realTarget = resolveRealOrNormalized(resolved);
      if (!isPathInsideDir(realTarget, realWorkspace)) {
        return true;
      }
      const relFromReal = normalizeRelativeWorkspacePath(path.relative(realWorkspace, realTarget));
      if (!relFromReal || !exemptPaths.has(relFromReal)) {
        return true;
      }
      return false;
    } catch {
      return true;
    }
  });
}

export function isUnverifiedVisualSurface(surface: string): boolean {
  return /\bunverified_visual\b/i.test(surface.trim());
}

export function getFailedVisualRubricDimensions(rubric: VisualRubric): string[] {
  return Object.entries(rubric)
    .filter(([, ok]) => !ok)
    .map(([dim]) => dim);
}

interface DeliveryEligibilityAssessment {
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
        collectProposalDriftIssues(workspacePath, state, latestProposal, effectiveConfig);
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
      const receipt = tests.parsedReceipt;
      const receiptBound = !receipt || matchesParsedOutput(workspacePath, receipt, tests.evidenceFileHashes);
      testsEvidenceFilesValid = receiptBound && driftedTestEvidence.length === 0;
      if (!receiptBound) {
        unmetConditions.push('The parsed test receipt does not match the recorded evidence file. Run the tests again.');
      }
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
      const receiptFailed = receipt && !receiptReportsPass(receipt);
      const failed =
        tests.suites.some(suite => !suite.passed) || receiptFailed || (!tests.passed && !untestedReqs.length);
      testsPassed = testsBound && testsEvidenceFilesValid && !failed && !untestedReqs.length;
      if (receiptFailed) {
        unmetConditions.push(
          `Attached test receipt did not pass (exitCode=${receipt.exitCode}, total=${receipt.totalTests}, passed=${receipt.passedTests}, failed=${receipt.failedTests}).`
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
        const driftedReviewEvidence = findDriftedCarriedOverEvidenceFiles(
          workspacePath,
          state,
          manifest,
          reviewKey,
          review,
          workspaceMatchesManifest
        );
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
      const driftedVisualEvidence = findDriftedCarriedOverEvidenceFiles(
        workspacePath,
        state,
        manifest,
        'visual_qa',
        acceptedVisual,
        workspaceMatchesManifest
      );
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

function computeHygieneScopeHash(hygieneFiles: string[] | undefined): string {
  const normalized = hygieneFiles ? [...new Set(hygieneFiles.map((f) => f.trim()).filter(Boolean))].sort() : [];
  return sha256Hex(JSON.stringify(normalized));
}

function computeBuildEvidenceFingerprint(state: ProjectState): string {
  return sha256Hex(
    JSON.stringify({
      tests: state.endOfPhaseTests ?? null,
      maintainer: state.finalReviews.maintainer ?? null,
      edge_cases: state.finalReviews.edge_cases ?? null,
      visualQa: state.visualQa ?? null
    })
  );
}

function computeStandaloneEvidenceFingerprint(standalone: StandaloneReviewState | undefined): string {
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
      ? collectProposalDriftIssues(workspacePath, state, latestProposal, effectiveConfig)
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
