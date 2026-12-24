import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  captureGitBaseline,
  deliveryReceipt,
  getProjectPaths,
  loadProjectState,
  parseSecondnatureMarkdown,
  planFinalize,
  planSubmit,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  runHygieneScan,
  scanFileForComments,
  SecondnatureError,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  updateBrief,
  verifyDelivery
} from '../src/index.js';
import { assertErrorCode, commitAll, initGitRepo, makeTempDirs, parseToolResponse, PASS_RUBRIC } from './fixtures.js';

describe('secondnature-core verification, hygiene, drift, and storage boundaries', () => {

  it('catches stray code comments while preserving URLs, regex literals, shebangs, and legal/technical directives', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const cleanFile = path.join(workspace, 'clean.ts');
      fs.writeFileSync(
        cleanFile,
        [
          '#!/usr/bin/env node',
          '// SPDX-License-Identifier: MIT',
          'const url = "https://example.com/a/*b*/";',
          'const re = /[/*]/g;',
          '// @ts-expect-error intentional check',
          'export const ok = url.length + re.source.length;'
        ].join('\n')
      );
      assert.deepEqual(scanFileForComments(cleanFile, 'clean.ts'), []);

      const dirtyFile = path.join(workspace, 'dirty.ts');
      fs.writeFileSync(
        dirtyFile,
        [
          '// Helper function to add numbers',
          'export function add(a: number, b: number): number {',
          '  /* return sum */',
          '  return a + b;',
          '}'
        ].join('\n')
      );
      const tsViolations = scanFileForComments(dirtyFile, 'dirty.ts');
      assert.equal(tsViolations.length, 2);
      assert.equal(tsViolations[0]?.line, 1);
      assert.equal(tsViolations[1]?.line, 3);

      const pyFile = path.join(workspace, 'script.py');
      fs.writeFileSync(
        pyFile,
        [
          '#!/usr/bin/env python3',
          'msg = "not # a comment"',
          '# real comment',
          'x = 1 # noqa'
        ].join('\n')
      );
      const pyViolations = scanFileForComments(pyFile, 'script.py');
      assert.equal(pyViolations.length, 1);
      assert.equal(pyViolations[0]?.line, 3);

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Comment gate check',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Clean code' }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Dirty module',
            description: 'Module with comment',
            discipline: 'backend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['dirty.ts'],
            acceptanceCriteria: ['No comments']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Clean code',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline',
          summary: 'Demo',
          journeys: ['run'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });
      const c1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (c1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const q1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'qa_1',
        role: 'qa',
        dataRoot
      });
      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: workspace,
            ticketId: 'T-1',
            leaseId: (q1.lease as { leaseId: string }).leaseId,
            workerId: 'qa_1',
            targetStatus: 'ACCEPTED',
            dataRoot
          }),
        'COMMENT_VIOLATIONS_PRESENT'
      );
    } finally {
      cleanup();
    }
  });


  it('keeps secondnature-core source and test code completely free of stray comments', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../../..');
    const baseline = captureGitBaseline(repoRoot);
    const report = runHygieneScan(repoRoot, baseline, 'none', 512, [
      'packages/core/src',
      'packages/core/test'
    ]);
    assert.equal(report.passed, true, JSON.stringify(report.commentViolations));
    assert.deepEqual(report.commentViolations, []);
    assert.ok(report.scannedFiles >= 9);
  });


  it('uses diff-only scanning on pre-existing tracked files, respects 0-commit baselines, and avoids syntax false positives', () => {
    const { workspace, cleanup } = makeTempDirs();
    try {
      const cssFile = path.join(workspace, 'styles.css');
      fs.writeFileSync(
        cssFile,
        [
          '.hero { background-image: url(https://cdn.example.com/bg.png); }',
          '.card { background-image: url(//cdn.example.com/card.png); }',
          '/* stray css comment */'
        ].join('\n')
      );
      const cssViolations = scanFileForComments(cssFile, 'styles.css');
      assert.equal(cssViolations.length, 1);
      assert.equal(cssViolations[0]?.line, 3);

      const tsxFile = path.join(workspace, 'Page.tsx');
      fs.writeFileSync(
        tsxFile,
        [
          'export function Page() {',
          '  return (',
          '    <section>',
          '      <p>https://example.com/docs</p>',
          '      <p>http://example.org</p>',
          '      <div>ok</div> // stray jsx comment',
          '    </section>',
          '  );',
          '}'
        ].join('\n')
      );
      const tsxViolations = scanFileForComments(tsxFile, 'Page.tsx');
      assert.equal(tsxViolations.length, 1);
      assert.equal(tsxViolations[0]?.line, 6);

      const shFile = path.join(workspace, 'deploy.sh');
      fs.writeFileSync(
        shFile,
        [
          '#!/usr/bin/env bash',
          'arr=(one two)',
          'echo $#',
          'echo ${#arr[@]}',
          'echo https://example.com#anchor',
          '# stray shell comment',
          'echo done # trailing shell comment'
        ].join('\n')
      );
      const shViolations = scanFileForComments(shFile, 'deploy.sh');
      assert.deepEqual(
        shViolations.map((v) => v.line),
        [6, 7]
      );

      const ymlFile = path.join(workspace, 'config.yaml');
      fs.writeFileSync(
        ymlFile,
        [
          'docs: https://example.com#section',
          'title: "color #fff"',
          '  # stray yaml comment'
        ].join('\n')
      );
      const ymlViolations = scanFileForComments(ymlFile, 'config.yaml');
      assert.deepEqual(
        ymlViolations.map((v) => v.line),
        [3]
      );

      const htmlFile = path.join(workspace, 'app.html');
      fs.writeFileSync(
        htmlFile,
        [
          '<!doctype html>',
          '<html>',
          '<head>',
          '  <!-- stray html comment -->',
          '  <style>',
          '    body { background: url(https://example.com/bg.png); }',
          '    /* stray inline css comment */',
          '  </style>',
          '</head>',
          '<body>',
          '  <script type="application/json">{"url":"https://example.com"}</script>',
          '  <script>',
          '    const endpoint = "https://example.com/api";',
          '    // stray inline js comment',
          '  </script>',
          '</body>',
          '</html>'
        ].join('\n')
      );
      const htmlViolations = scanFileForComments(htmlFile, 'app.html');
      assert.deepEqual(
        htmlViolations.map((v) => v.line),
        [4, 7, 14]
      );

      const gitRepo = makeTempDirs();
      try {
        const runGit = (args: string[]): void => {
          execFileSync('git', args, {
            cwd: gitRepo.workspace,
            stdio: 'ignore',
            env: {
              ...process.env,
              GIT_AUTHOR_NAME: 'Test',
              GIT_AUTHOR_EMAIL: 'test@example.com',
              GIT_COMMITTER_NAME: 'Test',
              GIT_COMMITTER_EMAIL: 'test@example.com'
            }
          });
        };

        runGit(['init']);
        fs.mkdirSync(path.join(gitRepo.workspace, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'legacy.ts'),
          ['// legacy comment 1', '// legacy comment 2', 'export const a = 1;'].join('\n') + '\n'
        );

        const zeroCommitBaseline = captureGitBaseline(gitRepo.workspace);
        assert.equal(zeroCommitBaseline.isGitRepo, true);
        assert.equal(zeroCommitBaseline.headCommit, undefined);

        fs.writeFileSync(path.join(gitRepo.workspace, 'src', 'clean-new.ts'), 'export const b = 2;\n');
        const zeroCommitClean = runHygieneScan(
          gitRepo.workspace,
          zeroCommitBaseline,
          'none',
          512,
          ['src'],
          true
        );
        assert.equal(zeroCommitClean.passed, true);
        assert.deepEqual(zeroCommitClean.commentViolations, []);

        runGit(['add', 'src/legacy.ts']);
        runGit(['commit', '-m', 'Initial commit']);
        fs.unlinkSync(path.join(gitRepo.workspace, 'src', 'clean-new.ts'));

        const committedBaseline = captureGitBaseline(gitRepo.workspace);
        assert.ok(committedBaseline.headCommit);

        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'legacy.ts'),
          ['// legacy comment 1', '// legacy comment 2', 'export const a = 1;', 'export const c = 3;'].join('\n') +
            '\n'
        );
        const cleanEditReport = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/legacy.ts'],
          true
        );
        assert.equal(cleanEditReport.passed, true);
        assert.deepEqual(cleanEditReport.commentViolations, []);

        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'legacy.ts'),
          [
            '// legacy comment 1',
            '// legacy comment 2',
            'export const a = 1;',
            'export const c = 3;',
            '// newly added comment'
          ].join('\n') + '\n'
        );
        const dirtyUnstaged = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/legacy.ts'],
          true
        );
        assert.equal(dirtyUnstaged.passed, false);
        assert.deepEqual(
          dirtyUnstaged.commentViolations.map((v) => v.line),
          [5]
        );

        runGit(['add', 'src/legacy.ts']);
        const dirtyStaged = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/legacy.ts'],
          true
        );
        assert.equal(dirtyStaged.passed, false);
        assert.deepEqual(
          dirtyStaged.commentViolations.map((v) => v.line),
          [5]
        );

        fs.writeFileSync(
          path.join(gitRepo.workspace, 'src', 'brand-new.ts'),
          ['// brand new comment', 'export const d = 4;'].join('\n') + '\n'
        );
        const brandNewReport = runHygieneScan(
          gitRepo.workspace,
          committedBaseline,
          'none',
          512,
          ['src/brand-new.ts'],
          true
        );
        assert.equal(brandNewReport.passed, false);
        assert.deepEqual(
          brandNewReport.commentViolations.map((v) => v.line),
          [1]
        );
      } finally {
        gitRepo.cleanup();
      }
    } finally {
      cleanup();
    }
  });

  it('parses SECONDNATURE.md boolean policy negations accurately', () => {
    const negated = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Do not skip independent plans',
        '- Never skip interactive preview'
      ].join('\n')
    );
    assert.equal(negated.requireIndependentPlans, true);
    assert.equal(negated.requireVisualPreview, true);

    const keyNegated = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Skip independent plans: false',
        '- Disable visual preview: no'
      ].join('\n')
    );
    assert.equal(keyNegated.requireIndependentPlans, true);
    assert.equal(keyNegated.requireVisualPreview, true);

    const skipped = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Skip independent plans',
        '- Interactive preview: not required'
      ].join('\n')
    );
    assert.equal(skipped.requireIndependentPlans, false);
    assert.equal(skipped.requireVisualPreview, false);

    const doNotRequire = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '- Do not require independent plans',
        '- Disable visual preview: true'
      ].join('\n')
    );
    assert.equal(doNotRequire.requireIndependentPlans, false);
    assert.equal(doNotRequire.requireVisualPreview, false);
  });

  it('keeps FINAL_REVIEW on blocking review verdicts and supports batched verification waves', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const previewFile = path.join(dataRoot, 'preview-wave.html');
      fs.writeFileSync(previewFile, '<!doctype html><html><body><h1>Wave Preview</h1></body></html>');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build a clean timer web app',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Render and control countdown timer' }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Simple',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Timer UI',
            description: 'Timer interface and state',
            discipline: 'ui',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/timer.ts'],
            acceptanceCriteria: ['Counts down cleanly']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Timer UI',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Interactive timer prototype',
          journeys: ['Start timer'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const c1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });
      fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'src', 'timer.ts'), 'export const initialSeconds = 60;\n');
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (c1.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const q1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'qa_1',
        role: 'qa',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (q1.lease as { leaseId: string }).leaseId,
        workerId: 'qa_1',
        targetStatus: 'ACCEPTED',
        dataRoot
      });
      const i1 = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'int_1',
        role: 'integrator',
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (i1.lease as { leaseId: string }).leaseId,
        workerId: 'int_1',
        targetStatus: 'INTEGRATED',
        dataRoot
      });

      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'timer.js'), 'export const timerBuilt = true;\n');
      const rev1 = 'rev-wave-001';
      const manifestRes = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev1,
          changedFiles: ['src/timer.ts'],
          artifactPaths: ['dist/timer.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tok1 = manifestRes.manifestToken as string;
      assert.equal(manifestRes.phase, 'TESTING');

      const earlyVisual = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_early',
          manifestToken: tok1,
          revisionId: rev1,
          surface: 'Desktop browser',
          applicable: true,
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: false,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          },
          findings: ['Muted button contrast below 4.5:1']
        },
        dataRoot
      });
      assert.equal(earlyVisual.passed, false);
      assert.equal(earlyVisual.phase, 'TESTING');

      const testsRes = verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tok1,
          revisionId: rev1,
          summary: 'Timer suite passed',
          suites: [
            {
              name: 'Timer E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01'],
              passed: true,
              details: 'Start, pause, reset verified'
            }
          ]
        },
        dataRoot
      });
      assert.equal(testsRes.phase, 'FINAL_REVIEW');

      const maintainerApprove = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer',
          manifestToken: tok1,
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      assert.equal(maintainerApprove.phase, 'FINAL_REVIEW');

      const edgeBlock = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge',
          manifestToken: tok1,
          revisionId: rev1,
          verdict: 'block',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [
            {
              severity: 'blocking',
              summary: 'Negative duration input crashes interval loop',
              evidence: 'Passed -5 seconds and threw RangeError',
              resolved: false
            }
          ]
        },
        dataRoot
      });
      assert.equal(edgeBlock.bothReviewsRecorded, true);
      assert.equal(edgeBlock.phase, 'FINAL_REVIEW');

      const maintainerReApproveWhileEdgeBlocked = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer',
          manifestToken: tok1,
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      assert.equal(maintainerReApproveWhileEdgeBlocked.bothReviewsRecorded, true);
      assert.equal(maintainerReApproveWhileEdgeBlocked.phase, 'FINAL_REVIEW');

      const batchedVisualPass = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_wave',
          manifestToken: tok1,
          revisionId: rev1,
          surface: 'Desktop browser',
          applicable: true,
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: true,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          },
          findings: []
        },
        dataRoot
      });
      assert.equal(batchedVisualPass.passed, true);
      assert.equal(batchedVisualPass.phase, 'FINAL_REVIEW');

      const edgeApprove = verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge',
          manifestToken: tok1,
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      assert.equal(edgeApprove.bothReviewsRecorded, true);
      assert.equal(edgeApprove.phase, 'FINAL_REVIEW');

      const evalRes = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(evalRes.verdict, 'VERIFIED');
      assert.equal(evalRes.phase, 'VERIFIED');
      assert.deepEqual(evalRes.unmetConditions, []);
      assert.equal(evalRes.targetedReopen, null);
    } finally {
      cleanup();
    }
  });

  it('supports scoped targeted re-verification while enforcing mandatory manifest, tests, and invalidated gate re-runs', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const previewFile = path.join(dataRoot, 'preview-targeted.html');
      fs.writeFileSync(previewFile, '<!doctype html><html><body><h1>Targeted Preview</h1></body></html>');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build a markdown note organizer with polished UI',
        hasUi: true,
        initialRequirements: [
          { id: 'REQ-01', text: 'Store notes locally' },
          { id: 'REQ-02', text: 'Provide accessible note editor UI' }
        ],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'A',
        architecture: 'A',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'B',
        architecture: 'B',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { intent: 'ok' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Note store',
            description: 'Persistence',
            discipline: 'data',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/store.ts'],
            acceptanceCriteria: ['Saves notes']
          },
          {
            id: 'T-2',
            title: 'Note editor UI',
            description: 'UI layer',
            discipline: 'ui',
            requirementIds: ['REQ-02'],
            dependencies: ['T-1'],
            ownedPaths: ['src/editor.ts', 'src/editor.css'],
            acceptanceCriteria: ['Accessible editor']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Notes app',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Note editor preview',
          journeys: ['Create note', 'Edit note'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const completeTicket = (ticketId: string, suffix: string, filePath: string, code: string): void => {
        const sc = ticketClaim({
          workspacePath: workspace,
          ticketId,
          workerId: `dev_${ticketId}_${suffix}`,
          role: 'specialist',
          dataRoot
        });
        fs.mkdirSync(path.dirname(path.join(workspace, filePath)), { recursive: true });
        fs.writeFileSync(path.join(workspace, filePath), code);
        ticketTransition({
          workspacePath: workspace,
          ticketId,
          leaseId: (sc.lease as { leaseId: string }).leaseId,
          workerId: `dev_${ticketId}_${suffix}`,
          targetStatus: 'IN_QA',
          dataRoot
        });
        const qc = ticketClaim({
          workspacePath: workspace,
          ticketId,
          workerId: `qa_${ticketId}_${suffix}`,
          role: 'qa',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId,
          leaseId: (qc.lease as { leaseId: string }).leaseId,
          workerId: `qa_${ticketId}_${suffix}`,
          targetStatus: 'ACCEPTED',
          dataRoot
        });
        const ic = ticketClaim({
          workspacePath: workspace,
          ticketId,
          workerId: `int_${ticketId}_${suffix}`,
          role: 'integrator',
          dataRoot
        });
        ticketTransition({
          workspacePath: workspace,
          ticketId,
          leaseId: (ic.lease as { leaseId: string }).leaseId,
          workerId: `int_${ticketId}_${suffix}`,
          targetStatus: 'INTEGRATED',
          dataRoot
        });
      };

      completeTicket('T-1', '1', 'src/store.ts', 'export const storeVersion = 1;\n');
      fs.writeFileSync(path.join(workspace, 'src', 'editor.css'), ':root { --toolbar-fg: #94a3b8; }\n');
      completeTicket('T-2', '1', 'src/editor.ts', 'export const editorTheme = "light";\n');

      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'notes.js'), 'export const notesBuilt = 1;\n');
      const rev1 = 'rev-targeted-001';
      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev1,
          changedFiles: ['src/store.ts', 'src/editor.ts', 'src/editor.css'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tok1,
          revisionId: rev1,
          summary: 'All note suites passed',
          suites: [
            {
              name: 'Notes E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Persistence and editor verified'
            }
          ]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer_1',
          manifestToken: tok1,
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge_1',
          manifestToken: tok1,
          revisionId: rev1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      const failedVisual = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_1',
          manifestToken: tok1,
          revisionId: rev1,
          surface: 'Desktop browser',
          applicable: true,
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: false,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          },
          findings: ['Editor toolbar label contrast measured 3.1:1']
        },
        dataRoot
      });
      assert.equal(failedVisual.passed, false);

      const targetedReopen = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'visual_1',
        targetStatus: 'REOPENED',
        summary: 'Increase toolbar label contrast above 4.5:1',
        evidence: 'Measured 3.1:1 contrast on light background',
        issueId: 'visual-contrast',
        failureSignature: 'toolbar_contrast_low',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });
      assert.equal(targetedReopen.status, 'REOPENED');
      assert.equal(targetedReopen.reopenScope, 'targeted');
      assert.deepEqual(targetedReopen.targetedReopen, {
        priorManifestToken: tok1,
        priorRevisionId: rev1,
        targetManifestToken: null,
        targetRevisionId: null,
        invalidatedGates: ['visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      const midStatus = projectStatus({
        workspacePath: workspace,
        dataRoot
      }).status as {
        verification: {
          deliveryRevision: string | null;
          testsRecorded: boolean;
          maintainerReviewRecorded: boolean;
          edgeCasesReviewRecorded: boolean;
          visualQaPassed: boolean;
          targetedReopen: {
            priorManifestToken: string | null;
            priorRevisionId: string | null;
            targetManifestToken: string | null;
            targetRevisionId: string | null;
            invalidatedGates: string[];
            reopenedTicketIds: string[];
          } | null;
        };
      };
      assert.equal(midStatus.verification.deliveryRevision, null);
      assert.equal(midStatus.verification.testsRecorded, false);
      assert.equal(midStatus.verification.maintainerReviewRecorded, true);
      assert.equal(midStatus.verification.edgeCasesReviewRecorded, true);
      assert.equal(midStatus.verification.visualQaPassed, false);
      assert.deepEqual(midStatus.verification.targetedReopen, {
        priorManifestToken: tok1,
        priorRevisionId: rev1,
        targetManifestToken: null,
        targetRevisionId: null,
        invalidatedGates: ['visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      completeTicket('T-2', '2', 'src/editor.css', ':root { --toolbar-fg: #0f172a; }\n');

      const rev2 = 'rev-targeted-002';
      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev2,
          changedFiles: ['src/editor.css'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tok2 = mf2.manifestToken as string;
      const mf2Audit = mf2.carryoverAudit as {
        changedWorkspacePaths: string[];
        outOfScopePaths: string[];
        nonVisualChangedPaths: string[];
        carryoverRevoked: boolean;
      };
      assert.deepEqual(mf2Audit.changedWorkspacePaths, ['src/editor.css']);
      assert.deepEqual(mf2Audit.outOfScopePaths, []);
      assert.deepEqual(mf2Audit.nonVisualChangedPaths, []);
      assert.equal(mf2Audit.carryoverRevoked, false);

      const missingTestsEval = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(missingTestsEval.verdict, 'OPEN');
      assert.ok(
        (missingTestsEval.unmetConditions as string[]).some((c) => c.includes('End-of-phase high-value tests'))
      );

      const testsRev2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_2',
          manifestToken: tok2,
          revisionId: rev2,
          summary: 'Re-verified all note suites on rev-targeted-002',
          suites: [
            {
              name: 'Notes E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Persistence and high-contrast editor verified'
            }
          ]
        },
        dataRoot
      });
      assert.equal(testsRev2.phase, 'VISUAL_QA');

      const missingVisualEval = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(missingVisualEval.verdict, 'OPEN');
      assert.equal(missingVisualEval.phase, 'UNVERIFIED');
      assert.ok(
        (missingVisualEval.unmetConditions as string[]).some((c) => c.includes('UNVERIFIED_VISUAL'))
      );
      assert.equal((missingVisualEval.unmetConditions as string[]).length, 1);
      const missingVisualTargeted = missingVisualEval.targetedReopen as Record<string, unknown>;
      assert.equal(missingVisualTargeted.priorManifestToken, tok1);
      assert.equal(missingVisualTargeted.priorRevisionId, rev1);
      assert.equal(missingVisualTargeted.targetManifestToken, tok2);
      assert.equal(missingVisualTargeted.targetRevisionId, rev2);
      assert.deepEqual(missingVisualTargeted.invalidatedGates, ['visual_qa']);
      assert.deepEqual(missingVisualTargeted.reopenedTicketIds, ['T-2']);

      const passedVisualRev2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'visual_2',
          manifestToken: tok2,
          revisionId: rev2,
          surface: 'Desktop browser',
          applicable: true,
          rubric: {
            previewFidelity: true,
            visualHierarchyLayout: true,
            typographyContrast: true,
            realisticContentEdgeLengths: true,
            completeUiStates: true,
            responsiveKeyboardAccess: true,
            responsivenessPlatformFit: true
          },
          findings: []
        },
        dataRoot
      });
      assert.equal(passedVisualRev2.passed, true);

      const verifiedEval = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        dataRoot
      });
      assert.equal(verifiedEval.verdict, 'VERIFIED');
      assert.equal(verifiedEval.phase, 'VERIFIED');
      assert.deepEqual(verifiedEval.unmetConditions, []);
      const verifiedTargeted = verifiedEval.targetedReopen as Record<string, unknown>;
      assert.equal(verifiedTargeted.priorManifestToken, tok1);
      assert.equal(verifiedTargeted.priorRevisionId, rev1);
      assert.equal(verifiedTargeted.targetManifestToken, tok2);
      assert.equal(verifiedTargeted.targetRevisionId, rev2);
      assert.deepEqual(verifiedTargeted.invalidatedGates, ['visual_qa']);
      assert.deepEqual(verifiedTargeted.reopenedTicketIds, ['T-2']);

      const amendRes = updateBrief({
        workspacePath: workspace,
        mode: 'amend',
        requirements: [{ id: 'REQ-02', text: 'Add collaborative editing' }],
        amendment: {
          summary: 'Require collaborative editing',
          verbatimText: 'Add collaborative editing to the editor.',
          affectedRequirementIds: ['REQ-02']
        },
        dataRoot
      });
      assert.equal(amendRes.phase, 'CHANGE_REVIEW');
      const postAmendStatus = projectStatus({
        workspacePath: workspace,
        dataRoot
      }).status as {
        verification: { targetedReopen: unknown };
      };
      assert.equal(postAmendStatus.verification.targetedReopen, null);

      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: workspace,
            scopeSummary: 'Stale plan proposal attempt after amend',
            exclusions: [],
            risks: [],
            preview: {
              kind: 'interactive_ui',
              location: previewFile,
              summary: 'Updated note editor preview',
              journeys: ['Create note', 'Edit note'],
              simulationsLabeled: true,
              isolatedFromProduction: true
            },
            dataRoot
          }),
        'PLAN_REVIEW_STALE'
      );

      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa_collab',
        title: 'CRDT sync',
        summary: 'Local-first CRDT collaborative editor',
        architecture: 'CRDT document layer + conflict-free merge',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb_collab',
        title: 'OT server sync',
        summary: 'Operational transform server merge',
        architecture: 'Centralized OT merge queue',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic_collab',
        decision: 'select_A',
        selectedTitle: 'CRDT sync',
        selectedArchitecture: 'CRDT document layer + conflict-free merge',
        rationale: 'Preserves local edits offline',
        criteriaAssessment: { fidelity: 'high' },
        dataRoot
      });

      const prop2 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Notes app with collaboration',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Updated note editor preview',
          journeys: ['Create note', 'Edit note'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: true,
        dataRoot
      });
      completeTicket('T-2', '3', 'src/editor.ts', 'export const editorTheme = "collab";\n');

      const rev3 = 'rev-targeted-003';
      const mf3 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: rev3,
          changedFiles: ['src/editor.ts'],
          artifactPaths: ['dist/notes.js'],
          environment: 'local'
        },
        dataRoot
      });
      const tok3 = mf3.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_3',
          manifestToken: tok3,
          revisionId: rev3,
          summary: 'Collab tests passed',
          suites: [
            {
              name: 'Notes E2E',
              kind: 'e2e',
              requirementIds: ['REQ-01', 'REQ-02'],
              passed: true,
              details: 'Collab verified'
            }
          ]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maintainer_3',
          manifestToken: tok3,
          revisionId: rev3,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge_3',
          manifestToken: tok3,
          revisionId: rev3,
          verdict: 'block',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [
            {
              severity: 'blocking',
              summary: 'Merge conflict overwrites local edits',
              evidence: 'Concurrent save dropped second edit',
              resolved: false
            }
          ]
        },
        dataRoot
      });

      const autoInvalidated = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'rev_edge_3',
        targetStatus: 'REOPENED',
        summary: 'Preserve local edits on merge conflict',
        evidence: 'Concurrent save dropped second edit',
        issueId: 'merge-conflict',
        failureSignature: 'collab_merge_overwrite',
        reopenScope: 'targeted',
        dataRoot
      });
      assert.deepEqual(autoInvalidated.targetedReopen, {
        priorManifestToken: tok3,
        priorRevisionId: rev3,
        targetManifestToken: null,
        targetRevisionId: null,
        invalidatedGates: ['edge_cases', 'visual_qa'],
        reopenedTicketIds: ['T-2']
      });

      const chainedUnion = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'rev_edge_3',
        targetStatus: 'REOPENED',
        summary: 'Add version vector to note store',
        evidence: 'Store lacked revision counter for conflict detection',
        issueId: 'store-version-vector',
        failureSignature: 'missing_store_rev_counter',
        reopenScope: 'targeted',
        invalidateGates: ['maintainer'],
        dataRoot
      });
      assert.deepEqual(chainedUnion.targetedReopen, {
        priorManifestToken: tok3,
        priorRevisionId: rev3,
        targetManifestToken: null,
        targetRevisionId: null,
        invalidatedGates: ['maintainer', 'edge_cases', 'visual_qa'],
        reopenedTicketIds: ['T-2', 'T-1']
      });

      completeTicket('T-1', '4', 'src/store.ts', 'export const storeVersion = 2;\n');
      const fullReset = ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'rev_maintainer_3',
        targetStatus: 'REOPENED',
        summary: 'Full architectural reset check',
        evidence: 'Switching back to full reopen clears targetedReopen',
        issueId: 'full-reset-check',
        failureSignature: 'full_reset_sig',
        reopenScope: 'full',
        dataRoot
      });
      assert.equal(fullReset.reopenScope, 'full');
      assert.equal(fullReset.targetedReopen, null);
    } finally {
      cleanup();
    }
  });

  it('enforces approval withdrawal revocation, live preview tampering detection, and scope-drift invalidation', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build an addition calculator',
        assignmentType: 'full_build',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Add two numbers', acceptanceCriteria: ['1 + 2 = 3'] }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'Plan A',
        summary: 'Pure function',
        architecture: 'pure function',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'Plan B',
        summary: 'Module',
        architecture: 'module',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'Plan A',
        selectedArchitecture: 'pure function',
        rationale: 'Minimal state',
        criteriaAssessment: { simplicity: 'clean' },
        dataRoot
      });

      const baseTicket = {
        id: 'T-1',
        title: 'Implement calculator',
        description: 'Add two numbers',
        discipline: 'logic',
        requirementIds: ['REQ-01'],
        ownedPaths: ['calculator.cjs'],
        acceptanceCriteria: ['1 + 2 = 3']
      };
      ticketUpsert({ workspacePath: workspace, tickets: [baseTicket], dataRoot });

      const missingPreviewPath = path.join(dataRoot, 'missing-preview.html');
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: workspace,
            scopeSummary: 'Calculator',
            exclusions: [],
            risks: [],
            preview: {
              kind: 'interactive_ui',
              location: missingPreviewPath,
              summary: 'Missing file',
              journeys: ['add'],
              simulationsLabeled: true,
              isolatedFromProduction: true
            },
            dataRoot
          }),
        'PREVIEW_NOT_FOUND'
      );

      const previewPath = path.join(dataRoot, 'calc-preview.html');
      fs.writeFileSync(previewPath, '<button>1 + 2 = 3</button>\n');
      assertErrorCode(
        () =>
          proposalCreate({
            workspacePath: workspace,
            scopeSummary: 'Calculator',
            exclusions: [],
            risks: [],
            preview: {
              kind: 'interactive_ui',
              location: previewPath,
              summary: 'Calculator preview',
              journeys: ['add'],
              simulationsLabeled: true,
              isolatedFromProduction: true,
              contentHash: 'f'.repeat(64)
            },
            dataRoot
          }),
        'STALE_PREVIEW'
      );

      const prop1 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Calculator',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewPath,
          summary: 'Calculator preview',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });

      fs.writeFileSync(previewPath, '<button>1 - 2 = -1</button>\n');
      assertErrorCode(
        () =>
          proposalApprove({
            workspacePath: workspace,
            proposalHash: prop1.proposalHash as string,
            approved: true,
            dataRoot
          }),
        'PREVIEW_CHANGED'
      );

      const prop2 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Calculator v2',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewPath,
          summary: 'Updated calculator preview',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      const approved = proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: true,
        dataRoot
      });
      assert.equal(approved.approved, true);

      const claimed = ticketClaim({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'dev_1',
        role: 'specialist',
        dataRoot
      });
      const activeLeaseId = (claimed.lease as { leaseId: string }).leaseId;

      const withdrawn = proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: false,
        approvalNote: 'Hold implementation',
        dataRoot
      });
      assert.equal(withdrawn.approved, false);
      assert.equal(withdrawn.withdrawn, true);
      assert.equal(withdrawn.phase, 'AWAITING_APPROVAL');
      assert.deepEqual(withdrawn.releasedLeases, [activeLeaseId]);

      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-1',
            workerId: 'dev_2',
            role: 'specialist',
            dataRoot
          }),
        'APPROVAL_REQUIRED'
      );
      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: workspace,
            ticketId: 'T-1',
            leaseId: activeLeaseId,
            workerId: 'dev_1',
            targetStatus: 'IN_QA',
            dataRoot
          }),
        'APPROVAL_REQUIRED'
      );

      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop2.proposalHash as string,
        approved: true,
        dataRoot
      });

      const editedScope = ticketUpsert({
        workspacePath: workspace,
        tickets: [{ ...baseTicket, ownedPaths: ['other.cjs'] }],
        dataRoot
      });
      assert.equal(editedScope.proposalInvalidated, true);
      assert.equal(editedScope.invalidatedProposalRevision, 2);
      assertErrorCode(
        () =>
          ticketClaim({
            workspacePath: workspace,
            ticketId: 'T-1',
            workerId: 'dev_3',
            role: 'specialist',
            dataRoot
          }),
        'PROJECT_PAUSED_OR_BLOCKED'
      );

      const prop3 = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Calculator v3',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewPath,
          summary: 'Calculator preview v3',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      const clarifyDrift = updateBrief({
        workspacePath: workspace,
        mode: 'clarify',
        requirements: [{ id: 'REQ-01', text: 'Add and multiply numbers', acceptanceCriteria: ['1 + 2 = 3'] }],
        dataRoot
      });
      assert.equal(clarifyDrift.invalidatedProposalRevision, 3);
      assertErrorCode(
        () =>
          proposalApprove({
            workspacePath: workspace,
            proposalHash: prop3.proposalHash as string,
            approved: true,
            dataRoot
          }),
        'PROPOSAL_INVALIDATED'
      );
    } finally {
      cleanup();
    }
  });

  it('binds delivery verification to live workspace and artifact digests and supports strict, adaptive, and custom profiles', () => {
    const defaultCfg = parseSecondnatureMarkdown('# SECONDNATURE.md\n');
    assert.equal(defaultCfg.profile, 'strict');
    assert.equal(defaultCfg.commentPolicy, 'none');
    assert.equal(defaultCfg.testingTiming, 'end_of_initial_phase');

    const adaptiveCfg = parseSecondnatureMarkdown(
      ['# SECONDNATURE.md', '## Code Craft', '- Engineering profile: adaptive'].join('\n')
    );
    assert.equal(adaptiveCfg.profile, 'adaptive');
    assert.equal(adaptiveCfg.commentPolicy, 'allowed');
    assert.equal(adaptiveCfg.testingTiming, 'continuous');

    const customCfg = parseSecondnatureMarkdown(
      [
        '# SECONDNATURE.md',
        '## Code Craft',
        '- Engineering profile: adaptive',
        '- Comments in generated code: minimal'
      ].join('\n')
    );
    assert.equal(customCfg.profile, 'custom');
    assert.equal(customCfg.commentPolicy, 'minimal');
    assert.equal(customCfg.testingTiming, 'continuous');

    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
          { cwd: workspace, encoding: 'utf8' }
        ).trim();

      git('init', '-q');
      fs.writeFileSync(path.join(workspace, '.gitignore'), 'dist/\n');
      git('add', '.gitignore');
      git('commit', '-qm', 'Baseline');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build addition helper',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Return sum of two numbers', acceptanceCriteria: ['1 + 2 = 3'] }],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa',
        title: 'A',
        summary: 'Pure function',
        architecture: 'pure function',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb',
        title: 'B',
        summary: 'Class',
        architecture: 'class',
        tradeOffs: [],
        risks: [],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'pure function',
        rationale: 'Direct',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'Add helper',
            description: 'Add two numbers',
            discipline: 'logic',
            requirementIds: ['REQ-01'],
            ownedPaths: ['calc.cjs'],
            acceptanceCriteria: ['1 + 2 = 3']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Addition helper',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline-demo',
          summary: '1 + 2 = 3',
          journeys: ['add'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const sp = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'dev_1', role: 'specialist', dataRoot });
      fs.writeFileSync(path.join(workspace, 'calc.cjs'), 'module.exports = (a, b) => a + b;\n');
      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'dist', 'bundle.cjs'), 'module.exports = (a, b) => a + b;\n');
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (sp.lease as { leaseId: string }).leaseId,
        workerId: 'dev_1',
        targetStatus: 'IN_QA',
        dataRoot
      });
      const qa = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'qa_1', role: 'qa', dataRoot });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (qa.lease as { leaseId: string }).leaseId,
        workerId: 'qa_1',
        targetStatus: 'ACCEPTED',
        dataRoot
      });
      const integ = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'int_1', role: 'integrator', dataRoot });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        leaseId: (integ.lease as { leaseId: string }).leaseId,
        workerId: 'int_1',
        targetStatus: 'INTEGRATED',
        dataRoot
      });

      git('add', 'calc.cjs');
      git('commit', '-qm', 'Add calc');
      const head1 = git('rev-parse', 'HEAD');

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            action: 'record_manifest',
            manifest: {
              revisionId: head1,
              gitHead: '0'.repeat(40),
              changedFiles: ['calc.cjs'],
              artifactPaths: ['dist/bundle.cjs'],
              environment: 'local'
            },
            dataRoot
          }),
        'GIT_HEAD_MISMATCH'
      );

      const manifestRes = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: head1,
          gitHead: head1,
          changedFiles: ['calc.cjs'],
          artifactPaths: ['dist/bundle.cjs'],
          environment: 'local'
        },
        dataRoot
      });
      const tokHead1 = manifestRes.manifestToken as string;
      assert.equal(typeof manifestRes.workspaceDigest, 'string');
      assert.equal(manifestRes.dirty, false);

      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tokHead1,
          revisionId: head1,
          summary: 'Checked 1 + 2 = 3',
          suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_m',
          manifestToken: tokHead1,
          revisionId: head1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_e',
          manifestToken: tokHead1,
          revisionId: head1,
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });

      const verified = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(verified.verdict, 'VERIFIED');
      assert.equal((verified.currentWorkspace as { matchesManifest: boolean }).matchesManifest, true);
      assert.equal((verified.lastVerifiedDelivery as { revisionId: string }).revisionId, head1);

      fs.writeFileSync(path.join(workspace, 'dist', 'bundle.cjs'), 'module.exports = (a, b) => a - b;\n');
      const artifactDrift = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(artifactDrift.verdict, 'OPEN');
      assert.ok(
        (artifactDrift.unmetConditions as string[]).some((c) => c.includes('Declared delivery artifacts changed'))
      );
      assert.equal((artifactDrift.lastVerifiedDelivery as { revisionId: string }).revisionId, head1);

      fs.writeFileSync(path.join(workspace, 'dist', 'bundle.cjs'), 'module.exports = (a, b) => a + b;\n');
      fs.writeFileSync(path.join(workspace, 'extra.cjs'), 'module.exports = 42;\n');
      const untrackedDrift = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(untrackedDrift.verdict, 'OPEN');
      assert.equal((untrackedDrift.currentWorkspace as { dirty: boolean }).dirty, true);
      fs.unlinkSync(path.join(workspace, 'extra.cjs'));

      fs.writeFileSync(path.join(workspace, 'calc.cjs'), 'module.exports = (a, b) => a - b;\n');
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            action: 'record_tests',
            tests: {
              testerWorkerId: 'tester_1',
              manifestToken: tokHead1,
              revisionId: head1,
              summary: 'Stale test record',
              suites: [{ name: 'sum', kind: 'regression', requirementIds: ['REQ-01'], passed: true, details: '3' }]
            },
            dataRoot
          }),
        'WORKSPACE_DRIFT'
      );

      git('commit', '-qam', 'Break calc after verification');
      const commitDrift = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(commitDrift.verdict, 'OPEN');
      assert.ok((commitDrift.unmetConditions as string[]).some((c) => c.includes('Git HEAD moved')));
      const driftedStatus = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        verification: { workspaceMatchesManifest: boolean; lastVerifiedDelivery: { revisionId: string } | null };
      };
      assert.equal(driftedStatus.verification.workspaceMatchesManifest, false);
      assert.equal(driftedStatus.verification.lastVerifiedDelivery?.revisionId, head1);
    } finally {
      cleanup();
    }
  });

  it('enforces external workflow storage across explicit, env, CLI, symlink alias, and nested Git worktree paths without mutating legacy records', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ext-storage-'));
    try {
      const repoRoot = path.join(tempRoot, 'repo');
      const nestedPkg = path.join(repoRoot, 'packages', 'calc');
      const siblingPkg = path.join(repoRoot, 'packages', 'shared');
      const externalData = path.join(tempRoot, 'external-data');
      fs.mkdirSync(nestedPkg, { recursive: true });
      fs.mkdirSync(siblingPkg, { recursive: true });
      fs.mkdirSync(externalData, { recursive: true });

      const git = (cwd: string, ...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
          { cwd, encoding: 'utf8' }
        ).trim();
      git(repoRoot, 'init', '-q');
      git(repoRoot, 'commit', '-qm', 'Baseline', '--allow-empty');

      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'In-workspace state should fail',
            assignmentType: 'review',
            dataRoot: path.join(nestedPkg, '.secondnature')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(nestedPkg, '.secondnature')), false);

      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Containing git worktree state should fail',
            assignmentType: 'review',
            dataRoot: path.join(repoRoot, '.secondnature')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(repoRoot, '.secondnature')), false);

      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Sibling package inside git worktree should fail',
            assignmentType: 'review',
            dataRoot: path.join(siblingPkg, 'state')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(siblingPkg, 'state')), false);

      const symlinkToFutureInRepo = path.join(tempRoot, 'sneaky-link');
      fs.symlinkSync(path.join(repoRoot, 'future-hidden-dir'), symlinkToFutureInRepo);
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Symlink to non-existing in-repo descendant should fail',
            assignmentType: 'review',
            dataRoot: path.join(symlinkToFutureInRepo, 'nested')
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.existsSync(path.join(repoRoot, 'future-hidden-dir')), false);

      const legacyDir = path.join(repoRoot, '.legacy-sn');
      fs.mkdirSync(legacyDir, { recursive: true });
      const legacyNote = path.join(legacyDir, 'keep-me.txt');
      fs.writeFileSync(legacyNote, 'legacy-record-content');
      assertErrorCode(
        () =>
          projectInit({
            workspacePath: nestedPkg,
            originalRequest: 'Legacy in-repo state must not be deleted',
            assignmentType: 'review',
            dataRoot: legacyDir
          }),
        'UNSAFE_DATA_ROOT'
      );
      assert.equal(fs.readFileSync(legacyNote, 'utf8'), 'legacy-record-content');

      const prevEnvData = process.env.SECONDNATURE_DATA_DIR;
      const prevPluginData = process.env.PLUGIN_DATA;
      try {
        process.env.SECONDNATURE_DATA_DIR = path.join(repoRoot, '.env-state');
        delete process.env.PLUGIN_DATA;
        assertErrorCode(
          () =>
            projectInit({
              workspacePath: nestedPkg,
              originalRequest: 'Env override inside repo must fail',
              assignmentType: 'review'
            }),
          'UNSAFE_DATA_ROOT'
        );
        assert.equal(fs.existsSync(path.join(repoRoot, '.env-state')), false);

        delete process.env.SECONDNATURE_DATA_DIR;
        process.env.PLUGIN_DATA = path.join(repoRoot, '.plugin-state');
        assertErrorCode(
          () =>
            projectInit({
              workspacePath: nestedPkg,
              originalRequest: 'PLUGIN_DATA inside repo must fail',
              assignmentType: 'review'
            }),
          'UNSAFE_DATA_ROOT'
        );
        assert.equal(fs.existsSync(path.join(repoRoot, '.plugin-state')), false);
      } finally {
        if (prevEnvData === undefined) {
          delete process.env.SECONDNATURE_DATA_DIR;
        } else {
          process.env.SECONDNATURE_DATA_DIR = prevEnvData;
        }
        if (prevPluginData === undefined) {
          delete process.env.PLUGIN_DATA;
        } else {
          process.env.PLUGIN_DATA = prevPluginData;
        }
      }

      const cliPath = path.resolve(import.meta.dirname, '../../dist/cli.js');
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [cliPath, '--data-dir', path.join(repoRoot, '.cli-state')],
        stderr: 'pipe'
      });
      const client = new Client({ name: 'unsafe-storage-test', version: '0.1.2' });
      try {
        await client.connect(transport);
        const rawRes = (await client.callTool({
          name: 'sn_project_init',
          arguments: {
            workspacePath: nestedPkg,
            originalRequest: 'CLI --data-dir inside repo must fail',
            assignmentType: 'review'
          }
        })) as Record<string, unknown>;
        const parsed = parseToolResponse(rawRes);
        assert.equal(parsed.isError, true);
        assert.equal((parsed.data.error as { code: string }).code, 'UNSAFE_DATA_ROOT');
        assert.equal(fs.existsSync(path.join(repoRoot, '.cli-state')), false);
      } finally {
        await client.close();
      }

      const recovered = projectInit({
        workspacePath: nestedPkg,
        originalRequest: 'External storage succeeds',
        assignmentType: 'review',
        dataRoot: externalData
      });
      assert.equal(recovered.existing, false);
      assert.equal(git(repoRoot, 'ls-files', '--others', '--exclude-standard'), '.legacy-sn/keep-me.txt');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('enforces manifestToken binding, requirement uniqueness, independent-plan toggle, replan-on-amendment, and authorized artifact removal', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs();
    try {
      fs.writeFileSync(path.join(workspace, 'app.ts'), 'export const ok = true;\n');
      fs.writeFileSync(path.join(workspace, 'dist-out.txt'), 'artifact v1\n');
      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build core invariant fixture',
        assignmentType: 'full_build',
        hasUi: false,
        initialRequirements: [{ id: 'REQ-01', text: 'Deliver app', acceptanceCriteria: ['ok is true'] }],
        dataRoot
      });
      assertErrorCode(
        () =>
          updateBrief({
            workspacePath: workspace,
            mode: 'clarify',
            requirements: [{ id: 'req-01', text: 'Case duplicate' }],
            dataRoot
          }),
        'DUPLICATE_REQUIREMENT_ID'
      );
      planSubmit({ workspacePath: workspace, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planSubmit({ workspacePath: workspace, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      assertErrorCode(
        () =>
          planFinalize({
            workspacePath: workspace,
            action: 'record_review',
            reviewerWorkerId: 'critic',
            decision: 'single_plan',
            selectedTitle: 'Bypass',
            selectedArchitecture: 'Bypass',
            rationale: 'Should fail in full mode',
            dataRoot
          }),
        'INDEPENDENT_PLANS_REQUIRED'
      );
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Simpler',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [{ id: 'T-1', title: 'App', description: 'Build app', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['app.ts'], acceptanceCriteria: ['ok is true'] }],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Build',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: 'inline://demo', summary: 'Demo', journeys: ['Run'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot
      });
      proposalApprove({ workspacePath: workspace, proposalHash: prop.proposalHash as string, approved: true, dataRoot });
      const sp = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'dev', role: 'specialist', dataRoot });
      ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: 'dev', targetStatus: 'IN_QA', dataRoot });
      const ic = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: 'int', role: 'integrator', dataRoot });
      ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: 'int', targetStatus: 'INTEGRATED', dataRoot });
      const mf = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'r1', changedFiles: ['app.ts'], artifactPaths: ['dist-out.txt'], environment: 'local' },
        dataRoot
      });
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            action: 'record_tests',
            tests: {
              testerWorkerId: 'tester',
              manifestToken: 'wrong-token',
              revisionId: 'r1',
              summary: 'ok',
              suites: [{ name: 's1', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
            },
            dataRoot
          }),
        'MANIFEST_TOKEN_MISMATCH'
      );
      assert.ok(mf.manifestToken);
      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            action: 'record_manifest',
            manifest: { revisionId: 'r2', changedFiles: ['app.ts'], artifactPaths: [], environment: 'local' },
            dataRoot
          }),
        'ARTIFACT_REMOVAL_NOT_AUTHORIZED'
      );
      updateBrief({
        workspacePath: workspace,
        mode: 'amend',
        amendment: { summary: 'Add CLI flag', verbatimText: 'Also add a CLI flag', affectedRequirementIds: ['REQ-01'] },
        dataRoot
      });
      assertErrorCode(
        () =>
          planFinalize({
            workspacePath: workspace,
            action: 'reaffirm',
            reviewerWorkerId: 'critic',
            rationale: 'Attempt to bypass replanning after material amendment',
            dataRoot
          }),
        'REPLAN_REQUIRED_FOR_AMENDMENT'
      );
    } finally {
      cleanup();
    }
  });

  it('revokes targeted carryover on non-visual, out-of-scope, unowned artifact, or ignored/staged edits and rejects invalid targeted reopens', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-carryover-revoke-');
    try {
      initGitRepo(workspace, 'main');
      fs.mkdirSync(path.join(workspace, 'src', 'spec'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(workspace, '.gitignore'), 'ignored.log\n');
      fs.writeFileSync(path.join(workspace, 'src', 'app.ts'), 'export const v = 1;\n');
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), 'body { color: #111; }\n');
      fs.writeFileSync(path.join(workspace, 'dist', 'out.js'), 'export const out = 1;\n');
      commitAll(workspace, 'init');

      const previewPath = path.join(dataRoot, 'previews', 'preview.html');
      fs.mkdirSync(path.dirname(previewPath), { recursive: true });
      fs.writeFileSync(previewPath, '<!doctype html><html><body><main>Preview</main></body></html>\n');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Build app with carryover revocation checks',
        assignmentType: 'full_build',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Render styled app' }],
        dataRoot
      });
      planSubmit({ workspacePath: workspace, slot: 'A', workerId: 'pa', title: 'A', summary: 'A', architecture: 'A', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planSubmit({ workspacePath: workspace, slot: 'B', workerId: 'pb', title: 'B', summary: 'B', architecture: 'B', tradeOffs: [], risks: [], dependencies: [], dataRoot });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic',
        decision: 'select_A',
        selectedTitle: 'A',
        selectedArchitecture: 'A',
        rationale: 'Clean',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          { id: 'T-1', title: 'Logic', description: 'App', discipline: 'core', requirementIds: ['REQ-01'], ownedPaths: ['src/app.ts'], acceptanceCriteria: ['ok'] },
          { id: 'T-2', title: 'Style', description: 'CSS', discipline: 'ui', requirementIds: ['REQ-01'], ownedPaths: ['src/styles.css', 'src/spec'], acceptanceCriteria: ['styled'] }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'App',
        exclusions: [],
        risks: [],
        preview: { kind: 'interactive_ui', location: previewPath, summary: 'Preview', journeys: ['View'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot
      });
      proposalApprove({ workspacePath: workspace, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const completeTicket = (ticketId: string, suffix: string) => {
        const sp = ticketClaim({ workspacePath: workspace, ticketId, workerId: `dev_${suffix}`, role: 'specialist', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId, leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: `dev_${suffix}`, targetStatus: 'IN_QA', dataRoot });
        const qa = ticketClaim({ workspacePath: workspace, ticketId, workerId: `qa_${suffix}`, role: 'qa', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId, leaseId: (qa.lease as { leaseId: string }).leaseId, workerId: `qa_${suffix}`, targetStatus: 'ACCEPTED', dataRoot });
        const ic = ticketClaim({ workspacePath: workspace, ticketId, workerId: `int_${suffix}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId, leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${suffix}`, targetStatus: 'INTEGRATED', dataRoot });
      };
      completeTicket('T-1', '1');
      completeTicket('T-2', '2');

      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'r1', changedFiles: ['src/app.ts', 'src/styles.css'], artifactPaths: ['dist/out.js'], environment: 'local' },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: { testerWorkerId: 't1', manifestToken: tok1, revisionId: 'r1', summary: 'ok', suites: [{ name: 'e2e', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'rm1', manifestToken: tok1, revisionId: 'r1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 're1', manifestToken: tok1, revisionId: 'r1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: { reviewerWorkerId: 'vis1', manifestToken: tok1, revisionId: 'r1', surface: 'Desktop browser', applicable: true, rubric: PASS_RUBRIC, findings: [] },
        dataRoot
      });

      assertErrorCode(
        () =>
          ticketTransition({
            workspacePath: workspace,
            ticketId: 'T-2',
            workerId: 'coord',
            targetStatus: 'REOPENED',
            reopenScope: 'targeted',
            invalidateGates: [],
            summary: 'Attempt empty targeted reopen',
            evidence: 'Attempt without invalidated gates',
            dataRoot
          }),
        'INVALID_TARGETED_REOPEN'
      );

      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'coord',
        targetStatus: 'REOPENED',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        summary: 'Adjust contrast',
        evidence: 'Contrast mismatch on dark button',
        dataRoot
      });
      fs.writeFileSync(path.join(workspace, 'src', 'app.ts'), 'export const v = 2;\n');
      execFileSync('git', ['add', 'src/app.ts'], { cwd: workspace });
      fs.writeFileSync(path.join(workspace, 'src', 'spec', 'logic.ts'), 'export const helper = 2;\n');
      fs.writeFileSync(path.join(workspace, 'dist', 'out.js'), 'export const out = 2;\n');
      fs.writeFileSync(path.join(workspace, 'ignored.log'), 'noisy\n');
      completeTicket('T-2', '3');

      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'r2', changedFiles: ['src/styles.css'], artifactPaths: ['dist/out.js'], environment: 'local' },
        dataRoot
      });
      const audit = mf2.carryoverAudit as { carryoverRevoked: boolean; nonVisualChangedPaths: string[]; outOfScopePaths: string[]; changedArtifactPaths: string[] };
      assert.equal(audit.carryoverRevoked, true);
      assert.ok(audit.outOfScopePaths.includes('src/app.ts'));
      assert.ok(audit.nonVisualChangedPaths.includes('src/spec/logic.ts'));
      assert.ok(audit.changedArtifactPaths.includes('dist/out.js'));

      const evalAfterRevoke = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(evalAfterRevoke.verdict, 'OPEN');
      const unmet = (evalAfterRevoke.unmetConditions as string[]).join(' ');
      assert.match(unmet, /Maintainer/i);
      assert.match(unmet, /Edge/i);
    } finally {
      cleanup();
    }
  });

  it('enforces artifact removal authorization, exec-bit drift, symlink/depth limits, hygiene anti-narrowing, and standalone receipt export', () => {
    const { workspace, dataRoot, cleanup } = makeTempDirs('sn-artifacts-hygiene-');
    try {
      initGitRepo(workspace, 'main');
      fs.writeFileSync(path.join(workspace, 'app.ts'), 'export const x = 1;\n');
      fs.writeFileSync(path.join(workspace, 'other.ts'), 'export const y = 2;\n');
      fs.writeFileSync(path.join(workspace, 'bin.sh'), '#!/usr/bin/env sh\necho ok\n');
      if (process.platform !== 'win32') {
        fs.chmodSync(path.join(workspace, 'bin.sh'), 0o755);
      }
      commitAll(workspace, 'init');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Verify artifact invariants and hygiene scope',
        workflowMode: 'focused',
        hasUi: false,
        initialRequirements: [{ id: 'R1', text: 'Ship CLI' }],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'planner',
        decision: 'single_plan',
        selectedTitle: 'CLI',
        selectedArchitecture: 'Simple',
        rationale: 'Direct',
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [{ id: 'T1', title: 'CLI', description: 'Build', discipline: 'core', requirementIds: ['R1'], ownedPaths: ['app.ts', 'other.ts', 'bin.sh'], acceptanceCriteria: ['ok'] }],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'CLI',
        exclusions: [],
        risks: [],
        preview: { kind: 'nonvisual_demo', location: 'inline://demo', summary: 'Demo', journeys: ['Run'], simulationsLabeled: true, isolatedFromProduction: true },
        dataRoot
      });
      proposalApprove({ workspacePath: workspace, proposalHash: prop.proposalHash as string, approved: true, dataRoot });
      const sp = ticketClaim({ workspacePath: workspace, ticketId: 'T1', workerId: 'dev', role: 'specialist', dataRoot });
      fs.writeFileSync(path.join(workspace, 'app.ts'), 'export const x = 2;\n');
      fs.writeFileSync(path.join(workspace, 'other.ts'), 'export const y = 3;\n');
      ticketTransition({ workspacePath: workspace, ticketId: 'T1', leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: 'dev', targetStatus: 'IN_QA', dataRoot });
      const ic = ticketClaim({ workspacePath: workspace, ticketId: 'T1', workerId: 'int', role: 'integrator', dataRoot });
      ticketTransition({ workspacePath: workspace, ticketId: 'T1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: 'int', targetStatus: 'INTEGRATED', dataRoot });

      assertErrorCode(
        () =>
          verifyDelivery({
            workspacePath: workspace,
            action: 'record_manifest',
            manifest: { revisionId: 'r0', changedFiles: ['app.ts'], artifactPaths: ['../escape.txt'], environment: 'local' },
            dataRoot
          }),
        'INVALID_DELIVERY_ARTIFACT'
      );

      const brokenLink = path.join(workspace, 'broken-art');
      fs.symlinkSync(path.join(workspace, 'does-not-exist'), brokenLink);
      let brokenErr: SecondnatureError | undefined;
      try {
        verifyDelivery({
          workspacePath: workspace,
          action: 'record_manifest',
          manifest: { revisionId: 'r-broken', changedFiles: ['app.ts'], artifactPaths: ['broken-art'], environment: 'local' },
          dataRoot
        });
      } catch (err) {
        brokenErr = err as SecondnatureError;
      }
      assert.equal(brokenErr?.code, 'INVALID_DELIVERY_ARTIFACT');
      assert.equal(
        (brokenErr?.details?.artifactIssues as Array<{ code: string }> | undefined)?.[0]?.code,
        'ARTIFACT_BROKEN_SYMLINK'
      );
      fs.unlinkSync(brokenLink);

      let deepDir = path.join(workspace, 'd');
      for (let i = 0; i < 260; i += 1) {
        deepDir = path.join(deepDir, 'a');
      }
      fs.mkdirSync(deepDir, { recursive: true });
      fs.writeFileSync(path.join(deepDir, 'f'), 'leaf\n');
      let deepErr: SecondnatureError | undefined;
      try {
        verifyDelivery({
          workspacePath: workspace,
          action: 'record_manifest',
          manifest: { revisionId: 'r-deep', changedFiles: ['app.ts'], artifactPaths: ['d'], environment: 'local' },
          dataRoot
        });
      } catch (err) {
        deepErr = err as SecondnatureError;
      }
      assert.equal(deepErr?.code, 'INVALID_DELIVERY_ARTIFACT');
      assert.equal(
        (deepErr?.details?.artifactIssues as Array<{ code: string }> | undefined)?.[0]?.code,
        'ARTIFACT_DEPTH_LIMIT_EXCEEDED'
      );
      fs.rmSync(path.join(workspace, 'd'), { recursive: true, force: true });

      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'r1', changedFiles: ['app.ts', 'other.ts'], artifactPaths: ['bin.sh'], environment: 'local' },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: { testerWorkerId: 'tester', manifestToken: tok1, revisionId: 'r1', summary: 'ok', suites: [{ name: 's1', kind: 'integration', requirementIds: ['R1'], passed: true, details: 'ok' }] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: { reviewType: 'combined', reviewerWorkerId: 'rev', manifestToken: tok1, revisionId: 'r1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });

      const evalVerified = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(evalVerified.verdict, 'VERIFIED');

      if (process.platform !== 'win32') {
        fs.chmodSync(path.join(workspace, 'bin.sh'), 0o644);
        const evalChmodDrift = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
        assert.equal(evalChmodDrift.verdict, 'OPEN');
        fs.chmodSync(path.join(workspace, 'bin.sh'), 0o755);
      }

      const mfRemoved = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'r2',
          changedFiles: ['app.ts', 'other.ts'],
          artifactPaths: [],
          allowArtifactRemoval: true,
          artifactRemovalReason: 'Replaced standalone shell script with built-in entrypoint',
          environment: 'local'
        },
        dataRoot
      });
      assert.ok(mfRemoved.manifestToken);
      const paths = getProjectPaths(workspace, dataRoot);
      assert.match(fs.readFileSync(paths.decisionsPath, 'utf8'), /Replaced standalone shell script/);

      fs.writeFileSync(path.join(workspace, 'other.ts'), '// stray comment\nexport const y = 4;\n');
      const mfDirty = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'r3', changedFiles: ['app.ts', 'other.ts'], artifactPaths: [], environment: 'local' },
        dataRoot
      });
      const tokDirty = mfDirty.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: { testerWorkerId: 'tester2', manifestToken: tokDirty, revisionId: 'r3', summary: 'ok', suites: [{ name: 's1', kind: 'integration', requirementIds: ['R1'], passed: true, details: 'ok' }] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: { reviewType: 'combined', reviewerWorkerId: 'rev2', manifestToken: tokDirty, revisionId: 'r3', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });
      const narrowedEval = verifyDelivery({
        workspacePath: workspace,
        action: 'evaluate',
        hygieneFiles: ['app.ts'],
        dataRoot
      });
      assert.equal(narrowedEval.verdict, 'OPEN');
      assert.ok((narrowedEval.unmetConditions as string[]).some((c) => /comment/i.test(c)));
      const savedAfterNarrow = loadProjectState(paths);
      assert.deepEqual(savedAfterNarrow?.evaluatedHygieneScope?.hygieneFiles, ['app.ts']);

      fs.writeFileSync(path.join(workspace, 'other.ts'), 'export const y = 4;\n');
      const standaloneMf = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        scope: 'standalone',
        manifest: { revisionId: 'sa-1', changedFiles: ['app.ts'], environment: 'local' },
        dataRoot
      });
      const saTok = standaloneMf.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        scope: 'standalone',
        review: { reviewType: 'maintainer', reviewerWorkerId: 'sa_m', manifestToken: saTok, revisionId: 'sa-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        scope: 'standalone',
        review: { reviewType: 'edge_cases', reviewerWorkerId: 'sa_e', manifestToken: saTok, revisionId: 'sa-1', verdict: 'approve', productFidelityChecked: true, engineeringEconomyChecked: true, usabilityChecked: true, findings: [] },
        dataRoot
      });
      const saEval = verifyDelivery({ workspacePath: workspace, action: 'evaluate', scope: 'standalone', dataRoot });
      assert.equal(saEval.verdict, 'REVIEW_PASSED');
      assert.equal(fs.existsSync(paths.standaloneReceiptPath), true);
      assert.match(fs.readFileSync(paths.standaloneReceiptPath, 'utf8'), /sa-1/);
    } finally {
      cleanup();
    }
  });

  it('exempts validated pure-visual carryover workspace files from carried-over review evidence drift while rejecting external tamper, missing files, post-manifest tamper, and non-visual edits', () => {
    const setupCarriedOverUiProject = (prefix: string) => {
      const env = makeTempDirs(prefix);
      const { workspace, dataRoot } = env;
      initGitRepo(workspace, 'main');
      fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'test'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'src', 'app.ts'), 'export const renderApp = () => "ok";\n');
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #666666; }\n');
      fs.writeFileSync(path.join(workspace, 'src', 'other.css'), ':root { --bg: #ffffff; }\n');
      fs.writeFileSync(path.join(workspace, 'test', 'app.test.ts'), 'export const ok = true;\n');
      commitAll(workspace, 'initial');

      const externalNotesDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}ext-`));
      const externalEvidenceFile = path.join(externalNotesDir, 'review-audit.txt');
      fs.writeFileSync(externalEvidenceFile, 'initial audit snapshot\n');

      const init = projectInit({
        workspacePath: workspace,
        originalRequest: 'Build a clean accessible UI app',
        assignmentType: 'full_build',
        workflowMode: 'full',
        hasUi: true,
        initialRequirements: [
          { id: 'REQ-01', text: 'Render core UI', acceptanceCriteria: ['App renders cleanly'] },
          { id: 'REQ-02', text: 'Meet AA contrast', acceptanceCriteria: ['Text contrast >= 4.5:1'] }
        ],
        dataRoot
      });
      const recordPaths = init.recordPaths as { previewsDir: string };
      const previewFile = path.join(recordPaths.previewsDir, 'ui-preview.html');
      fs.writeFileSync(previewFile, '<!doctype html><html><body>Isolated Preview — Simulated Data</body></html>\n');

      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa_ev',
        title: 'Direct CSS tokens',
        summary: 'Tokenized CSS and small TS renderer',
        architecture: 'src/app.ts + src/styles.css',
        tradeOffs: ['Simple static tokens'],
        risks: ['None'],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb_ev',
        title: 'Layered theme sheet',
        summary: 'Theme variables with explicit contrast roles',
        architecture: 'src/app.ts + src/styles.css',
        tradeOffs: ['Extra token indirection'],
        risks: ['None'],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic_ev',
        decision: 'select_A',
        selectedTitle: 'Direct CSS tokens',
        selectedArchitecture: 'src/app.ts + src/styles.css',
        rationale: 'Clear and direct',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'App renderer',
            description: 'Implement renderer',
            discipline: 'frontend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/app.ts', 'src/other.css'],
            acceptanceCriteria: ['App renders cleanly']
          },
          {
            id: 'T-2',
            title: 'Stylesheet contrast',
            description: 'Implement theme CSS',
            discipline: 'frontend',
            requirementIds: ['REQ-02'],
            dependencies: ['T-1'],
            ownedPaths: ['src/styles.css'],
            acceptanceCriteria: ['Text contrast >= 4.5:1']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Accessible UI app',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'Interactive UI preview',
          journeys: ['Render app', 'Check contrast'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({
        workspacePath: workspace,
        proposalHash: prop.proposalHash as string,
        approved: true,
        dataRoot
      });

      const completeTicket = (ticketId: string, suffix: string) => {
        const sp = ticketClaim({ workspacePath: workspace, ticketId, workerId: `spec_${suffix}`, role: 'specialist', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId, leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: `spec_${suffix}`, targetStatus: 'IN_QA', dataRoot });
        const qa = ticketClaim({ workspacePath: workspace, ticketId, workerId: `qa_${suffix}`, role: 'qa', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId, leaseId: (qa.lease as { leaseId: string }).leaseId, workerId: `qa_${suffix}`, targetStatus: 'ACCEPTED', dataRoot });
        const ic = ticketClaim({ workspacePath: workspace, ticketId, workerId: `int_${suffix}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId, leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${suffix}`, targetStatus: 'INTEGRATED', dataRoot });
      };

      completeTicket('T-1', '1');
      completeTicket('T-2', '2');

      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-ev-1',
          changedFiles: ['src/app.ts', 'src/styles.css', 'test/app.test.ts'],
          environment: 'local'
        },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_ev_1',
          manifestToken: tok1,
          revisionId: 'rev-ev-1',
          summary: 'Initial suite passed',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maint_ev',
          manifestToken: tok1,
          revisionId: 'rev-ev-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [],
          evidenceFiles: ['src/app.ts', 'src/styles.css', 'test/app.test.ts', externalEvidenceFile]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge_ev',
          manifestToken: tok1,
          revisionId: 'rev-ev-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [],
          evidenceFiles: ['src/styles.css', 'src/other.css']
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_ev_1',
          manifestToken: tok1,
          revisionId: 'rev-ev-1',
          surface: 'Desktop browser',
          applicable: true,
          rubric: { ...PASS_RUBRIC, typographyContrast: false },
          findings: ['Low contrast on --fg token']
        },
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-2',
        workerId: 'vis_ev_1',
        targetStatus: 'REOPENED',
        summary: 'Raise --fg contrast to AA',
        evidence: 'Measured 3.1:1 contrast on light surface',
        issueId: 'contrast-fg',
        failureSignature: 'fg_contrast_low',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });

      return {
        workspace,
        dataRoot,
        externalEvidenceFile,
        completeTicket,
        cleanup: () => {
          fs.rmSync(externalNotesDir, { recursive: true, force: true });
          env.cleanup();
        }
      };
    };

    const passCase = setupCarriedOverUiProject('sn-carry-ev-pass-');
    try {
      const { workspace, dataRoot, externalEvidenceFile, completeTicket } = passCase;
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #18181b; }\n');
      completeTicket('T-2', '3');

      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-ev-2',
          changedFiles: ['src/styles.css'],
          environment: 'local'
        },
        dataRoot
      });
      const mf2Audit = mf2.carryoverAudit as {
        changedWorkspacePaths: string[];
        nonVisualChangedPaths: string[];
        outOfScopePaths: string[];
        carryoverRevoked: boolean;
      };
      assert.equal(mf2Audit.carryoverRevoked, false);
      assert.deepEqual(mf2Audit.changedWorkspacePaths, ['src/styles.css']);
      assert.deepEqual(mf2Audit.nonVisualChangedPaths, []);
      assert.deepEqual(mf2Audit.outOfScopePaths, []);

      fs.writeFileSync(path.join(workspace, 'test', 'app.test.ts'), 'export const ok = true;\nexport const contrast = 17.7;\n');
      const mf2Refresh = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-ev-2',
          changedFiles: ['src/styles.css', 'test/app.test.ts'],
          environment: 'local'
        },
        dataRoot
      });
      const tok2 = mf2Refresh.manifestToken as string;
      const refreshAudit = mf2Refresh.carryoverAudit as {
        changedWorkspacePaths: string[];
        carryoverRevoked: boolean;
      };
      assert.equal(refreshAudit.carryoverRevoked, false);
      assert.deepEqual(refreshAudit.changedWorkspacePaths, ['src/styles.css', 'test/app.test.ts']);

      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_ev_2',
          manifestToken: tok2,
          revisionId: 'rev-ev-2',
          summary: 'Contrast regression suite passed',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_ev_2',
          manifestToken: tok2,
          revisionId: 'rev-ev-2',
          surface: 'Desktop browser',
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        },
        dataRoot
      });

      const verified = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(verified.verdict, 'VERIFIED');
      assert.deepEqual(verified.unmetConditions, []);
      const status = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        verification: { maintainerReviewRecorded: boolean; edgeCasesReviewRecorded: boolean; currentlyVerified: boolean };
      };
      assert.equal(status.verification.currentlyVerified, true);
      assert.equal(status.verification.maintainerReviewRecorded, true);
      assert.equal(status.verification.edgeCasesReviewRecorded, true);

      const receiptRes = deliveryReceipt({ workspacePath: workspace, format: 'json', dataRoot }) as {
        receipt: { checks: Array<{ id: string; status: string; summary: string }> };
      };
      const maintCheck = receiptRes.receipt.checks.find((c) => c.id === 'maintainer_review');
      const edgeCheck = receiptRes.receipt.checks.find((c) => c.id === 'edge_cases_review');
      assert.equal(maintCheck?.status, 'pass');
      assert.equal(edgeCheck?.status, 'pass');
      assert.match(maintCheck?.summary ?? '', /carried over across pure visual diff/);
      assert.match(edgeCheck?.summary ?? '', /carried over across pure visual diff/);

      fs.writeFileSync(externalEvidenceFile, 'tampered external audit\n');
      const extTamperEval = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(extTamperEval.verdict, 'OPEN');
      assert.ok(
        (extTamperEval.unmetConditions as string[]).some((c) =>
          c.includes('Referenced maintainer review evidence file(s) changed or are missing')
        )
      );
      fs.writeFileSync(externalEvidenceFile, 'initial audit snapshot\n');

      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #999999; }\n');
      const postManifestTamper = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(postManifestTamper.verdict, 'OPEN');
      const postTamperConditions = postManifestTamper.unmetConditions as string[];
      assert.ok(postTamperConditions.some((c) => c.includes('Workspace content digest no longer matches')));
      assert.ok(
        postTamperConditions.some((c) =>
          c.includes('Referenced maintainer review evidence file(s) changed or are missing: src/styles.css')
        )
      );
      assert.ok(
        postTamperConditions.some((c) =>
          c.includes('Referenced edge_cases review evidence file(s) changed or are missing: src/styles.css')
        )
      );
    } finally {
      passCase.cleanup();
    }

    const deletedCase = setupCarriedOverUiProject('sn-carry-ev-del-');
    try {
      const { workspace, dataRoot, completeTicket } = deletedCase;
      fs.unlinkSync(path.join(workspace, 'src', 'styles.css'));
      completeTicket('T-2', '3');

      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-ev-del-2',
          changedFiles: ['src/styles.css'],
          environment: 'local'
        },
        dataRoot
      });
      const tok2 = mf2.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_ev_2',
          manifestToken: tok2,
          revisionId: 'rev-ev-del-2',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01', 'REQ-02'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_ev_2',
          manifestToken: tok2,
          revisionId: 'rev-ev-del-2',
          surface: 'Desktop browser',
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        },
        dataRoot
      });

      const deletedEval = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(deletedEval.verdict, 'OPEN');
      const deletedConditions = deletedEval.unmetConditions as string[];
      assert.ok(
        deletedConditions.some((c) =>
          c.includes('Referenced maintainer review evidence file(s) changed or are missing: src/styles.css')
        )
      );
      assert.ok(
        deletedConditions.some((c) =>
          c.includes('Referenced edge_cases review evidence file(s) changed or are missing: src/styles.css')
        )
      );
    } finally {
      deletedCase.cleanup();
    }

    const nonVisualCase = setupCarriedOverUiProject('sn-carry-ev-nonvis-');
    try {
      const { workspace, dataRoot, completeTicket } = nonVisualCase;
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #18181b; }\n');
      fs.writeFileSync(path.join(workspace, 'src', 'app.ts'), 'export const renderApp = () => "changed";\n');
      completeTicket('T-2', '3');

      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-ev-nonvis-2',
          changedFiles: ['src/styles.css', 'src/app.ts'],
          environment: 'local'
        },
        dataRoot
      });
      const audit = mf2.carryoverAudit as {
        carryoverRevoked: boolean;
        nonVisualChangedPaths: string[];
        outOfScopePaths: string[];
      };
      assert.equal(audit.carryoverRevoked, true);
      assert.ok(audit.nonVisualChangedPaths.includes('src/app.ts'));
      assert.ok(audit.outOfScopePaths.includes('src/app.ts'));

      const revokedEval = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(revokedEval.verdict, 'OPEN');
      const unmet = (revokedEval.unmetConditions as string[]).join(' ');
      assert.match(unmet, /maintainer/i);
      assert.match(unmet, /edge_cases/i);
    } finally {
      nonVisualCase.cleanup();
    }
  });

  it('rejects symlink and directory replacement of carried-over evidence files while handling symlinked workspace aliases and non-Git focused combined carryover', () => {
    const setupSingleTicketUi = (options: {
      prefix: string;
      git: boolean;
      workflowMode: 'full' | 'focused';
      evidenceFilesFn: (ctx: { workspace: string; aliasWorkspace: string; externalDir: string }) => string[];
    }) => {
      const env = makeTempDirs(options.prefix);
      const { workspace, dataRoot } = env;
      const aliasRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${options.prefix}alias-`));
      const aliasWorkspace = path.join(aliasRoot, 'ws-link');
      fs.symlinkSync(workspace, aliasWorkspace);
      const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), `${options.prefix}ext-`));

      if (options.git) {
        initGitRepo(workspace, 'main');
      }
      fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'test'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'src', 'app.js'), 'export const render = () => "ok";\n');
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #767676; }\n');
      fs.writeFileSync(path.join(workspace, 'test', 'app.test.js'), 'export const ok = true;\n');
      if (options.git) {
        commitAll(workspace, 'initial');
      }

      const init = projectInit({
        workspacePath: aliasWorkspace,
        originalRequest: 'Polish UI contrast',
        assignmentType: 'full_build',
        workflowMode: options.workflowMode,
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Accessible UI', acceptanceCriteria: ['Contrast >= 4.5:1'] }],
        dataRoot
      });
      const recordPaths = init.recordPaths as { previewsDir: string };
      let previewLocation = 'inline://chat';
      let previewKind: 'interactive_ui' | 'nonvisual_demo' = 'nonvisual_demo';
      if (options.workflowMode === 'full') {
        previewLocation = path.join(recordPaths.previewsDir, 'preview.html');
        previewKind = 'interactive_ui';
        fs.writeFileSync(previewLocation, '<!doctype html><html><body>Isolated Preview — Simulated Data</body></html>\n');
        planSubmit({
          workspacePath: workspace,
          slot: 'A',
          workerId: 'pa_sym',
          title: 'Token sheet',
          summary: 'Direct CSS tokens',
          architecture: 'src/app.js + src/styles.css',
          tradeOffs: ['Simple'],
          risks: ['None'],
          dependencies: [],
          dataRoot
        });
        planSubmit({
          workspacePath: workspace,
          slot: 'B',
          workerId: 'pb_sym',
          title: 'Layered sheet',
          summary: 'Layered tokens',
          architecture: 'src/app.js + src/styles.css',
          tradeOffs: ['Layered'],
          risks: ['None'],
          dependencies: [],
          dataRoot
        });
        planFinalize({
          workspacePath: workspace,
          action: 'record_review',
          reviewerWorkerId: 'critic_sym',
          decision: 'select_A',
          selectedTitle: 'Token sheet',
          selectedArchitecture: 'src/app.js + src/styles.css',
          rationale: 'Direct',
          criteriaAssessment: { simplicity: 'high' },
          dataRoot
        });
      } else {
        planFinalize({
          workspacePath: workspace,
          action: 'record_review',
          reviewerWorkerId: 'orchestrator',
          decision: 'single_plan',
          selectedTitle: 'Contrast fix',
          selectedArchitecture: 'src/styles.css',
          rationale: 'Focused fix',
          dataRoot
        });
      }
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'UI module',
            description: 'Build UI and CSS',
            discipline: 'frontend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/app.js', 'src/styles.css'],
            acceptanceCriteria: ['Contrast >= 4.5:1']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'UI module',
        exclusions: [],
        risks: [],
        preview: {
          kind: previewKind,
          location: previewLocation,
          summary: 'Preview',
          journeys: ['Inspect UI'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath: workspace, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const finishOneTicket = (suffix: string) => {
        const sp = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: `sp_${suffix}`, role: 'specialist', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: `sp_${suffix}`, targetStatus: 'IN_QA', dataRoot });
        const ic = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: `int_${suffix}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${suffix}`, targetStatus: 'INTEGRATED', dataRoot });
      };

      finishOneTicket('1');
      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-1', changedFiles: ['src/app.js', 'src/styles.css'], environment: 'local' },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_1',
          manifestToken: tok1,
          revisionId: 'rev-1',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      const evidenceFiles = options.evidenceFilesFn({ workspace, aliasWorkspace, externalDir });
      if (options.workflowMode === 'focused') {
        verifyDelivery({
          workspacePath: aliasWorkspace,
          action: 'record_review',
          review: {
            reviewType: 'combined',
            reviewerWorkerId: 'rev_comb_1',
            manifestToken: tok1,
            revisionId: 'rev-1',
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: [],
            evidenceFiles
          },
          dataRoot
        });
      } else {
        verifyDelivery({
          workspacePath: aliasWorkspace,
          action: 'record_review',
          review: {
            reviewType: 'maintainer',
            reviewerWorkerId: 'rev_maint_1',
            manifestToken: tok1,
            revisionId: 'rev-1',
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: [],
            evidenceFiles
          },
          dataRoot
        });
        verifyDelivery({
          workspacePath: aliasWorkspace,
          action: 'record_review',
          review: {
            reviewType: 'edge_cases',
            reviewerWorkerId: 'rev_edge_1',
            manifestToken: tok1,
            revisionId: 'rev-1',
            verdict: 'approve',
            productFidelityChecked: true,
            engineeringEconomyChecked: true,
            usabilityChecked: true,
            findings: [],
            evidenceFiles
          },
          dataRoot
        });
      }
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_1',
          manifestToken: tok1,
          revisionId: 'rev-1',
          surface: 'Desktop browser',
          applicable: true,
          rubric: { ...PASS_RUBRIC, typographyContrast: false },
          findings: ['Contrast too low']
        },
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'vis_1',
        targetStatus: 'REOPENED',
        summary: 'Raise contrast',
        evidence: 'Measured 3.2:1',
        issueId: 'contrast',
        failureSignature: 'contrast_low',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });

      return {
        workspace,
        aliasWorkspace,
        externalDir,
        dataRoot,
        finishOneTicket,
        cleanup: () => {
          fs.rmSync(aliasRoot, { recursive: true, force: true });
          fs.rmSync(externalDir, { recursive: true, force: true });
          env.cleanup();
        }
      };
    };

    const completeSecondWave = (workspace: string, dataRoot: string, finishOneTicket: (suffix: string) => void) => {
      finishOneTicket('2');
      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-2', changedFiles: ['src/styles.css'], environment: 'local' },
        dataRoot
      });
      const tok2 = mf2.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_2',
          manifestToken: tok2,
          revisionId: 'rev-2',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_2',
          manifestToken: tok2,
          revisionId: 'rev-2',
          surface: 'Desktop browser',
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        },
        dataRoot
      });
      return verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
    };

    const internalSymlinkCase = setupSingleTicketUi({
      prefix: 'sn-carry-intsym-',
      git: true,
      workflowMode: 'full',
      evidenceFilesFn: () => ['src/styles.css']
    });
    try {
      const { workspace, dataRoot, finishOneTicket } = internalSymlinkCase;
      fs.unlinkSync(path.join(workspace, 'src', 'styles.css'));
      fs.symlinkSync('app.js', path.join(workspace, 'src', 'styles.css'));
      const evalRes = completeSecondWave(workspace, dataRoot, finishOneTicket);
      assert.equal(evalRes.verdict, 'OPEN');
      const unmet = evalRes.unmetConditions as string[];
      assert.ok(unmet.some((c) => c.includes('Referenced maintainer review evidence file(s) changed or are missing: src/styles.css')));
      assert.ok(unmet.some((c) => c.includes('Referenced edge_cases review evidence file(s) changed or are missing: src/styles.css')));
    } finally {
      internalSymlinkCase.cleanup();
    }

    const escapingSymlinkCase = setupSingleTicketUi({
      prefix: 'sn-carry-extsym-',
      git: true,
      workflowMode: 'full',
      evidenceFilesFn: () => ['src/styles.css']
    });
    try {
      const { workspace, externalDir, dataRoot, finishOneTicket } = escapingSymlinkCase;
      const extCss = path.join(externalDir, 'outside.css');
      fs.writeFileSync(extCss, ':root { --fg: #18181b; }\n');
      fs.unlinkSync(path.join(workspace, 'src', 'styles.css'));
      fs.symlinkSync(extCss, path.join(workspace, 'src', 'styles.css'));
      const evalRes = completeSecondWave(workspace, dataRoot, finishOneTicket);
      assert.equal(evalRes.verdict, 'OPEN');
      assert.ok(
        (evalRes.unmetConditions as string[]).some((c) =>
          c.includes('Referenced maintainer review evidence file(s) changed or are missing: src/styles.css')
        )
      );
    } finally {
      escapingSymlinkCase.cleanup();
    }

    const dirReplaceCase = setupSingleTicketUi({
      prefix: 'sn-carry-dirrep-',
      git: true,
      workflowMode: 'full',
      evidenceFilesFn: () => ['src/styles.css']
    });
    try {
      const { workspace, dataRoot, finishOneTicket } = dirReplaceCase;
      fs.unlinkSync(path.join(workspace, 'src', 'styles.css'));
      fs.mkdirSync(path.join(workspace, 'src', 'styles.css'));
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css', 'nested.css'), 'body {}\n');
      const evalRes = completeSecondWave(workspace, dataRoot, finishOneTicket);
      assert.equal(evalRes.verdict, 'OPEN');
      assert.ok(
        (evalRes.unmetConditions as string[]).some((c) =>
          c.includes('Referenced maintainer review evidence file(s) changed or are missing: src/styles.css')
        )
      );
    } finally {
      dirReplaceCase.cleanup();
    }

    const aliasPathCase = setupSingleTicketUi({
      prefix: 'sn-carry-alias-',
      git: true,
      workflowMode: 'full',
      evidenceFilesFn: ({ aliasWorkspace }) => [path.join(aliasWorkspace, 'src', 'styles.css')]
    });
    try {
      const { workspace, aliasWorkspace, dataRoot, finishOneTicket } = aliasPathCase;
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #18181b; }\n');
      const evalRes = completeSecondWave(aliasWorkspace, dataRoot, finishOneTicket);
      assert.equal(evalRes.verdict, 'VERIFIED');
      assert.deepEqual(evalRes.unmetConditions, []);
    } finally {
      aliasPathCase.cleanup();
    }

    const externalFileSymlinkCase = setupSingleTicketUi({
      prefix: 'sn-carry-extlink-',
      git: true,
      workflowMode: 'full',
      evidenceFilesFn: ({ workspace, externalDir }) => {
        const extLink = path.join(externalDir, 'styles-link.css');
        fs.symlinkSync(path.join(workspace, 'src', 'styles.css'), extLink);
        return [extLink];
      }
    });
    try {
      const { workspace, dataRoot, finishOneTicket } = externalFileSymlinkCase;
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #18181b; }\n');
      const evalRes = completeSecondWave(workspace, dataRoot, finishOneTicket);
      assert.equal(evalRes.verdict, 'OPEN');
      assert.ok(
        (evalRes.unmetConditions as string[]).some((c) =>
          c.includes('Referenced maintainer review evidence file(s) changed or are missing')
        )
      );
    } finally {
      externalFileSymlinkCase.cleanup();
    }

    const nonGitFocusedCase = setupSingleTicketUi({
      prefix: 'sn-carry-nongit-',
      git: false,
      workflowMode: 'focused',
      evidenceFilesFn: () => ['./src/styles.css', 'src/../src/app.js']
    });
    try {
      const { workspace, dataRoot, finishOneTicket } = nonGitFocusedCase;
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #18181b; }\n');
      finishOneTicket('2');
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-2', changedFiles: ['src/styles.css'], environment: 'local' },
        dataRoot
      });
      fs.writeFileSync(path.join(workspace, 'test', 'app.test.js'), 'export const ok = true;\nexport const checked = 2;\n');
      const mf2Refresh = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-2', changedFiles: ['src/styles.css', 'test/app.test.js'], environment: 'local' },
        dataRoot
      });
      const tok2 = mf2Refresh.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_2',
          manifestToken: tok2,
          revisionId: 'rev-2',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_2',
          manifestToken: tok2,
          revisionId: 'rev-2',
          surface: 'Desktop browser',
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        },
        dataRoot
      });

      const evalRes = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(evalRes.verdict, 'VERIFIED');
      assert.deepEqual(evalRes.unmetConditions, []);

      const statusAfterVerify = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        verification: { maintainerReviewRecorded: boolean; edgeCasesReviewRecorded: boolean; currentlyVerified: boolean };
      };
      assert.equal(statusAfterVerify.verification.currentlyVerified, true);
      assert.equal(statusAfterVerify.verification.maintainerReviewRecorded, true);
      assert.equal(statusAfterVerify.verification.edgeCasesReviewRecorded, true);

      fs.writeFileSync(path.join(workspace, 'src', 'app.js'), 'export const render = () => "tampered";\n');
      const statusAfterTamper = projectStatus({ workspacePath: workspace, dataRoot }).status as {
        verification: { maintainerReviewRecorded: boolean; edgeCasesReviewRecorded: boolean; currentlyVerified: boolean };
      };
      assert.equal(statusAfterTamper.verification.currentlyVerified, false);
      assert.equal(statusAfterTamper.verification.maintainerReviewRecorded, false);
      assert.equal(statusAfterTamper.verification.edgeCasesReviewRecorded, false);
    } finally {
      nonGitFocusedCase.cleanup();
    }
  });

  it('exempts validated gitignored pure-visual artifacts for carried-over reviews and pure test files for carried-over visual QA while still rejecting artifact/screenshot tampering', () => {
    const artifactCase = makeTempDirs('sn-carry-art-ev-');
    try {
      const { workspace, dataRoot } = artifactCase;
      initGitRepo(workspace, 'main');
      fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'test'), { recursive: true });
      fs.writeFileSync(path.join(workspace, '.gitignore'), 'dist/\n');
      fs.writeFileSync(path.join(workspace, 'src', 'app.ts'), 'export const render = () => "ok";\n');
      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #666666; }\n');
      fs.writeFileSync(path.join(workspace, 'dist', 'styles.css'), ':root { --fg: #666666; }\n');
      fs.writeFileSync(path.join(workspace, 'test', 'app.test.ts'), 'export const ok = true;\n');
      commitAll(workspace, 'initial');

      projectInit({
        workspacePath: workspace,
        originalRequest: 'Polish stylesheet contrast',
        assignmentType: 'full_build',
        workflowMode: 'focused',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Meet AA contrast', acceptanceCriteria: ['Contrast >= 4.5:1'] }],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'orchestrator',
        decision: 'single_plan',
        selectedTitle: 'Contrast tokens',
        selectedArchitecture: 'src/styles.css -> dist/styles.css',
        rationale: 'Direct',
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'UI theme styles',
            description: 'Update theme stylesheet and compiled CSS artifact',
            discipline: 'frontend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/app.ts', 'src/styles.css', 'dist/styles.css'],
            acceptanceCriteria: ['Contrast >= 4.5:1']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'Theme contrast update',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'nonvisual_demo',
          location: 'inline://chat',
          summary: 'Contrast check',
          journeys: ['Inspect contrast'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath: workspace, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const finish = (suffix: string) => {
        const sp = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: `sp_${suffix}`, role: 'specialist', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: `sp_${suffix}`, targetStatus: 'IN_QA', dataRoot });
        const ic = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: `int_${suffix}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${suffix}`, targetStatus: 'INTEGRATED', dataRoot });
      };

      finish('1');
      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-art-1',
          changedFiles: ['src/app.ts', 'src/styles.css'],
          artifactPaths: ['dist/styles.css'],
          environment: 'local'
        },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_art_1',
          manifestToken: tok1,
          revisionId: 'rev-art-1',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'combined',
          reviewerWorkerId: 'rev_art_1',
          manifestToken: tok1,
          revisionId: 'rev-art-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [],
          evidenceFiles: ['src/app.ts', 'dist/styles.css']
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_art_1',
          manifestToken: tok1,
          revisionId: 'rev-art-1',
          surface: 'Desktop browser',
          applicable: true,
          rubric: { ...PASS_RUBRIC, typographyContrast: false },
          findings: ['Low contrast']
        },
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'vis_art_1',
        targetStatus: 'REOPENED',
        summary: 'Raise contrast in CSS artifact',
        evidence: 'Measured 3.1:1',
        issueId: 'art-contrast',
        failureSignature: 'art_contrast_low',
        reopenScope: 'targeted',
        invalidateGates: ['visual_qa'],
        dataRoot
      });

      fs.writeFileSync(path.join(workspace, 'src', 'styles.css'), ':root { --fg: #18181b; }\n');
      fs.writeFileSync(path.join(workspace, 'dist', 'styles.css'), ':root { --fg: #18181b; }\n');
      finish('2');
      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-art-2',
          changedFiles: ['src/styles.css'],
          environment: 'local'
        },
        dataRoot
      });
      const mf2Audit = mf2.carryoverAudit as {
        changedWorkspacePaths: string[];
        changedArtifactPaths: string[];
        carryoverRevoked: boolean;
      };
      assert.equal(mf2Audit.carryoverRevoked, false);
      assert.deepEqual(mf2Audit.changedWorkspacePaths, ['src/styles.css']);
      assert.deepEqual(mf2Audit.changedArtifactPaths, ['dist/styles.css']);

      fs.writeFileSync(path.join(workspace, 'test', 'app.test.ts'), 'export const ok = true;\nexport const checked = 2;\n');
      const mf2Refresh = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: {
          revisionId: 'rev-art-2',
          changedFiles: ['src/styles.css', 'test/app.test.ts'],
          environment: 'local'
        },
        dataRoot
      });
      const tok2 = mf2Refresh.manifestToken as string;
      const refreshAudit = mf2Refresh.carryoverAudit as {
        changedWorkspacePaths: string[];
        changedArtifactPaths: string[];
        carryoverRevoked: boolean;
      };
      assert.equal(refreshAudit.carryoverRevoked, false);
      assert.deepEqual(refreshAudit.changedArtifactPaths, ['dist/styles.css']);

      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_art_2',
          manifestToken: tok2,
          revisionId: 'rev-art-2',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_art_2',
          manifestToken: tok2,
          revisionId: 'rev-art-2',
          surface: 'Desktop browser',
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: []
        },
        dataRoot
      });

      const verified = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(verified.verdict, 'VERIFIED');
      assert.deepEqual(verified.unmetConditions, []);

      fs.writeFileSync(path.join(workspace, 'dist', 'styles.css'), ':root { --fg: #999999; }\n');
      const tampered = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(tampered.verdict, 'OPEN');
      assert.ok(
        (tampered.unmetConditions as string[]).some((c) =>
          c.includes('Referenced maintainer review evidence file(s) changed or are missing: dist/styles.css')
        )
      );
    } finally {
      artifactCase.cleanup();
    }

    const visualCarryCase = makeTempDirs('sn-carry-vis-ev-');
    try {
      const { workspace, dataRoot } = visualCarryCase;
      initGitRepo(workspace, 'main');
      fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'test'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'src', 'app.ts'), 'export const render = () => "ok";\n');
      fs.writeFileSync(path.join(workspace, 'test', 'app.test.ts'), 'export const ok = true;\n');
      commitAll(workspace, 'initial');

      const init = projectInit({
        workspacePath: workspace,
        originalRequest: 'Build UI with test-only targeted reopen',
        assignmentType: 'full_build',
        workflowMode: 'full',
        hasUi: true,
        initialRequirements: [{ id: 'REQ-01', text: 'Render UI', acceptanceCriteria: ['App renders cleanly'] }],
        dataRoot
      });
      const recordPaths = init.recordPaths as { previewsDir: string; visualQaDir: string };
      const previewFile = path.join(recordPaths.previewsDir, 'preview.html');
      fs.writeFileSync(previewFile, '<!doctype html><html><body>Isolated Preview — Simulated Data</body></html>\n');
      const screenshotFile = path.join(recordPaths.visualQaDir, 'desktop.png');
      fs.writeFileSync(screenshotFile, 'png-bytes-v1');

      planSubmit({
        workspacePath: workspace,
        slot: 'A',
        workerId: 'pa_visc',
        title: 'Direct renderer',
        summary: 'Single module UI',
        architecture: 'src/app.ts',
        tradeOffs: ['Simple'],
        risks: ['None'],
        dependencies: [],
        dataRoot
      });
      planSubmit({
        workspacePath: workspace,
        slot: 'B',
        workerId: 'pb_visc',
        title: 'Layered renderer',
        summary: 'Layered UI',
        architecture: 'src/app.ts',
        tradeOffs: ['Layered'],
        risks: ['None'],
        dependencies: [],
        dataRoot
      });
      planFinalize({
        workspacePath: workspace,
        action: 'record_review',
        reviewerWorkerId: 'critic_visc',
        decision: 'select_A',
        selectedTitle: 'Direct renderer',
        selectedArchitecture: 'src/app.ts',
        rationale: 'Direct',
        criteriaAssessment: { simplicity: 'high' },
        dataRoot
      });
      ticketUpsert({
        workspacePath: workspace,
        tickets: [
          {
            id: 'T-1',
            title: 'App UI',
            description: 'Render UI',
            discipline: 'frontend',
            requirementIds: ['REQ-01'],
            ownedPaths: ['src/app.ts'],
            acceptanceCriteria: ['App renders cleanly']
          }
        ],
        dataRoot
      });
      const prop = proposalCreate({
        workspacePath: workspace,
        scopeSummary: 'App UI',
        exclusions: [],
        risks: [],
        preview: {
          kind: 'interactive_ui',
          location: previewFile,
          summary: 'UI preview',
          journeys: ['Render UI'],
          simulationsLabeled: true,
          isolatedFromProduction: true
        },
        dataRoot
      });
      proposalApprove({ workspacePath: workspace, proposalHash: prop.proposalHash as string, approved: true, dataRoot });

      const finish = (suffix: string) => {
        const sp = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: `sp_${suffix}`, role: 'specialist', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (sp.lease as { leaseId: string }).leaseId, workerId: `sp_${suffix}`, targetStatus: 'IN_QA', dataRoot });
        const ic = ticketClaim({ workspacePath: workspace, ticketId: 'T-1', workerId: `int_${suffix}`, role: 'integrator', dataRoot });
        ticketTransition({ workspacePath: workspace, ticketId: 'T-1', leaseId: (ic.lease as { leaseId: string }).leaseId, workerId: `int_${suffix}`, targetStatus: 'INTEGRATED', dataRoot });
      };

      finish('1');
      const mf1 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-vc-1', changedFiles: ['src/app.ts', 'test/app.test.ts'], environment: 'local' },
        dataRoot
      });
      const tok1 = mf1.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_vc_1',
          manifestToken: tok1,
          revisionId: 'rev-vc-1',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maint_vc_1',
          manifestToken: tok1,
          revisionId: 'rev-vc-1',
          verdict: 'block',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [{ severity: 'blocking', summary: 'Strengthen regression test', evidence: 'Add assertions in test/app.test.ts', resolved: false }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'edge_cases',
          reviewerWorkerId: 'rev_edge_vc_1',
          manifestToken: tok1,
          revisionId: 'rev-vc-1',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: [],
          evidenceFiles: ['test/app.test.ts']
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_visual_qa',
        visualQa: {
          reviewerWorkerId: 'vis_vc_1',
          manifestToken: tok1,
          revisionId: 'rev-vc-1',
          surface: 'Desktop browser',
          applicable: true,
          rubric: PASS_RUBRIC,
          findings: [],
          evidenceFiles: [screenshotFile, 'test/app.test.ts']
        },
        dataRoot
      });
      ticketTransition({
        workspacePath: workspace,
        ticketId: 'T-1',
        workerId: 'rev_maint_vc_1',
        targetStatus: 'REOPENED',
        summary: 'Add stronger regression test',
        evidence: 'Missing edge-case assertion in test/app.test.ts',
        issueId: 'test-strength',
        failureSignature: 'test_strength',
        reopenScope: 'targeted',
        invalidateGates: ['maintainer'],
        dataRoot
      });

      fs.writeFileSync(path.join(workspace, 'test', 'app.test.ts'), 'export const ok = true;\nexport const strong = true;\n');
      finish('2');
      const mf2 = verifyDelivery({
        workspacePath: workspace,
        action: 'record_manifest',
        manifest: { revisionId: 'rev-vc-2', changedFiles: ['test/app.test.ts'], environment: 'local' },
        dataRoot
      });
      const tok2 = mf2.manifestToken as string;
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_tests',
        tests: {
          testerWorkerId: 'tester_vc_2',
          manifestToken: tok2,
          revisionId: 'rev-vc-2',
          summary: 'ok',
          suites: [{ name: 'UI E2E', kind: 'e2e', requirementIds: ['REQ-01'], passed: true, details: 'ok' }]
        },
        dataRoot
      });
      verifyDelivery({
        workspacePath: workspace,
        action: 'record_review',
        review: {
          reviewType: 'maintainer',
          reviewerWorkerId: 'rev_maint_vc_2',
          manifestToken: tok2,
          revisionId: 'rev-vc-2',
          verdict: 'approve',
          productFidelityChecked: true,
          engineeringEconomyChecked: true,
          usabilityChecked: true,
          findings: []
        },
        dataRoot
      });

      const verified = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(verified.verdict, 'VERIFIED');
      assert.deepEqual(verified.unmetConditions, []);

      fs.writeFileSync(screenshotFile, 'tampered-png-bytes');
      const shotTamper = verifyDelivery({ workspacePath: workspace, action: 'evaluate', dataRoot });
      assert.equal(shotTamper.verdict, 'OPEN');
      assert.ok(
        (shotTamper.unmetConditions as string[]).some((c) =>
          c.includes('Referenced visual QA evidence file(s) changed or are missing')
        )
      );
    } finally {
      visualCarryCase.cleanup();
    }
  });
});
