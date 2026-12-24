import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const SKIPPED_NAMES = new Set(['.DS_Store', '.secondnature-install.json']);
const EXECUTABLE_PATHS = new Set(['server/dist/cli.js', 'cli/cli.js']);
const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.zip', '.woff', '.woff2']);
const UNIVERSAL_SECRET_PATTERNS = [
  ['macos-home-path', /\/Users\/[A-Za-z0-9._-]+\//g],
  ['linux-home-path', /\/home\/[A-Za-z0-9._-]+\//g],
  ['windows-home-path', /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g],
  ['private-key', /BEGIN (?:RSA|OPENSSH|EC|PGP) PRIVATE KEY/g],
  ['token', /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]+|cfat_[A-Za-z0-9]+|sk-[A-Za-z0-9]{20,})/g]
];
const FIRST_PARTY_PATTERNS = [...UNIVERSAL_SECRET_PATTERNS, ['personal-email', /@(?:gmail|yahoo|outlook|hotmail|icloud)\.com\b/gi]];

function copyNormalizedTree(srcDir, dstDir, rootDir = dstDir) {
  fs.mkdirSync(dstDir, { recursive: true, mode: 0o755 });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (SKIPPED_NAMES.has(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyNormalizedTree(srcPath, dstPath, rootDir);
      fs.chmodSync(dstPath, 0o755);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      const rel = path.relative(rootDir, dstPath).split(path.sep).join('/');
      fs.chmodSync(dstPath, EXECUTABLE_PATHS.has(rel) ? 0o755 : 0o644);
    }
  }
}

export function scanTreeForLeaks(rootDir, label) {
  const findings = [];
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }
      const text = fs.readFileSync(fullPath, 'utf8');
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
      const patterns = rel.startsWith('server/node_modules/') ? UNIVERSAL_SECRET_PATTERNS : FIRST_PARTY_PATTERNS;
      for (const [category, regex] of patterns) {
        regex.lastIndex = 0;
        if (regex.test(text)) {
          findings.push(`${rel}: matched ${category}`);
        }
      }
    }
  };
  walk(rootDir);
  if (findings.length > 0) {
    throw new Error(`${label} leak scan failed:\n${findings.join('\n')}`);
  }
}

export function pluginBundles(skipBuild) {
  if (!skipBuild) {
    const options = { cwd: REPO_ROOT, stdio: 'inherit' };
    execFileSync('npm', ['--workspace=@secondnature/core', 'run', 'build'], options);
    execFileSync('npm', [
      '--workspace=@secondnature/codex-plugin',
      '--workspace=@secondnature/antigravity-plugin',
      'run', 'package'
    ], options);
  }

  const bundleDir = host => path.join(REPO_ROOT, 'packages', `${host}-plugin`, 'dist', 'bundle', 'secondnature');
  const codex = bundleDir('codex');
  const antigravity = bundleDir('antigravity');
  if (!fs.existsSync(codex) || !fs.existsSync(antigravity)) {
    throw new Error('Built plugin bundles are missing. Run without --skip-build.');
  }
  return { codex, antigravity };
}

export function stagePlugin(source, destination, label) {
  copyNormalizedTree(source, destination);
  scanTreeForLeaks(destination, label);
}
