import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findContainingGitRoots,
  isPathInsideDir,
  resolveRealOrNormalized,
  sha256Hex
} from './hygiene.js';
import { DEFAULT_STRUCTURAL_LIMITS, HoldReason, ProjectState, SecondnatureError } from './types.js';

const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 30000;
const LOCK_RETRY_MS = 25;

export type DataRootSource = 'explicit' | 'SECONDNATURE_DATA_DIR' | 'PLUGIN_DATA' | 'default';

export interface ProjectPaths {
  projectDir: string;
  briefPath: string;
  decisionsPath: string;
  planPath: string;
  tasksPath: string;
  receiptPath: string;
  standaloneReceiptPath: string;
  lockPath: string;
  previewsDir: string;
  runsDir: string;
  workspacePath?: string;
  dataRoot?: string;
  dataRootSource?: DataRootSource;
}

export function resolveDataRootWithSource(overrideRoot?: string): { root: string; source: DataRootSource } {
  if (overrideRoot && overrideRoot.trim().length > 0) {
    return { root: path.resolve(overrideRoot), source: 'explicit' };
  }
  if (process.env.SECONDNATURE_DATA_DIR && process.env.SECONDNATURE_DATA_DIR.trim().length > 0) {
    return { root: path.resolve(process.env.SECONDNATURE_DATA_DIR), source: 'SECONDNATURE_DATA_DIR' };
  }
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim().length > 0) {
    return { root: path.resolve(process.env.PLUGIN_DATA), source: 'PLUGIN_DATA' };
  }
  return { root: path.join(os.homedir(), '.local', 'share', 'secondnature'), source: 'default' };
}

export function resolveDataRoot(overrideRoot?: string): string {
  return resolveDataRootWithSource(overrideRoot).root;
}

export function computeProjectId(workspacePath: string): string {
  const real = resolveRealOrNormalized(workspacePath);
  return sha256Hex(real).slice(0, 16);
}

function formatDataRootSource(source: DataRootSource): string {
  if (source === 'explicit') {
    return 'explicit dataRoot / --data-dir';
  }
  if (source === 'default') {
    return 'default (~/.local/share/secondnature)';
  }
  return `environment variable ${source}`;
}

export function assertExternalStoragePaths(
  workspacePath: string,
  dataRootPath: string,
  source: DataRootSource,
  paths: Pick<ProjectPaths, 'projectDir' | 'previewsDir' | 'runsDir' | 'lockPath' | 'tasksPath'>
): void {
  const gitRoots = findContainingGitRoots(workspacePath);
  const realDataRoot = resolveRealOrNormalized(dataRootPath);
  const candidateChecks: Array<{ label: string; realPath: string }> = [
    { label: 'dataRoot', realPath: realDataRoot },
    { label: 'projectDir', realPath: resolveRealOrNormalized(paths.projectDir) },
    { label: 'previewsDir', realPath: resolveRealOrNormalized(paths.previewsDir) },
    { label: 'runsDir', realPath: resolveRealOrNormalized(paths.runsDir) },
    { label: 'lockPath', realPath: resolveRealOrNormalized(paths.lockPath) },
    { label: 'tasksPath', realPath: resolveRealOrNormalized(paths.tasksPath) }
  ];

  for (const protectedRoot of gitRoots.protectedRoots) {
    for (const candidate of candidateChecks) {
      const insideProtected = isPathInsideDir(candidate.realPath, protectedRoot);
      const encompassesProtected =
        candidate.label === 'projectDir' && isPathInsideDir(protectedRoot, candidate.realPath);
      if (insideProtected || encompassesProtected) {
        const legacyExists = fs.existsSync(paths.tasksPath) || fs.existsSync(paths.projectDir);
        const legacyGuidance = legacyExists
          ? ' Existing files at that location were left untouched; move or back them up manually to an external directory outside the repository before resuming.'
          : ' No directories, locks, or records were created.';
        throw new SecondnatureError(
          'UNSAFE_DATA_ROOT',
          `Refusing to store Secondnature workflow state inside the workspace or containing Git worktree (${candidate.label} "${candidate.realPath}" overlaps protected root "${protectedRoot}", configured via ${formatDataRootSource(source)}). Configure an external directory outside the repository (for example, unset ${source === 'SECONDNATURE_DATA_DIR' || source === 'PLUGIN_DATA' ? source : 'SECONDNATURE_DATA_DIR'} or point it to ~/.local/share/secondnature).${legacyGuidance}`,
          {
            source,
            configuredDataRoot: dataRootPath,
            resolvedDataRoot: realDataRoot,
            unsafeTarget: candidate.label,
            unsafeResolvedPath: candidate.realPath,
            protectedRoot,
            gitWorktreeRoot: gitRoots.worktreeRoot ?? null,
            legacyRecordsPresent: legacyExists
          }
        );
      }
    }
  }
}

