import path from 'node:path';
import {
  EndOfPhaseTestEvidence,
  FinalReviewEvidence,
  ParsedTestReceipt,
  ProjectState,
  RequirementRecord,
  ReviewTopology,
  SecondnatureError,
  TestSuiteEvidence,
  TicketQaMode,
  VisualQaEvidence
} from './types.js';

export type TestCounts = Pick<ParsedTestReceipt, 'totalTests' | 'passedTests' | 'failedTests' | 'skippedTests'>;

export function consistentTestCounts(counts: TestCounts): boolean {
  const { totalTests, passedTests, failedTests, skippedTests } = counts;
  return [totalTests, passedTests, failedTests, skippedTests].every(n => Number.isSafeInteger(n) && n >= 0) &&
    passedTests + failedTests + skippedTests === totalTests;
}

export function passingTestCounts(counts: TestCounts, exitCode: number): boolean {
  return exitCode === 0 && counts.passedTests > 0 && counts.failedTests === 0 && consistentTestCounts(counts);
}

export function receiptReportsPass(receipt: ParsedTestReceipt): boolean {
  return receipt.parsedPassed === true && passingTestCounts(receipt, receipt.exitCode);
}

export function evidenceFileKey(workspacePath: string, resolved: string): string {
  const rel = path.relative(workspacePath, resolved).replace(/\\/g, '/');
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : resolved;
}

export function matchesParsedOutput(
  workspacePath: string,
  output: { outputFile?: string; outputSha256: string },
  evidenceFileHashes: Record<string, string> | undefined
): boolean {
  if (output.outputFile === undefined) return true;
  const key = evidenceFileKey(workspacePath, path.resolve(workspacePath, output.outputFile));
  const digest = evidenceFileHashes?.[key];
  if (typeof digest !== 'string') return false;
  const file = /(?:^|->)file:([a-f0-9]{64})(?::exec=[01]{1,3})?$/.exec(digest);
  return file !== null && file[1] === output.outputSha256;
}

export function effectiveReviewTopology(state: ProjectState, scope: 'build' | 'standalone'): ReviewTopology {
  return scope === 'build' && state.workflowMode === 'focused' ? 'combined_single' : 'dual_parallel';
}

export function effectiveTicketQaMode(state: ProjectState): TicketQaMode {
  return state.tickets.filter((t) => t.status !== 'WITHDRAWN').length >= 2
    ? 'required_multi_ticket'
    : 'optional_single_ticket';
}

export type TestOutcome = 'passed' | 'failed' | 'unverified' | 'stale' | 'not_applicable';

interface SuiteResults {
  testStatus: TestOutcome;
  passingTestSuites: string[];
  failingTestSuites: string[];
}

export interface RequirementCoverage extends SuiteResults {
  id: string;
  text: string;
  status: string;
  revision: number;
  traceability: 'criteria' | 'requirement' | 'none';
  criteria: Array<SuiteResults & { criterion: string }>;
}

export function testReferenceError(
  requirements: RequirementRecord[],
  suites: TestSuiteEvidence[],
  previousSuites: TestSuiteEvidence[] = []
): SecondnatureError | undefined {
  if (!suites.length) {
    return new SecondnatureError('EMPTY_TEST_SUITES', 'At least one high-value test suite is required.');
  }
  const active = new Map(requirements.filter(r => r.status === 'active').map(r => [r.id, r]));
  const previouslyMapped = new Set(
    previousSuites
      .flatMap(suite => suite.criteria?.map(link => link.requirementId) ?? [])
      .filter(id => (active.get(id)?.acceptanceCriteria.length ?? 0) > 0)
  );
  for (const suite of suites) {
    if (!suite.requirementIds.length) {
      return new SecondnatureError(
        'LOW_VALUE_UNTRACED_TEST',
        'Every end-of-phase test suite must explicitly declare the approved requirementIds it verifies.',
        { suiteName: suite.name }
      );
    }
    for (const id of suite.requirementIds) {
      if (!active.has(id)) {
        return new SecondnatureError(
          'UNKNOWN_REQUIREMENT',
          'Test suite references an unknown or inactive requirement.',
          { suiteName: suite.name, requirementId: id }
        );
      }
    }
    if (suite.criteria?.length === 0) {
      return new SecondnatureError('EMPTY_CRITERIA', 'Supply at least one criterion or omit criteria.');
    }
    for (const { requirementId, criterion } of suite.criteria ?? []) {
      if (!criterion.trim() || !suite.requirementIds.includes(requirementId) || !active.get(requirementId)?.acceptanceCriteria.includes(criterion)) {
        return new SecondnatureError(
          'UNKNOWN_CRITERION',
          'Each criterion must match the approved text for a requirement listed by this suite.',
          { suiteName: suite.name, requirementId, criterion }
        );
      }
      previouslyMapped.delete(requirementId);
    }
  }
  if (previouslyMapped.size > 0) {
    return new SecondnatureError(
      'MISSING_CRITERIA_MAPPING',
      'A replacement test report must keep criterion mappings for previously mapped requirements on this manifest.',
      { requirementIds: [...previouslyMapped] }
    );
  }
  return undefined;
}

