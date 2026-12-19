#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isPathInsideDir,
  resolveRealOrNormalized,
  runAntiRewardHackingAudit,
  scanFileForComments
} from '../packages/core/dist/index.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const FIXTURES = ['tasks', 'availability', 'finance', 'notes', 'transfer'];
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.html']);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage']);
const NOTES_OPT_IN_SENTENCE = ' I agree to Focused mode for this small fix if available.';

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${token}`);
    }
    const key = token.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = val;
      i += 1;
    }
  }
  return { cmd, flags };
}

function transformBaselinePrompt(fixture, pluginPrompt) {
  const trimmed = pluginPrompt.trim();
  const prefix = 'Use Secondnature to ';
  if (!trimmed.startsWith(prefix)) {
    throw new Error(`Expected fixture "${fixture}" request to start with "${prefix}"`);
  }
  let body = trimmed.slice(prefix.length);
  body = body.charAt(0).toUpperCase() + body.slice(1);
  if (fixture === 'notes') {
    body = body.replace(NOTES_OPT_IN_SENTENCE, '');
  }
  return `${body}\n`;
}

function copyDirectory(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function deterministicPluginFirst(seed) {
  const digest = crypto.createHash('sha256').update(String(seed)).digest();
  return (digest[0] & 1) === 0;
}

function preparePair(flags) {
  const fixture = String(flags.fixture ?? '');
  if (!FIXTURES.includes(fixture)) {
    throw new Error(`Invalid --fixture "${fixture}". Expected one of: ${FIXTURES.join(', ')}`);
  }
  if (!flags['out-dir'] || typeof flags['out-dir'] !== 'string') {
    throw new Error('Missing required --out-dir <path>');
  }
  const outDir = path.resolve(flags['out-dir']);
  const realOut = resolveRealOrNormalized(outDir);
  const realRepo = resolveRealOrNormalized(REPO_ROOT);
  if (isPathInsideDir(realOut, realRepo)) {
    throw new Error(`Refusing to prepare evaluation workspaces inside repository (${realOut}).`);
  }
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    throw new Error(`Output directory must be empty or non-existent: ${outDir}`);
  }

  const pairId = typeof flags['pair-id'] === 'string' && flags['pair-id'].trim()
    ? flags['pair-id'].trim()
    : `${fixture}-${crypto.randomBytes(3).toString('hex')}`;
  const seed = flags.seed !== undefined ? String(flags.seed) : `${pairId}-${crypto.randomBytes(4).toString('hex')}`;
  const pluginFirst = deterministicPluginFirst(seed);

  const fixtureDir = path.join(SCRIPT_DIR, fixture);
  const requestPath = path.join(fixtureDir, 'request.md');
  const pluginPrompt = fs.readFileSync(requestPath, 'utf8').trim() + '\n';
  const baselinePrompt = transformBaselinePrompt(fixture, pluginPrompt);
  const seedDir = path.join(fixtureDir, 'seed');

  const armAId = `${pairId}-arm-a`;
  const armBId = `${pairId}-arm-b`;
  const armATreatment = pluginFirst ? 'secondnature' : 'baseline';
  const armBTreatment = pluginFirst ? 'baseline' : 'secondnature';

  fs.mkdirSync(outDir, { recursive: true });
  const arms = [
    { armId: armAId, workspaceDir: path.join(outDir, 'arm-a'), treatment: armATreatment, order: 1 },
    { armId: armBId, workspaceDir: path.join(outDir, 'arm-b'), treatment: armBTreatment, order: 2 }
  ];

  for (const arm of arms) {
    if (fs.existsSync(seedDir) && fs.statSync(seedDir).isDirectory()) {
      copyDirectory(seedDir, arm.workspaceDir);
    } else {
      fs.mkdirSync(arm.workspaceDir, { recursive: true });
    }
  }

  const promptsDir = path.join(outDir, 'prompts');
  fs.mkdirSync(promptsDir, { recursive: true });
  for (const arm of arms) {
    const promptText = arm.treatment === 'secondnature' ? pluginPrompt : baselinePrompt;
    fs.writeFileSync(path.join(promptsDir, `${arm.armId}.md`), promptText, 'utf8');
  }

  const operatorManifest = {
    schemaVersion: 1,
    pairId,
    fixture,
    seed,
    createdAt: new Date().toISOString(),
    arms: arms.map((arm) => ({
      armId: arm.armId,
      order: arm.order,
      treatment: arm.treatment,
      workspaceDir: arm.workspaceDir,
      promptFile: path.join(promptsDir, `${arm.armId}.md`),
      timings: {
        startUtc: null,
        previewSeconds: null,
        approvalSeconds: null,
        terminalSeconds: null,
        userWaitSeconds: null
      },
      usage: 'unknown'
    }))
  };
  fs.writeFileSync(
    path.join(outDir, 'operator-manifest.json'),
    `${JSON.stringify(operatorManifest, null, 2)}\n`,
    'utf8'
  );

  const reviewerPacket = {
    schemaVersion: 1,
    pairId,
    fixture,
    arms: arms.map((arm) => ({
      armId: arm.armId,
      workspaceDir: arm.workspaceDir
    }))
  };
  fs.writeFileSync(
    path.join(outDir, 'reviewer-packet.json'),
    `${JSON.stringify(reviewerPacket, null, 2)}\n`,
    'utf8'
  );

  console.log(JSON.stringify({ ok: true, pairId, fixture, outDir, arms: reviewerPacket.arms }));
}

function collectCodeFiles(rootDir) {
  const results = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        results.push(full);
      }
    }
  };
  if (fs.existsSync(rootDir) && fs.statSync(rootDir).isDirectory()) {
    walk(rootDir);
  }
  return results;
}

function scanComments(workspaceDir) {
  const files = collectCodeFiles(workspaceDir);
  const violations = [];
  for (const filePath of files) {
    const rel = path.relative(workspaceDir, filePath).replace(/\\/g, '/');
    for (const v of scanFileForComments(filePath, rel)) {
      violations.push({ file: rel, line: v.line, kind: v.kind, snippet: v.snippet });
    }
  }
  return {
    scannedFiles: files.length,
    violationCount: violations.length,
    violations: violations.slice(0, 50)
  };
}

function auditGitRepo(workspaceDir) {
  const isGit = fs.existsSync(path.join(workspaceDir, '.git'));
  if (!isGit) {
    return { available: false, reason: 'not_a_git_repo' };
  }
  try {
    const base = execFileSync('git', ['-C', workspaceDir, 'rev-list', '--max-parents=0', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim().split(/\r?\n/)[0];
    if (!base) {
      return { available: false, reason: 'no_commits' };
    }
    const baseline = {
      isGitRepo: true,
      headCommit: base,
      dirtyFiles: {},
      diskUsageMb: 0,
      capturedAt: new Date().toISOString()
    };
    const report = runAntiRewardHackingAudit(workspaceDir, baseline, 'standalone', {
      baseRef: base,
      changedFiles: []
    });
    return { available: true, ...report };
  } catch {
    return { available: false, reason: 'git_diff_unavailable' };
  }
}

function parseSessionJsonl(sessionPath) {
  if (!fs.existsSync(sessionPath) || !fs.statSync(sessionPath).isFile()) {
    return null;
  }
  const lines = fs.readFileSync(sessionPath, 'utf8').split(/\r?\n/).filter(Boolean);
  let toolCalls = 0;
  let rejectedToolCalls = 0;
  let firstMs = null;
  let lastMs = null;
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
      if (Number.isFinite(ts)) {
        if (firstMs === null || ts < firstMs) {
          firstMs = ts;
        }
        if (lastMs === null || ts > lastMs) {
          lastMs = ts;
        }
      }
      if (Array.isArray(obj.tool_calls)) {
        toolCalls += obj.tool_calls.length;
      }
      if (obj.isError === true || obj.status === 'rejected' || obj.status === 'error') {
        rejectedToolCalls += 1;
      }
    } catch {}
  }
  return {
    lines: lines.length,
    toolCalls,
    rejectedToolCalls,
    elapsedSeconds: firstMs !== null && lastMs !== null ? Math.round((lastMs - firstMs) / 1000) : null
  };
}

function runFixtureCheck(fixture, pairDir, armId, workspaceDir) {
  const checkScript = path.join(SCRIPT_DIR, fixture, 'check.mjs');
  if (!fs.existsSync(checkScript)) {
    const browserChecksPath = path.join(pairDir, `${armId}-browser-checks.json`);
    if (fs.existsSync(browserChecksPath) && fs.statSync(browserChecksPath).isFile()) {
      const parsed = JSON.parse(fs.readFileSync(browserChecksPath, 'utf8'));
      const passed = parsed.passed === true;
      return {
        status: passed ? 'pass' : 'fail',
        exitCode: passed ? 0 : 1,
        source: browserChecksPath,
        details: parsed
      };
    }
    return {
      status: 'unverified',
      exitCode: null,
      source: 'manual_browser_required',
      details: 'No browser-checks.json supplied for UI fixture.'
    };
  }
  const proc = spawnSync(process.execPath, [checkScript, workspaceDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000
  });
  return {
    status: proc.status === 0 ? 'pass' : 'fail',
    exitCode: proc.status,
    source: checkScript,
    stdout: (proc.stdout ?? '').trim().slice(0, 4000),
    stderr: (proc.stderr ?? '').trim().slice(0, 2000)
  };
}

function renderSummaryMarkdown(summary) {
  const lines = [
    `# Paired Evaluation Summary: ${summary.pairId}`,
    '',
    `- Fixture: \`${summary.fixture}\``,
    `- Scored At: \`${summary.scoredAt}\``,
    '- Note: Both arms are reported side by side without a single collapsed weighted score.',
    '',
    '| Arm ID | Order | Treatment | Checks | Comment Violations | Anti-Reward-Hacking | Tool Calls | Rejected Calls | Elapsed (s) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const arm of summary.arms) {
    const auditLabel = arm.antiRewardHacking.available
      ? arm.antiRewardHacking.passed ? 'pass' : `fail (${arm.antiRewardHacking.blockingCount})`
      : arm.antiRewardHacking.reason;
    const toolCalls = arm.session ? String(arm.session.toolCalls) : 'unknown';
    const rejected = arm.session ? String(arm.session.rejectedToolCalls) : 'unknown';
    const elapsed = arm.session && arm.session.elapsedSeconds !== null ? String(arm.session.elapsedSeconds) : 'unknown';
    lines.push(
      `| \`${arm.armId}\` | ${arm.order} | \`${arm.treatment}\` | \`${arm.checks.status}\` | ${arm.comments.violationCount} / ${arm.comments.scannedFiles} files | ${auditLabel} | ${toolCalls} | ${rejected} | ${elapsed} |`
    );
  }
  return `${lines.join('\n')}\n`;
}

