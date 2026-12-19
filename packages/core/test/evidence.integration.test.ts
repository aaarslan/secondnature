import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, TestContext } from 'node:test';
import { testReferenceError } from '../src/evidence.js';
import {
  DeliveryReceipt,
  deliveryReceipt,
  getProjectPaths,
  loadProjectState,
  planFinalize,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  saveProjectState,
  TestSuiteEvidence,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  updateBrief,
  verifyDelivery
} from '../src/index.js';

const criteria = ['Export all bookings', 'Restore every row'];
const exported: TestSuiteEvidence = {
  name: 'Export CSV', kind: 'integration', requirementIds: ['R1'], passed: true, details: 'Downloaded 3 rows',
  criteria: [{ requirementId: 'R1', criterion: 'Export all bookings' }]
};
const restored: TestSuiteEvidence = {
  name: 'Import CSV', kind: 'integration', requirementIds: ['R1'], passed: true, details: 'Restored 3 rows',
  criteria: [{ requirementId: 'R1', criterion: 'Restore every row' }]
};
const search: TestSuiteEvidence = {
  name: 'Search bookings', kind: 'e2e', requirementIds: ['R2'], passed: true, details: 'Found one exact match'
};

function prepareBuild(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = { workspacePath: path.join(root, 'workspace'), dataRoot: path.join(root, 'data') };
  fs.mkdirSync(project.workspacePath);
  projectInit({
    ...project, originalRequest: 'Fix booking tools', workflowMode: 'focused', hasUi: false,
    initialRequirements: [
      { id: 'R1', text: 'Export and restore bookings', acceptanceCriteria: criteria },
      { id: 'R2', text: 'Search bookings', acceptanceCriteria: ['Find bookings by exact ID'] },
      { id: 'R3', text: 'Archive bookings' }
    ]
  });
  updateBrief({ ...project, mode: 'clarify', requirements: [{ id: 'R3', text: 'Archive bookings', status: 'removed' }] });
  planFinalize({
    ...project, action: 'record_review', reviewerWorkerId: 'planner', decision: 'single_plan',
    selectedTitle: 'Repair persistence', selectedArchitecture: 'File storage', rationale: 'Local data',
    criteriaAssessment: { reliability: 'Check round trips' }
  });
  const ticketId = 'T1';
  ticketUpsert({
    ...project, tickets: [{
      id: ticketId, title: 'Bookings', description: 'Save and find bookings', discipline: 'data',
      requirementIds: ['R1', 'R2'], ownedPaths: ['bookings.js'], acceptanceCriteria: criteria
    }]
  });
  const proposal = proposalCreate({
    ...project, scopeSummary: 'Booking tools', exclusions: [], risks: [],
    preview: {
      kind: 'nonvisual_demo', location: 'inline:focused', summary: 'Check CSV round trip',
      journeys: ['Save and load'], simulationsLabeled: true, isolatedFromProduction: true
    }
  });
  proposalApprove({ ...project, proposalHash: proposal.proposalHash as string, approved: true });
  const source = path.join(project.workspacePath, 'bookings.js');
  for (const [role, targetStatus] of [['specialist', 'IN_QA'], ['qa', 'ACCEPTED'], ['integrator', 'INTEGRATED']] as const) {
    const claim = { ...project, ticketId, workerId: role };
    const { lease } = ticketClaim({ ...claim, role });
    if (role === 'specialist') {
      fs.writeFileSync(source, 'export const separator = ",";\n');
    }
    ticketTransition({ ...claim, leaseId: (lease as { leaseId: string }).leaseId, targetStatus });
  }
  const manifest = { revisionId: 'one', changedFiles: ['bookings.js'], environment: 'local' };
  const { manifestToken } = verifyDelivery({ ...project, action: 'record_manifest', manifest });
  const revision = { manifestToken: manifestToken as string, revisionId: manifest.revisionId };
  const record = (suites: TestSuiteEvidence[], evidenceFiles?: string[]) => verifyDelivery({
    ...project, action: 'record_tests',
    tests: { ...revision, suites, evidenceFiles, testerWorkerId: 'tester', summary: 'Booking checks' }
  });
  const review = (verdict: 'approve' | 'block', scope: 'standalone' | 'build' = 'build') => {
    const token = scope === 'build'
      ? manifestToken
      : verifyDelivery({ ...project, action: 'record_manifest', scope, manifest }).manifestToken;
    for (const reviewType of ['maintainer', 'edge_cases'] as const) {
      verifyDelivery({
        ...project, action: 'record_review', scope,
        review: {
          ...revision, manifestToken: token as string, reviewType, reviewerWorkerId: reviewType,
          verdict: reviewType === 'maintainer' ? verdict : 'approve',
          productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: []
        }
      });
    }
  };
  const evaluate = () => verifyDelivery({ ...project, action: 'evaluate' });
  const read = (scope: 'standalone' | 'build' = 'build') => deliveryReceipt({ ...project, scope }).receipt as DeliveryReceipt;
  return { project, root, source, record, review, evaluate, read };
}

