import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DIR = path.join(REPO_ROOT, 'dist-release');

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
const FIRST_PARTY_PATTERNS = [
  ['personal-email', /@(?:gmail|yahoo|outlook|hotmail|icloud)\.com\b/gi]
];

function runOrThrow(command, args, cwd = REPO_ROOT) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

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
      if (!entry.isFile()) {
        continue;
      }
      if (BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }
      const text = fs.readFileSync(fullPath, 'utf8');
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
      const patterns = rel.startsWith('server/node_modules/')
        ? UNIVERSAL_SECRET_PATTERNS
        : [...UNIVERSAL_SECRET_PATTERNS, ...FIRST_PARTY_PATTERNS];
      for (const [label, regex] of patterns) {
        regex.lastIndex = 0;
        const match = regex.exec(text);
        if (match) {
          findings.push(`${rel}: matched ${label}`);
        }
      }
    }
  };
  walk(rootDir);
  if (findings.length > 0) {
    throw new Error(`Release leak scan failed:\n${findings.join('\n')}`);
  }
}

const FIXED_EPOCH_DATE = new Date(Number(process.env.SOURCE_DATE_EPOCH || '1735689600') * 1000);

function normalizeMtimes(dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      normalizeMtimes(fullPath);
    }
    fs.utimesSync(fullPath, FIXED_EPOCH_DATE, FIXED_EPOCH_DATE);
  }
  fs.utimesSync(dirPath, FIXED_EPOCH_DATE, FIXED_EPOCH_DATE);
}

function collectSortedZipEntries(rootDir) {
  const items = [];
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
      if (entry.isDirectory()) {
        items.push(`${rel}/`);
        walk(fullPath);
      } else if (entry.isFile()) {
        items.push(rel);
      }
    }
  };
  walk(rootDir);
  return items;
}

function createZip(sourceDir, zipPath) {
  fs.rmSync(zipPath, { force: true });
  normalizeMtimes(sourceDir);
  const entryList = collectSortedZipEntries(sourceDir);
  execFileSync('zip', ['-X', '-q', zipPath, '-@'], {
    cwd: sourceDir,
    input: `${entryList.join('\n')}\n`,
    env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
    stdio: ['pipe', 'inherit', 'inherit']
  });
  execFileSync('unzip', ['-t', '-q', zipPath], { stdio: 'inherit' });
}

function extractZip(zipPath, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  execFileSync('unzip', ['-q', zipPath, '-d', targetDir], { stdio: 'inherit' });
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function collectRelativeFiles(rootDir) {
  const files = [];
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        files.push(path.relative(rootDir, fullPath).split(path.sep).join('/'));
      }
    }
  };
  walk(rootDir);
  return files;
}

function assertServerDistParity(dirA, dirB) {
  const distA = path.join(dirA, 'server', 'dist');
  const distB = path.join(dirB, 'server', 'dist');
  const filesA = collectRelativeFiles(distA);
  const filesB = collectRelativeFiles(distB);
  if (JSON.stringify(filesA) !== JSON.stringify(filesB)) {
    throw new Error(
      `server/dist file lists diverged between bundles:\n  A: ${filesA.join(', ')}\n  B: ${filesB.join(', ')}`
    );
  }
  for (const rel of filesA) {
    const hashA = sha256File(path.join(distA, rel));
    const hashB = sha256File(path.join(distB, rel));
    if (hashA !== hashB) {
      throw new Error(`server/dist/${rel} checksum diverged between Antigravity and Codex bundles`);
    }
  }
}