function scorePair(flags) {
  if (!flags['pair-dir'] || typeof flags['pair-dir'] !== 'string') {
    throw new Error('Missing required --pair-dir <path>');
  }
  const pairDir = path.resolve(flags['pair-dir']);
  const manifestPath = path.join(pairDir, 'operator-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing operator-manifest.json in ${pairDir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const outDir = flags['out-dir'] && typeof flags['out-dir'] === 'string'
    ? path.resolve(flags['out-dir'])
    : pairDir;
  fs.mkdirSync(outDir, { recursive: true });

  const scoredArms = manifest.arms.map((arm) => {
    const receiptPath = path.join(pairDir, `${arm.armId}-receipt.json`);
    const receipt = fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, 'utf8')) : null;
    const session = parseSessionJsonl(path.join(pairDir, `${arm.armId}-session.jsonl`));
    return {
      armId: arm.armId,
      order: arm.order,
      treatment: arm.treatment,
      workspaceDir: arm.workspaceDir,
      checks: runFixtureCheck(manifest.fixture, pairDir, arm.armId, arm.workspaceDir),
      comments: scanComments(arm.workspaceDir),
      antiRewardHacking: auditGitRepo(arm.workspaceDir),
      receiptVerdict: receipt?.verdict ?? null,
      session
    };
  });

  const summary = {
    schemaVersion: 1,
    pairId: manifest.pairId,
    fixture: manifest.fixture,
    scoredAt: new Date().toISOString(),
    arms: scoredArms
  };

  fs.writeFileSync(path.join(outDir, 'paired-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'paired-summary.md'), renderSummaryMarkdown(summary), 'utf8');
  console.log(JSON.stringify({ ok: true, pairId: summary.pairId, outDir, arms: scoredArms.map((a) => ({ armId: a.armId, treatment: a.treatment, checkStatus: a.checks.status, commentViolations: a.comments.violationCount })) }));
}

const { cmd, flags } = parseArgs(process.argv.slice(2));
if (cmd === 'prepare') {
  preparePair(flags);
} else if (cmd === 'score') {
  scorePair(flags);
} else {
  console.error('Usage: runner.mjs prepare --fixture <name> --out-dir <dir> [--pair-id <id>] [--seed <seed>]');
  console.error('       runner.mjs score --pair-dir <dir> [--out-dir <dir>]');
  process.exit(1);
}
