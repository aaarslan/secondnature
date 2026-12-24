import path from 'node:path';
import { createPathOverlapCheck, diffGitTrees, hashWorkspacePathForDigest } from './hygiene.js';
import {
  CarryoverAudit,
  DeliverySnapshot,
  SnapshotDiffBase,
  TargetedReopenState,
  TicketRecord,
  VerificationGate
} from './types.js';

const PURE_VISUAL_ASSET_EXTENSIONS = new Set<string>([
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.pcss',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.avif',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf'
]);

const TEST_ROOT_DIR_SEGMENTS = new Set<string>(['test', 'tests', '__tests__']);
const RUNTIME_SOURCE_SEGMENTS = new Set<string>([
  'src',
  'lib',
  'app',
  'server',
  'client',
  'web',
  'api',
  'core',
  'cmd',
  'internal',
  'pkg',
  'dist',
  'build',
  'public',
  'assets',
  'bin'
]);
const MONOREPO_CONTAINER_SEGMENTS = new Set<string>(['packages', 'apps', 'services', 'modules', 'libs']);

export function toSnapshotDiffBase(snapshot: DeliverySnapshot): SnapshotDiffBase {
  return {
    workspaceDigest: snapshot.digest,
    isGitRepo: snapshot.isGitRepo,
    ...(snapshot.gitWorktreeRoot ? { gitWorktreeRoot: snapshot.gitWorktreeRoot } : {}),
    ...(snapshot.workspaceSubpath !== undefined ? { workspaceSubpath: snapshot.workspaceSubpath } : {}),
    ...(snapshot.gitHead ? { gitHead: snapshot.gitHead } : {}),
    ...(snapshot.headTree ? { headTree: snapshot.headTree } : {}),
    ...(snapshot.dirtyFileHashes ? { dirtyFileHashes: { ...snapshot.dirtyFileHashes } } : {}),
    ...(snapshot.stagedIndexEntries ? { stagedIndexEntries: { ...snapshot.stagedIndexEntries } } : {}),
    ...(snapshot.workspaceFileHashes ? { workspaceFileHashes: { ...snapshot.workspaceFileHashes } } : {}),
    ...(snapshot.declaredChangedHashes ? { declaredChangedHashes: { ...snapshot.declaredChangedHashes } } : {}),
    artifactHashes: { ...snapshot.artifactHashes }
  };
}

export function isPureVisualAssetPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').trim().toLowerCase();
  if (!normalized || normalized.endsWith('/')) {
    return false;
  }
  const ext = path.posix.extname(normalized);
  return PURE_VISUAL_ASSET_EXTENSIONS.has(ext);
}

export function isPureTestPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    return false;
  }
  const segments = normalized.split('/').filter((s) => s.length > 0);
  if (segments.length < 2) {
    return false;
  }
  const dirSegments = segments.slice(0, -1).map((s) => s.toLowerCase());
  const base = (segments[segments.length - 1] ?? '').toLowerCase();
  if (
    base === 'package.json' ||
    base.startsWith('tsconfig') ||
    /\.config\.[a-z0-9]+$/i.test(base)
  ) {
    return false;
  }
  if (dirSegments.some((seg) => RUNTIME_SOURCE_SEGMENTS.has(seg))) {
    return false;
  }
  const firstDir = dirSegments[0] ?? '';
  if (TEST_ROOT_DIR_SEGMENTS.has(firstDir)) {
    return true;
  }
  if (
    dirSegments.length >= 3 &&
    MONOREPO_CONTAINER_SEGMENTS.has(firstDir) &&
    TEST_ROOT_DIR_SEGMENTS.has(dirSegments[2] ?? '')
  ) {
    return true;
  }
  return false;
}

