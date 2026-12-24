import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HARDCODED_PATH_PATTERNS: RegExp[] = [
  /\/Users\/[A-Za-z0-9._-]+\//g,
  /\/home\/[A-Za-z0-9._-]+\//g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g
];

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function atomicWriteFile(filePath: string, content: string | Buffer, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempName = `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const tempPath = path.join(dir, tempName);
  try {
    fs.writeFileSync(tempPath, content);
    if (mode !== undefined) {
      fs.chmodSync(tempPath, mode);
    }
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {}
    throw error;
  }
}

export function readJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${filePath}: ${detail}`);
  }
}

export function tryReadJsonObject(
  filePath: string
): { ok: true; value: Record<string, unknown> } | { ok: false; detail: string } {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, detail: `${path.basename(filePath)} must contain a JSON object` };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `Invalid JSON in ${filePath}: ${detail}` };
  }
}

export function isPathInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function isRegularFileNoFollow(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export function isRegularDirectoryNoFollow(dirPath: string): boolean {
  try {
    const stat = fs.lstatSync(dirPath);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export function removeEmptyDirectoryIfUnused(dirPath: string): void {
  if (!isRegularDirectoryNoFollow(dirPath)) {
    return;
  }
  try {
    if (fs.readdirSync(dirPath).length === 0) {
      fs.rmdirSync(dirPath);
    }
  } catch {}
}

export function resolveComparablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const trailing: string[] = [];
    let cursor = resolved;
    while (true) {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      trailing.unshift(path.basename(cursor));
      cursor = parent;
      try {
        const realBase = fs.realpathSync(cursor);
        return path.join(realBase, ...trailing);
      } catch {}
    }
  }
}

export function findHardcodedMachinePaths(content: string): string[] {
  const found = new Set<string>();
  for (const pattern of HARDCODED_PATH_PATTERNS) {
    for (const match of content.matchAll(pattern)) {
      found.add(match[0]);
    }
  }
  return [...found];
}

export function copyDirectoryTree(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryTree(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

export function measureDirectoryBytes(rootDir: string): number {
  let total = 0;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        total += fs.statSync(fullPath).size;
      }
    }
  };
  walk(rootDir);
  return total;
}

export function collectFilesRecursive(rootDir: string, predicate?: (fullPath: string) => boolean): string[] {
  const files: string[] = [];
  if (!fs.existsSync(rootDir)) {
    return files;
  }
  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        if (!predicate || predicate(fullPath)) {
          files.push(fullPath);
        }
      }
    }
  };
  walk(rootDir);
  return files;
}

export function scanBundleTreeForUntrustedEntries(rootDir: string): string[] {
  const errors: string[] = [];
  const resolvedRoot = path.resolve(rootDir);
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedRoot);
  } catch (error) {
    return [`Plugin bundle root is unreadable: ${error instanceof Error ? error.message : String(error)}`];
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return [`Plugin bundle root "${resolvedRoot}" is a symbolic link or not a directory`];
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(resolvedRoot, fullPath).split(path.sep).join('/');
      if (entry.isSymbolicLink()) {
        errors.push(`Untrusted symbolic link inside plugin bundle: ${relPath}`);
        continue;
      }
      if (entry.isDirectory()) {
        const realChild = fs.realpathSync(fullPath);
        if (!isPathInside(realRoot, realChild)) {
          errors.push(`Directory escapes plugin bundle root: ${relPath}`);
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile()) {
        const realChild = fs.realpathSync(fullPath);
        if (!isPathInside(realRoot, realChild)) {
          errors.push(`File escapes plugin bundle root: ${relPath}`);
        }
      } else {
        errors.push(`Untrusted non-regular entry inside plugin bundle: ${relPath}`);
      }
    }
  };
  walk(resolvedRoot);
  return errors;
}

export function assertCreatableDirectoryPath(dirPath: string, stopAtDir: string, label: string): void {
  const resolvedStop = path.resolve(stopAtDir);
  const resolvedDir = path.resolve(dirPath);
  if (resolvedDir !== resolvedStop) {
    if (!isPathInside(resolvedStop, resolvedDir)) {
      throw new Error(`Refusing to proceed: ${label} path "${resolvedDir}" is outside expected root "${resolvedStop}".`);
    }
    let stopStat: fs.Stats | undefined;
    try {
      stopStat = fs.statSync(resolvedStop);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    if (stopStat && !stopStat.isDirectory()) {
      throw new Error(`Refusing to proceed: target root "${resolvedStop}" already exists and is not a directory.`);
    }
  }
  const chain: string[] = [];
  let cursor = resolvedDir;
  while (cursor !== resolvedStop) {
    chain.unshift(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  for (const segment of chain) {
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(segment);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }
      throw error;
    }
    if (lstat.isSymbolicLink()) {
      throw new Error(`Refusing to proceed: ${label} path "${segment}" is a symbolic link.`);
    }
    if (!lstat.isDirectory()) {
      throw new Error(`Refusing to proceed: ${label} path "${segment}" already exists and is not a directory.`);
    }
  }
}
