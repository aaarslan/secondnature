import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPathInsideDir, sha256Hex } from './hygiene.js';
import { PreviewArtifact, PreviewVerificationMode, SecondnatureError } from './types.js';

export interface PreviewIsolationCheck {
  protectedRoots: string[];
  allowedRoot?: string;
}

function assertPreviewPathIsolated(
  resolvedReal: string,
  targetPath: string,
  isolationCheck?: PreviewIsolationCheck
): void {
  if (!isolationCheck) {
    return;
  }
  const insideProtected = isolationCheck.protectedRoots.some((root) => isPathInsideDir(resolvedReal, root));
  const insideAllowed = Boolean(
    isolationCheck.allowedRoot && isPathInsideDir(resolvedReal, isolationCheck.allowedRoot)
  );
  if (insideProtected && !insideAllowed) {
    throw new SecondnatureError(
      'PREVIEW_NOT_ISOLATED',
      'Isolated preview location or nested symbolic link cannot point inside the workspace source tree or containing Git worktree.',
      {
        targetPath,
        resolvedPath: resolvedReal
      }
    );
  }
}

function hashFileOrDirectory(
  targetPath: string,
  maxMb: number,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED',
  isolationCheck?: PreviewIsolationCheck
): { hash: string; sizeMb: number; rawFileSha256?: string } {
  let rootLstat: fs.Stats;
  try {
    rootLstat = fs.lstatSync(targetPath);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    throw new SecondnatureError(
      missingCode,
      missingCode === 'PREVIEW_NOT_FOUND'
        ? `Preview file or directory is not accessible at the specified location (${err.code ?? err.message}).`
        : `Preview file or directory was removed or became unreadable since proposal creation (${err.code ?? err.message}).`,
      { targetPath, errno: err.code ?? null }
    );
  }

  let totalBytes = 0;
  let rawFileSha256: string | undefined;
  const parts: string[] = [];

  function walk(
    current: string,
    base: string,
    visitedDirs: Set<string>,
    dirDepth: number,
    symlinkDepth: number
  ): void {
    if (symlinkDepth > 40) {
      throw new SecondnatureError(missingCode, 'Symbolic link loop detected while reading preview.', {
        targetPath: current
      });
    }
    if (dirDepth > 256) {
      throw new SecondnatureError(missingCode, 'Preview directory nesting exceeds maximum traversal depth.', {
        targetPath: current
      });
    }
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(current);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      throw new SecondnatureError(
        missingCode,
        `Unable to inspect preview entry (${err.code ?? err.message}).`,
        { targetPath: current, errno: err.code ?? null }
      );
    }

    const rel = path.relative(base, current).replace(/\\/g, '/') || path.basename(current);
    if (lstat.isSymbolicLink()) {
      let linkTarget: string;
      let resolvedReal: string;
      try {
        linkTarget = fs.readlinkSync(current);
        fs.statSync(current);
        resolvedReal = fs.realpathSync(current);
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        throw new SecondnatureError(
          missingCode,
          `Preview contains a broken or unreadable symbolic link (${err.code ?? err.message}).`,
          { targetPath: current, errno: err.code ?? null }
        );
      }
      assertPreviewPathIsolated(resolvedReal, current, isolationCheck);
      parts.push(`${rel}:symlink:${linkTarget}`);
      walk(resolvedReal, base, new Set(visitedDirs), dirDepth, symlinkDepth + 1);
      return;
    }

    if (lstat.isFile()) {
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(current);
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        throw new SecondnatureError(
          missingCode,
          `Unable to read preview file bytes (${err.code ?? err.message}).`,
          { targetPath: current, errno: err.code ?? null }
        );
      }
      totalBytes += bytes.length;
      const digest = sha256Hex(bytes);
      if (current === targetPath) {
        rawFileSha256 = digest;
      }
      parts.push(`${rel}:file:${digest}`);
      return;
    }

    if (lstat.isDirectory()) {
      const realDir = fs.realpathSync(current);
      if (visitedDirs.has(realDir)) {
        throw new SecondnatureError(missingCode, 'Preview directory contains a cyclic symbolic link.', {
          targetPath: current
        });
      }
      const nextVisited = new Set(visitedDirs);
      nextVisited.add(realDir);
      let entries: string[];
      try {
        entries = fs.readdirSync(current).sort();
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        throw new SecondnatureError(
          missingCode,
          `Unable to read preview directory (${err.code ?? err.message}).`,
          { targetPath: current, errno: err.code ?? null }
        );
      }
      parts.push(`${rel}:dir`);
      for (const name of entries) {
        walk(path.join(current, name), base, nextVisited, dirDepth + 1, symlinkDepth);
      }
      return;
    }

    throw new SecondnatureError(missingCode, 'Preview location must be a readable file or directory.', {
      targetPath: current
    });
  }

  let effectiveStat: fs.Stats;
  try {
    effectiveStat = rootLstat.isSymbolicLink() ? fs.statSync(targetPath) : rootLstat;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    throw new SecondnatureError(
      missingCode,
      `Preview symbolic link target is broken or unreadable (${err.code ?? err.message}).`,
      { targetPath, errno: err.code ?? null }
    );
  }

  if (effectiveStat.isFile()) {
    walk(targetPath, path.dirname(targetPath), new Set(), 0, 0);
  } else if (effectiveStat.isDirectory()) {
    walk(targetPath, targetPath, new Set(), 0, 0);
  } else {
    throw new SecondnatureError(missingCode, 'Preview location must be a readable file or directory.', {
      targetPath
    });
  }

  const sizeMb = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
  if (sizeMb > maxMb) {
    throw new SecondnatureError('PREVIEW_TOO_LARGE', 'Preview artifact exceeds configured size limit.', {
      sizeMb,
      maxPreviewMb: maxMb,
      targetPath
    });
  }
  return { hash: sha256Hex(parts.join('\n')), sizeMb, ...(rawFileSha256 ? { rawFileSha256 } : {}) };
}