export function getProjectPaths(workspacePath: string, dataRoot?: string): ProjectPaths {
  const { root, source } = resolveDataRootWithSource(dataRoot);
  const projectId = computeProjectId(workspacePath);
  const projectDir = path.join(root, 'projects', projectId);
  const paths: ProjectPaths = {
    projectDir,
    briefPath: path.join(projectDir, 'brief.md'),
    decisionsPath: path.join(projectDir, 'decisions.md'),
    planPath: path.join(projectDir, 'plan.md'),
    tasksPath: path.join(projectDir, 'tasks.json'),
    receiptPath: path.join(projectDir, 'receipt.md'),
    standaloneReceiptPath: path.join(projectDir, 'standalone-receipt.md'),
    lockPath: path.join(projectDir, '.lock'),
    previewsDir: path.join(projectDir, 'previews'),
    runsDir: path.join(projectDir, 'runs'),
    workspacePath: resolveRealOrNormalized(workspacePath),
    dataRoot: root,
    dataRootSource: source
  };
  assertExternalStoragePaths(workspacePath, root, source, paths);
  return paths;
}

function assertPathsSafeBeforeWrite(paths: ProjectPaths): void {
  if (paths.workspacePath && paths.dataRoot) {
    assertExternalStoragePaths(
      paths.workspacePath,
      paths.dataRoot,
      paths.dataRootSource ?? 'explicit',
      paths
    );
  }
}

export function ensureProjectLayout(paths: ProjectPaths): void {
  assertPathsSafeBeforeWrite(paths);
  fs.mkdirSync(paths.projectDir, { recursive: true });
  fs.mkdirSync(paths.previewsDir, { recursive: true });
}

export function archiveCurrentRun(paths: ProjectPaths): string {
  assertPathsSafeBeforeWrite(paths);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const shortId = crypto.randomBytes(4).toString('hex');
  const runName = `${timestamp}-${shortId}`;
  const archiveDir = path.join(paths.runsDir, runName);
  const stagingDir = path.join(paths.runsDir, `.${runName}.${process.pid}.tmp`);

  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const recordFiles: Array<[string, string]> = [
      [paths.briefPath, 'brief.md'],
      [paths.decisionsPath, 'decisions.md'],
      [paths.planPath, 'plan.md'],
      [paths.tasksPath, 'tasks.json'],
      [paths.receiptPath, 'receipt.md'],
      [paths.standaloneReceiptPath, 'standalone-receipt.md']
    ];
    for (const [src, name] of recordFiles) {
      if (fs.existsSync(src) && fs.statSync(src).isFile()) {
        fs.copyFileSync(src, path.join(stagingDir, name));
      }
    }
    if (fs.existsSync(paths.previewsDir) && fs.statSync(paths.previewsDir).isDirectory()) {
      fs.cpSync(paths.previewsDir, path.join(stagingDir, 'previews'), { recursive: true });
    }
    fs.renameSync(stagingDir, archiveDir);
  } catch (error) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    throw error;
  }

  for (const filePath of [
    paths.briefPath,
    paths.decisionsPath,
    paths.planPath,
    paths.tasksPath,
    paths.receiptPath,
    paths.standaloneReceiptPath
  ]) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {}
  }
  if (fs.existsSync(paths.previewsDir)) {
    fs.rmSync(paths.previewsDir, { recursive: true, force: true });
  }
  ensureProjectLayout(paths);
  return archiveDir;
}

export function atomicWriteFile(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(tempPath, 'w', 0o600);
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {}
    throw error;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    return err.code === 'EPERM';
  }
}

