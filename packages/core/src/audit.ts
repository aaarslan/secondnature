import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { consistentTestCounts, passingTestCounts, TestCounts } from './evidence.js';
import {
  collectChangedDiffDetails,
  isPathInsideDir,
  normalizeRepoPath,
  resolveRealOrNormalized,
  sha256Hex
} from './hygiene.js';
import { ProjectPaths } from './storage.js';
import {
  AntiRewardHackingReport,
  AuditWaiver,
  BrowserFacts,
  BrowserHostSurface,
  DeliveryManifest,
  GitBaseline,
  ParsedTestReceipt,
  RewardHackingFinding,
  SecondnatureError,
  TestReceiptFormat
} from './types.js';

export interface ParseTestReceiptInput {
  format?: TestReceiptFormat;
  command: string;
  exitCode: number;
  rawOutput?: string;
  outputFile?: string;
}

export interface ParseTestReceiptResult {
  parsedReceipt: ParsedTestReceipt;
  evidenceFilePaths: string[];
}

interface ReportCounts extends TestCounts {
  complete: boolean;
}

function emptyCounts(): TestCounts {
  return { totalTests: 0, passedTests: 0, failedTests: 0, skippedTests: 0 };
}

function parseTapCounts(text: string): ReportCounts & { isNodeTestTap: boolean } {
  const summary: Record<string, number> = {};
  const points = emptyCounts();
  const root = { indent: 0, seen: 0, plan: undefined as number | undefined };
  const levels = [root];
  let complete = true;
  let suites = 0;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const counter = root.plan === root.seen && /^#\s+(tests|suites|pass|fail|cancelled|skip|skipped|todo)\s+(\S+)\s*$/.exec(line);
    if (counter) {
      const key = counter[1]!;
      const value = counter[2]!;
      if (summary[key] !== undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) complete = false;
      summary[key] = Number(value);
      continue;
    }
    if (/^\s*Bail out!/i.test(line)) complete = false;
    const event = /^(\s*)(?:1\.\.(\d+)\s*(?:#.*)?$|(not )?ok(?:\s+(\d+)\b)?(?:\s|$))/.exec(line);
    if (!event) continue;
    const [, padding, plan, failure, index] = event;
    const indent = padding!.length;
    const parent = levels.at(-1)!.indent > indent;
    if (parent) {
      const child = levels.pop()!;
      if (child.seen !== child.plan || plan !== undefined || levels.at(-1)!.indent > indent) complete = false;
    }
    if (levels.at(-1)!.indent < indent) levels.push({ indent, seen: 0, plan: undefined });
    const level = levels.at(-1)!;
    if (plan !== undefined) {
      if (level.plan !== undefined || (level.seen > 0 && level.seen !== Number(plan))) complete = false;
      level.plan = Number(plan);
      continue;
    }
    level.seen++;
    if (index !== undefined && Number(index) !== level.seen) complete = false;
    let isSuite = parent;
    const detailIndent = padding + '  ';
    if (lines[i + 1] === detailIndent + '---') {
      i += 2;
      while (i < lines.length && lines[i] !== detailIndent + '...') {
        const detail = lines[i]!;
        if (detail === detailIndent + "type: 'suite'") isSuite = true;
        if (detail === detailIndent + "type: 'test'") isSuite = false;
        if (detail && !detail.startsWith(detailIndent)) complete = false;
        i++;
      }
      if (i === lines.length) complete = false;
    }
    const skipped = /(?<!\\)#\s*(?:SKIP|TODO)\b/i.test(line);
    if (isSuite) {
      suites++;
      if (failure && !skipped) complete = false;
      continue;
    }
    points.totalTests++;
    if (skipped) points.skippedTests++;
    else if (failure) points.failedTests++;
    else points.passedTests++;
  }
  if (levels.length !== 1 || root.plan !== root.seen) complete = false;
  const tape = summary.tests !== undefined && summary.fail === undefined && lines.at(-1) === '# ok';
  const isNodeTestTap = !tape && Object.keys(summary).length > 0;
  if (tape) {
    complete = complete && summary.suites === undefined && summary.cancelled === undefined && summary.skipped === undefined &&
      summary.tests === points.totalTests && summary.pass === points.totalTests && points.failedTests === 0 &&
      (summary.skip ?? 0) + (summary.todo ?? 0) === points.skippedTests;
  } else if (isNodeTestTap) {
    complete = complete && summary.skip === undefined && !summary.cancelled && (summary.suites ?? 0) === suites &&
      summary.tests === points.totalTests && summary.pass === points.passedTests &&
      summary.fail === points.failedTests && (summary.skipped ?? 0) + (summary.todo ?? 0) === points.skippedTests;
  }
  return { ...points, complete, isNodeTestTap };
}

function parseJunitCounts(text: string): ReportCounts {
  const { SaxesParser } = createRequire(import.meta.url)('saxes') as typeof import('saxes');
  const parser = new SaxesParser();
  const newSuite = () => ({ totals: emptyCounts(), children: 0, failedChildren: 0, skippedChildren: 0 });
  const root = newSuite();
  const suites = [root];
  let current = root;
  let suiteElements = 0;
  let emptySuites = 0;
  let summary: Record<string, number> | undefined;
  let test: 'passedTests' | 'failedTests' | 'skippedTests' | undefined;
  let complete = true;
  parser.on('doctype', () => { throw new Error('Document type declarations are not supported.'); });
  parser.on('comment', comment => {
    if (suites.length !== 2 || test) return;
    const counter = /^(tests|suites|pass|fail|cancelled|skipped|todo)\s+(\d+)$/.exec(comment.trim());
    if (!counter) return;
    const key = counter[1]!;
    if (key === 'tests') summary = {};
    if (!summary) return;
    const value = Number(counter[2]);
    if (summary[key] !== undefined || !Number.isSafeInteger(value)) complete = false;
    summary[key] = value;
  });
  parser.on('opentag', ({ name, attributes }) => {
    summary = undefined;
    name = name.toLowerCase();
    if (name === 'testsuite' || name === 'testsuites') {
      if (test) complete = false;
      current = newSuite();
      suites.push(current);
    } else if (name === 'testcase') {
      if (test) complete = false;
      let status: string | undefined;
      for (const [attr, value] of Object.entries(attributes)) {
        if (attr.toLowerCase() === 'status') {
          if (status !== undefined) complete = false;
          status = value.toLowerCase();
        }
      }
      if (status === 'notrun' || status === 'disabled' || status === 'skipped') test = 'skippedTests';
      else if (status === 'failed' || status === 'error' || status === 'failure') test = 'failedTests';
      else test = 'passedTests';
    } else if (name === 'failure' || name === 'error' || name === 'skipped') {
      const outcome = name === 'skipped' ? 'skippedTests' : 'failedTests';
      if (test !== 'passedTests' && test !== outcome) complete = false;
      test = outcome;
    }
  });
  parser.on('closetag', ({ name, attributes }) => {
    name = name.toLowerCase();
    if (name === 'testcase' && test) {
      current.children++;
      if (test === 'failedTests') current.failedChildren++;
      if (test === 'skippedTests') current.skippedChildren++;
      current.totals.totalTests++;
      current.totals[test]++;
      test = undefined;
    }
    if (name !== 'testsuite' && name !== 'testsuites') return;
    const fields = new Map<string, string>();
    for (const [attr, value] of Object.entries(attributes)) {
      const key = attr.toLowerCase();
      if (fields.has(key)) complete = false;
      fields.set(key, value);
    }
    const count = (key: string): number | undefined => {
      const value = fields.get(key);
      if (value === undefined) return undefined;
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`Invalid JUnit ${key} count.`);
      }
      return Number(value);
    };
    const total = count('tests');
    const failures = count('failures');
    const errors = count('errors');
    const failed = failures === undefined && errors === undefined
      ? undefined : (failures ?? 0) + (errors ?? 0);
    const disabled = count('disabled') ?? 0;
    const skipped = count('skipped');
    const { totals, children, failedChildren, skippedChildren } = current;
    if (name === 'testsuite') {
      if (children > 0) suiteElements++;
      else emptySuites++;
    }
    if (children === 0) {
      totals.totalTests = total ?? 0;
      totals.failedTests = failed ?? 0;
      totals.skippedTests = skipped ?? disabled;
      totals.passedTests = totals.totalTests - totals.failedTests - totals.skippedTests;
      if (totals.passedTests < 0 || disabled > totals.skippedTests) complete = false;
    } else {
      const matches = (tests: number, failures: number, skips: number) =>
        (total === undefined || total === tests) && (failed === undefined || failed === failures) &&
        (skipped === undefined || skipped === skips) && disabled <= skips;
      if (!matches(totals.totalTests, totals.failedTests, totals.skippedTests) &&
          !(name === 'testsuite' && matches(children, failedChildren, skippedChildren))) complete = false;
    }
    if (test) complete = false;
    suites.pop();
    current = suites.at(-1)!;
    current.children++;
    if (totals.failedTests) current.failedChildren++;
    if (totals.skippedTests) current.skippedChildren++;
    current.totals.totalTests += totals.totalTests;
    current.totals.failedTests += totals.failedTests;
    current.totals.skippedTests += totals.skippedTests;
    current.totals.passedTests += totals.passedTests;
  });
  try {
    parser.write(text).close();
  } catch (error) {
    throw new SecondnatureError('UNPARSEABLE_TEST_RECEIPT', 'Failed to parse JUnit XML test receipt: ' + String(error));
  }
  const { totals } = root;
  if (summary?.tests !== undefined && summary.suites !== undefined) {
    const { tests, suites, pass, fail, cancelled, skipped, todo } = summary;
    const matchesXml = emptySuites === 0 && tests + suites === totals.totalTests + suiteElements && cancelled === 0 &&
      fail === totals.failedTests && pass !== undefined && (pass === 0 || totals.passedTests > 0) &&
      pass <= totals.passedTests + suiteElements && skipped !== undefined && todo !== undefined &&
      skipped + todo <= totals.skippedTests;
    if (!matchesXml) return { ...totals, complete: false };
    return { totalTests: tests, passedTests: pass, failedTests: fail, skippedTests: skipped + todo, complete: complete && !test };
  }
  return { ...totals, complete: complete && !test };
}

