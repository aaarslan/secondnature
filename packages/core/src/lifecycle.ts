import fs from 'node:fs';
import { loadProjectConfig, mergeStructuralLimits } from './config.js';
import { captureGitBaseline, runWithGitContextCache } from './hygiene.js';
import {
  applySensitiveTextPolicy,
  assertNoSensitiveDataInToolInput,
  buildPrivacyWarning,
  DEFAULT_SENSITIVE_INPUT_HANDLING
} from './privacy.js';
import {
  archiveCurrentRun,
  computeProjectId,
  ensureProjectLayout,
  getProjectPaths,
  loadAcceptedRunRequests,
  loadProjectState,
  recordAcceptedRunRequest,
  saveProjectState,
  withProjectLock
} from './storage.js';
import {
  ProjectControlInput,
  ProjectInitInput,
  ProjectStatusInput,
  RecordResearchInput,
  UpdateBriefInput
} from './engine-inputs.js';
import {
  activeLeases,
  assessDeliveryEligibility,
  assertNotHeld,
  assertWorkspaceDir,
  buildCompactStatus,
  buildRecordPaths,
  buildUniqueIncomingRequirements,
  canonicalHash,
  canonicalRequirementId,
  clearDeliveryEvidence,
  clearHoldState,
  collectProposalDriftIssues,
  computeBriefHash,
  computeConfigPolicyHash,
  computeCurrentHygieneReport,
  computeLiveEffectiveConfig,
  demoteVerifiedTickets,
  findAffectedTicketsTransitively,
  findDuplicateRequirementIds,
  getActiveHold,
  getLatestProposal,
  invalidateLatestProposalIfDrifted,
  isDependencySatisfied,
  mintRunId,
  refreshReadyTickets,
  releaseAllActiveLeases,
  reloadEffectiveConfig,
  requireState,
  setHoldState
} from './engine-state.js';
import {
  DecisionRecord,
  ProjectState,
  ResearchFinding,
  ResearchScope,
  ResearchSource,
  SecondnatureError,
  SensitiveInputHandling,
  WorkflowMode
} from './types.js';

function processAcceptanceCriterion(criterion: string, handling: SensitiveInputHandling) {
  if (!criterion.trim()) {
    throw new SecondnatureError('EMPTY_ACCEPTANCE_CRITERION', 'An acceptance criterion cannot be blank.');
  }
  return applySensitiveTextPolicy(criterion, handling);
}

function normalizeResearchSources(
  rawSources: Array<{ url: string; title?: string; retrievedAt?: string }> | undefined,
  localEvidence: string[] | undefined,
  now: string,
  scanText: (raw: string) => string
): ResearchSource[] {
  const sources: ResearchSource[] = (rawSources ?? []).map((s) => ({
    url: scanText(s.url),
    ...(s.title !== undefined ? { title: scanText(s.title) } : {}),
    retrievedAt: s.retrievedAt !== undefined ? scanText(s.retrievedAt) : now
  }));
  for (const item of localEvidence ?? []) {
    const trimmed = item.trim();
    if (!trimmed) {
      continue;
    }
    const clean = scanText(trimmed);
    const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(clean) ? clean : `workspace://${clean.replace(/^\/+/, '')}`;
    sources.push({
      url,
      title: 'Workspace inspection',
      retrievedAt: now
    });
  }
  return sources;
}