function tryClearStaleLock(lockPath: string): boolean {
  try {
    const stat = fs.statSync(lockPath);
    const ageMs = Date.now() - stat.mtimeMs;
    const raw = fs.readFileSync(lockPath, 'utf8');
    let holderPid = -1;
    try {
      const parsed = JSON.parse(raw) as { pid?: number };
      if (typeof parsed.pid === 'number') {
        holderPid = parsed.pid;
      }
    } catch {}
    if (ageMs > LOCK_STALE_MS || (holderPid > 0 && !isProcessAlive(holderPid))) {
      fs.unlinkSync(lockPath);
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function sleepSync(ms: number): void {
  const view = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(view, 0, 0, ms);
}

export function withProjectLock<T>(paths: ProjectPaths, fn: () => T): T {
  assertPathsSafeBeforeWrite(paths);
  fs.mkdirSync(paths.projectDir, { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;

  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(paths.lockPath, 'wx', 0o600);
      fs.writeSync(
        fd,
        JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }),
        0,
        'utf8'
      );
      fs.closeSync(fd);
      acquired = true;
      break;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') {
        throw error;
      }
      if (!tryClearStaleLock(paths.lockPath)) {
        sleepSync(LOCK_RETRY_MS);
      }
    }
  }

  if (!acquired) {
    throw new SecondnatureError(
      'LOCK_TIMEOUT',
      'Timed out waiting for exclusive Secondnature project state lock.',
      { lockPath: paths.lockPath }
    );
  }

  try {
    return fn();
  } finally {
    try {
      fs.unlinkSync(paths.lockPath);
    } catch {}
  }
}