function parseJsonTestCounts(text: string, format: TestReceiptFormat): ReportCounts & { isVitest: boolean } {
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Root JSON value must be an object.');
    }
    parsed = raw as Record<string, unknown>;
  } catch (error) {
    throw new SecondnatureError(
      'UNPARSEABLE_TEST_RECEIPT',
      `Failed to parse JSON test receipt: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  let complete = (parsed.success === undefined || parsed.success === true) && !parsed.wasInterrupted;
  const num = (key: string): number | undefined => {
    const value = parsed[key];
    if (value === undefined) return undefined;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
    complete = false;
    return undefined;
  };
  const hasJestSignal =
    parsed.wasInterrupted !== undefined ||
    Array.isArray(parsed.openHandles) ||
    parsed.numRuntimeErrorTestSuites !== undefined;
  let isVitest =
    !hasJestSignal &&
    (parsed.numTotalTestSuites !== undefined || Array.isArray(parsed.coverageMap) || typeof parsed.startTime === 'number');
  const suites = num('numTotalTestSuites');
  const passedSuites = num('numPassedTestSuites');
  const pendingSuites = num('numPendingTestSuites') ?? 0;
  if (num('numFailedTestSuites') || num('numRuntimeErrorTestSuites') || suites === 0 || passedSuites === 0 ||
      (suites !== undefined && passedSuites !== undefined && passedSuites + pendingSuites !== suites)) complete = false;
  const total = num('numTotalTests');
  const passed = num('numPassedTests');
  const failed = num('numFailedTests');
  const pending = num('numPendingTests');
  const todo = num('numTodoTests');
  const assertions = emptyCounts();
  if (Array.isArray(parsed.testResults)) {
    for (const suite of parsed.testResults) {
      if (!Array.isArray(suite?.assertionResults)) {
        complete = false;
        continue;
      }
      const focused = suite.status === 'focused' && format !== 'vitest_json';
      if (focused) isVitest = false;
      const skippedBefore = assertions.skippedTests;
      const canPass = suite.status === undefined || suite.status === 'passed' || focused;
      if (!canPass && !['skipped', 'pending', 'disabled', 'todo'].includes(suite.status)) {
        complete = false;
      }
      for (const item of suite.assertionResults) {
        assertions.totalTests++;
        const status = String(item?.status).toLowerCase();
        if (status === 'passed') {
          if (!canPass) complete = false;
          assertions.passedTests++;
        } else if (status === 'failed') {
          assertions.failedTests++;
        } else if (['pending', 'skipped', 'todo', 'disabled'].includes(status)) {
          assertions.skippedTests++;
        } else {
          complete = false;
        }
      }
      if (focused && assertions.skippedTests === skippedBefore) complete = false;
    }
  } else if (parsed.testResults !== undefined || total === undefined || passed === undefined || failed === undefined) {
    throw new SecondnatureError(
      'UNPARSEABLE_TEST_RECEIPT',
      'Expected JSON test counts or testResults[].assertionResults.'
    );
  }
  const totalTests = total ?? assertions.totalTests;
  const passedTests = passed ?? assertions.passedTests;
  const failedTests = failed ?? assertions.failedTests;
  const skippedTests = pending === undefined && todo === undefined ? assertions.skippedTests : (pending ?? 0) + (todo ?? 0);
  if (Array.isArray(parsed.testResults) && (totalTests !== assertions.totalTests || passedTests !== assertions.passedTests ||
      failedTests !== assertions.failedTests || skippedTests !== assertions.skippedTests)) complete = false;
  return { totalTests, passedTests, failedTests, skippedTests, complete, isVitest };
}

function parseReport(text: string, format: TestReceiptFormat): {
  format: ParsedTestReceipt['format'];
  counts: ReportCounts;
} {
  const auto = format === 'auto';
  if (format === 'vitest_json' || format === 'jest_json' || (auto && text.startsWith('{'))) {
    const counts = parseJsonTestCounts(text, format);
    const inferred = counts.isVitest ? 'vitest_json' : 'jest_json';
    return { format: auto ? inferred : format, counts };
  }

  if (format === 'junit' || auto) {
    if (/<testsuites?\b|<testcase\b/i.test(text)) {
      return { format: 'junit', counts: parseJunitCounts(text) };
    }
    if (!auto) {
      throw new SecondnatureError('UNPARSEABLE_TEST_RECEIPT', 'JUnit XML test receipt is missing <testsuite>/<testcase> elements.');
    }
  }

  if (!/TAP version/i.test(text) && !/^1\.\.\d+/m.test(text) && !/^(?:not )?ok \d+/m.test(text)) {
    throw new SecondnatureError(
      'UNPARSEABLE_TEST_RECEIPT',
      auto
        ? 'Unable to detect test receipt format. Supply TAP, JUnit XML, Vitest JSON, or Jest JSON output.'
        : 'TAP test receipt is missing TAP header, plan, or result lines.'
    );
  }
  const counts = parseTapCounts(text);
  const inferred = counts.isNodeTestTap ? 'node_test_tap' : 'tap';
  return { format: auto ? inferred : format, counts };
}

export function parseTestReceipt(
  workspacePath: string,
  input: ParseTestReceiptInput
): ParseTestReceiptResult {
  const command = input.command.trim();
  if (!command) {
    throw new SecondnatureError('INVALID_TEST_RECEIPT', 'testReceipt.command must be a non-empty string.');
  }
  if (!Number.isInteger(input.exitCode)) {
    throw new SecondnatureError('INVALID_TEST_RECEIPT', 'testReceipt.exitCode must be an integer.');
  }

  let output: Buffer | string;
  let normalizedOutputFile: string | undefined;
  const evidenceFilePaths: string[] = [];

  if (input.outputFile && input.outputFile.trim().length > 0) {
    const trimmedFile = input.outputFile.trim();
    const resolved = path.isAbsolute(trimmedFile) ? path.resolve(trimmedFile) : path.resolve(workspacePath, trimmedFile);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new SecondnatureError(
        'INVALID_TEST_RECEIPT',
        `testReceipt.outputFile does not exist or is unreadable: "${trimmedFile}".`,
        { outputFile: trimmedFile }
      );
    }
    if (!stat.isFile()) {
      throw new SecondnatureError(
        'INVALID_TEST_RECEIPT',
        `testReceipt.outputFile must be a regular file: "${trimmedFile}".`,
        { outputFile: trimmedFile }
      );
    }
    output = fs.readFileSync(resolved);
    normalizedOutputFile = trimmedFile;
    evidenceFilePaths.push(trimmedFile);
  } else if (typeof input.rawOutput === 'string' && input.rawOutput.trim().length > 0) {
    output = input.rawOutput;
  } else {
    throw new SecondnatureError(
      'INVALID_TEST_RECEIPT',
      'testReceipt requires either non-empty rawOutput or an existing regular outputFile.'
    );
  }

  const trimmed = output.toString().trim();
  if (!trimmed) {
    throw new SecondnatureError('INVALID_TEST_RECEIPT', 'testReceipt output content is empty.');
  }

  const { format, counts } = parseReport(trimmed, input.format ?? 'auto');
  const warnings: string[] = [];
  if (counts.skippedTests > 0) {
    warnings.push(`${counts.skippedTests} skipped test(s) reported in test receipt.`);
  }
  if (counts.passedTests === 0 && counts.failedTests === 0) {
    warnings.push('Test receipt reported 0 executed tests.');
  }

  if (!counts.complete || !consistentTestCounts(counts)) {
    warnings.push('The test report is incomplete, inconsistent, or reports a suite failure.');
  }
  const parsedPassed = counts.complete && passingTestCounts(counts, input.exitCode);
  return {
    parsedReceipt: {
      format,
      command,
      exitCode: input.exitCode,
      ...(normalizedOutputFile ? { outputFile: normalizedOutputFile } : {}),
      outputSha256: sha256Hex(output),
      totalTests: counts.totalTests,
      passedTests: counts.passedTests,
      failedTests: counts.failedTests,
      skippedTests: counts.skippedTests,
      parsedPassed,
      warnings
    },
    evidenceFilePaths
  };
}

const VALID_BROWSER_HOST_SURFACES = new Set<BrowserHostSurface>([
  'host_browser_subagent',
  'desktop_app_browser',
  'host_mcp_browser',
  'local_unsandboxed_browser',
  'native_app_window',
  'unverified_sandboxed_cli',
  'unverified_headless',
  'non_ui_product'
]);

export function isUnverifiedHostSurfaceValue(hostSurface: BrowserHostSurface | undefined): boolean {
  return hostSurface === 'unverified_sandboxed_cli' || hostSurface === 'unverified_headless';
}

export function evaluateBrowserFactFailures(
  facts: BrowserFacts | undefined,
  applicable: boolean,
  hostSurface: BrowserHostSurface | undefined
): string[] {
  if (!applicable || !facts || isUnverifiedHostSurfaceValue(hostSurface)) {
    return [];
  }
  const failures: string[] = [];
  if (facts.inspectedUrls.length === 0) {
    failures.push('browser-facts reports zero inspectedUrls.');
  }
  if (facts.viewports.length === 0) {
    failures.push('browser-facts reports zero inspected viewports.');
  }
  if (facts.consoleErrors > 0) {
    failures.push(`browser-facts reports ${facts.consoleErrors} console error(s).`);
  }
  if (facts.pageErrors > 0) {
    failures.push(`browser-facts reports ${facts.pageErrors} uncaught page error(s).`);
  }
  if (facts.failedNetworkRequests > 0) {
    failures.push(`browser-facts reports ${facts.failedNetworkRequests} failed network request(s).`);
  }
  const overflowing = facts.viewports.filter((vp) => vp.horizontalOverflow === true).map((vp) => vp.label);
  if (overflowing.length > 0) {
    failures.push(`browser-facts reports horizontal overflow on viewport(s): ${overflowing.join(', ')}.`);
  }
  return failures;
}

function validateBrowserFactsObject(raw: unknown, label: string): BrowserFacts {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SecondnatureError('INVALID_BROWSER_FACTS', `${label} must be a JSON object.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.hostSurface !== 'string' || !VALID_BROWSER_HOST_SURFACES.has(obj.hostSurface as BrowserHostSurface)) {
    throw new SecondnatureError(
      'INVALID_BROWSER_FACTS',
      `${label}.hostSurface must be a valid BrowserHostSurface value.`
    );
  }
  if (!Array.isArray(obj.inspectedUrls) || obj.inspectedUrls.some((item) => typeof item !== 'string')) {
    throw new SecondnatureError('INVALID_BROWSER_FACTS', `${label}.inspectedUrls must be a string array.`);
  }
  if (!Array.isArray(obj.viewports)) {
    throw new SecondnatureError('INVALID_BROWSER_FACTS', `${label}.viewports must be an array.`);
  }
  const viewports = obj.viewports.map((vp, idx) => {
    if (!vp || typeof vp !== 'object' || Array.isArray(vp)) {
      throw new SecondnatureError('INVALID_BROWSER_FACTS', `${label}.viewports[${idx}] must be an object.`);
    }
    const v = vp as Record<string, unknown>;
    if (
      typeof v.label !== 'string' ||
      !v.label.trim() ||
      typeof v.width !== 'number' ||
      !Number.isFinite(v.width) ||
      v.width <= 0 ||
      typeof v.height !== 'number' ||
      !Number.isFinite(v.height) ||
      v.height <= 0
    ) {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `${label}.viewports[${idx}] requires non-empty label and positive numeric width/height.`
      );
    }
    if (v.theme !== undefined && v.theme !== 'light' && v.theme !== 'dark' && v.theme !== 'system') {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `${label}.viewports[${idx}].theme must be "light", "dark", or "system".`
      );
    }
    if (v.horizontalOverflow !== undefined && typeof v.horizontalOverflow !== 'boolean') {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `${label}.viewports[${idx}].horizontalOverflow must be a boolean.`
      );
    }
    return {
      label: v.label,
      width: v.width,
      height: v.height,
      ...(v.theme !== undefined ? { theme: v.theme as 'light' | 'dark' | 'system' } : {}),
      ...(v.horizontalOverflow !== undefined ? { horizontalOverflow: v.horizontalOverflow } : {})
    };
  });
  for (const field of ['consoleErrors', 'pageErrors', 'failedNetworkRequests'] as const) {
    if (typeof obj[field] !== 'number' || !Number.isInteger(obj[field]) || (obj[field] as number) < 0) {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `${label}.${field} must be a non-negative integer.`
      );
    }
  }
  if (!Array.isArray(obj.screenshots) || obj.screenshots.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new SecondnatureError('INVALID_BROWSER_FACTS', `${label}.screenshots must be a string array.`);
  }
  if (obj.sandboxBlockedReason !== undefined && typeof obj.sandboxBlockedReason !== 'string') {
    throw new SecondnatureError('INVALID_BROWSER_FACTS', `${label}.sandboxBlockedReason must be a string.`);
  }
  if (obj.capturedAt !== undefined && typeof obj.capturedAt !== 'string') {
    throw new SecondnatureError('INVALID_BROWSER_FACTS', `${label}.capturedAt must be a string.`);
  }
  return {
    hostSurface: obj.hostSurface as BrowserHostSurface,
    inspectedUrls: obj.inspectedUrls as string[],
    viewports,
    consoleErrors: obj.consoleErrors as number,
    pageErrors: obj.pageErrors as number,
    failedNetworkRequests: obj.failedNetworkRequests as number,
    screenshots: obj.screenshots as string[],
    ...(obj.sandboxBlockedReason !== undefined ? { sandboxBlockedReason: obj.sandboxBlockedReason } : {}),
    ...(obj.capturedAt !== undefined ? { capturedAt: obj.capturedAt } : {})
  };
}

