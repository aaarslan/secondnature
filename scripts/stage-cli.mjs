import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PKG_DIR = path.join(REPO_ROOT, 'packages', 'cli');
const BUNDLES_DIR = path.join(CLI_PKG_DIR, 'bundles');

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
const FIRST_PARTY_PATTERNS = [['personal-email', /@(?:gmail|yahoo|outlook|hotmail|icloud)\.com\b/gi]];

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

function scanTreeForLeaks(rootDir) {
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
      const patterns = rel.startsWith('server/node_modules/')
        ? UNIVERSAL_SECRET_PATTERNS
        : [...UNIVERSAL_SECRET_PATTERNS, ...FIRST_PARTY_PATTERNS];
      for (const [label, regex] of patterns) {
        regex.lastIndex = 0;
        if (regex.test(text)) {
          findings.push(`${rel}: matched ${label}`);
        }
      }
    }
  };
  walk(rootDir);
  if (findings.length > 0) {
    throw new Error(`CLI staging leak scan failed:\n${findings.join('\n')}`);
  }
}

function main() {
  const skipBuild = process.argv.includes('--skip-build');
  if (!skipBuild) {
    execFileSync('npm', ['run', 'package:codex'], { cwd: REPO_ROOT, stdio: 'inherit' });
    execFileSync('npm', ['run', 'package:antigravity'], { cwd: REPO_ROOT, stdio: 'inherit' });
  }

  const codexSrc = path.join(REPO_ROOT, 'packages', 'codex-plugin', 'dist', 'bundle', 'secondnature');
  const agySrc = path.join(REPO_ROOT, 'packages', 'antigravity-plugin', 'dist', 'bundle', 'secondnature');
  if (!fs.existsSync(codexSrc) || !fs.existsSync(agySrc)) {
    throw new Error('Missing packaged plugin bundles; run without --skip-build.');
  }

  fs.rmSync(BUNDLES_DIR, { recursive: true, force: true });
  const codexDst = path.join(BUNDLES_DIR, 'codex');
  const agyDst = path.join(BUNDLES_DIR, 'antigravity');
  copyNormalizedTree(codexSrc, codexDst);
  copyNormalizedTree(agySrc, agyDst);

  scanTreeForLeaks(codexDst);
  scanTreeForLeaks(agyDst);

  fs.copyFileSync(path.join(REPO_ROOT, 'LICENSE'), path.join(CLI_PKG_DIR, 'LICENSE'));

  console.log(`Staged self-contained @secondnature/cli bundles in ${BUNDLES_DIR}`);
}

main();
