import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pluginBundles, REPO_ROOT, scanTreeForLeaks, stagePlugin } from './plugin-packaging.mjs';

const OUTPUT_DIR = path.join(REPO_ROOT, 'dist-release');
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

function sortedTreeEntries(rootDir) {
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
  const entryList = sortedTreeEntries(sourceDir);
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

function assertServerDistParity(dirA, dirB) {
  const distA = path.join(dirA, 'server', 'dist');
  const distB = path.join(dirB, 'server', 'dist');
  const filesA = sortedTreeEntries(distA);
  const filesB = sortedTreeEntries(distB);
  if (JSON.stringify(filesA) !== JSON.stringify(filesB)) {
    throw new Error(
      `server/dist file lists diverged between bundles:\n  A: ${filesA.join(', ')}\n  B: ${filesB.join(', ')}`
    );
  }
  for (const rel of filesA) {
    if (rel.endsWith('/')) continue;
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

  const bundles = pluginBundles(skipBuild);
  const { validateAntigravityBundle } = await import('../packages/antigravity-plugin/dist/validation.js');
  const { validatePluginBundle } = await import('../packages/codex-plugin/dist/validation.js');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'secondnature-release-'));
  try {
    const antigravityStage = path.join(tempRoot, 'stage-antigravity');
    const codexStage = path.join(tempRoot, 'stage-codex');
    stagePlugin(bundles.antigravity, antigravityStage, 'Release');
    stagePlugin(bundles.codex, codexStage, 'Release');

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

    scanTreeForLeaks(antigravityVerifyDir, 'Release');
    scanTreeForLeaks(codexVerifyDir, 'Release');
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