interface PreviewLocationCandidate {
  fsPath: string;
  isExplicitPath: boolean;
  isUrl: boolean;
  isForeignWindowsDrivePath: boolean;
  isInvalidFileUrl: boolean;
}

export function resolvePreviewLocationCandidate(
  workspacePath: string,
  location: string,
  kind?: PreviewArtifact['kind']
): PreviewLocationCandidate {
  const trimmed = location.trim();
  const isWindowsDrivePath = /^[A-Za-z]:[\\/]/.test(trimmed);
  const isForeignWindowsDrivePath = isWindowsDrivePath && process.platform !== 'win32';
  if (isForeignWindowsDrivePath) {
    return {
      fsPath: trimmed,
      isExplicitPath: true,
      isUrl: false,
      isForeignWindowsDrivePath: true,
      isInvalidFileUrl: false
    };
  }
  const isNativeAbsolute = path.isAbsolute(trimmed);
  if (!isWindowsDrivePath && !isNativeAbsolute) {
    if (/^https?:\/\//i.test(trimmed)) {
      return {
        fsPath: trimmed,
        isExplicitPath: false,
        isUrl: true,
        isForeignWindowsDrivePath: false,
        isInvalidFileUrl: false
      };
    }
    if (/^file:\/\//i.test(trimmed)) {
      try {
        return {
          fsPath: fileURLToPath(trimmed),
          isExplicitPath: true,
          isUrl: false,
          isForeignWindowsDrivePath: false,
          isInvalidFileUrl: false
        };
      } catch {
        return {
          fsPath: trimmed,
          isExplicitPath: true,
          isUrl: false,
          isForeignWindowsDrivePath: false,
          isInvalidFileUrl: true
        };
      }
    }
    if (/^(?:inline|chat):\/\//i.test(trimmed)) {
      return {
        fsPath: trimmed,
        isExplicitPath: false,
        isUrl: false,
        isForeignWindowsDrivePath: false,
        isInvalidFileUrl: false
      };
    }
  }
  const candidate = isNativeAbsolute ? path.resolve(trimmed) : path.resolve(workspacePath, trimmed);
  let exists = false;
  try {
    fs.lstatSync(candidate);
    exists = true;
  } catch {}
  const extension = path.extname(trimmed);
  const mayBeDemoText = kind === 'nonvisual_demo' && /\s/.test(trimmed);
  const looksLikeBareFilename = mayBeDemoText
    ? /^\.html?$/i.test(extension)
    : /^\.[A-Za-z0-9_-]{1,12}$/.test(extension);
  const looksLikePath =
    isWindowsDrivePath ||
    isNativeAbsolute ||
    trimmed === '.' ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    looksLikeBareFilename;
  return {
    fsPath: candidate,
    isExplicitPath: exists || looksLikePath,
    isUrl: false,
    isForeignWindowsDrivePath: false,
    isInvalidFileUrl: false
  };
}

export function assertValidPreviewLocationCandidate(
  location: string,
  candidate: PreviewLocationCandidate,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED'
): void {
  if (candidate.isForeignWindowsDrivePath) {
    throw new SecondnatureError(
      'PREVIEW_NOT_ISOLATED',
      'Windows drive preview paths are not valid local filesystem paths on this non-Windows host; provide a native local preview path inside previewsDir.',
      {
        location,
        platform: process.platform
      }
    );
  }
  if (candidate.isInvalidFileUrl) {
    throw new SecondnatureError(
      missingCode,
      'Preview file:// URI is not a valid local file path on this host.',
      { location }
    );
  }
}

export function computeLivePreviewHash(
  workspacePath: string,
  preview: { location: string; summary: string; kind?: PreviewArtifact['kind'] },
  maxPreviewMb: number,
  missingCode: 'PREVIEW_NOT_FOUND' | 'PREVIEW_CHANGED',
  isolationCheck?: PreviewIsolationCheck
): {
  contentHash: string;
  rawFileSha256?: string;
  isFileBacked: boolean;
  verificationMode: PreviewVerificationMode;
  verificationNote?: string;
  resolvedPath?: string;
} {
  const candidate = resolvePreviewLocationCandidate(workspacePath, preview.location, preview.kind);
  assertValidPreviewLocationCandidate(preview.location, candidate, missingCode);
  if (candidate.isExplicitPath) {
    const checked = hashFileOrDirectory(candidate.fsPath, maxPreviewMb, missingCode, isolationCheck);
    return {
      contentHash: checked.hash,
      ...(checked.rawFileSha256 ? { rawFileSha256: checked.rawFileSha256 } : {}),
      isFileBacked: true,
      verificationMode: 'file_bytes',
      resolvedPath: candidate.fsPath
    };
  }
  if (candidate.isUrl) {
    return {
      contentHash: sha256Hex(`${preview.location}:${preview.summary}`),
      isFileBacked: false,
      verificationMode: 'url_metadata_only',
      verificationNote:
        'URL-only preview: secondnature-core hashes location and summary metadata only and does not fetch or verify live remote URL bytes.'
    };
  }
  return {
    contentHash: sha256Hex(`${preview.location}:${preview.summary}`),
    isFileBacked: false,
    verificationMode: 'inline_metadata_only',
    verificationNote:
      'Inline metadata-only preview: no local preview file bytes exist on disk to hash.'
  };
}
