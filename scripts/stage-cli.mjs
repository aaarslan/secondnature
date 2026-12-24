import fs from 'node:fs';
import path from 'node:path';
import { pluginBundles, REPO_ROOT, stagePlugin } from './plugin-packaging.mjs';

const CLI_PKG_DIR = path.join(REPO_ROOT, 'packages', 'cli');
const BUNDLES_DIR = path.join(CLI_PKG_DIR, 'bundles');

const bundles = pluginBundles(process.argv.includes('--skip-build'));
const staging = fs.mkdtempSync(path.join(CLI_PKG_DIR, '.bundles-'));
try {
  for (const [host, source] of Object.entries(bundles)) {
    stagePlugin(source, path.join(staging, host), 'CLI staging');
  }
  fs.chmodSync(staging, 0o755);
  fs.copyFileSync(path.join(REPO_ROOT, 'LICENSE'), path.join(CLI_PKG_DIR, 'LICENSE'));
  fs.rmSync(BUNDLES_DIR, { recursive: true, force: true });
  fs.renameSync(staging, BUNDLES_DIR);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}

console.log(`Staged self-contained @secondnature/cli bundles in ${BUNDLES_DIR}`);
