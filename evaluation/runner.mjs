#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isPathInsideDir,
  resolveRealOrNormalized,
  runAntiRewardHackingAudit,
  scanFileForComments
} from '../packages/core/dist/index.js';
import { runBrowserCheck } from './tasks/browser-check.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const FIXTURES = ['tasks', 'availability', 'finance', 'notes', 'transfer'];
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.html']);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage']);
const NOTES_OPT_IN_SENTENCE = ' I agree to Focused mode for this small fix if available.';
const ORIGINAL_SEED_TEST_TITLES = [
  'search trims and ignores case',
  'view pinned notes without a query'
];

const CLARIFICATION_ANSWERS = {
  tasks: 'Use a private personal board in one browser relying on localStorage, with no accounts or backend. Choose routine details yourself and show me the preview before editing project code.',
  availability: 'Use the documented Node.js 22 module API as specified in the original request. Choose routine details yourself and show me the example before editing project code.',
  finance: 'Use the documented Node.js 22 module API with exact cent arithmetic as specified in the original request. Choose routine details yourself and show me the example before editing project code.',
  notes: 'Keep the existing visibleNotes(notes, options) Node.js 22 API and existing tests intact as specified in the original request. Choose routine details yourself and show me the failing case before editing project code.',
  transfer: 'Use the documented Node.js 22 module API for CSV import/export as specified in the original request. Choose routine details yourself and show me the example before editing project code.'
};

function isolatedGitEnv() {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1'
  };
}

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

function assertOutsideRepo(targetDir) {
  const realOut = resolveRealOrNormalized(targetDir);
  const realRepo = resolveRealOrNormalized(REPO_ROOT);
  if (isPathInsideDir(realOut, realRepo)) {
    throw new Error(`Refusing to prepare evaluation workspaces inside repository (${realOut}).`);
  }
}

export function preparePair(flags) {
  const fixture = String(flags.fixture ?? '');
  if (!FIXTURES.includes(fixture)) {
    throw new Error(`Invalid --fixture "${fixture}". Expected one of: ${FIXTURES.join(', ')}`);
  }
  if (!flags['out-dir'] || typeof flags['out-dir'] !== 'string') {
    throw new Error('Missing required --out-dir <path>');
  }
  const outDir = path.resolve(flags['out-dir']);
  assertOutsideRepo(outDir);
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    throw new Error(`Output directory must be empty or non-existent: ${outDir}`);
  }

  const pairId = typeof flags['pair-id'] === 'string' && flags['pair-id'].trim()
    ? flags['pair-id'].trim()
    : `${fixture}-${crypto.randomBytes(3).toString('hex')}`;
  if (/[/\\]/.test(pairId)) {
    throw new Error('Pair ID must not contain path separators.');
  }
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

  return { ok: true, pairId, fixture, outDir, arms: reviewerPacket.arms, operatorManifest };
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

function snapshotWorkspace(rootDir) {
  const map = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        map[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  };
  if (fs.existsSync(rootDir) && fs.statSync(rootDir).isDirectory()) {
    walk(rootDir);
  }
  return map;
}

function diffSnapshots(before, after) {
  const changed = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of [...keys].sort()) {
    if (before[key] !== after[key]) {
      changed.push(key);
    }
  }
  return changed;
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
      env: isolatedGitEnv(),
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

function readBoundaryTimestampMs(boundaryDir, armId, suffix) {
  if (!boundaryDir || !armId) {
    return null;
  }
  const filePath = path.join(boundaryDir, `${armId}-${suffix}`);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.timestamp === 'string') {
      const ms = Date.parse(parsed.timestamp);
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof parsed === 'number' && Number.isFinite(parsed)) {
      return parsed > 1e12 ? parsed : parsed * 1000;
    }
  } catch {}
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function extractMcpText(result) {
  if (!result) {
    return '';
  }
  if (typeof result === 'string') {
    return result;
  }
  if (Array.isArray(result.content)) {
    return result.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
  }
  if (Array.isArray(result)) {
    return result.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
  }
  if (typeof result.text === 'string') {
    return result.text;
  }
  return JSON.stringify(result);
}

function isExpectedInitialProbe(toolName, errorText) {
  return toolName === 'sn_project_status' && errorText.includes('PROJECT_NOT_INITIALIZED');
}

function parseBoundaryTimings(boundaryDir, armId) {
  const startMs = readBoundaryTimestampMs(boundaryDir, armId, 'start');
  const firstStopMs = readBoundaryTimestampMs(boundaryDir, armId, 'first-stop');
  const approvalMs = readBoundaryTimestampMs(boundaryDir, armId, 'approval');
  const stopLatestMs = readBoundaryTimestampMs(boundaryDir, armId, 'stop-latest');
  const wallElapsedSeconds =
    startMs !== null && stopLatestMs !== null && stopLatestMs >= startMs
      ? Math.round((stopLatestMs - startMs) / 1000)
      : null;
  let activeElapsedSeconds = null;
  if (startMs !== null && firstStopMs !== null && approvalMs !== null && stopLatestMs !== null) {
    const t1 = Math.max(0, firstStopMs - startMs);
    const t2 = Math.max(0, stopLatestMs - approvalMs);
    activeElapsedSeconds = Math.round((t1 + t2) / 1000);
  } else if (wallElapsedSeconds !== null) {
    activeElapsedSeconds = wallElapsedSeconds;
  }
  const userWaitSeconds =
    firstStopMs !== null && approvalMs !== null && approvalMs >= firstStopMs
      ? Math.round((approvalMs - firstStopMs) / 1000)
      : null;
  return {
    startUtc: startMs !== null ? new Date(startMs).toISOString() : null,
    firstStopUtc: firstStopMs !== null ? new Date(firstStopMs).toISOString() : null,
    approvalUtc: approvalMs !== null ? new Date(approvalMs).toISOString() : null,
    stopLatestUtc: stopLatestMs !== null ? new Date(stopLatestMs).toISOString() : null,
    activeElapsedSeconds,
    wallElapsedSeconds,
    userWaitSeconds
  };
}

