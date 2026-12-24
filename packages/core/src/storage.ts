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
import {
  AcceptedRunRequestRecord,
  CURRENT_STATE_SCHEMA_VERSION,
  DEFAULT_STRUCTURAL_LIMITS,
  HoldReason,
  ProjectState,
  SecondnatureError
} from './types.js';

const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 30000;
const LOCK_INFLIGHT_MS = 2000;
const LOCK_RETRY_MS = 25;
const MAX_ACCEPTED_RUN_REQUESTS = 64;
const WINDOWS_RENAME_RETRY_DELAYS_MS = [10, 20, 40, 60, 80, 90, 100, 100];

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
  visualQaDir: string;
  runsDir: string;
  runsIndexPath: string;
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
  paths: Pick<ProjectPaths, 'projectDir' | 'previewsDir' | 'visualQaDir' | 'runsDir' | 'lockPath' | 'tasksPath'>
): void {
  const gitRoots = findContainingGitRoots(workspacePath);
  const realDataRoot = resolveRealOrNormalized(dataRootPath);
  const candidateChecks: Array<{ label: string; realPath: string }> = [
    { label: 'dataRoot', realPath: realDataRoot },
    { label: 'projectDir', realPath: resolveRealOrNormalized(paths.projectDir) },
    { label: 'previewsDir', realPath: resolveRealOrNormalized(paths.previewsDir) },
    { label: 'visualQaDir', realPath: resolveRealOrNormalized(paths.visualQaDir) },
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
    visualQaDir: path.join(projectDir, 'visual-qa'),
    runsDir: path.join(projectDir, 'runs'),
    runsIndexPath: path.join(projectDir, 'runs', 'index.json'),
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
  fs.mkdirSync(paths.visualQaDir, { recursive: true });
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

function renameWithWindowsRetry(tempPath: string, filePath: string): void {
  if (process.platform !== 'win32') {
    fs.renameSync(tempPath, filePath);
    return;
  }
  for (let attempt = 0; attempt <= WINDOWS_RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      fs.renameSync(tempPath, filePath);
      return;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      const retryable = err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES';
      const delayMs = WINDOWS_RENAME_RETRY_DELAYS_MS[attempt];
      if (!retryable || delayMs === undefined) {
        throw error;
      }
      sleepSync(delayMs);
    }
  }
}

function fsyncParentDirPosix(dirPath: string): void {
  if (process.platform === 'win32') {
    return;
  }
  let dirFd: number | undefined;
  try {
    dirFd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(dirFd);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (
      err.code !== 'EINVAL' &&
      err.code !== 'EROFS' &&
      err.code !== 'EPERM' &&
      err.code !== 'EISDIR' &&
      err.code !== 'EBADF'
    ) {
      throw error;
    }
  } finally {
    if (dirFd !== undefined) {
      try {
        fs.closeSync(dirFd);
      } catch {}
    }
  }
}

function writeAll(fd: number, content: string): void {
  const bytes = Buffer.from(content, 'utf8');
  let offset = 0;
  while (offset < bytes.length) {
    const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) {
      throw new Error('File write made no progress.');
    }
    offset += written;
  }
}