it('exports mixed outcomes per requirement and leaves partial acceptance checks open', t => {
  const { project, record, read, evaluate, review } = prepareBuild(t);
  assert.deepEqual(read().requirements.map(row => row.testStatus), ['unverified', 'unverified']);
  record([exported, { ...restored, passed: false, details: 'Dropped one row' }, search]);
  const mixed = evaluate();
  assert.equal(mixed.verdict, 'OPEN');
  const receipt = read();
  assert.deepEqual(receipt.requirements.map(row => row.testStatus), ['failed', 'passed']);
  assert.equal(receipt.summary.requirementsVerifiedByPassingTests, 1);
  assert.equal(receipt.requirements[0]?.coveredByPassingTest, false);
  assert.deepEqual(receipt.requirements[0]?.criteria.map(check => check.testStatus), ['passed', 'failed']);
  assert.equal(receipt.requirements[1]?.traceability, 'requirement');
  const markdown = fs.readFileSync(mixed.receiptPath as string, 'utf8');
  assert.match(markdown.split('## Engineering details')[0]!, /Resolve the failures and rerun/);
  assert.match(markdown, /Export CSV \| Import CSV \| `failed`/);
  assert.match(markdown, /Individual criteria are unverified/);
  assert.equal(receipt.checks.find(check => check.id === 'worker_independence')?.status, 'open');
  assert.equal(record([exported, search]).passed, false);
  review('approve');
  assert.equal(evaluate().verdict, 'OPEN');
  const incomplete = read();
  assert.equal(incomplete.requirements[0]?.testStatus, 'unverified');
  assert.equal(incomplete.checks.find(check => check.id === 'end_of_phase_tests')?.status, 'open');
  assert.ok(!incomplete.unmetConditions.includes('End-of-phase tests did not pass.'));
  assert.throws(() => record([{ ...exported, criteria: undefined }, search]), { code: 'MISSING_CRITERIA_MAPPING' });
  assert.throws(() => record([search]), { code: 'MISSING_CRITERIA_MAPPING' });
  assert.equal(read().requirements[0]?.traceability, 'criteria');
  assert.equal(evaluate().verdict, 'OPEN');
  assert.equal(record([exported, restored, search]).passed, true);
  assert.equal(evaluate().verdict, 'VERIFIED');
  assert.equal(read().summary.requirementsVerifiedByPassingTests, 2);
  const { status } = projectStatus(project);
  assert.equal((status as { verification: { testsPassed: boolean } }).verification.testsPassed, true);
});

it('rechecks legacy aggregate results against active requirements without changing saved evidence', t => {
  const { project, record, review, read } = prepareBuild(t);
  record([search]);
  review('approve');
  const paths = getProjectPaths(project.workspacePath, project.dataRoot);
  const state = loadProjectState(paths);
  assert.ok(state?.endOfPhaseTests);
  state.endOfPhaseTests.passed = true;
  saveProjectState(paths, state);
  const receipt = read();
  assert.equal(receipt.tests?.passed, false);
  assert.equal(receipt.readyToEvaluate, false);
  assert.deepEqual(receipt.requirements.map(row => row.testStatus), ['unverified', 'passed']);
  assert.equal(loadProjectState(paths)?.endOfPhaseTests?.passed, true);
  assert.equal(record([{ ...exported, criteria: undefined }, search]).passed, true);
  assert.equal(read().tests?.passed, true);
});

it('ignores inactive or criteria-free requirements when checking prior criterion mappings', () => {
  const now = '2026-12-18T00:00:00.000Z';
  const requirements = [
    { id: 'R1', text: 'Export bookings', status: 'active' as const, revision: 1, source: 'original_request' as const, acceptanceCriteria: [], createdAt: now, updatedAt: now },
    { id: 'R2', text: 'Search bookings', status: 'active' as const, revision: 1, source: 'original_request' as const, acceptanceCriteria: ['Find by ID'], createdAt: now, updatedAt: now },
    { id: 'R3', text: 'Removed', status: 'removed' as const, revision: 1, source: 'original_request' as const, acceptanceCriteria: ['Old check'], createdAt: now, updatedAt: now }
  ];
  const prior: TestSuiteEvidence[] = [
    exported,
    { name: 'Removed check', kind: 'integration', requirementIds: ['R3'], criteria: [{ requirementId: 'R3', criterion: 'Old check' }], passed: true, details: 'Old run' }
  ];
  assert.equal(testReferenceError(requirements, [{ ...exported, criteria: undefined }, search], prior), undefined);
});

