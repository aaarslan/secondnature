import fs from 'node:fs';
import path from 'node:path';
import { scanFileForComments } from './comment-scanner.js';
import {
  BatchedDiffResult,
  GitRepoContext,
  WorkspaceFootprint,
  batchUnifiedZeroDiffs,
  getGitRepoContext,
  getModifiedWorkspaceFiles,
  getPreFirstCommitAddedLineNumbers,
  measureWorkspaceFootprint,
  normalizeRepoPath,
  parsePorcelainZ,
  pathsOverlap,
  resolveDiffBaseRef,
  resolveStandaloneBaseCommit,
  runGitRaw,
  runGitPorcelainStatus,
  runWithGitContextCache,
  toGitRelativePath,
  toWorkspaceRelativePath
} from './git-workspace.js';
import { CommentPolicy, CommentViolation, GitBaseline, HygieneReport } from './types.js';

export { scanFileForComments } from './comment-scanner.js';
export {
  ChangedDiffDetails,
  DiffFileDetails,
  WorkspaceFootprint,
  captureGitBaseline,
  collectChangedDiffDetails,
  createPathOverlapCheck,
  diffGitTrees,
  findContainingGitRoots,
  isPathInsideDir,
  measureWorkspaceFootprint,
  normalizeRepoPath,
  pathsOverlap,
  resolveRealOrNormalized,
  runWithGitContextCache,
  sha256Hex
} from './git-workspace.js';
export { captureDeliverySnapshot, hashWorkspacePathForDigest } from './snapshot.js';

export function runHygieneScan(
  workspacePath: string,
  baseline: GitBaseline,
  commentPolicy: CommentPolicy,
  maxDiskGrowthMb: number,
  targetPaths?: string[],
  respectBaselineUntouched = false,
  precomputedFootprint?: WorkspaceFootprint
): HygieneReport {
  return runWithGitContextCache(() => {
    const footprint = precomputedFootprint ?? measureWorkspaceFootprint(workspacePath);
    const diskDeltaMb = Math.max(0, Math.round((footprint.diskUsageMb - baseline.diskUsageMb) * 100) / 100);
    let filesToScan: string[];

    if (targetPaths && targetPaths.length > 0) {
      const normalizedTargets = targetPaths
        .map((p) => normalizeRepoPath(workspacePath, p))
        .filter((p) => !p.startsWith('..'));
      const expanded = new Set<string>();
      for (const target of normalizedTargets) {
        const fullTarget = path.join(workspacePath, target);
        if (fs.existsSync(fullTarget) && fs.statSync(fullTarget).isFile()) {
          expanded.add(target);
        } else {
          for (const sourceFile of footprint.sourceFiles) {
            const normalizedSource = sourceFile.replace(/\\/g, '/');
            if (pathsOverlap(normalizedSource, target)) {
              expanded.add(normalizedSource);
            }
          }
        }
      }
      filesToScan = [...expanded].sort();
    } else {
      filesToScan = footprint.sourceFiles;
    }

    if (respectBaselineUntouched) {
      const modifiedFiles = getModifiedWorkspaceFiles(workspacePath, baseline);
      if (modifiedFiles) {
        filesToScan = filesToScan.filter((rel) => modifiedFiles.has(rel.replace(/\\/g, '/')));
      }
    }

    const commentViolations: CommentViolation[] = [];

    if (commentPolicy === 'none') {
      const resolvedWorkspace = path.resolve(workspacePath);
      const scanItems = filesToScan
        .map((rel) => {
          const fullPath = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(resolvedWorkspace, rel);
          const checkedRel = path.relative(resolvedWorkspace, fullPath);
          if (checkedRel === '..' || checkedRel.startsWith('../') || checkedRel.startsWith('..\\') || path.isAbsolute(checkedRel)) {
            return undefined;
          }
          const relFromWorkspace = checkedRel.replace(/\\/g, '/');
          return { fullPath, relFromWorkspace };
        })
        .filter((item): item is { fullPath: string; relFromWorkspace: string } => item !== undefined);

      const useBatchedDiff = Boolean(
        respectBaselineUntouched &&
          baseline.isGitRepo &&
          baseline.headCommit &&
          scanItems.length > 0
      );
      let gitCtx: GitRepoContext | undefined;
      let batchedDiffs: BatchedDiffResult | undefined;
      if (useBatchedDiff) {
        gitCtx = getGitRepoContext(workspacePath, false);
        if (gitCtx.isGitRepo && gitCtx.topLevel) {
          const baseRef = resolveDiffBaseRef(gitCtx.topLevel, baseline);
          if (baseRef) {
            const gitRels = scanItems.map((item) =>
              toGitRelativePath(item.relFromWorkspace.replace(/\\/g, '/'), gitCtx?.relPrefix ?? '')
            );
            batchedDiffs = batchUnifiedZeroDiffs(gitCtx.topLevel, baseRef, gitRels, { requireTracked: true });
          }
        }
      }

      for (const item of scanItems) {
        let addedLines: Set<number> | undefined;
        if (respectBaselineUntouched) {
          if (useBatchedDiff) {
            if (batchedDiffs?.ok && gitCtx?.isGitRepo && gitCtx.topLevel) {
              const gitRel = toGitRelativePath(item.relFromWorkspace.replace(/\\/g, '/'), gitCtx.relPrefix);
              if (batchedDiffs.inBase.has(gitRel) && batchedDiffs.tracked.has(gitRel)) {
                const entry = batchedDiffs.diffs.get(gitRel);
                addedLines = new Set((entry?.addedLines ?? []).map((x) => x.line));
              }
            }
          } else {
            addedLines = getPreFirstCommitAddedLineNumbers(
              workspacePath,
              baseline,
              item.relFromWorkspace.replace(/\\/g, '/')
            );
          }
        }
        const found = scanFileForComments(item.fullPath, item.relFromWorkspace, addedLines);
        commentViolations.push(...found);
      }
    }

    const passed =
      commentViolations.length === 0 &&
      footprint.duplicateRepoDirs.length === 0 &&
      diskDeltaMb <= maxDiskGrowthMb;

    return {
      scannedFiles: filesToScan.length,
      scanStatus: filesToScan.length > 0 ? 'scanned' : 'no_changes',
      commentViolations,
      duplicateRepoDirs: footprint.duplicateRepoDirs,
      diskDeltaMb,
      passed,
      scannedAt: new Date().toISOString()
    };
  });
}

