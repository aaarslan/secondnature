import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SecondnatureError } from '../src/index.js';

export const CLI_PATH = path.resolve(import.meta.dirname, '../../dist/cli.js');

export const PASS_RUBRIC = {
  previewFidelity: true,
  visualHierarchyLayout: true,
  typographyContrast: true,
  realisticContentEdgeLengths: true,
  completeUiStates: true,
  responsiveKeyboardAccess: true,
  responsivenessPlatformFit: true
};

export function makeTempDirs(prefix = 'sn-core-test-'): {
  root: string;
  workspace: string;
  dataRoot: string;
  cleanup: () => void;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const workspace = path.join(root, 'workspace');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  return {
    root,
    workspace,
    dataRoot,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
}

export function parseToolResponse(result: Record<string, unknown>): {
  isError: boolean;
  data: Record<string, unknown>;
} {
  const items = Array.isArray(result.content) ? result.content : [];
  const first = items[0] as { type?: string; text?: string } | undefined;
  assert.ok(first && first.type === 'text' && typeof first.text === 'string');
  return {
    isError: Boolean(result.isError),
    data: JSON.parse(first.text) as Record<string, unknown>
  };
}

export function assertErrorCode(fn: () => unknown, expectedCode: string): void {
  try {
    fn();
    assert.fail(`Expected SecondnatureError(${expectedCode}) but call succeeded.`);
  } catch (error) {
    assert.ok(error instanceof SecondnatureError, `Expected SecondnatureError, got ${String(error)}`);
    assert.equal(error.code, expectedCode);
  }
}

export function runGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim();
}

export function initGitRepo(dir: string, defaultBranch?: string): void {
  const args = defaultBranch ? ['init', '-q', '-b', defaultBranch] : ['init', '-q'];
  execFileSync('git', args, { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
}

export function commitAll(dir: string, message: string): void {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir });
}