function diffHashMaps(
  prior: Record<string, string> | undefined,
  current: Record<string, string> | undefined
): string[] {
  const p = prior ?? {};
  const c = current ?? {};
  const keys = new Set<string>([...Object.keys(p), ...Object.keys(c)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (p[key] !== c[key]) {
      changed.push(key);
    }
  }
  return changed.sort();
}

export interface SnapshotDiffResult {
  computable: boolean;
  reason?: string;
  changedWorkspacePaths: string[];
  outsideWorkspacePaths: string[];
  changedArtifactPaths: string[];
}

export function computeSnapshotDiff(
  workspacePath: string,
  prior: SnapshotDiffBase | undefined,
  current: SnapshotDiffBase
): SnapshotDiffResult {
  if (!prior) {
    return {
      computable: false,
      reason: 'Prior manifest snapshot metadata is unavailable for deterministic carryover diffing.',
      changedWorkspacePaths: [],
      outsideWorkspacePaths: [],
      changedArtifactPaths: []
    };
  }
  if (prior.isGitRepo !== current.isGitRepo) {
    return {
      computable: false,
      reason: 'Repository mode changed between prior and current manifests.',
      changedWorkspacePaths: [],
      outsideWorkspacePaths: [],
      changedArtifactPaths: []
    };
  }

  const changedArtifactPaths = diffHashMaps(prior.artifactHashes, current.artifactHashes);

  if (current.isGitRepo) {
    if (!prior.gitWorktreeRoot || !current.gitWorktreeRoot || prior.gitWorktreeRoot !== current.gitWorktreeRoot) {
      return {
        computable: false,
        reason: 'Git worktree root changed or is unavailable for carryover diffing.',
        changedWorkspacePaths: [],
        outsideWorkspacePaths: [],
        changedArtifactPaths
      };
    }
    const gitChanged = new Set<string>();
    const treeDiff = diffGitTrees(current.gitWorktreeRoot, prior.headTree, current.headTree);
    if (!treeDiff.ok) {
      return {
        computable: false,
        reason: `Unable to diff Git trees between manifests: ${treeDiff.reason ?? 'unknown git error'}.`,
        changedWorkspacePaths: [],
        outsideWorkspacePaths: [],
        changedArtifactPaths
      };
    }
    for (const p of treeDiff.paths) {
      gitChanged.add(p);
    }
    for (const p of diffHashMaps(prior.dirtyFileHashes, current.dirtyFileHashes)) {
      gitChanged.add(p);
    }
    for (const p of diffHashMaps(prior.stagedIndexEntries, current.stagedIndexEntries)) {
      gitChanged.add(p);
    }

    const subpath = (current.workspaceSubpath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const changedWorkspace = new Set<string>();
    const outsideWorkspace = new Set<string>();
    for (const gitRel of gitChanged) {
      const norm = gitRel.replace(/\\/g, '/').replace(/^\.\//, '');
      if (!subpath) {
        changedWorkspace.add(norm);
      } else if (norm === subpath) {
        changedWorkspace.add('.');
      } else if (norm.startsWith(`${subpath}/`)) {
        changedWorkspace.add(norm.slice(subpath.length + 1));
      } else {
        outsideWorkspace.add(norm);
      }
    }
    const priorDeclared = prior.declaredChangedHashes ?? {};
    const currentDeclared = current.declaredChangedHashes ?? {};
    const allDeclaredPaths = new Set<string>([...Object.keys(priorDeclared), ...Object.keys(currentDeclared)]);
    for (const declared of allDeclaredPaths) {
      const hasPrior = Object.prototype.hasOwnProperty.call(priorDeclared, declared);
      const priorHash = priorDeclared[declared];
      const currentHash = currentDeclared[declared];
      const changed = hasPrior
        ? (currentHash ?? hashWorkspacePathForDigest(path.resolve(workspacePath, declared))) !== priorHash
        : true;
      if (changed) {
        const norm = declared.replace(/\\/g, '/').replace(/^\.\//, '');
        if (norm.startsWith('..') || path.posix.isAbsolute(norm)) {
          outsideWorkspace.add(norm);
        } else {
          changedWorkspace.add(norm);
        }
      }
    }

    const changedWorkspacePaths = [...changedWorkspace].sort();
    const outsideWorkspacePaths = [...outsideWorkspace].sort();
    if (
      prior.workspaceDigest &&
      current.workspaceDigest &&
      prior.workspaceDigest !== current.workspaceDigest &&
      changedWorkspacePaths.length === 0 &&
      outsideWorkspacePaths.length === 0 &&
      changedArtifactPaths.length === 0
    ) {
      return {
        computable: false,
        reason:
          'Workspace digest changed between manifests without an attributable eligible file diff; targeted carryover revoked.',
        changedWorkspacePaths: [],
        outsideWorkspacePaths: [],
        changedArtifactPaths: []
      };
    }

    return {
      computable: true,
      changedWorkspacePaths,
      outsideWorkspacePaths,
      changedArtifactPaths
    };
  }

  if (!prior.workspaceFileHashes || !current.workspaceFileHashes) {
    return {
      computable: false,
      reason: 'Workspace per-file hashes are unavailable for non-Git carryover diffing.',
      changedWorkspacePaths: [],
      outsideWorkspacePaths: [],
      changedArtifactPaths
    };
  }

  const changedWorkspace = new Set<string>(diffHashMaps(prior.workspaceFileHashes, current.workspaceFileHashes));
  const priorDeclaredNonGit = prior.declaredChangedHashes ?? {};
  const currentDeclaredNonGit = current.declaredChangedHashes ?? {};
  for (const declared of new Set<string>([...Object.keys(priorDeclaredNonGit), ...Object.keys(currentDeclaredNonGit)])) {
    const hasPrior = Object.prototype.hasOwnProperty.call(priorDeclaredNonGit, declared);
    const priorHash = priorDeclaredNonGit[declared];
    const currentHash = currentDeclaredNonGit[declared];
    const changed = hasPrior
      ? (currentHash ?? hashWorkspacePathForDigest(path.resolve(workspacePath, declared))) !== priorHash
      : true;
    if (changed) {
      changedWorkspace.add(declared.replace(/\\/g, '/').replace(/^\.\//, ''));
    }
  }

  const changedWorkspacePaths = [...changedWorkspace].sort();
  if (
    prior.workspaceDigest &&
    current.workspaceDigest &&
    prior.workspaceDigest !== current.workspaceDigest &&
    changedWorkspacePaths.length === 0 &&
    changedArtifactPaths.length === 0
  ) {
    return {
      computable: false,
      reason:
        'Workspace digest changed between manifests without an attributable eligible file diff; targeted carryover revoked.',
      changedWorkspacePaths: [],
      outsideWorkspacePaths: [],
      changedArtifactPaths: []
    };
  }

  return {
    computable: true,
    changedWorkspacePaths,
    outsideWorkspacePaths: [],
    changedArtifactPaths
  };
}

export interface TargetedCarryoverEvaluation {
  keepCarryover: boolean;
  invalidatedGates: VerificationGate[];
  autoInvalidatedGates: VerificationGate[];
  audit: CarryoverAudit;
}

export function evaluateTargetedCarryover(options: {
  workspacePath: string;
  hasUi: boolean;
  targeted: TargetedReopenState;
  tickets: TicketRecord[];
  declaredArtifactPaths: string[];
  currentSnapshot: SnapshotDiffBase;
  sameRevisionPriorSnapshot?: SnapshotDiffBase;
}): TargetedCarryoverEvaluation {
  const { workspacePath, hasUi, targeted, tickets, currentSnapshot, sameRevisionPriorSnapshot } = options;
  const allApplicableGates: VerificationGate[] = hasUi
    ? ['maintainer', 'edge_cases', 'visual_qa']
    : ['maintainer', 'edge_cases'];
  const orderedGates: VerificationGate[] = ['maintainer', 'edge_cases', 'visual_qa'];

  const invalidatedSet = new Set<VerificationGate>(targeted.invalidatedGates);
  const autoInvalidatedSet = new Set<VerificationGate>();
  const reasons: string[] = [];

  const markAutoInvalidated = (gates: VerificationGate[], reason: string): void => {
    reasons.push(reason);
    for (const gate of gates) {
      if (!invalidatedSet.has(gate)) {
        autoInvalidatedSet.add(gate);
      }
      invalidatedSet.add(gate);
    }
  };

  if (sameRevisionPriorSnapshot) {
    const incremental = computeSnapshotDiff(workspacePath, sameRevisionPriorSnapshot, currentSnapshot);
    if (!incremental.computable) {
      markAutoInvalidated(
        allApplicableGates,
        incremental.reason ?? 'Could not compute incremental diff for same-revision manifest refresh.'
      );
      return {
        keepCarryover: false,
        invalidatedGates: orderedGates.filter((g) => invalidatedSet.has(g)),
        autoInvalidatedGates: orderedGates.filter((g) => autoInvalidatedSet.has(g)),
        audit: {
          changedWorkspacePaths: [],
          changedArtifactPaths: incremental.changedArtifactPaths,
          outOfScopePaths: [],
          nonVisualChangedPaths: [],
          autoInvalidatedGates: orderedGates.filter((g) => autoInvalidatedSet.has(g)),
          carryoverRevoked: true,
          reasons
        }
      };
    }

    const nonTestIncremental = incremental.changedWorkspacePaths.filter((p) => !isPureTestPath(p));
    if (
      incremental.outsideWorkspacePaths.length > 0 ||
      incremental.changedArtifactPaths.length > 0 ||
      nonTestIncremental.length > 0
    ) {
      const offenders = [
        ...incremental.outsideWorkspacePaths,
        ...nonTestIncremental,
        ...incremental.changedArtifactPaths
      ];
      markAutoInvalidated(
        allApplicableGates,
        `Same-revision manifest refresh modified non-test file(s) (${offenders.slice(0, 6).join(', ')}); targeted carryover revoked.`
      );
      return {
        keepCarryover: false,
        invalidatedGates: orderedGates.filter((g) => invalidatedSet.has(g)),
        autoInvalidatedGates: orderedGates.filter((g) => autoInvalidatedSet.has(g)),
        audit: {
          changedWorkspacePaths: incremental.changedWorkspacePaths,
          changedArtifactPaths: incremental.changedArtifactPaths,
          outOfScopePaths: [...incremental.outsideWorkspacePaths, ...nonTestIncremental].sort(),
          nonVisualChangedPaths: [...nonTestIncremental, ...incremental.changedArtifactPaths].sort(),
          autoInvalidatedGates: orderedGates.filter((g) => autoInvalidatedSet.has(g)),
          carryoverRevoked: true,
          reasons
        }
      };
    }

    const cumulativeChangedWorkspacePaths = [
      ...new Set([
        ...(targeted.carryoverAudit?.changedWorkspacePaths ?? []),
        ...incremental.changedWorkspacePaths
      ])
    ].sort();
    const cumulativeChangedArtifactPaths = [
      ...new Set(targeted.carryoverAudit?.changedArtifactPaths ?? [])
    ].sort();

    return {
      keepCarryover: allApplicableGates.some((g) => !invalidatedSet.has(g)),
      invalidatedGates: orderedGates.filter((g) => invalidatedSet.has(g)),
      autoInvalidatedGates: [],
      audit: {
        changedWorkspacePaths: cumulativeChangedWorkspacePaths,
        changedArtifactPaths: cumulativeChangedArtifactPaths,
        outOfScopePaths: [],
        nonVisualChangedPaths: [],
        autoInvalidatedGates: [],
        carryoverRevoked: false,
        reasons: ['Same-revision manifest refresh modified only test files; validated carryover preserved.']
      }
    };
  }

  const diff = computeSnapshotDiff(workspacePath, targeted.priorSnapshot, currentSnapshot);
  if (!diff.computable) {
    markAutoInvalidated(allApplicableGates, diff.reason ?? 'Carryover diff could not be computed.');
    return {
      keepCarryover: false,
      invalidatedGates: orderedGates.filter((g) => invalidatedSet.has(g)),
      autoInvalidatedGates: orderedGates.filter((g) => autoInvalidatedSet.has(g)),
      audit: {
        changedWorkspacePaths: [],
        changedArtifactPaths: diff.changedArtifactPaths,
        outOfScopePaths: [],
        nonVisualChangedPaths: [],
        autoInvalidatedGates: orderedGates.filter((g) => autoInvalidatedSet.has(g)),
        carryoverRevoked: true,
        reasons
      }
    };
  }

  const reopenedTickets = tickets.filter((t) => targeted.reopenedTicketIds.includes(t.id));
  const reopenedOwnedPaths = reopenedTickets.flatMap((t) => t.ownedPaths);
  const pathsOverlap = createPathOverlapCheck(workspacePath);
  const isOwnedByReopenedTicket = (candidatePath: string): boolean =>
    reopenedOwnedPaths.some((owned) => pathsOverlap(candidatePath, owned));

  const outOfScopePaths: string[] = [...diff.outsideWorkspacePaths];
  const nonVisualChangedPaths: string[] = [];
  const visualChangedPaths: string[] = [];

  for (const relPath of diff.changedWorkspacePaths) {
    if (isPureTestPath(relPath)) {
      continue;
    }
    if (!isOwnedByReopenedTicket(relPath)) {
      outOfScopePaths.push(relPath);
    }
    if (isPureVisualAssetPath(relPath)) {
      visualChangedPaths.push(relPath);
    } else {
      nonVisualChangedPaths.push(relPath);
    }
  }

  for (const artPath of diff.changedArtifactPaths) {
    if (!isOwnedByReopenedTicket(artPath)) {
      outOfScopePaths.push(artPath);
    }
    if (isPureVisualAssetPath(artPath)) {
      if (!visualChangedPaths.includes(artPath)) {
        visualChangedPaths.push(artPath);
      }
    } else if (!nonVisualChangedPaths.includes(artPath)) {
      nonVisualChangedPaths.push(artPath);
    }
  }

  const sortedOutOfScope = [...new Set(outOfScopePaths)].sort();
  const sortedNonVisual = [...new Set(nonVisualChangedPaths)].sort();

  if (sortedOutOfScope.length > 0) {
    markAutoInvalidated(
      allApplicableGates,
      `Changed file(s) outside reopened ticket ownership (${sortedOutOfScope.slice(0, 6).join(', ')}); all targeted carryover revoked.`
    );
  }

  if (sortedNonVisual.length > 0) {
    markAutoInvalidated(
      hasUi ? ['maintainer', 'edge_cases', 'visual_qa'] : ['maintainer', 'edge_cases'],
      `Executable, source, config, or non-visual artifact file(s) changed (${sortedNonVisual.slice(0, 6).join(', ')}); independent code reviews cannot carry over.`
    );
  } else if (visualChangedPaths.length > 0 && hasUi) {
    if (!invalidatedSet.has('visual_qa')) {
      markAutoInvalidated(
        ['visual_qa'],
        `Visual style/asset file(s) changed (${visualChangedPaths.slice(0, 6).join(', ')}); visual_qa must be re-verified.`
      );
    }
  }

  const finalInvalidated = orderedGates.filter((g) => invalidatedSet.has(g));
  const finalAutoInvalidated = orderedGates.filter((g) => autoInvalidatedSet.has(g));
  const anyCarriedGateRemains = allApplicableGates.some((g) => !invalidatedSet.has(g));

  return {
    keepCarryover: anyCarriedGateRemains,
    invalidatedGates: finalInvalidated,
    autoInvalidatedGates: finalAutoInvalidated,
    audit: {
      changedWorkspacePaths: diff.changedWorkspacePaths,
      changedArtifactPaths: diff.changedArtifactPaths,
      outOfScopePaths: sortedOutOfScope,
      nonVisualChangedPaths: sortedNonVisual,
      autoInvalidatedGates: finalAutoInvalidated,
      carryoverRevoked: !anyCarriedGateRemains,
      reasons
    }
  };
}