export function runStandaloneDiffHygieneScan(
  workspacePath: string,
  baseline: GitBaseline,
  commentPolicy: CommentPolicy,
  maxDiskGrowthMb: number,
  manifest: { baseRef?: string; changedFiles?: string[] } | undefined,
  explicitHygieneFiles?: string[]
): HygieneReport {
  return runWithGitContextCache(() => {
    const footprint = measureWorkspaceFootprint(workspacePath);
    const diskDeltaMb = Math.max(0, Math.round((footprint.diskUsageMb - baseline.diskUsageMb) * 100) / 100);
    const gitCtx = getGitRepoContext(workspacePath, false);
    const scannedAt = new Date().toISOString();
    const manifestChanged = (manifest?.changedFiles ?? [])
      .map((p) => normalizeRepoPath(workspacePath, p))
      .filter((p) => !p.startsWith('..') && p !== '.');
    const explicitTargets = (explicitHygieneFiles ?? [])
      .map((p) => normalizeRepoPath(workspacePath, p))
      .filter((p) => !p.startsWith('..') && p !== '.');

    let resolvedBaseRef: string | undefined;
    if (gitCtx.isGitRepo && gitCtx.topLevel) {
      const resolved = resolveStandaloneBaseCommit(workspacePath, gitCtx, manifest);
      if (resolved.unresolvedExplicitBaseRef) {
        return {
          scannedFiles: 0,
          scanStatus: 'diff_unavailable',
          baseRef: resolved.unresolvedExplicitBaseRef,
          scanNote: `Requested standalone review baseRef "${resolved.unresolvedExplicitBaseRef}" could not be resolved to a commit.`,
          commentViolations: [],
          duplicateRepoDirs: footprint.duplicateRepoDirs,
          diskDeltaMb,
          passed: false,
          scannedAt
        };
      }
      resolvedBaseRef = resolved.resolvedBaseRef;
    }

    const expandTargets = (targets: string[]): string[] => {
      const expanded = new Set<string>();
      for (const target of targets) {
        const fullTarget = path.join(workspacePath, target);
        if (fs.existsSync(fullTarget)) {
          try {
            if (fs.statSync(fullTarget).isFile()) {
              expanded.add(target);
              continue;
            }
          } catch {}
        }
        for (const sourceFile of footprint.sourceFiles) {
          const normalizedSource = sourceFile.replace(/\\/g, '/');
          if (pathsOverlap(normalizedSource, target)) {
            expanded.add(normalizedSource);
          }
        }
      }
      return [...expanded].sort();
    };

    let candidateFiles: string[];
    if (explicitTargets.length > 0) {
      candidateFiles = expandTargets(explicitTargets);
    } else {
      const candidateSet = new Set<string>();
      if (gitCtx.isGitRepo && gitCtx.topLevel) {
        if (resolvedBaseRef) {
          const diffRaw =
            runGitRaw(gitCtx.topLevel, ['-c', 'core.quotepath=false', 'diff', '--name-only', '-z', resolvedBaseRef]) ?? '';
          for (const raw of diffRaw.split('\0')) {
            const gitRel = raw.trim().replace(/\\/g, '/');
            if (!gitRel) {
              continue;
            }
            const wsRel = toWorkspaceRelativePath(gitRel, gitCtx.relPrefix);
            if (wsRel && wsRel !== '.') {
              candidateSet.add(wsRel);
            }
          }
        }
        const untrackedRaw = runGitPorcelainStatus(gitCtx.topLevel);
        for (const gitRel of parsePorcelainZ(untrackedRaw)) {
          const wsRel = toWorkspaceRelativePath(gitRel, gitCtx.relPrefix);
          if (wsRel && wsRel !== '.') {
            candidateSet.add(wsRel);
          }
        }
      }
      for (const rel of manifestChanged) {
        candidateSet.add(rel);
      }
      if (!gitCtx.isGitRepo && manifestChanged.length === 0) {
        for (const sourceFile of footprint.sourceFiles) {
          candidateSet.add(sourceFile.replace(/\\/g, '/'));
        }
      }
      candidateFiles = [...candidateSet]
        .filter((rel) => {
          const full = path.join(workspacePath, rel);
          try {
            return fs.existsSync(full) && fs.statSync(full).isFile();
          } catch {
            return false;
          }
        })
        .sort();
    }

    const expectedScope = explicitTargets.length > 0 || manifestChanged.length > 0;
    if (candidateFiles.length === 0) {
      const status = expectedScope ? 'diff_unavailable' : 'no_changes';
      return {
        scannedFiles: 0,
        scanStatus: status,
        ...(resolvedBaseRef ? { baseRef: resolvedBaseRef } : {}),
        ...(status === 'diff_unavailable'
          ? {
              scanNote:
                'Standalone review declared changed/hygiene files, but no readable candidate files could be resolved for diff hygiene scanning.'
            }
          : {}),
        commentViolations: [],
        duplicateRepoDirs: footprint.duplicateRepoDirs,
        diskDeltaMb,
        passed:
          status === 'no_changes' &&
          footprint.duplicateRepoDirs.length === 0 &&
          diskDeltaMb <= maxDiskGrowthMb,
        scannedAt
      };
    }

    const commentViolations: CommentViolation[] = [];
    if (commentPolicy === 'none') {
      let batched: BatchedDiffResult | undefined;
      if (gitCtx.isGitRepo && gitCtx.topLevel && resolvedBaseRef && candidateFiles.length > 0) {
        batched = batchUnifiedZeroDiffs(
          gitCtx.topLevel,
          resolvedBaseRef,
          candidateFiles.map((rel) => toGitRelativePath(rel, gitCtx.relPrefix)),
          { requireTracked: false }
        );
        if (!batched.ok) {
          const failedRel =
            (batched.failedPath && toWorkspaceRelativePath(batched.failedPath, gitCtx.relPrefix)) ||
            candidateFiles[0];
          return {
            scannedFiles: 0,
            scanStatus: 'diff_unavailable',
            baseRef: resolvedBaseRef,
            scanNote: `Failed to compute git diff for "${failedRel}" against baseRef "${resolvedBaseRef}".`,
            commentViolations: [],
            duplicateRepoDirs: footprint.duplicateRepoDirs,
            diskDeltaMb,
            passed: false,
            scannedAt
          };
        }
      }
      for (const rel of candidateFiles) {
        const fullPath = path.join(workspacePath, rel);
        let addedLines: Set<number> | undefined;
        if (batched && gitCtx.isGitRepo && gitCtx.topLevel && resolvedBaseRef) {
          const gitRel = toGitRelativePath(rel, gitCtx.relPrefix);
          if (batched.inBase.has(gitRel)) {
            addedLines = new Set((batched.diffs.get(gitRel)?.addedLines ?? []).map((x) => x.line));
          }
        }
        if (addedLines && addedLines.size === 0) {
          continue;
        }
        commentViolations.push(...scanFileForComments(fullPath, rel, addedLines));
      }
    }

    return {
      scannedFiles: candidateFiles.length,
      scanStatus: 'scanned',
      ...(resolvedBaseRef ? { baseRef: resolvedBaseRef } : {}),
      commentViolations,
      duplicateRepoDirs: footprint.duplicateRepoDirs,
      diskDeltaMb,
      passed:
        commentViolations.length === 0 &&
        footprint.duplicateRepoDirs.length === 0 &&
        diskDeltaMb <= maxDiskGrowthMb,
      scannedAt
    };
  });
}