export function atomicWriteFile(
  filePath: string,
  content: string,
  options?: { durable?: boolean; fsyncDir?: boolean }
): void {
  const durable = options?.durable ?? true;
  const fsyncDir = options?.fsyncDir ?? true;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${crypto.randomBytes(8).toString('hex')}.tmp`
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(tempPath, 'w', 0o600);
    writeAll(fd, content);
    if (durable) {
      fs.fsyncSync(fd);
    }
    fs.closeSync(fd);
    fd = undefined;
    renameWithWindowsRetry(tempPath, filePath);
    if (fsyncDir) {
      fsyncParentDirPosix(dir);
    }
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

function writeDerivedViewIfChanged(filePath: string, content: string): void {
  if (fs.existsSync(filePath)) {
    try {
      if (fs.readFileSync(filePath, 'utf8') === content) {
        return;
      }
    } catch {}
  }
  atomicWriteFile(filePath, content, { durable: false, fsyncDir: false });
}

interface LockMetadata {
  ownerToken?: string;
  pid?: number;
  hostname?: string;
  acquiredAt?: string;
  heartbeatAt?: string;
}

function parseLockMetadata(raw: string): LockMetadata | undefined {
  if (!raw.trim()) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed as LockMetadata;
  } catch {
    return undefined;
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
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = parseLockMetadata(raw);
    const heartbeatMs = parsed?.heartbeatAt ? Date.parse(parsed.heartbeatAt) : Number.NaN;
    const referenceMs = Number.isFinite(heartbeatMs) ? heartbeatMs : stat.mtimeMs;
    const ageMs = Date.now() - referenceMs;

    if (!parsed) {
      if (ageMs < LOCK_INFLIGHT_MS) {
        return false;
      }
    } else {
      const holderPid = typeof parsed.pid === 'number' ? parsed.pid : -1;
      const isSameHost = !parsed.hostname || parsed.hostname === os.hostname();
      if (isSameHost && holderPid > 0) {
        if (isProcessAlive(holderPid)) {
          return false;
        }
      } else if (ageMs <= LOCK_STALE_MS) {
        return false;
      }
    }

    let currentRaw: string;
    try {
      currentRaw = fs.readFileSync(lockPath, 'utf8');
    } catch {
      return true;
    }
    if (currentRaw !== raw) {
      return false;
    }

    const tombstone = `${lockPath}.stale.${crypto.randomBytes(6).toString('hex')}`;
    try {
      fs.renameSync(lockPath, tombstone);
    } catch {
      return false;
    }
    try {
      const movedRaw = fs.readFileSync(tombstone, 'utf8');
      if (movedRaw !== raw) {
        try {
          fs.linkSync(tombstone, lockPath);
        } catch {}
        return false;
      }
    } catch {}
    try {
      fs.unlinkSync(tombstone);
    } catch {}
    return true;
  } catch {
    return true;
  }
}

function releaseOwnedLock(lockPath: string, ownerToken: string): void {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = parseLockMetadata(raw);
    if (parsed?.ownerToken !== ownerToken) {
      return;
    }
    const tombstone = `${lockPath}.release.${crypto.randomBytes(6).toString('hex')}`;
    fs.renameSync(lockPath, tombstone);
    try {
      const movedRaw = fs.readFileSync(tombstone, 'utf8');
      const movedParsed = parseLockMetadata(movedRaw);
      if (movedParsed?.ownerToken !== ownerToken) {
        try {
          fs.linkSync(tombstone, lockPath);
        } catch {}
        return;
      }
    } catch {}
    try {
      fs.unlinkSync(tombstone);
    } catch {}
  } catch {}
}

function sleepSync(ms: number): void {
  const view = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(view, 0, 0, ms);
}

function initializeLock(fd: number, lockPath: string, metadata: LockMetadata): void {
  let closed = false;
  const closeOnce = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    fs.closeSync(fd);
  };
  try {
    writeAll(fd, JSON.stringify(metadata));
  } catch (error) {
    let opened: fs.BigIntStats | undefined;
    try {
      opened = fs.fstatSync(fd, { bigint: true });
    } catch {}
    try {
      closeOnce();
    } catch {}
    try {
      if (opened && opened.ino !== 0n) {
        const current = fs.lstatSync(lockPath, { bigint: true });
        if (opened.dev === current.dev && opened.ino === current.ino) {
          fs.unlinkSync(lockPath);
        }
      }
    } catch {}
    throw error;
  } finally {
    closeOnce();
  }
}

export function withProjectLock<T>(paths: ProjectPaths, fn: () => T): T {
  assertPathsSafeBeforeWrite(paths);
  fs.mkdirSync(paths.projectDir, { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  const ownerToken = crypto.randomUUID();
  const hostname = os.hostname();

  while (Date.now() < deadline) {
    let fd: number;
    try {
      fd = fs.openSync(paths.lockPath, 'wx', 0o600);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') {
        throw error;
      }
      if (!tryClearStaleLock(paths.lockPath)) {
        sleepSync(LOCK_RETRY_MS);
      }
      continue;
    }

    try {
      const nowIso = new Date().toISOString();
      initializeLock(fd, paths.lockPath, {
        ownerToken,
        pid: process.pid,
        hostname,
        acquiredAt: nowIso,
        heartbeatAt: nowIso
      });
      return fn();
    } finally {
      releaseOwnedLock(paths.lockPath, ownerToken);
    }
  }

  throw new SecondnatureError(
    'LOCK_TIMEOUT',
    'Timed out waiting for exclusive Secondnature project state lock.',
    { lockPath: paths.lockPath }
  );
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

function migrateProjectState(raw: Record<string, unknown>, tasksPath: string): ProjectState {
  if (raw.schemaVersion !== undefined) {
    if (
      typeof raw.schemaVersion !== 'number' ||
      !Number.isInteger(raw.schemaVersion) ||
      raw.schemaVersion < 1 ||
      raw.schemaVersion > CURRENT_STATE_SCHEMA_VERSION
    ) {
      throw new SecondnatureError(
        'UNSUPPORTED_SCHEMA_VERSION',
        `Unsupported Secondnature state schemaVersion (${String(raw.schemaVersion)}); this engine supports version ${CURRENT_STATE_SCHEMA_VERSION}. State file was left untouched.`,
        {
          tasksPath,
          foundSchemaVersion: raw.schemaVersion,
          supportedSchemaVersion: CURRENT_STATE_SCHEMA_VERSION
        }
      );
    }
  }
  const parsed = raw as unknown as ProjectState;
  parsed.schemaVersion = CURRENT_STATE_SCHEMA_VERSION;
  parsed.stateEpoch = typeof parsed.stateEpoch === 'number' && Number.isInteger(parsed.stateEpoch) ? parsed.stateEpoch : 0;
  parsed.strictCriterionCoverage = parsed.strictCriterionCoverage === true;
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
}

export function loadProjectState(paths: ProjectPaths): ProjectState | undefined {
  if (!fs.existsSync(paths.tasksPath)) {
    return undefined;
  }
  const raw = fs.readFileSync(paths.tasksPath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new SecondnatureError(
      'CORRUPT_STATE',
      'Failed to parse Secondnature tasks.json state file.',
      { tasksPath: paths.tasksPath, cause: error instanceof Error ? error.message : String(error) }
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SecondnatureError(
      'CORRUPT_STATE',
      'Secondnature tasks.json state file must contain a JSON object.',
      { tasksPath: paths.tasksPath }
    );
  }
  return migrateProjectState(parsed as Record<string, unknown>, paths.tasksPath);
}

export function saveProjectState(paths: ProjectPaths, state: ProjectState): void {
  ensureProjectLayout(paths);
  const expectedEpoch =
    typeof state.stateEpoch === 'number' && Number.isInteger(state.stateEpoch) && state.stateEpoch >= 0
      ? state.stateEpoch
      : 0;
  if (fs.existsSync(paths.tasksPath)) {
    const existing = JSON.parse(fs.readFileSync(paths.tasksPath, 'utf8')) as { runId?: string; stateEpoch?: number };
    if (existing && typeof existing === 'object' && existing.runId && state.runId && existing.runId === state.runId) {
      const diskEpoch =
        typeof existing.stateEpoch === 'number' && Number.isInteger(existing.stateEpoch) && existing.stateEpoch >= 0
          ? existing.stateEpoch
          : 0;
      if (diskEpoch !== expectedEpoch) {
        throw new SecondnatureError(
          'STATE_EPOCH_CONFLICT',
          'Refusing to overwrite newer Secondnature project state; reload current state and retry.',
          {
            tasksPath: paths.tasksPath,
            expectedEpoch,
            actualEpoch: diskEpoch
          }
        );
      }
    }
  }
  const next = { ...state, stateEpoch: expectedEpoch + 1, updatedAt: new Date().toISOString() };
  atomicWriteFile(paths.tasksPath, `${JSON.stringify(next, null, 2)}\n`, { durable: true, fsyncDir: false });
  try {
    state.stateEpoch = next.stateEpoch;
    state.updatedAt = next.updatedAt;
    writeDerivedViewIfChanged(paths.briefPath, renderBriefMarkdown(state));
    writeDerivedViewIfChanged(paths.decisionsPath, renderDecisionsMarkdown(state));
    writeDerivedViewIfChanged(paths.planPath, renderPlanMarkdown(state));
  } finally {
    fsyncParentDirPosix(paths.projectDir);
  }
}

export function loadAcceptedRunRequests(paths: ProjectPaths): AcceptedRunRequestRecord[] {
  if (!fs.existsSync(paths.runsIndexPath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.runsIndexPath, 'utf8')) as {
      acceptedRunRequests?: unknown;
    };
    if (!parsed || !Array.isArray(parsed.acceptedRunRequests)) {
      return [];
    }
    return parsed.acceptedRunRequests.filter(
      (entry): entry is AcceptedRunRequestRecord =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        typeof (entry as AcceptedRunRequestRecord).runRequestId === 'string' &&
        typeof (entry as AcceptedRunRequestRecord).runId === 'string' &&
        typeof (entry as AcceptedRunRequestRecord).fingerprint === 'string'
    );
  } catch {
    return [];
  }
}

export function recordAcceptedRunRequest(paths: ProjectPaths, record: AcceptedRunRequestRecord): void {
  ensureProjectLayout(paths);
  const existing = loadAcceptedRunRequests(paths).filter(
    (entry) => entry.runRequestId !== record.runRequestId
  );
  const next = [...existing, record].slice(-MAX_ACCEPTED_RUN_REQUESTS);
  atomicWriteFile(
    paths.runsIndexPath,
    `${JSON.stringify({ schemaVersion: 1, acceptedRunRequests: next }, null, 2)}\n`
  );
}

export function saveReceiptMarkdown(paths: ProjectPaths, markdown: string): void {
  ensureProjectLayout(paths);
  atomicWriteFile(paths.receiptPath, markdown);
}

export function saveStandaloneReceiptMarkdown(paths: ProjectPaths, markdown: string): void {
  ensureProjectLayout(paths);
  atomicWriteFile(paths.standaloneReceiptPath, markdown);
}