function processSensitiveProjectInitInputs(input: ProjectInitInput, now: string): {
  originalRequest: string;
  initialRequirements: Array<{ id?: string; text: string; acceptanceCriteria?: string[] }>;
  initialResearch?: ResearchFinding;
  initialDecisions: DecisionRecord[];
  detectedKinds: string[];
  redactedCount: number;
  privacyWarning?: Record<string, unknown>;
} {
  const handling: SensitiveInputHandling = input.sensitiveInputHandling ?? DEFAULT_SENSITIVE_INPUT_HANDLING;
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

  const reqResult = applySensitiveTextPolicy(input.originalRequest ?? '', handling);
  for (const kind of reqResult.detectedKinds) {
    detectedKinds.add(kind);
  }
  redactedCount += reqResult.redactedCount;

  const processedReqs = (input.initialRequirements ?? []).map((item) => {
    const idResult = item.id !== undefined ? applySensitiveTextPolicy(item.id, handling) : undefined;
    if (idResult) {
      for (const kind of idResult.detectedKinds) {
        detectedKinds.add(kind);
      }
      redactedCount += idResult.redactedCount;
    }
    const textResult = applySensitiveTextPolicy(item.text, handling);
    for (const kind of textResult.detectedKinds) {
      detectedKinds.add(kind);
    }
    redactedCount += textResult.redactedCount;

    const processedCriteria = item.acceptanceCriteria?.map((criterion) => {
      const critResult = processAcceptanceCriterion(criterion, handling);
      for (const kind of critResult.detectedKinds) {
        detectedKinds.add(kind);
      }
      redactedCount += critResult.redactedCount;
      return critResult.text;
    });

    return {
      ...(idResult !== undefined ? { id: idResult.text } : {}),
      text: textResult.text,
      ...(processedCriteria !== undefined ? { acceptanceCriteria: processedCriteria } : {})
    };
  });

  let initialResearch: ResearchFinding | undefined;
  if (input.initialResearch) {
    const sources = normalizeResearchSources(
      input.initialResearch.sources,
      input.initialResearch.localEvidence,
      now,
      scanText
    );
    if (sources.length === 0) {
      throw new SecondnatureError(
        'MISSING_SOURCES',
        'initialResearch must cite at least one source or localEvidence entry.'
      );
    }
    initialResearch = {
      id: 'RES-01',
      topic: scanText(input.initialResearch.topic),
      conclusion: scanText(input.initialResearch.conclusion),
      sources,
      alternatives: (input.initialResearch.alternatives ?? []).map((item) => scanText(item)),
      constraints: (input.initialResearch.constraints ?? []).map((item) => scanText(item)),
      scope: 'brief',
      createdAt: now
    };
  }

  const initialDecisions: DecisionRecord[] = (input.initialDecisions ?? []).map((dec, idx) => ({
    id: `DEC-${String(idx + 1).padStart(2, '0')}`,
    question: scanText(dec.question),
    recommendation: scanText(dec.recommendation),
    chosen: scanText(dec.chosen),
    alternatives: (dec.alternatives ?? []).map((alt) => scanText(alt)),
    consequences: scanText(dec.consequences),
    decidedBy: dec.decidedBy,
    createdAt: now
  }));

  assertNoSensitiveDataInToolInput(input, 'project initialization metadata', [
    'originalRequest',
    'initialRequirements',
    'initialResearch',
    'initialDecisions'
  ]);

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
    ...(initialResearch ? { initialResearch } : {}),
    initialDecisions,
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
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);
  const initNow = new Date().toISOString();
  const processed = processSensitiveProjectInitInputs(input, initNow);
  const allowDestructiveMutation = input.allowDestructiveMutation !== false;

  if (!allowDestructiveMutation && input.startNewRun) {
    throw new SecondnatureError(
      'USE_PROJECT_RESET',
      'Starting a new run archives prior state and requires the destructive sn_project_reset tool.'
    );
  }

  return withProjectLock(paths, () => {
    const now = initNow;
    const existing = loadProjectState(paths);
    let archivedPreviousRunPath: string | undefined;
    const startNewRunFingerprint = canonicalHash({
      originalRequest: processed.originalRequest,
      assignmentType: input.assignmentType ?? 'full_build',
      workflowMode: input.workflowMode ?? 'full',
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

      const acceptedRequests = loadAcceptedRunRequests(paths);
      const historicalMatch = input.runRequestId
        ? acceptedRequests.find((entry) => entry.runRequestId === input.runRequestId)
        : undefined;
      const matchesCurrentRequestId = Boolean(
        input.runRequestId && existing.runRequestId && existing.runRequestId === input.runRequestId
      );
      if (
        (matchesCurrentRequestId &&
          existing.lastStartNewRunFingerprint &&
          existing.lastStartNewRunFingerprint !== startNewRunFingerprint) ||
        (historicalMatch && historicalMatch.fingerprint !== startNewRunFingerprint)
      ) {
        throw new SecondnatureError(
          'RUN_REQUEST_ID_CONFLICT',
          `runRequestId "${input.runRequestId}" was already used for a different startNewRun request payload.`,
          { runRequestId: input.runRequestId }
        );
      }
      if (historicalMatch && historicalMatch.runId !== existing.runId) {
        return {
          existing: true,
          deduplicatedStartNewRun: true,
          staleRunRequest: true,
          matchedRunId: historicalMatch.runId,
          activeRunId: existing.runId ?? null,
          ...(historicalMatch.archivedPreviousRunPath
            ? { archivedPreviousRunPath: historicalMatch.archivedPreviousRunPath }
            : {}),
          ...(processed.privacyWarning ? { privacyWarning: processed.privacyWarning } : {}),
          status: buildCompactStatus(existing, paths),
          recordPaths: buildRecordPaths(paths)
        };
      }
      const matchesUntouchedRetry = Boolean(
        isFreshUntouchedRun(existing) &&
          existing.lastStartNewRunFingerprint &&
          existing.lastStartNewRunFingerprint === startNewRunFingerprint
      );
      if (matchesCurrentRequestId || matchesUntouchedRetry) {
        return {
          existing: true,
          deduplicatedStartNewRun: true,
          ...(existing.lastArchivedRunPath ? { archivedPreviousRunPath: existing.lastArchivedRunPath } : {}),
          ...(processed.privacyWarning ? { privacyWarning: processed.privacyWarning } : {}),
          status: buildCompactStatus(existing, paths),
          recordPaths: buildRecordPaths(paths)
        };
      }
      if (input.expectedCurrentRunId && existing.runId !== input.expectedCurrentRunId) {
        throw new SecondnatureError(
          'STALE_CURRENT_RUN_ID',
          `expectedCurrentRunId "${input.expectedCurrentRunId}" does not match active runId "${existing.runId ?? ''}"; refusing to archive the active run.`,
          {
            expectedCurrentRunId: input.expectedCurrentRunId,
            actualCurrentRunId: existing.runId ?? null
          }
        );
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
        if (!allowDestructiveMutation) {
          const existingProposal = getLatestProposal(existing);
          if (existingProposal && !existingProposal.invalidatedReason) {
            throw new SecondnatureError(
              'USE_PROJECT_RESET',
              'Mutating structural limits on a run with an active proposal requires sn_project_reset.'
            );
          }
        }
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
      if (
        input.workflowMode === 'focused' &&
        (existing.workflowMode ?? 'full') === 'full' &&
        !upgradingAssignment
      ) {
        throw new SecondnatureError(
          'WORKFLOW_MODE_DOWNGRADE_FORBIDDEN',
          'Cannot downgrade an active full workflow run to focused mode in place. Start a new run explicitly if you want focused mode.'
        );
      }
      if (input.workflowMode === 'full' && existing.workflowMode === 'focused') {
        if (!allowDestructiveMutation) {
          const existingProposal = getLatestProposal(existing);
          if (existingProposal && !existingProposal.invalidatedReason) {
            throw new SecondnatureError(
              'USE_PROJECT_RESET',
              'Upgrading workflowMode on a run with an active proposal requires sn_project_reset.'
            );
          }
        }
        assertNotHeld(existing, 'upgrade workflow mode', ['CHANGE_REVIEW']);
        existing.workflowMode = 'full';
        const upgradedCfg = reloadEffectiveConfig(workspacePath, existing);
        existing.config = upgradedCfg.config;
        invalidateLatestProposalIfDrifted(
          existing,
          'Workflow mode upgraded from focused to full; dual planning, preview, and fresh approval required.',
          now,
          'PLANNING'
        );
        mutated = true;
      }
      const upgradingHasUi = input.hasUi === true && !existing.hasUi;
      if (upgradingAssignment || upgradingHasUi) {
        if (upgradingHasUi && !allowDestructiveMutation) {
          const existingProposal = getLatestProposal(existing);
          if (existingProposal && !existingProposal.invalidatedReason) {
            throw new SecondnatureError(
              'USE_PROJECT_RESET',
              'Upgrading hasUi on a run with an active proposal requires sn_project_reset.'
            );
          }
        }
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
          if (input.workflowMode !== undefined) {
            existing.workflowMode = input.workflowMode;
          }
          if (input.hasUi !== undefined) {
            existing.hasUi = input.hasUi;
          }
          existing.config = computeLiveEffectiveConfig(workspacePath, existing);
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

    const workflowMode: WorkflowMode = input.workflowMode ?? 'full';
    const config = loadProjectConfig(workspacePath);
    if (input.limitOverrides) {
      config.structuralLimits = mergeStructuralLimits(config.structuralLimits, input.limitOverrides);
    }
    if (workflowMode === 'focused') {
      config.requireIndependentPlans = false;
      config.requireVisualPreview = false;
    }

    const newRunId = mintRunId();
    const state: ProjectState = {
      schemaVersion: 1,
      stateEpoch: 0,
      strictCriterionCoverage: input.strictCriterionCoverage === true,
      projectId: computeProjectId(workspacePath),
      runId: newRunId,
      ...(input.runRequestId ? { runRequestId: input.runRequestId } : {}),
      ...(input.startNewRun || input.runRequestId ? { lastStartNewRunFingerprint: startNewRunFingerprint } : {}),
      ...(archivedPreviousRunPath ? { lastArchivedRunPath: archivedPreviousRunPath } : {}),
      manifestSequence: 0,
      workspacePath,
      assignmentType: input.assignmentType ?? 'full_build',
      workflowMode,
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
      research: processed.initialResearch ? [processed.initialResearch] : [],
      decisions: [...processed.initialDecisions],
      sealedPlans: {},
      proposals: [],
      tickets: [],
      finalReviews: {},
      totalWorkersClaimed: 0,
      totalProjectReopens: 0,
      totalQaRejections: 0
    };

    saveProjectState(paths, state);
    if (input.runRequestId) {
      recordAcceptedRunRequest(paths, {
        runRequestId: input.runRequestId,
        runId: newRunId,
        fingerprint: startNewRunFingerprint,
        ...(archivedPreviousRunPath ? { archivedPreviousRunPath } : {}),
        createdAt: now
      });
    }
    return {
      existing: false,
      ...(archivedPreviousRunPath ? { archivedPreviousRunPath } : {}),
      ...(processed.privacyWarning ? { privacyWarning: processed.privacyWarning } : {}),
      status: buildCompactStatus(state, paths),
      recordPaths: buildRecordPaths(paths)
    };
  });
  });
}

export function projectStatus(input: ProjectStatusInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  if (!fs.existsSync(paths.tasksPath)) {
    throw new SecondnatureError(
      'PROJECT_NOT_INITIALIZED',
      'No Secondnature project found for this workspace. Call sn_project_init first.',
      { tasksPath: paths.tasksPath }
    );
  }

  const state = requireState(paths);
  return {
    releasedLeases: [],
    status: buildCompactStatus(state, paths)
  };
  });
}