it('rejects invalid evidence references without replacing good evidence and marks live drift stale', t => {
  const { root, source, record, review, evaluate, read } = prepareBuild(t);
  const evidence = path.join(root, 'output.log');
  fs.writeFileSync(evidence, 'original');
  record([exported], [evidence]);
  fs.writeFileSync(evidence, 'changed');
  const partial = read();
  assert.deepEqual(partial.requirements.map(row => row.testStatus), ['stale', 'unverified']);
  assert.deepEqual(partial.requirements[0]?.criteria.map(row => row.testStatus), ['stale', 'unverified']);
  fs.writeFileSync(evidence, 'original');
  record([exported, restored, search], [evidence]);
  review('approve');
  assert.equal(evaluate().verdict, 'VERIFIED');
  assert.throws(() => record([{ ...search, requirementIds: ['R2', 'unknown'] }]), { code: 'UNKNOWN_REQUIREMENT' });
  assert.throws(() => record([{ ...search, requirementIds: ['R2', 'R3'] }]), { code: 'UNKNOWN_REQUIREMENT' });
  assert.throws(() => record([{ ...search, criteria: exported.criteria }]), { code: 'UNKNOWN_CRITERION' });
  assert.throws(() => record([{ ...search, criteria: [{ requirementId: 'R2', criterion: 'Imagined' }] }]), { code: 'UNKNOWN_CRITERION' });
  assert.equal(read().verdict, 'VERIFIED');
  fs.writeFileSync(evidence, 'changed');
  const drifted = read();
  assert.equal(drifted.verdict, 'OPEN');
  assert.equal(drifted.tests?.evidenceLevel, 'stale');
  assert.equal(drifted.tests?.passed, false);
  assert.equal(drifted.summary.requirementsVerifiedByPassingTests, 0);
  assert.ok(drifted.requirements.every(row => row.testStatus === 'stale'));
  fs.writeFileSync(evidence, 'original');
  fs.writeFileSync(source, 'export const separator = "|";\n');
  const edited = read();
  assert.equal(edited.verdict, 'OPEN');
  assert.equal(edited.summary.reviewsApproved, 0);
  assert.ok(edited.requirements.every(row => row.testStatus === 'stale' && !row.coveredByPassingTest));
});

it('separates reviewer dissent, missing IDs and actual conflicts across build and standalone scopes', t => {
  const { project, record, review, read, evaluate } = prepareBuild(t);
  record([exported, restored, search]);
  review('block');
  review('approve', 'standalone');
  assert.equal(evaluate().verdict, 'OPEN');
  const independence = (receipt: DeliveryReceipt) => receipt.checks.find(check => check.id === 'worker_independence');
  assert.equal(independence(read())?.status, 'pass');
  assert.equal(read().checks.find(check => check.id === 'maintainer_review')?.status, 'fail');
  assert.equal(independence(read('standalone'))?.status, 'pass');
  assert.ok(read('standalone').requirements.every(row => row.testStatus === 'not_applicable'));
  review('approve');
  const paths = getProjectPaths(project.workspacePath, project.dataRoot);
  const state = loadProjectState(paths);
  assert.ok(state?.finalReviews.maintainer && state.standaloneReview?.finalReviews.maintainer);
  state.finalReviews.maintainer.reviewerWorkerId = ' TESTER ';
  saveProjectState(paths, state);
  assert.equal(independence(read())?.status, 'fail');
  assert.equal(evaluate().verdict, 'OPEN');
  assert.equal(independence(read('standalone'))?.status, 'pass');
  const refreshed = loadProjectState(paths);
  assert.ok(refreshed?.standaloneReview?.finalReviews.maintainer);
  refreshed.standaloneReview.finalReviews.maintainer.reviewerWorkerId = ' EDGE_CASES ';
  saveProjectState(paths, refreshed);
  assert.equal(independence(read('standalone'))?.status, 'fail');
  assert.equal(read('standalone').readyToEvaluate, false);
});