function verifyStandaloneCliDoctor(extractedDir, label) {
  const cliPath = path.join(extractedDir, 'cli', 'cli.js');
  const stdout = execFileSync(process.execPath, [cliPath, 'doctor', '--plugin-dir', extractedDir, '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const report = JSON.parse(stdout);
  if (report.status !== 'available') {
    throw new Error(
      `${label} standalone cli/cli.js doctor reported status "${report.status}": ${(report.issues ?? []).join('; ')}`
    );
  }
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function main() {
  const skipBuild = process.argv.includes('--skip-build');
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const version = rootPkg.version;
  if (!version) {
    throw new Error('Root package.json is missing version');
  }

  if (!skipBuild) {
    runOrThrow('npm', ['run', 'package:antigravity']);
    runOrThrow('npm', ['run', 'package:codex']);
  }

  const { validateAntigravityBundle } = await import('../packages/antigravity-plugin/dist/validation.js');
  const { validatePluginBundle } = await import('../packages/codex-plugin/dist/validation.js');

  const antigravitySrc = path.join(REPO_ROOT, 'packages', 'antigravity-plugin', 'dist', 'bundle', 'secondnature');
  const codexSrc = path.join(REPO_ROOT, 'packages', 'codex-plugin', 'dist', 'bundle', 'secondnature');
  if (!fs.existsSync(antigravitySrc) || !fs.existsSync(codexSrc)) {
    throw new Error('Built plugin bundles are missing; run without --skip-build');
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'secondnature-release-'));
  try {
    const antigravityStage = path.join(tempRoot, 'stage-antigravity');
    const codexStage = path.join(tempRoot, 'stage-codex');
    copyNormalizedTree(antigravitySrc, antigravityStage);
    copyNormalizedTree(codexSrc, codexStage);

    scanTreeForLeaks(antigravityStage);
    scanTreeForLeaks(codexStage);

    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const antigravityZipName = `secondnature-antigravity-v${version}.zip`;
    const codexZipName = `secondnature-codex-v${version}.zip`;
    const antigravityZipPath = path.join(OUTPUT_DIR, antigravityZipName);
    const codexZipPath = path.join(OUTPUT_DIR, codexZipName);

    createZip(antigravityStage, antigravityZipPath);
    createZip(codexStage, codexZipPath);

    const antigravityVerifyDir = path.join(tempRoot, 'verify-antigravity');
    const codexVerifyDir = path.join(tempRoot, 'verify-codex');
    extractZip(antigravityZipPath, antigravityVerifyDir);
    extractZip(codexZipPath, codexVerifyDir);

    scanTreeForLeaks(antigravityVerifyDir);
    scanTreeForLeaks(codexVerifyDir);
    assertServerDistParity(antigravityVerifyDir, codexVerifyDir);

    const agyResult = validateAntigravityBundle(antigravityVerifyDir, { runAgyValidate: true });
    if (!agyResult.valid) {
      throw new Error(`Unpacked Antigravity ZIP failed validation:\n${agyResult.issues.join('\n')}`);
    }

    const codexResult = validatePluginBundle(codexVerifyDir);
    if (!codexResult.valid) {
      throw new Error(`Unpacked Codex ZIP failed validation:\n${codexResult.issues.join('\n')}`);
    }

    verifyStandaloneCliDoctor(antigravityVerifyDir, 'Antigravity');
    verifyStandaloneCliDoctor(codexVerifyDir, 'Codex');

    const artifacts = [
      { name: antigravityZipName, path: antigravityZipPath, checks: agyResult.checks.length },
      { name: codexZipName, path: codexZipPath, checks: codexResult.checks.length }
    ];

    const checksumLines = artifacts.map((item) => `${sha256File(item.path)}  ${item.name}`);
    const checksumPath = path.join(OUTPUT_DIR, 'SHA256SUMS.txt');
    fs.writeFileSync(checksumPath, `${checksumLines.join('\n')}\n`, 'utf8');

    console.log(`Built verified Secondnature v${version} release archives in ${OUTPUT_DIR}:`);
    for (const item of artifacts) {
      const size = fs.statSync(item.path).size;
      console.log(`  - ${item.name} (${formatMiB(size)}, ${item.checks}/${item.checks} checks PASS)`);
    }
    console.log(`  - SHA256SUMS.txt`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

await main();