export function projectControl(input: ProjectControlInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  if (!fs.existsSync(paths.tasksPath)) {
    throw new SecondnatureError(
      'PROJECT_NOT_INITIALIZED',
      'No Secondnature project found for this workspace. Call sn_project_init first.',
      { tasksPath: paths.tasksPath }
    );
  }

  assertNoSensitiveDataInToolInput(input, 'project control payload');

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
        'Cannot combine pausePhase with resume in the same sn_project_control call.'
      );
    }
    if (input.pausePhase && input.unblockTicketId) {
      throw new SecondnatureError(
        'CONFLICTING_STATUS_OPTIONS',
        'Cannot combine pausePhase with unblockTicketId in the same sn_project_control call.'
      );
    }
    if (input.pausePhase && (input.reconcileExpiredLeases || input.releaseLeaseId)) {
      throw new SecondnatureError(
        'CONFLICTING_STATUS_OPTIONS',
        'Cannot combine pausePhase with reconcileExpiredLeases or releaseLeaseId in the same sn_project_control call.'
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
  });
}

export function recordResearch(input: RecordResearchInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  const handling: SensitiveInputHandling = input.sensitiveInputHandling ?? DEFAULT_SENSITIVE_INPUT_HANDLING;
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

  const now = new Date().toISOString();
  const sources = normalizeResearchSources(input.sources, input.localEvidence, now, scanText);
  if (sources.length === 0) {
    throw new SecondnatureError('MISSING_SOURCES', 'Research findings must cite at least one primary source or localEvidence entry.');
  }

  const processedTopic = scanText(input.topic);
  const processedConclusion = scanText(input.conclusion);
  const processedAlternatives = (input.alternatives ?? []).map((item) => scanText(item));
  const processedConstraints = (input.constraints ?? []).map((item) => scanText(item));
  assertNoSensitiveDataInToolInput(input, 'research metadata', [
    'topic',
    'conclusion',
    'alternatives',
    'constraints',
    'sources',
    'localEvidence'
  ]);

  const sortedKinds = [...detectedKinds].sort();
  if (handling === 'reject' && sortedKinds.length > 0) {
    throw new SecondnatureError(
      'SENSITIVE_INPUT_DETECTED',
      'Refused to persist research finding containing credential-shaped text under sensitiveInputHandling="reject".',
      { detectedKinds: sortedKinds }
    );
  }

  return withProjectLock(paths, () => {
    const state = requireState(paths);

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
      if (input.allowProposalInvalidation === false && hasActiveProposal) {
        throw new SecondnatureError(
          'PROPOSAL_INVALIDATION_FORBIDDEN',
          'Active proposal exists; sn_record_research is strictly additive and cannot invalidate an active proposal. Pass scope="standalone" to record isolated research, or formally amend via sn_update_brief(mode="amend").'
        );
      }
      assertNotHeld(state, 'record build research', ['CHANGE_REVIEW']);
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
  });
}