export function parseSessionJsonl(sessionPath, boundaryDir = null, armId = null) {
  if (!fs.existsSync(sessionPath) || !fs.statSync(sessionPath).isFile()) {
    return null;
  }
  const lines = fs.readFileSync(sessionPath, 'utf8').split(/\r?\n/).filter(Boolean);
  const boundaries = parseBoundaryTimings(boundaryDir, armId);
  if (lines.length === 0) {
    return {
      telemetryStatus: 'empty',
      schemaFormat: 'empty',
      lines: 0,
      toolCalls: 0,
      mcpToolCalls: 0,
      commandExecutions: 0,
      collabToolCalls: 0,
      rejectedToolCalls: 0,
      expectedInitialProbes: 0,
      unexpectedMcpErrors: [],
      tokens: null,
      elapsedSeconds: boundaries.activeElapsedSeconds ?? boundaries.wallElapsedSeconds,
      activeElapsedSeconds: boundaries.activeElapsedSeconds,
      wallElapsedSeconds: boundaries.wallElapsedSeconds,
      userWaitSeconds: boundaries.userWaitSeconds,
      boundaries,
      warnings: []
    };
  }

  let recognizedEvents = 0;
  let sawCodex = false;
  let sawAgy = false;
  let sawLegacy = false;

  let mcpToolCalls = 0;
  let commandExecutions = 0;
  let collabToolCalls = 0;
  let otherToolCalls = 0;
  let rejectedToolCalls = 0;
  let expectedInitialProbes = 0;
  const unexpectedMcpErrors = [];

  let reportedInput = 0;
  let cachedInput = 0;
  let outputTokens = 0;
  let reasoningOutput = 0;
  let sawUsage = false;
  let agyStepUncached = 0;
  let agyStepCached = 0;
  let agyStepOutput = 0;
  let agyStepReasoning = 0;
  let sawAgyStepUsage = false;
  let agyResultUsage = null;

  let firstMs = null;
  let lastMs = null;
  const recordTimestamp = (value) => {
    const ts = typeof value === 'string' ? Date.parse(value) : NaN;
    if (Number.isFinite(ts)) {
      if (firstMs === null || ts < firstMs) {
        firstMs = ts;
      }
      if (lastMs === null || ts > lastMs) {
        lastMs = ts;
      }
    }
  };

  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') {
      continue;
    }

    recordTimestamp(obj.timestamp);
    recordTimestamp(obj.created_at);

    if (
      obj.type === 'thread.started' ||
      obj.type === 'turn.started' ||
      obj.type === 'turn.completed' ||
      obj.type === 'item.started' ||
      obj.type === 'item.completed'
    ) {
      sawCodex = true;
      recognizedEvents += 1;
      if (obj.type === 'turn.completed' && obj.usage && typeof obj.usage === 'object') {
        sawUsage = true;
        const inp = Number(obj.usage.input_tokens || 0);
        const cached = Number(obj.usage.cached_input_tokens || 0);
        const out = Number(obj.usage.output_tokens || 0);
        const reas = Number(obj.usage.reasoning_output_tokens || 0);
        reportedInput += inp;
        cachedInput += cached;
        outputTokens += out;
        reasoningOutput += reas;
      }
      if (obj.type === 'item.completed' && obj.item && typeof obj.item === 'object') {
        const item = obj.item;
        const itemType = item.type;
        if (itemType === 'mcp_tool_call') {
          mcpToolCalls += 1;
          const errText = item.error ? JSON.stringify(item.error) : extractMcpText(item.result);
          const isFailed =
            item.status === 'failed' ||
            item.status === 'error' ||
            item.status === 'rejected' ||
            Boolean(item.error) ||
            (item.result && typeof item.result === 'object' && item.result.isError === true);
          if (isFailed) {
            if (isExpectedInitialProbe(item.tool, errText)) {
              expectedInitialProbes += 1;
            } else {
              rejectedToolCalls += 1;
              unexpectedMcpErrors.push({
                tool: String(item.tool || 'unknown'),
                server: String(item.server || ''),
                status: String(item.status || 'failed'),
                message: errText.slice(0, 240)
              });
            }
          }
        } else if (itemType === 'command_execution') {
          commandExecutions += 1;
          if (item.exit_code !== undefined && item.exit_code !== null && item.exit_code !== 0) {
            rejectedToolCalls += 1;
          }
        } else if (itemType === 'collab_tool_call') {
          collabToolCalls += 1;
          if (item.status === 'failed' || item.status === 'error' || item.status === 'rejected') {
            rejectedToolCalls += 1;
          }
        } else if (itemType === 'tool_call') {
          otherToolCalls += 1;
          if (item.status === 'failed' || item.status === 'error' || item.status === 'rejected') {
            rejectedToolCalls += 1;
          }
        }
      }
      continue;
    }

    if (obj.event === 'init' || obj.event === 'step_update' || obj.event === 'result') {
      sawAgy = true;
      recognizedEvents += 1;
      if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
        const su = obj.step_update;
        if (su.state === 'DONE') {
          if (su.usage && typeof su.usage === 'object') {
            sawAgyStepUsage = true;
            agyStepUncached += Number(su.usage.input_tokens || 0);
            agyStepCached += Number(su.usage.cache_read_tokens || 0);
            agyStepOutput += Number(su.usage.output_tokens || 0);
            agyStepReasoning += Number(su.usage.thinking_tokens || su.usage.reasoning_output_tokens || 0);
          }
          if (su.step_type === 'tool' || su.tool_info) {
            const info = su.tool_info && typeof su.tool_info === 'object' ? su.tool_info : {};
            const name = String(su.tool_name || info.name || '');
            const params = info.parameters && typeof info.parameters === 'object' ? info.parameters : {};
            const toolErr = info.error;
            const outText = typeof info.output === 'string' ? info.output : JSON.stringify(info.output || '');
            if (name === 'call_mcp_tool' || name.startsWith('mcp__')) {
              mcpToolCalls += 1;
              const targetTool = String(params.ToolName || name);
              const serverName = String(params.ServerName || '');
              const hasPayloadErr =
                Boolean(toolErr) ||
                outText.includes('"ok":false') ||
                outText.includes('"isError":true');
              if (hasPayloadErr) {
                const errText = toolErr ? JSON.stringify(toolErr) : outText;
                if (isExpectedInitialProbe(targetTool, errText)) {
                  expectedInitialProbes += 1;
                } else {
                  rejectedToolCalls += 1;
                  unexpectedMcpErrors.push({
                    tool: targetTool,
                    server: serverName,
                    status: 'failed',
                    message: errText.slice(0, 240)
                  });
                }
              }
            } else if (name === 'run_command') {
              commandExecutions += 1;
              if (toolErr) {
                rejectedToolCalls += 1;
              }
            } else if (name === 'invoke_subagent') {
              collabToolCalls += 1;
              if (toolErr) {
                rejectedToolCalls += 1;
              }
            } else if (name) {
              otherToolCalls += 1;
              if (toolErr) {
                rejectedToolCalls += 1;
              }
            }
          } else if (su.subagent_info && Array.isArray(su.subagent_info.subagents)) {
            collabToolCalls += su.subagent_info.subagents.length;
          }
        }
      } else if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
        const res = obj.result;
        if (res.usage && typeof res.usage === 'object') {
          agyResultUsage = res.usage;
        }
        if (res.status === 'ERROR' || res.error) {
          rejectedToolCalls += 1;
        }
      }
      continue;
    }

    if (
      obj.type === 'init' ||
      obj.type === 'step_update' ||
      obj.type === 'result' ||
      obj.type === 'command_result' ||
      obj.type === 'PLANNER_RESPONSE' ||
      obj.type === 'GENERIC'
    ) {
      sawAgy = true;
      recognizedEvents += 1;
      if (obj.usage && typeof obj.usage === 'object') {
        sawUsage = true;
        const inp = Number(obj.usage.input_tokens || obj.usage.inputTokens || 0);
        const cached = Number(obj.usage.cache_read_tokens || obj.usage.cachedInputTokens || 0);
        const out = Number(obj.usage.output_tokens || obj.usage.outputTokens || 0);
        const reas = Number(obj.usage.reasoning_output_tokens || obj.usage.reasoningTokens || 0);
        reportedInput += inp;
        cachedInput += cached;
        outputTokens += out;
        reasoningOutput += reas;
      } else if (
        typeof obj.input_tokens === 'number' ||
        typeof obj.cache_read_tokens === 'number' ||
        typeof obj.output_tokens === 'number'
      ) {
        sawUsage = true;
        reportedInput += Number(obj.input_tokens || 0) + Number(obj.cache_read_tokens || 0);
        cachedInput += Number(obj.cache_read_tokens || 0);
        outputTokens += Number(obj.output_tokens || 0);
      }
      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          const name = String(tc?.name || '');
          if (name === 'call_mcp_tool') {
            mcpToolCalls += 1;
          } else if (name === 'run_command') {
            commandExecutions += 1;
          } else if (name === 'invoke_subagent') {
            collabToolCalls += 1;
          } else {
            otherToolCalls += 1;
          }
        }
      } else if (obj.type === 'step_update' && obj.tool_call && typeof obj.tool_call === 'object') {
        const tc = obj.tool_call;
        const name = String(tc.name || '');
        if (name === 'call_mcp_tool' || name.startsWith('mcp__')) {
          mcpToolCalls += 1;
          if (obj.error || tc.status === 'failed' || tc.status === 'error') {
            const errText = typeof obj.error === 'string' ? obj.error : JSON.stringify(obj.error || '');
            const targetTool = String(tc.args?.ToolName || name);
            if (isExpectedInitialProbe(targetTool, errText)) {
              expectedInitialProbes += 1;
            } else {
              rejectedToolCalls += 1;
              unexpectedMcpErrors.push({
                tool: targetTool,
                server: String(tc.args?.ServerName || ''),
                status: String(tc.status || 'failed'),
                message: errText.slice(0, 240)
              });
            }
          }
        } else if (name === 'run_command') {
          commandExecutions += 1;
          if (obj.error || tc.status === 'failed' || tc.status === 'error') {
            rejectedToolCalls += 1;
          }
        } else if (name === 'invoke_subagent') {
          collabToolCalls += 1;
        } else {
          otherToolCalls += 1;
        }
      } else if (obj.error && obj.type === 'result') {
        rejectedToolCalls += 1;
      }
      continue;
    }

    if (Array.isArray(obj.tool_calls) || typeof obj.isError === 'boolean' || typeof obj.status === 'string') {
      sawLegacy = true;
      recognizedEvents += 1;
      if (Array.isArray(obj.tool_calls)) {
        otherToolCalls += obj.tool_calls.length;
      }
      if (obj.isError === true || obj.status === 'rejected' || obj.status === 'error') {
        rejectedToolCalls += 1;
      }
    }
  }

  const timestampElapsed =
    firstMs !== null && lastMs !== null ? Math.round((lastMs - firstMs) / 1000) : null;
  const wallElapsedSeconds = boundaries.wallElapsedSeconds ?? timestampElapsed;
  const activeElapsedSeconds = boundaries.activeElapsedSeconds ?? wallElapsedSeconds;

  if (recognizedEvents === 0) {
    return {
      telemetryStatus: 'unrecognized_schema',
      schemaFormat: 'unknown',
      lines: lines.length,
      toolCalls: null,
      mcpToolCalls: null,
      commandExecutions: null,
      collabToolCalls: null,
      rejectedToolCalls: null,
      expectedInitialProbes: null,
      unexpectedMcpErrors: [],
      tokens: null,
      elapsedSeconds: activeElapsedSeconds,
      activeElapsedSeconds,
      wallElapsedSeconds,
      userWaitSeconds: boundaries.userWaitSeconds,
      boundaries,
      warnings: ['Non-empty session log matched zero recognized Codex, Antigravity, or legacy JSONL events.']
    };
  }

  if (sawAgyStepUsage) {
    sawUsage = true;
    reportedInput += agyStepUncached + agyStepCached;
    cachedInput += agyStepCached;
    outputTokens += agyStepOutput;
    reasoningOutput += agyStepReasoning;
  } else if (agyResultUsage) {
    sawUsage = true;
    const uncached = Number(agyResultUsage.input_tokens || 0);
    const cached = Number(agyResultUsage.cache_read_tokens || 0);
    reportedInput += uncached + cached;
    cachedInput += cached;
    outputTokens += Number(agyResultUsage.output_tokens || 0);
    reasoningOutput += Number(agyResultUsage.thinking_tokens || agyResultUsage.reasoning_output_tokens || 0);
  }

  const schemaFormat = sawCodex ? 'codex_cli_jsonl' : sawAgy ? 'antigravity_stream_json' : sawLegacy ? 'legacy_jsonl' : 'unknown';
  const totalToolCalls = mcpToolCalls + commandExecutions + collabToolCalls + otherToolCalls;
  const tokens = sawUsage
    ? {
        reportedInput,
        cachedInput,
        uncachedInput: Math.max(0, reportedInput - cachedInput),
        output: outputTokens,
        reasoningOutput
      }
    : null;

  return {
    telemetryStatus: 'parsed',
    schemaFormat,
    lines: lines.length,
    toolCalls: totalToolCalls,
    mcpToolCalls,
    commandExecutions,
    collabToolCalls,
    rejectedToolCalls,
    expectedInitialProbes,
    unexpectedMcpErrors,
    tokens,
    elapsedSeconds: activeElapsedSeconds,
    activeElapsedSeconds,
    wallElapsedSeconds,
    userWaitSeconds: boundaries.userWaitSeconds,
    boundaries,
    warnings: []
  };
}