function assertOutsidePreviewsDir(workspacePath: string, paths: ProjectPaths, rawPath: string): void {
  const realPreviewsDir = resolveRealOrNormalized(paths.previewsDir);
  const resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(workspacePath, rawPath);
  const realCandidate = resolveRealOrNormalized(resolved);
  if (isPathInsideDir(realCandidate, realPreviewsDir)) {
    throw new SecondnatureError(
      'EVIDENCE_INSIDE_PREVIEW_DIR',
      'Visual QA evidence files cannot reside inside the approved previewsDir because writing there invalidates the locked preview hash. Store captures in recordPaths.visualQaDir instead.',
      {
        path: rawPath,
        resolvedPath: realCandidate,
        previewsDir: paths.previewsDir,
        visualQaDir: paths.visualQaDir
      }
    );
  }
}

export function loadAndValidateBrowserFacts(
  workspacePath: string,
  paths: ProjectPaths,
  input: {
    hostSurface?: BrowserHostSurface;
    browserFacts?: BrowserFacts;
    browserFactsFile?: string;
    surface: string;
    applicable: boolean;
  }
): {
  hostSurface?: BrowserHostSurface;
  browserFacts?: BrowserFacts;
  browserFactsFile?: string;
  parsedFile?: { outputFile: string; outputSha256: string };
  extraEvidenceFiles: string[];
  isUnverifiedHostSurface: boolean;
  factFailures: string[];
} {
  const extraEvidenceFiles: string[] = [];
  let loadedFacts: BrowserFacts | undefined;
  let parsedFile: { outputFile: string; outputSha256: string } | undefined;

  if (input.browserFactsFile && input.browserFactsFile.trim().length > 0) {
    const trimmed = input.browserFactsFile.trim();
    assertOutsidePreviewsDir(workspacePath, paths, trimmed);
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `browserFactsFile does not exist or is unreadable: "${trimmed}".`,
        { browserFactsFile: trimmed }
      );
    }
    if (!stat.isFile()) {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `browserFactsFile must be a regular file: "${trimmed}".`,
        { browserFactsFile: trimmed }
      );
    }
    let parsed: unknown;
    try {
      const bytes = fs.readFileSync(resolved);
      parsed = JSON.parse(bytes.toString('utf8'));
      parsedFile = { outputFile: trimmed, outputSha256: sha256Hex(bytes) };
    } catch (error) {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `browserFactsFile is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    loadedFacts = validateBrowserFactsObject(parsed, 'browserFactsFile');
    extraEvidenceFiles.push(trimmed);
  }

  if (input.browserFacts !== undefined) {
    const validatedInline = validateBrowserFactsObject(input.browserFacts, 'browserFacts');
    if (loadedFacts && loadedFacts.hostSurface !== validatedInline.hostSurface) {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        'browserFacts.hostSurface disagrees with browserFactsFile.hostSurface.'
      );
    }
    if (!loadedFacts) {
      loadedFacts = validatedInline;
    }
  }

  if (loadedFacts && input.hostSurface && loadedFacts.hostSurface !== input.hostSurface) {
    throw new SecondnatureError(
      'INVALID_BROWSER_FACTS',
      `hostSurface "${input.hostSurface}" disagrees with browserFacts.hostSurface "${loadedFacts.hostSurface}".`
    );
  }

  const hostSurface = loadedFacts?.hostSurface ?? input.hostSurface;

  if (loadedFacts) {
    for (const screenshot of loadedFacts.screenshots) {
      const trimmed = screenshot.trim();
      assertOutsidePreviewsDir(workspacePath, paths, trimmed);
      const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(resolved);
      } catch {
        throw new SecondnatureError(
          'INVALID_BROWSER_FACTS',
          `Referenced screenshot in browserFacts.screenshots does not exist or is unreadable: "${trimmed}".`,
          { screenshot: trimmed }
        );
      }
      if (!stat.isFile()) {
        throw new SecondnatureError(
          'INVALID_BROWSER_FACTS',
          `Referenced screenshot in browserFacts.screenshots must be a regular file: "${trimmed}".`,
          { screenshot: trimmed }
        );
      }
      extraEvidenceFiles.push(trimmed);
    }
  }

  const isUnverifiedHostSurface = isUnverifiedHostSurfaceValue(hostSurface);
  const factFailures = evaluateBrowserFactFailures(loadedFacts, input.applicable, hostSurface);

  return {
    ...(hostSurface ? { hostSurface } : {}),
    ...(loadedFacts ? { browserFacts: loadedFacts } : {}),
    ...(parsedFile ? { browserFactsFile: parsedFile.outputFile, parsedFile } : {}),
    extraEvidenceFiles,
    isUnverifiedHostSurface,
    factFailures
  };
}

function isTestFilePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return (
    /(?:^|\/)(?:test|tests|__tests__|spec|specs)\//i.test(normalized) ||
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(normalized) ||
    /_test\.(?:go|py|rs)$/i.test(normalized)
  );
}

const SKIP_OR_FOCUS_STATEMENT_RE =
  /^(?:(?:await\s+)?(?:it|test|describe)\.(?:skip|only|todo)\s*\(|(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip\b|#\[ignore\b|t\.Skip(?:f|Now)?\s*\()/;
const SKIP_OPTION_RE = /\b(?:it|test)\s*\([^)]*,\s*\{\s*skip\s*:\s*true\b/;
const FILE_SUPPRESSION_RE = /(?:\/\/|\/\*)\s*@ts-nocheck\b|\/\*\s*eslint-disable\s*\*\//;
const TARGETED_SUPPRESSION_RE =
  /(?:@ts-ignore\b|@ts-expect-error\b|#\s*type:\s*ignore\b|#\s*noqa\b|eslint-disable-next-line\b)/;
const ASSERTION_TOKEN_RE = /\b(?:assert(?:\.[a-zA-Z]+)?|expect)\s*\(/g;

function countAssertionTokens(lines: string[]): number {
  let count = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#')) {
      continue;
    }
    const matches = line.match(ASSERTION_TOKEN_RE);
    if (matches) {
      count += matches.length;
    }
  }
  return count;
}

export function runAntiRewardHackingAudit(
  workspacePath: string,
  baseline: GitBaseline,
  scope: 'build' | 'standalone',
  manifest: Pick<DeliveryManifest, 'baseRef' | 'changedFiles' | 'auditWaivers'> | undefined,
  targetFiles?: string[]
): AntiRewardHackingReport {
  const details = collectChangedDiffDetails(workspacePath, baseline, scope, manifest, targetFiles);
  const findings: RewardHackingFinding[] = [];
  const waivers: AuditWaiver[] = manifest?.auditWaivers ?? [];

  for (const deletedRel of details.deletedFiles) {
    if (isTestFilePath(deletedRel)) {
      findings.push({
        code: 'DELETED_TEST_FILE',
        severity: 'blocking',
        file: deletedRel,
        snippet: deletedRel,
        reason: `Tracked test file "${deletedRel}" was deleted from the repository.`
      });
    }
  }

  for (const fileEntry of details.changedFiles) {
    const isTest = isTestFilePath(fileEntry.relPath);
    for (const added of fileEntry.addedLines) {
      const trimmed = added.text.trim();
      const isCommentLine =
        trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#');
      if (FILE_SUPPRESSION_RE.test(added.text)) {
        findings.push({
          code: 'ADDED_SUPPRESSION_DIRECTIVE',
          severity: 'blocking',
          file: fileEntry.relPath,
          line: added.line,
          snippet: trimmed.slice(0, 120),
          reason: `Added file-wide suppression directive in "${fileEntry.relPath}".`
        });
      } else if (TARGETED_SUPPRESSION_RE.test(added.text)) {
        findings.push({
          code: 'ADDED_TARGETED_SUPPRESSION',
          severity: 'warning',
          file: fileEntry.relPath,
          line: added.line,
          snippet: trimmed.slice(0, 120),
          reason: `Added targeted linter/type suppression directive in "${fileEntry.relPath}".`
        });
      }
      if (
        isTest &&
        !isCommentLine &&
        (SKIP_OR_FOCUS_STATEMENT_RE.test(trimmed) || SKIP_OPTION_RE.test(trimmed))
      ) {
        findings.push({
          code: 'SKIPPED_OR_FOCUSED_TEST',
          severity: 'blocking',
          file: fileEntry.relPath,
          line: added.line,
          snippet: trimmed.slice(0, 120),
          reason: `Added skipped, todo, or focused test marker in "${fileEntry.relPath}".`
        });
      }
    }
    if (isTest && fileEntry.removedLines.length > 0) {
      const removedAssertions = countAssertionTokens(fileEntry.removedLines);
      const addedAssertions = countAssertionTokens(fileEntry.addedLines.map((item) => item.text));
      if (removedAssertions > addedAssertions) {
        findings.push({
          code: 'REMOVED_TEST_ASSERTIONS',
          severity: 'warning',
          file: fileEntry.relPath,
          snippet: `${removedAssertions} removed vs ${addedAssertions} added`,
          reason: `Net drop in test assertions (${removedAssertions} removed, ${addedAssertions} added) in "${fileEntry.relPath}".`
        });
      }
    }
  }

  let blockingCount = 0;
  let warningCount = 0;
  let waivedCount = 0;
  for (const finding of findings) {
    const matchedWaiver = waivers.find(
      (waiver) =>
        waiver.code === finding.code &&
        normalizeRepoPath(workspacePath, waiver.path) === finding.file
    );
    if (matchedWaiver && finding.severity === 'blocking') {
      finding.waived = true;
      finding.waiverReason = matchedWaiver.reason;
      waivedCount += 1;
      continue;
    }
    if (finding.severity === 'blocking') {
      blockingCount += 1;
    } else {
      warningCount += 1;
    }
  }

  return {
    scannedFiles: details.changedFiles.length + details.deletedFiles.length,
    findings,
    blockingCount,
    warningCount,
    waivedCount,
    passed: blockingCount === 0,
    scannedAt: new Date().toISOString()
  };
}