export function updateBrief(input: UpdateBriefInput): Record<string, unknown> {
  return runWithGitContextCache(() => {
  const workspacePath = assertWorkspaceDir(input.workspacePath);
  const paths = getProjectPaths(workspacePath, input.dataRoot);

  const handling: SensitiveInputHandling = input.sensitiveInputHandling ?? DEFAULT_SENSITIVE_INPUT_HANDLING;
  const detectedKinds = new Set<string>();
  let redactedCount = 0;

  const processedReqs = input.requirements?.map((req) => {
    const idRes = applySensitiveTextPolicy(req.id, handling);
    const textRes = req.text !== undefined ? applySensitiveTextPolicy(req.text, handling) : undefined;
    for (const kind of [...idRes.detectedKinds, ...(textRes?.detectedKinds ?? [])]) {
      detectedKinds.add(kind);
    }
    redactedCount += idRes.redactedCount + (textRes?.redactedCount ?? 0);
    const criteria = req.acceptanceCriteria?.map((criterion) => {
      const critRes = processAcceptanceCriterion(criterion, handling);
      for (const kind of critRes.detectedKinds) {
        detectedKinds.add(kind);
      }
      redactedCount += critRes.redactedCount;
      return critRes.text;
    });
    return {
      ...req,
      id: idRes.text.trim(),
      ...(textRes !== undefined ? { text: textRes.text } : {}),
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

  assertNoSensitiveDataInToolInput(input, 'brief update metadata', [
    'requirements',
    'amendment',
    'decisions',
    'openQuestions'
  ]);

  const sortedKinds = [...detectedKinds].sort();
  if (handling === 'reject' && sortedKinds.length > 0) {
    throw new SecondnatureError(
      'SENSITIVE_INPUT_DETECTED',
      'Refused to persist brief update containing credential-shaped text under sensitiveInputHandling="reject".',
      { detectedKinds: sortedKinds }
    );
  }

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
          const resolvedText = req.text !== undefined ? req.text : existing.text;
          const nextStatus = req.status === 'removed' ? 'removed' : 'active';
          const nextCriteria = req.acceptanceCriteria ?? existing.acceptanceCriteria;
          const materiallyChanged =
            existing.text !== resolvedText ||
            existing.status !== nextStatus ||
            JSON.stringify(existing.acceptanceCriteria) !== JSON.stringify(nextCriteria);
          existing.text = resolvedText;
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
          if (req.text === undefined || !req.text.trim()) {
            throw new SecondnatureError(
              'MISSING_REQUIREMENT_TEXT',
              `Creating a new requirement ("${req.id}") requires non-empty text.`,
              { requirementId: req.id }
            );
          }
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
  });
}