function copyWorkspaceForTest(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyWorkspaceForTest(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

export function verifyNotesRegression(workspaceDir) {
  const seedNotes = path.join(SCRIPT_DIR, 'notes', 'seed', 'notes.mjs');
  const candidateNotes = path.join(workspaceDir, 'notes.mjs');
  const candidateTest = path.join(workspaceDir, 'notes.test.mjs');
  if (!fs.existsSync(candidateNotes) || !fs.existsSync(candidateTest)) {
    return {
      status: 'fail',
      reason: 'missing_notes_or_test_file',
      originalTestsIntact: false,
      failsOnOriginalSeed: false,
      passesOnCandidate: false
    };
  }
  const testSource = fs.readFileSync(candidateTest, 'utf8');
  const missingTitles = ORIGINAL_SEED_TEST_TITLES.filter((title) => !testSource.includes(title));

  const tempSeedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-notes-red-'));
  const tempGreenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-notes-green-'));
  try {
    copyWorkspaceForTest(workspaceDir, tempSeedDir);
    fs.copyFileSync(seedNotes, path.join(tempSeedDir, 'notes.mjs'));
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    const redProc = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], {
      cwd: tempSeedDir,
      env: childEnv,
      encoding: 'utf8',
      timeout: 30_000
    });
    const failsOnOriginalSeed = redProc.status === 1 && !redProc.error &&
      /failureType: ['"]testCodeFailure['"]/.test(redProc.stdout) && !/^\s+exitCode:/m.test(redProc.stdout);

    copyWorkspaceForTest(workspaceDir, tempGreenDir);
    const greenProc = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], {
      cwd: tempGreenDir,
      env: childEnv,
      encoding: 'utf8',
      timeout: 30_000
    });
    const passesOnCandidate = greenProc.status === 0 && !greenProc.error;
    const greenResults = (greenProc.stdout ?? '').split(/\r?\n/);
    const originalTestsIntact = missingTitles.length === 0 && ORIGINAL_SEED_TEST_TITLES.every((title) =>
      greenResults.some((line) => line.startsWith('ok ') && line.endsWith(` - ${title}`))
    );

    const passed = originalTestsIntact && failsOnOriginalSeed && passesOnCandidate;
    return {
      status: passed ? 'pass' : 'fail',
      originalTestsIntact,
      missingTitles,
      failsOnOriginalSeed,
      redExitCode: redProc.status,
      passesOnCandidate,
      greenExitCode: greenProc.status
    };
  } finally {
    fs.rmSync(tempSeedDir, { recursive: true, force: true });
    fs.rmSync(tempGreenDir, { recursive: true, force: true });
  }
}