export function renderBriefMarkdown(state: ProjectState): string {
  const lines: string[] = [
    '# Project Brief',
    '',
    `- Project ID: \`${state.projectId}\``,
    ...(state.runId ? [`- Run ID: \`${state.runId}\``] : []),
    `- Workspace: \`${state.workspacePath}\``,
    `- Assignment: \`${state.assignmentType}\``,
    `- Workflow Mode: \`${state.workflowMode ?? 'full'}\``,
    `- Phase: \`${state.phase}\``,
    ...(state.holdState ? [`- Hold State: \`${state.holdState.reason}\``] : []),
    `- UI Product: \`${state.hasUi ? 'yes' : 'no'}\``,
    ...(state.originalRequestRedacted
      ? [
          `- Request Privacy: \`explicitly_redacted\` (${state.redactedSensitiveCount ?? 1} sensitive fragment(s) excluded by caller option)`
        ]
      : []),
    '',
    state.originalRequestRedacted ? '## Original Request (Redacted by Explicit Choice)' : '## Original Request (Verbatim)',
    '',
    '```text',
    state.originalRequest,
    '```',
    '',
    '## Requirements',
    ''
  ];

  if (state.requirements.length === 0) {
    lines.push('_None recorded yet._');
  } else {
    for (const req of state.requirements) {
      lines.push(`### ${req.id} [${req.status}, rev ${req.revision}]`);
      lines.push(req.text);
      if (req.acceptanceCriteria.length > 0) {
        lines.push('');
        lines.push('Acceptance criteria:');
        for (const criterion of req.acceptanceCriteria) {
          lines.push(`- ${criterion}`);
        }
      }
      lines.push('');
    }
  }

  lines.push('## Open Questions', '');
  if (state.openQuestions.length === 0) {
    lines.push('_None._', '');
  } else {
    for (const q of state.openQuestions) {
      lines.push(`- ${q}`);
    }
    lines.push('');
  }

  lines.push('## Approved Amendments', '');
  if (state.amendments.length === 0) {
    lines.push('_None._', '');
  } else {
    for (const am of state.amendments) {
      lines.push(`- **${am.id}** (${am.createdAt}): ${am.summary}`);
      lines.push(`  - Verbatim: ${am.verbatimText}`);
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function renderDecisionsMarkdown(state: ProjectState): string {
  const buildResearch = state.research.filter((f) => f.scope !== 'standalone');
  const standaloneResearch = state.research.filter((f) => f.scope === 'standalone');
  const lines: string[] = [
    '# Research & Decisions',
    '',
    '## Research Findings',
    ''
  ];

  const appendResearchItems = (items: ProjectState['research']): void => {
    for (const finding of items) {
      lines.push(`### ${finding.id}: ${finding.topic}`);
      lines.push(finding.conclusion);
      if (finding.sources.length > 0) {
        lines.push('');
        lines.push('Sources:');
        for (const src of finding.sources) {
          const label = src.title ? `${src.title} (${src.url})` : src.url;
          lines.push(`- ${label} — retrieved ${src.retrievedAt}`);
        }
      }
      if (finding.alternatives.length > 0) {
        lines.push('');
        lines.push(`Alternatives: ${finding.alternatives.join('; ')}`);
      }
      if (finding.constraints.length > 0) {
        lines.push('');
        lines.push(`Constraints: ${finding.constraints.join('; ')}`);
      }
      lines.push('');
    }
  };

  if (buildResearch.length === 0) {
    lines.push('_No build-scoped research recorded yet._', '');
  } else {
    appendResearchItems(buildResearch);
  }

  if (standaloneResearch.length > 0) {
    lines.push('## Standalone Research Notes', '');
    appendResearchItems(standaloneResearch);
  }

  lines.push('## Recorded Decisions', '');
  if (state.decisions.length === 0) {
    lines.push('_No decisions recorded yet._', '');
  } else {
    for (const dec of state.decisions) {
      lines.push(`### ${dec.id}: ${dec.question}`);
      lines.push(`- Chosen: ${dec.chosen} (decided by: ${dec.decidedBy})`);
      lines.push(`- Recommended: ${dec.recommendation}`);
      if (dec.alternatives.length > 0) {
        lines.push(`- Alternatives: ${dec.alternatives.join('; ')}`);
      }
      lines.push(`- Consequences: ${dec.consequences}`);
      lines.push(`- Recorded: ${dec.createdAt}`);
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function renderPlanMarkdown(state: ProjectState): string {
  const bothSealed = Boolean(state.sealedPlans.A && state.sealedPlans.B);
  const independentEnabled = state.config.requireIndependentPlans;
  const lines: string[] = [
    '# Architecture Plan',
    '',
    `- Independent dual planning: \`${independentEnabled ? 'required' : 'disabled (single-plan mode)'}\``,
    `- Plan A submitted: \`${state.sealedPlans.A ? 'yes' : 'no'}\``,
    `- Plan B submitted: \`${state.sealedPlans.B ? 'yes' : 'no'}\``,
    `- Plan review recorded: \`${state.planReview ? 'yes' : 'no'}\``,
    ''
  ];

  if (!independentEnabled && !state.planReview) {
    lines.push('_Independent dual planning is disabled by SECONDNATURE.md; proceeding in single-plan mode._', '');
  } else if (!bothSealed && (state.sealedPlans.A || state.sealedPlans.B)) {
    lines.push('_Independent plan contents remain sealed until both Planner A and Planner B submit._', '');
  } else if (bothSealed && !state.planReview) {
    lines.push('_Both independent plans are submitted and remain sealed until Critic review is recorded._', '');
  }

  if (state.planReview) {
    lines.push(
      `## Selected Plan: ${state.planReview.selectedTitle}`,
      '',
      `- Decision: \`${state.planReview.decision}\``,
      `- Critic worker: \`${state.planReview.reviewerWorkerId}\``,
      `- Reviewed at: ${state.planReview.reviewedAt}`,
      '',
      '### Architecture',
      '',
      state.planReview.selectedArchitecture,
      '',
      '### Rationale',
      '',
      state.planReview.rationale,
      ''
    );

    if (state.planReview.tradeOffs.length > 0) {
      lines.push('### Key Trade-offs', '');
      for (const tradeOff of state.planReview.tradeOffs) {
        lines.push(`- ${tradeOff}`);
      }
      lines.push('');
    }
  }

  if (state.preview) {
    lines.push(
      '## Preview',
      '',
      `- Kind: \`${state.preview.kind}\``,
      `- Location: \`${state.preview.location}\``,
      `- Isolated from production: \`${state.preview.isolatedFromProduction}\``,
      `- Simulations labeled: \`${state.preview.simulationsLabeled}\``,
      `- Content hash: \`${state.preview.contentHash}\``,
      ...(state.preview.verificationMode ? [`- Verification mode: \`${state.preview.verificationMode}\``] : []),
      ...(state.preview.verificationNote ? [`- Verification note: ${state.preview.verificationNote}`] : []),
      '',
      state.preview.summary,
      ''
    );
  }

  const latestProposal = state.proposals[state.proposals.length - 1];
  if (latestProposal) {
    lines.push(
      `## Proposal Revision ${latestProposal.revision}`,
      '',
      `- Hash: \`${latestProposal.proposalHash}\``,
      `- Approved: \`${latestProposal.approvedAt || 'no'}\``,
      ...(latestProposal.withdrawnAt ? [`- Withdrawn: \`${latestProposal.withdrawnAt}\``] : []),
      `- Invalidated: \`${latestProposal.invalidatedReason ?? 'no'}\``,
      '',
      latestProposal.scopeSummary,
      ''
    );
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

const HOLD_PHASES = new Set<HoldReason>([
  'PAUSED_USER',
  'BLOCKED_PERMISSION',
  'STOPPED_LIMIT',
  'CHANGE_REVIEW'
]);

export function loadProjectState(paths: ProjectPaths): ProjectState | undefined {
  if (!fs.existsSync(paths.tasksPath)) {
    return undefined;
  }
  const raw = fs.readFileSync(paths.tasksPath, 'utf8');
  try {
    const parsed = JSON.parse(raw) as ProjectState;
    parsed.totalProjectReopens = parsed.totalProjectReopens ?? 0;
    parsed.totalQaRejections = parsed.totalQaRejections ?? 0;
    parsed.workflowMode = parsed.workflowMode ?? 'full';
    parsed.finalReviews = parsed.finalReviews ?? {};
    if (!parsed.runId) {
      parsed.runId = `legacy_${sha256Hex(`${parsed.projectId}:${parsed.createdAt}`).slice(0, 16)}`;
    }
    if (parsed.manifestSequence === undefined) {
      parsed.manifestSequence = parsed.deliveryManifest ? 1 : 0;
    }
    if (!parsed.holdState && HOLD_PHASES.has(parsed.phase as HoldReason)) {
      parsed.holdState = {
        reason: parsed.phase as HoldReason,
        setAt: parsed.updatedAt ?? parsed.createdAt,
        priorPhase: 'IMPLEMENTING'
      };
    }
    if (parsed.config && !parsed.config.profile) {
      if (parsed.config.commentPolicy === 'none' && parsed.config.testingTiming === 'end_of_initial_phase') {
        parsed.config.profile = 'strict';
      } else if (parsed.config.commentPolicy === 'allowed' && parsed.config.testingTiming === 'continuous') {
        parsed.config.profile = 'adaptive';
      } else {
        parsed.config.profile = 'custom';
      }
    }
    if (parsed.config?.structuralLimits && parsed.config.structuralLimits.maxProjectReopens === undefined) {
      parsed.config.structuralLimits.maxProjectReopens = DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens;
    }
    if (Array.isArray(parsed.tickets)) {
      for (const ticket of parsed.tickets) {
        ticket.issueAttempts = ticket.issueAttempts ?? {};
        ticket.integratorWorkerIds = ticket.integratorWorkerIds ?? [];
        ticket.qaWorkerIds =
          ticket.qaWorkerIds ?? (ticket.lastQaWorkerId ? [ticket.lastQaWorkerId] : []);
      }
    }
    return parsed;
  } catch (error) {
    throw new SecondnatureError(
      'CORRUPT_STATE',
      'Failed to parse Secondnature tasks.json state file.',
      { tasksPath: paths.tasksPath, cause: error instanceof Error ? error.message : String(error) }
    );
  }
}

export function saveProjectState(paths: ProjectPaths, state: ProjectState): void {
  ensureProjectLayout(paths);
  state.updatedAt = new Date().toISOString();
  atomicWriteFile(paths.tasksPath, `${JSON.stringify(state, null, 2)}\n`);
  atomicWriteFile(paths.briefPath, renderBriefMarkdown(state));
  atomicWriteFile(paths.decisionsPath, renderDecisionsMarkdown(state));
  atomicWriteFile(paths.planPath, renderPlanMarkdown(state));
}

export function saveReceiptMarkdown(paths: ProjectPaths, markdown: string): void {
  ensureProjectLayout(paths);
  atomicWriteFile(paths.receiptPath, markdown);
}

export function saveStandaloneReceiptMarkdown(paths: ProjectPaths, markdown: string): void {
  ensureProjectLayout(paths);
  atomicWriteFile(paths.standaloneReceiptPath, markdown);
}
