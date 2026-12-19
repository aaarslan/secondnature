import fs from 'node:fs';
import path from 'node:path';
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

function parseXmlAttrInt(attrs: string, name: string): number | undefined {
  const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["'](\\d+)["']`, 'i'));
  if (!match || !match[1]) {
    return undefined;
  }
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseTapCounts(text: string): {
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  isNodeTestTap: boolean;
} {
  const lines = text.split(/\r?\n/);
  const summaryMatch = {
    tests: undefined as number | undefined,
    pass: undefined as number | undefined,
    fail: undefined as number | undefined,
    skipped: undefined as number | undefined,
    todo: undefined as number | undefined
  };
  for (const line of lines) {
    const m = line.match(/^#\s+(tests|pass|fail|skipped|todo)\s+(\d+)\s*$/);
    if (!m || !m[1] || !m[2]) {
      continue;
    }
    const key = m[1] as keyof typeof summaryMatch;
    summaryMatch[key] = Number.parseInt(m[2], 10);
  }
  if (summaryMatch.tests !== undefined && summaryMatch.pass !== undefined && summaryMatch.fail !== undefined) {
    const skippedTests = (summaryMatch.skipped ?? 0) + (summaryMatch.todo ?? 0);
    return {
      totalTests: summaryMatch.tests,
      passedTests: summaryMatch.pass,
      failedTests: summaryMatch.fail,
      skippedTests,
      isNodeTestTap: true
    };
  }
  let passedTests = 0;
  let failedTests = 0;
  let skippedTests = 0;
  let totalTests = 0;
  for (const line of lines) {
    const match = line.match(/^(not )?ok\s+\d+(?:\s+-)?(.*)$/);
    if (!match) {
      continue;
    }
    const isNotOk = Boolean(match[1]);
    const rest = match[2] ?? '';
    totalTests += 1;
    if (/#\s*(?:SKIP|TODO)\b/i.test(rest)) {
      skippedTests += 1;
    } else if (isNotOk) {
      failedTests += 1;
    } else {
      passedTests += 1;
    }
  }
  return {
    totalTests,
    passedTests,
    failedTests,
    skippedTests,
    isNodeTestTap: false
  };
}

function parseJunitCounts(text: string): {
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
} {
  let attrTotal = 0;
  let attrFailures = 0;
  let attrErrors = 0;
  let attrSkipped = 0;
  let sawSuiteTestsAttr = false;

  const suiteOpenTags = [...text.matchAll(/<testsuite\b([^>]*)>/gi)];
  const hasRootSuites = /<testsuites\b/i.test(text);
  const rootSuitesMatch = text.match(/<testsuites\b([^>]*)>/i);
  if (hasRootSuites && rootSuitesMatch?.[1]) {
    const rootTests = parseXmlAttrInt(rootSuitesMatch[1], 'tests');
    if (rootTests !== undefined) {
      const rootFailures = parseXmlAttrInt(rootSuitesMatch[1], 'failures') ?? 0;
      const rootErrors = parseXmlAttrInt(rootSuitesMatch[1], 'errors') ?? 0;
      const rootSkipped = parseXmlAttrInt(rootSuitesMatch[1], 'skipped') ?? 0;
      const failedTests = rootFailures + rootErrors;
      const passedTests = Math.max(0, rootTests - failedTests - rootSkipped);
      return { totalTests: rootTests, passedTests, failedTests, skippedTests: rootSkipped };
    }
  }

  for (const tag of suiteOpenTags) {
    const attrs = tag[1] ?? '';
    const tests = parseXmlAttrInt(attrs, 'tests');
    if (tests !== undefined) {
      sawSuiteTestsAttr = true;
      attrTotal += tests;
      attrFailures += parseXmlAttrInt(attrs, 'failures') ?? 0;
      attrErrors += parseXmlAttrInt(attrs, 'errors') ?? 0;
      attrSkipped += parseXmlAttrInt(attrs, 'skipped') ?? 0;
    }
  }

  if (sawSuiteTestsAttr) {
    const failedTests = attrFailures + attrErrors;
    const passedTests = Math.max(0, attrTotal - failedTests - attrSkipped);
    return { totalTests: attrTotal, passedTests, failedTests, skippedTests: attrSkipped };
  }

  const totalTests = (text.match(/<testcase\b/gi) ?? []).length;
  const failures = (text.match(/<failure\b/gi) ?? []).length;
  const errors = (text.match(/<error\b/gi) ?? []).length;
  const skippedTests = (text.match(/<skipped\b/gi) ?? []).length;
  const failedTests = failures + errors;
  const passedTests = Math.max(0, totalTests - failedTests - skippedTests);
  return { totalTests, passedTests, failedTests, skippedTests };
}

function parseJsonTestCounts(text: string): {
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  isVitest: boolean;
} {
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

  const num = (key: string): number | undefined =>
    typeof parsed[key] === 'number' && Number.isFinite(parsed[key]) && (parsed[key] as number) >= 0
      ? (parsed[key] as number)
      : undefined;

  const isVitest = parsed.numTotalTestSuites !== undefined || Array.isArray(parsed.coverageMap) || typeof parsed.startTime === 'number';
  const total = num('numTotalTests');
  const passed = num('numPassedTests');
  const failed = num('numFailedTests');
  const pending = num('numPendingTests') ?? 0;
  const todo = num('numTodoTests') ?? 0;

  if (total !== undefined && passed !== undefined && failed !== undefined) {
    return {
      totalTests: total,
      passedTests: passed,
      failedTests: failed,
      skippedTests: pending + todo,
      isVitest
    };
  }

  if (Array.isArray(parsed.testResults)) {
    let totalTests = 0;
    let passedTests = 0;
    let failedTests = 0;
    let skippedTests = 0;
    for (const suite of parsed.testResults) {
      if (!suite || typeof suite !== 'object') {
        continue;
      }
      const assertions = (suite as { assertionResults?: unknown[] }).assertionResults;
      if (!Array.isArray(assertions)) {
        continue;
      }
      for (const item of assertions) {
        if (!item || typeof item !== 'object') {
          continue;
        }
        const status = String((item as { status?: unknown }).status ?? '').toLowerCase();
        totalTests += 1;
        if (status === 'passed') {
          passedTests += 1;
        } else if (status === 'failed') {
          failedTests += 1;
        } else if (status === 'pending' || status === 'skipped' || status === 'todo') {
          skippedTests += 1;
        }
      }
    }
    return { totalTests, passedTests, failedTests, skippedTests, isVitest };
  }

  throw new SecondnatureError(
    'UNPARSEABLE_TEST_RECEIPT',
    'JSON test receipt is missing numTotalTests/numPassedTests/numFailedTests and testResults[].assertionResults.'
  );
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

  let outputText: string;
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
    outputText = fs.readFileSync(resolved, 'utf8');
    normalizedOutputFile = trimmedFile;
    evidenceFilePaths.push(trimmedFile);
  } else if (typeof input.rawOutput === 'string' && input.rawOutput.trim().length > 0) {
    outputText = input.rawOutput;
  } else {
    throw new SecondnatureError(
      'INVALID_TEST_RECEIPT',
      'testReceipt requires either non-empty rawOutput or an existing regular outputFile.'
    );
  }

  const trimmed = outputText.trim();
  if (!trimmed) {
    throw new SecondnatureError('INVALID_TEST_RECEIPT', 'testReceipt output content is empty.');
  }

  const requestedFormat: TestReceiptFormat = input.format ?? 'auto';
  let resolvedFormat: Exclude<TestReceiptFormat, 'auto'>;
  let counts: { totalTests: number; passedTests: number; failedTests: number; skippedTests: number };

  if (requestedFormat === 'vitest_json' || requestedFormat === 'jest_json') {
    const jsonCounts = parseJsonTestCounts(trimmed);
    resolvedFormat = requestedFormat;
    counts = jsonCounts;
  } else if (requestedFormat === 'junit') {
    if (!/<testsuites?\b|<testcase\b/i.test(trimmed)) {
      throw new SecondnatureError('UNPARSEABLE_TEST_RECEIPT', 'JUnit XML test receipt is missing <testsuite>/<testcase> elements.');
    }
    resolvedFormat = 'junit';
    counts = parseJunitCounts(trimmed);
  } else if (requestedFormat === 'tap' || requestedFormat === 'node_test_tap') {
    if (!/TAP version/i.test(trimmed) && !/^1\.\.\d+/m.test(trimmed) && !/^(?:not )?ok \d+/m.test(trimmed)) {
      throw new SecondnatureError('UNPARSEABLE_TEST_RECEIPT', 'TAP test receipt is missing TAP header, plan, or result lines.');
    }
    const tapCounts = parseTapCounts(trimmed);
    resolvedFormat = requestedFormat;
    counts = tapCounts;
  } else if (trimmed.startsWith('{')) {
    const jsonCounts = parseJsonTestCounts(trimmed);
    resolvedFormat = jsonCounts.isVitest ? 'vitest_json' : 'jest_json';
    counts = jsonCounts;
  } else if (/<testsuites?\b|<testcase\b/i.test(trimmed)) {
    resolvedFormat = 'junit';
    counts = parseJunitCounts(trimmed);
  } else if (/TAP version/i.test(trimmed) || /^1\.\.\d+/m.test(trimmed) || /^(?:not )?ok \d+/m.test(trimmed)) {
    const tapCounts = parseTapCounts(trimmed);
    resolvedFormat = tapCounts.isNodeTestTap ? 'node_test_tap' : 'tap';
    counts = tapCounts;
  } else {
    throw new SecondnatureError(
      'UNPARSEABLE_TEST_RECEIPT',
      'Unable to detect test receipt format. Supply TAP, JUnit XML, Vitest JSON, or Jest JSON output.'
    );
  }

  const warnings: string[] = [];
  if (counts.skippedTests > 0) {
    warnings.push(`${counts.skippedTests} skipped test(s) reported in test receipt.`);
  }
  if (counts.totalTests === 0) {
    warnings.push('Test receipt reported 0 executed tests.');
  }

  const parsedPassed = input.exitCode === 0 && counts.totalTests > 0 && counts.failedTests === 0;
  return {
    parsedReceipt: {
      format: resolvedFormat,
      command,
      exitCode: input.exitCode,
      ...(normalizedOutputFile ? { outputFile: normalizedOutputFile } : {}),
      outputSha256: sha256Hex(outputText),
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
  extraEvidenceFiles: string[];
  isUnverifiedHostSurface: boolean;
  factFailures: string[];
} {
  const extraEvidenceFiles: string[] = [];
  let loadedFacts: BrowserFacts | undefined;
  let browserFactsFile: string | undefined;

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
      parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    } catch (error) {
      throw new SecondnatureError(
        'INVALID_BROWSER_FACTS',
        `browserFactsFile is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    loadedFacts = validateBrowserFactsObject(parsed, 'browserFactsFile');
    browserFactsFile = trimmed;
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
    ...(browserFactsFile ? { browserFactsFile } : {}),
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