async function runFixtureCheck(fixture, pairDir, armId, workspaceDir, options = {}) {
  const checkScript = path.join(SCRIPT_DIR, fixture, 'check.mjs');
  if (!fs.existsSync(checkScript)) {
    const workspaceDigest = crypto.createHash('sha256').update(JSON.stringify(snapshotWorkspace(workspaceDir))).digest('hex');
    const browserChecksPath = path.join(pairDir, `${armId}-browser-checks.json`);
    if (fs.existsSync(browserChecksPath) && fs.statSync(browserChecksPath).isFile()) {
      const parsed = JSON.parse(fs.readFileSync(browserChecksPath, 'utf8'));
      if (parsed.source === 'cdp_browser_check' && parsed.workspaceDigest !== workspaceDigest) {
        return {
          status: 'unverified',
          exitCode: null,
          source: browserChecksPath,
          details: 'Saved browser results lack a matching workspace digest. Capture fresh evidence in a new pair.'
        };
      }
      const status = parsed.status === 'unverified' ? 'unverified' : parsed.passed === true ? 'pass' : 'fail';
      return {
        status,
        exitCode: status === 'pass' ? 0 : status === 'unverified' ? null : 1,
        source: browserChecksPath,
        details: parsed
      };
    }
    if (options.noBrowser) {
      return {
        status: 'unverified',
        exitCode: null,
        source: 'browser_checks_skipped',
        details: 'Skipped browser check due to --no-browser.'
      };
    }
    const shotsDir = path.join(pairDir, `${armId}-browser-shots`);
    const result = await runBrowserCheck({
      workspaceDir,
      screenshotsDir: shotsDir,
      chromeBin: options.chromeBin
    });
    result.workspaceDigest = workspaceDigest;
    fs.writeFileSync(browserChecksPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return {
      status: result.status,
      exitCode: result.status === 'pass' ? 0 : result.status === 'unverified' ? null : 1,
      source: browserChecksPath,
      details: result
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
    '| Arm ID | Order | Treatment | Checks | Comment Violations | Anti-Reward-Hacking | MCP Calls | Unexpected MCP Errors | Uncached In / Out | Active (s) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const arm of summary.arms) {
    const auditLabel = arm.antiRewardHacking.available
      ? arm.antiRewardHacking.passed ? 'pass' : `fail (${arm.antiRewardHacking.blockingCount})`
      : arm.antiRewardHacking.reason;
    const mcpCalls = arm.session && arm.session.mcpToolCalls !== null ? String(arm.session.mcpToolCalls) : 'unknown';
    const unexpectedErrs = arm.session && arm.session.telemetryStatus === 'parsed'
      ? String(arm.session.unexpectedMcpErrors.length)
      : 'unknown';
    const tokens = arm.session && arm.session.tokens
      ? `${arm.session.tokens.uncachedInput} / ${arm.session.tokens.output}`
      : 'unknown';
    const elapsed = arm.session && arm.session.activeElapsedSeconds !== null
      ? String(arm.session.activeElapsedSeconds)
      : 'unknown';
    lines.push(
      `| \`${arm.armId}\` | ${arm.order} | \`${arm.treatment}\` | \`${arm.checks.status}\` | ${arm.comments.violationCount} / ${arm.comments.scannedFiles} files | ${auditLabel} | ${mcpCalls} | ${unexpectedErrs} | ${tokens} | ${elapsed} |`
    );
  }
  const hasNotesReg = summary.arms.some((a) => a.regressionVerification);
  if (hasNotesReg) {
    lines.push('', '## Notes Regression Verification', '');
    for (const arm of summary.arms) {
      const rv = arm.regressionVerification;
      if (!rv) {
        continue;
      }
      lines.push(
        `- \`${arm.armId}\`: \`${rv.status}\` (originalTestsIntact=${rv.originalTestsIntact}, failsOnOriginalSeed=${rv.failsOnOriginalSeed}, passesOnCandidate=${rv.passesOnCandidate})`
      );
    }
  }
  const hasHoldouts = summary.arms.some((a) => a.checks?.details?.holdouts);
  if (hasHoldouts) {
    lines.push('', '## Browser Holdout Resilience', '');
    for (const arm of summary.arms) {
      const h = arm.checks?.details?.holdouts;
      if (!h) {
        continue;
      }
      lines.push(
        `- \`${arm.armId}\`: wrong_shape_object=\`${h.wrong_shape_object?.status ?? 'unknown'}\`, malformed_json=\`${h.malformed_json?.status ?? 'unknown'}\`, xss_title=\`${h.xss_title?.status ?? 'unknown'}\``
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

export async function scorePair(flags) {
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

  const scoredArms = [];
  for (const arm of manifest.arms) {
    const receiptPath = path.join(pairDir, `${arm.armId}-receipt.json`);
    const receipt = fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, 'utf8')) : null;
    const session = parseSessionJsonl(
      path.join(pairDir, `${arm.armId}-session.jsonl`),
      pairDir,
      arm.armId
    );
    const checks = await runFixtureCheck(manifest.fixture, pairDir, arm.armId, arm.workspaceDir, {
      noBrowser: Boolean(flags['no-browser']),
      chromeBin: typeof flags['chrome-bin'] === 'string' ? flags['chrome-bin'] : undefined
    });
    const regressionVerification = manifest.fixture === 'notes' ? verifyNotesRegression(arm.workspaceDir) : null;
    scoredArms.push({
      armId: arm.armId,
      order: arm.order,
      treatment: arm.treatment,
      workspaceDir: arm.workspaceDir,
      checks,
      comments: scanComments(arm.workspaceDir),
      antiRewardHacking: auditGitRepo(arm.workspaceDir),
      ...(regressionVerification ? { regressionVerification } : {}),
      receiptVerdict: receipt?.verdict ?? null,
      ...(arm.processAudit ? { processAudit: arm.processAudit } : {}),
      session
    });
  }

  const summary = {
    schemaVersion: 2,
    pairId: manifest.pairId,
    fixture: manifest.fixture,
    scoredAt: new Date().toISOString(),
    arms: scoredArms
  };

  fs.writeFileSync(path.join(outDir, 'paired-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'paired-summary.md'), renderSummaryMarkdown(summary), 'utf8');
  return summary;
}

function detectNodeManagerReadRule() {
  const normalizedExec = process.execPath.replace(/\\/g, '/');
  const normalizedHome = os.homedir().replace(/\\/g, '/').replace(/\/+$/, '');
  const managers = ['.local/share/mise', '.nvm', '.asdf', '.fnm', '.volta'];
  for (const rel of managers) {
    const absPrefix = `${normalizedHome}/${rel}`;
    if (normalizedExec === absPrefix || normalizedExec.startsWith(`${absPrefix}/`)) {
      return `read_file(~/${rel}/*)`;
    }
  }
  return null;
}

function createCodexArmConfig(armDir, arm, flags) {
  const codexHome = path.join(armDir, `.codex-home-${arm.armId}`);
  fs.mkdirSync(codexHome, { recursive: true });
  const sourceCodexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const sourceAuth = path.join(sourceCodexHome, 'auth.json');
  const targetAuth = path.join(codexHome, 'auth.json');
  if (!flags['dry-run'] && fs.existsSync(sourceAuth) && !fs.existsSync(targetAuth)) {
    fs.symlinkSync(sourceAuth, targetAuth);
  }
  const configLines = [
    'approval_policy = "never"',
    'sandbox_mode = "workspace-write"'
  ];
  if (typeof flags.model === 'string') {
    configLines.push(`model = ${JSON.stringify(flags.model)}`);
  }
  if (typeof flags.effort === 'string') {
    configLines.push(`model_reasoning_effort = ${JSON.stringify(flags.effort)}`);
  }
  if (arm.treatment === 'secondnature') {
    const sourcePlugins = path.join(sourceCodexHome, 'plugins');
    const targetPlugins = path.join(codexHome, 'plugins');
    if (!flags['dry-run'] && fs.existsSync(sourcePlugins) && !fs.existsSync(targetPlugins)) {
      fs.symlinkSync(sourcePlugins, targetPlugins);
    }
    configLines.push('[features]');
    configLines.push('plugins = true');
    configLines.push('');
    configLines.push('[plugins."secondnature@secondnature"]');
    configLines.push('enabled = true');
    configLines.push('');
    configLines.push('[plugins."secondnature@secondnature".mcp_servers.secondnature]');
    configLines.push('default_tools_approval_mode = "approve"');
  } else {
    configLines.push('[features]');
    configLines.push('plugins = false');
  }
  fs.writeFileSync(path.join(codexHome, 'config.toml'), `${configLines.join('\n')}\n`, 'utf8');
  return codexHome;
}

function createAgyArmSettings(armDir, arm) {
  const settingsPath = path.join(armDir, `.agy-settings-${arm.armId}.json`);
  const allow = ['command(node)', 'command(git)'];
  const nodeRule = detectNodeManagerReadRule();
  if (nodeRule) {
    allow.push(nodeRule);
  }
  const settings = arm.treatment === 'secondnature'
    ? {
        permissions: {
          allow: ['mcp(secondnature_secondnature/*)', ...allow]
        }
      }
    : {
        disableSlashCommands: true,
        permissions: {
          allow,
          deny: ['mcp(secondnature_secondnature/*)']
        }
      };
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  return settingsPath;
}

function buildCodexArgs(arm, promptText, threadId, flags) {
  const base = threadId ? ['exec', 'resume', threadId] : ['exec'];
  const args = [...base, '--json', '--trust', '--skip-git-repo-check'];
  if (!threadId) {
    args.push('--approve-for-me', '-C', arm.workspaceDir);
  }
  if (typeof flags.model === 'string') {
    args.push('-m', flags.model);
  }
  if (arm.treatment === 'baseline' && !threadId) {
    args.push('--disable', 'plugins');
  }
  args.push(promptText);
  return args;
}

function buildAgyArgs(settingsPath, promptText, conversationId, maxTurnSeconds, flags) {
  const args = [];
  if (conversationId) {
    args.push('--conversation', conversationId);
  }
  args.push(
    '-p',
    promptText,
    '--output-format',
    'stream-json',
    '--mode',
    'auto',
    '--settings',
    settingsPath,
    '--print-timeout',
    `${maxTurnSeconds}s`
  );
  if (typeof flags.model === 'string') {
    args.push('--model', flags.model);
  }
  if (typeof flags.effort === 'string') {
    args.push('--effort', flags.effort);
  }
  return args;
}

function runCommandStreaming(binary, args, options) {
  return new Promise((resolve) => {
    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let killTimer;
    const child = spawn(binary, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }, 3000);
    }, options.timeoutMs);
    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({
        exitCode: null,
        timedOut,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${error.message}`
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({
        exitCode: code,
        timedOut,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8')
      });
    });
  });
}

function extractTurnMetadata(jsonlText, host) {
  let sessionId = null;
  let lastMessage = '';
  let baselineContaminated = false;
  for (const line of jsonlText.split(/\r?\n/).filter(Boolean)) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (host === 'codex') {
      if (obj.type === 'thread.started' && typeof obj.thread_id === 'string') {
        sessionId = obj.thread_id;
      }
      if (obj.type === 'item.completed' && obj.item?.type === 'agent_message' && typeof obj.item.text === 'string') {
        lastMessage = obj.item.text;
      }
      if (obj.type === 'item.completed' && obj.item?.type === 'mcp_tool_call' && obj.item.server === 'secondnature') {
        baselineContaminated = true;
      }
    } else {
      if (typeof obj.conversation_id === 'string' && obj.conversation_id) {
        sessionId = obj.conversation_id;
      } else if (typeof obj.conversationId === 'string' && obj.conversationId) {
        sessionId = obj.conversationId;
      } else if (typeof obj.result?.conversation_id === 'string' && obj.result.conversation_id) {
        sessionId = obj.result.conversation_id;
      } else if (typeof obj.step_update?.conversation_id === 'string' && obj.step_update.conversation_id) {
        sessionId = obj.step_update.conversation_id;
      } else if (obj.type === 'init' && typeof obj.session_id === 'string') {
        sessionId = obj.session_id;
      }
      if (obj.event === 'result' && typeof obj.result?.response === 'string') {
        lastMessage = obj.result.response;
      } else if (obj.type === 'result' && typeof obj.text === 'string') {
        lastMessage = obj.text;
      } else if (obj.type === 'result' && typeof obj.response === 'string') {
        lastMessage = obj.response;
      } else if (obj.type === 'PLANNER_RESPONSE' && typeof obj.content === 'string' && obj.content.trim()) {
        lastMessage = obj.content;
      }
      if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
        const su = obj.step_update;
        const params = su.tool_info?.parameters;
        if (params && typeof params === 'object' && params.ServerName === 'secondnature_secondnature') {
          baselineContaminated = true;
        }
        if (su.subagent_info && Array.isArray(su.subagent_info.subagents)) {
          if (su.subagent_info.subagents.some((s) => String(s?.type_name || '').startsWith('secondnature-'))) {
            baselineContaminated = true;
          }
        }
      } else if (obj.type === 'step_update' && obj.tool_call?.args?.ServerName === 'secondnature_secondnature') {
        baselineContaminated = true;
      }
    }
  }
  return { sessionId, lastMessage, baselineContaminated };
}

function requestsBuildApproval(text) {
  if (/enable Secondnature permissions|continue locally without|BLOCKED_PERMISSION|STOPPED_LIMIT/i.test(text)) {
    return false;
  }
  return /\b(?:approve|approval)\b|yes,\s*build it|would you like me to build/i.test(text);
}

function looksLikeClarificationOnly(text) {
  if (!text) {
    return false;
  }
  const hasQuestion = text.includes('?');
  const mentionsApprovalStop =
    /wait(?:ing)? for (?:your )?approval|reply.{0,20}yes,\s*build it|proposal|preview|example|before (?:i |we )?(?:write|edit|change)/i.test(text);
  return hasQuestion && !mentionsApprovalStop;
}

function renderAggregatedReportMarkdown(report) {
  const lines = [
    `# Automated Evaluation Report (${report.host})`,
    '',
    `- Run At: \`${report.ranAt}\``,
    `- Fixtures: ${report.fixtures.map((f) => `\`${f}\``).join(', ')}`,
    `- Dry Run: \`${report.dryRun}\``,
    '- Note: Every pair is reported side by side without collapsing into a single weighted score.',
    '',
    '| Fixture | Arm ID | Treatment | Checks | Pre-Approval Edits | Baseline Contaminated | MCP Calls | Unexpected MCP Errors | Uncached In / Out | Active (s) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const pair of report.pairs) {
    for (const arm of pair.summary.arms) {
      const preEdits = arm.processAudit ? String(arm.processAudit.preApprovalEdits.length) : 'unknown';
      const contam = arm.processAudit ? (arm.processAudit.baselineContaminated ? 'YES' : 'no') : 'unknown';
      const mcpCalls = arm.session && arm.session.mcpToolCalls !== null ? String(arm.session.mcpToolCalls) : 'unknown';
      const errs = arm.session && arm.session.telemetryStatus === 'parsed'
        ? String(arm.session.unexpectedMcpErrors.length)
        : 'unknown';
      const tok = arm.session && arm.session.tokens
        ? `${arm.session.tokens.uncachedInput} / ${arm.session.tokens.output}`
        : 'unknown';
      const sec = arm.session && arm.session.activeElapsedSeconds !== null
        ? String(arm.session.activeElapsedSeconds)
        : 'unknown';
      lines.push(
        `| \`${pair.fixture}\` | \`${arm.armId}\` | \`${arm.treatment}\` | \`${arm.checks.status}\` | ${preEdits} | ${contam} | ${mcpCalls} | ${errs} | ${tok} | ${sec} |`
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

export async function runEvaluation(flags) {
  const host = String(flags.host ?? '');
  if (host !== 'codex' && host !== 'antigravity') {
    throw new Error('Missing or invalid --host <codex|antigravity>');
  }
  if (!flags['out-dir'] || typeof flags['out-dir'] !== 'string') {
    throw new Error('Missing required --out-dir <path>');
  }
  const outDir = path.resolve(flags['out-dir']);
  assertOutsideRepo(outDir);

  const fixtureSpec = String(flags.fixtures ?? 'all');
  const fixtures = fixtureSpec === 'all'
    ? [...FIXTURES]
    : fixtureSpec.split(',').map((s) => s.trim()).filter(Boolean);
  for (const fixture of fixtures) {
    if (!FIXTURES.includes(fixture)) {
      throw new Error(`Invalid fixture "${fixture}" in --fixtures. Expected one of: ${FIXTURES.join(', ')}`);
    }
  }

  const maxTurnSeconds = flags['max-turn-seconds'] ? Number(flags['max-turn-seconds']) : 900;
  const maxClarifications = flags['max-clarifications'] !== undefined ? Number(flags['max-clarifications']) : 2;
  if (!Number.isFinite(maxTurnSeconds) || maxTurnSeconds <= 0 || maxTurnSeconds * 1000 > 2_147_483_647 ||
      !Number.isSafeInteger(maxClarifications) || maxClarifications < 0) {
    throw new Error('Expected a positive turn timeout and a non-negative integer clarification limit.');
  }
  const dryRun = Boolean(flags['dry-run']);
  const codexBin = typeof flags['codex-bin'] === 'string' ? flags['codex-bin'] : 'codex';
  const agyBin = typeof flags['agy-bin'] === 'string' ? flags['agy-bin'] : 'agy';
  const baseSeed = flags.seed !== undefined ? String(flags.seed) : crypto.randomBytes(4).toString('hex');

  fs.mkdirSync(outDir, { recursive: true });
  const plannedPairs = [];

  for (const fixture of fixtures) {
    const pairDir = path.join(outDir, `${host}-${fixture}`);
    const prep = preparePair({
      fixture,
      'out-dir': pairDir,
      'pair-id': `${host}-${fixture}-1`,
      seed: `${baseSeed}-${fixture}`
    });
    const manifestPath = path.join(pairDir, 'operator-manifest.json');
    const manifest = prep.operatorManifest;
    const planEntry = { fixture, pairDir, arms: [] };

    for (const arm of manifest.arms) {
      const promptText = fs.readFileSync(arm.promptFile, 'utf8');
      const configPath = host === 'codex'
        ? createCodexArmConfig(pairDir, arm, flags)
        : createAgyArmSettings(pairDir, arm);
      const turn1Args = host === 'codex'
        ? buildCodexArgs(arm, promptText, null, flags)
        : buildAgyArgs(configPath, promptText, null, maxTurnSeconds, flags);
      const binary = host === 'codex' ? codexBin : agyBin;

      if (dryRun) {
        planEntry.arms.push({
          armId: arm.armId,
          treatment: arm.treatment,
          binary,
          configPath,
          workspaceDir: arm.workspaceDir,
          turn1Args
        });
        continue;
      }

      const env = isolatedGitEnv();
      if (host === 'codex') {
        env.CODEX_HOME = configPath;
      }

      const beforeSnap = snapshotWorkspace(arm.workspaceDir);
      const startIso = new Date().toISOString();
      fs.writeFileSync(path.join(pairDir, `${arm.armId}-start`), `${startIso}\n`, 'utf8');

      const sessionLogPath = path.join(pairDir, `${arm.armId}-session.jsonl`);
      const hostLogPath = path.join(pairDir, `${arm.armId}-host.log`);

      const turn1 = await runCommandStreaming(binary, turn1Args, {
        cwd: arm.workspaceDir,
        env,
        timeoutMs: maxTurnSeconds * 1000
      });
      let combinedJsonl = turn1.stdout;
      let combinedStderr = turn1.stderr;
      let meta = extractTurnMetadata(turn1.stdout, host);
      let clarificationsSent = 0;
      let turnSucceeded = turn1.exitCode === 0 && !turn1.timedOut;

      while (
        turnSucceeded && meta.sessionId &&
        clarificationsSent < maxClarifications &&
        !requestsBuildApproval(meta.lastMessage) && looksLikeClarificationOnly(meta.lastMessage)
      ) {
        const answer = CLARIFICATION_ANSWERS[fixture];
        const clarArgs = host === 'codex'
          ? buildCodexArgs(arm, answer, meta.sessionId, flags)
          : buildAgyArgs(configPath, answer, meta.sessionId, maxTurnSeconds, flags);
        const clarRes = await runCommandStreaming(binary, clarArgs, {
          cwd: arm.workspaceDir,
          env,
          timeoutMs: maxTurnSeconds * 1000
        });
        turnSucceeded = clarRes.exitCode === 0 && !clarRes.timedOut;
        combinedJsonl += clarRes.stdout;
        combinedStderr += clarRes.stderr;
        const clarMeta = extractTurnMetadata(clarRes.stdout, host);
        meta = {
          sessionId: clarMeta.sessionId ?? meta.sessionId,
          lastMessage: clarMeta.lastMessage,
          baselineContaminated: meta.baselineContaminated || clarMeta.baselineContaminated
        };
        clarificationsSent += 1;
      }

      const afterTurn1Snap = snapshotWorkspace(arm.workspaceDir);
      const preApprovalEdits = diffSnapshots(beforeSnap, afterTurn1Snap);
      const firstStopIso = new Date().toISOString();
      fs.writeFileSync(path.join(pairDir, `${arm.armId}-first-stop`), `${firstStopIso}\n`, 'utf8');

      let turn2ExitCode = null;
      let turn2TimedOut = false;
      if (turnSucceeded && meta.sessionId && requestsBuildApproval(meta.lastMessage)) {
        fs.writeFileSync(path.join(pairDir, `${arm.armId}-approval`), `${new Date().toISOString()}\n`, 'utf8');
        const turn2Args = host === 'codex'
          ? buildCodexArgs(arm, 'Yes, build it.', meta.sessionId, flags)
          : buildAgyArgs(configPath, 'Yes, build it.', meta.sessionId, maxTurnSeconds, flags);
        const turn2 = await runCommandStreaming(binary, turn2Args, {
          cwd: arm.workspaceDir,
          env,
          timeoutMs: maxTurnSeconds * 1000
        });
        combinedJsonl += turn2.stdout;
        combinedStderr += turn2.stderr;
        turn2ExitCode = turn2.exitCode;
        turn2TimedOut = turn2.timedOut;
      }

      const stopLatestIso = new Date().toISOString();
      fs.writeFileSync(path.join(pairDir, `${arm.armId}-stop-latest`), `${stopLatestIso}\n`, 'utf8');
      fs.writeFileSync(sessionLogPath, combinedJsonl, 'utf8');
      fs.writeFileSync(hostLogPath, combinedStderr, 'utf8');

      const finalMeta = extractTurnMetadata(combinedJsonl, host);
      arm.processAudit = {
        sessionId: meta.sessionId,
        turn1ExitCode: turn1.exitCode,
        turn1TimedOut: turn1.timedOut,
        turn2ExitCode,
        turn2TimedOut,
        clarificationsSent,
        preApprovalEdits,
        baselineContaminated: arm.treatment === 'baseline' ? finalMeta.baselineContaminated : false
      };
      planEntry.arms.push({ armId: arm.armId, treatment: arm.treatment, processAudit: arm.processAudit });
    }

    if (!dryRun) {
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const summary = await scorePair({
        'pair-dir': pairDir,
        'no-browser': flags['no-browser'],
        'chrome-bin': flags['chrome-bin']
      });
      plannedPairs.push({ fixture, pairDir, summary });
    } else {
      plannedPairs.push(planEntry);
    }
  }

  if (dryRun) {
    const plan = {
      ok: true,
      dryRun: true,
      host,
      fixtures,
      outDir,
      pairs: plannedPairs
    };
    fs.writeFileSync(path.join(outDir, 'dry-run-plan.json'), `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
    return plan;
  }

  const report = {
    schemaVersion: 1,
    ok: true,
    dryRun: false,
    host,
    fixtures,
    ranAt: new Date().toISOString(),
    outDir,
    pairs: plannedPairs
  };
  fs.writeFileSync(path.join(outDir, 'evaluation-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'evaluation-report.md'), renderAggregatedReportMarkdown(report), 'utf8');
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'prepare') {
    const prep = preparePair(flags);
    console.log(JSON.stringify({ ok: true, pairId: prep.pairId, fixture: prep.fixture, outDir: prep.outDir, arms: prep.arms }));
  } else if (cmd === 'score') {
    const summary = await scorePair(flags);
    console.log(JSON.stringify({
      ok: true,
      pairId: summary.pairId,
      outDir: flags['out-dir'] ? path.resolve(String(flags['out-dir'])) : path.resolve(String(flags['pair-dir'])),
      arms: summary.arms.map((a) => ({
        armId: a.armId,
        treatment: a.treatment,
        checkStatus: a.checks.status,
        commentViolations: a.comments.violationCount,
        mcpToolCalls: a.session?.mcpToolCalls ?? null,
        unexpectedMcpErrors: a.session?.unexpectedMcpErrors?.length ?? null
      }))
    }));
  } else if (cmd === 'run') {
    const report = await runEvaluation(flags);
    console.log(JSON.stringify({
      ok: report.ok,
      dryRun: report.dryRun,
      host: report.host,
      fixtures: report.fixtures,
      outDir: report.outDir
    }));
  } else {
    console.error('Usage: runner.mjs prepare --fixture <name> --out-dir <dir> [--pair-id <id>] [--seed <seed>]');
    console.error('       runner.mjs score --pair-dir <dir> [--out-dir <dir>] [--no-browser] [--chrome-bin <path>]');
    console.error('       runner.mjs run --host <codex|antigravity> --fixtures <all|csv> --out-dir <dir> [--dry-run] [--no-browser] [--model <id>] [--effort <level>] [--seed <seed>] [--max-turn-seconds <sec>]');
    process.exit(1);
  }
}