function suiteResults(suites: TestSuiteEvidence[], scope: 'current' | 'stale' | 'not_applicable'): SuiteResults {
  if (scope !== 'current') {
    const testStatus = scope === 'stale' && !suites.length ? 'unverified' : scope;
    return { testStatus, passingTestSuites: [], failingTestSuites: [] };
  }
  const passingTestSuites: string[] = [];
  const failingTestSuites: string[] = [];
  for (const suite of suites) {
    if (suite.passed) {
      passingTestSuites.push(suite.name);
    } else {
      failingTestSuites.push(suite.name);
    }
  }
  return {
    testStatus: failingTestSuites.length ? 'failed' : passingTestSuites.length ? 'passed' : 'unverified',
    passingTestSuites,
    failingTestSuites
  };
}

export function assessRequirementCoverage(
  requirements: RequirementRecord[],
  suites: TestSuiteEvidence[],
  scope: 'current' | 'stale' | 'not_applicable' = 'current',
  strictCriteria = false
): RequirementCoverage[] {
  return requirements.filter(req => req.status === 'active').map(req => {
    const matches = suites.filter(suite => suite.requirementIds.includes(req.id));
    const results = suiteResults(matches, scope);
    const criteria = req.acceptanceCriteria.map(criterion => {
      const mapped = matches.filter(suite => suite.criteria?.some(
        link => link.requirementId === req.id && link.criterion === criterion
      ));
      return { criterion, ...suiteResults(mapped, scope) };
    });
    const mapped = matches.some(suite => suite.criteria?.some(link => link.requirementId === req.id));
    const missingCriterionCoverage =
      criteria.length > 0 && criteria.some(row => row.testStatus !== 'passed');
    if (results.testStatus === 'passed' && missingCriterionCoverage && (mapped || strictCriteria)) {
      results.testStatus = 'unverified';
    }
    return {
      id: req.id,
      text: req.text,
      status: req.status,
      revision: req.revision,
      ...results,
      traceability: mapped ? 'criteria' : matches.length ? 'requirement' : 'none',
      criteria
    };
  });
}

export function reviewApproved(review: FinalReviewEvidence): boolean {
  return review.verdict === 'approve' &&
    !review.findings.some(f => f.severity === 'blocking' && !f.resolved) &&
    review.productFidelityChecked &&
    review.engineeringEconomyChecked &&
    review.usabilityChecked;
}

export interface IndependenceAssessment {
  status: 'pass' | 'fail' | 'open';
  missing: string[];
  conflicts: string[];
}

export function assessWorkerIndependence(
  state: ProjectState,
  scope: 'build' | 'standalone',
  tests: EndOfPhaseTestEvidence | undefined,
  reviews: ProjectState['finalReviews'],
  visual: VisualQaEvidence | undefined
): IndependenceAssessment {
  const missing: string[] = [];
  const conflicts: string[] = [];
  const identities = new Map<string, string>();
  function check(role: string, workerId: string | undefined): void {
    if (workerId === undefined) {
      missing.push(role);
      return;
    }
    const id = canonicalWorkerId(workerId);
    if (!id) {
      conflicts.push(`${role} has a blank or invalid worker ID.`);
      return;
    }
    const existing = identities.get(id);
    if (existing) {
      conflicts.push(`${role} must be distinct from ${existing}.`);
    } else {
      identities.set(id, role);
    }
  }

  if (scope === 'build') {
    for (const contributor of collectCodeContributorWorkerIds(state)) {
      identities.set(contributor, 'a code-writing author or integrator');
    }
    for (const qa of collectTicketQaWorkerIds(state)) {
      identities.set(qa, 'a ticket QA reviewer');
    }
    check('End-of-phase tester', tests ? tests.testerWorkerId ?? '' : undefined);
  }
  const topology = effectiveReviewTopology(state, scope);
  const maintId = reviews.maintainer ? canonicalWorkerId(reviews.maintainer.reviewerWorkerId ?? '') : undefined;
  const edgeId = reviews.edge_cases ? canonicalWorkerId(reviews.edge_cases.reviewerWorkerId ?? '') : undefined;
  if (topology === 'combined_single' && reviews.maintainer && reviews.edge_cases && maintId && maintId === edgeId) {
    check('Combined dual-lens reviewer', reviews.maintainer.reviewerWorkerId);
  } else {
    check('Maintainer reviewer', reviews.maintainer ? reviews.maintainer.reviewerWorkerId ?? '' : undefined);
    check('Edge-case reviewer', reviews.edge_cases ? reviews.edge_cases.reviewerWorkerId ?? '' : undefined);
  }
  if (state.hasUi || visual?.applicable) {
    check('Visual reviewer', visual ? visual.reviewerWorkerId ?? '' : undefined);
  }
  return { status: conflicts.length ? 'fail' : missing.length ? 'open' : 'pass', missing, conflicts };
}

export function canonicalWorkerId(raw: string): string {
  return raw.trim().toLowerCase();
}

export function collectCodeContributorWorkerIds(state: ProjectState): Set<string> {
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

export function collectTicketQaWorkerIds(state: ProjectState): Set<string> {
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
