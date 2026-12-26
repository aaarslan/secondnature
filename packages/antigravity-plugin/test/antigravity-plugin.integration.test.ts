import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getProjectPaths, scanFileForComments } from '@secondnature/core';
import {
  ALLOWED_PLUGIN_MANIFEST_KEYS,
  EXPECTED_SKILL_NAMES,
  EXPECTED_SUBAGENT_ROLE_IDS,
  FLASH_MODEL_ROLES,
  MAX_RULES_BYTES,
  MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER,
  NO_WRITE_ROLES,
  PLANNER_FORBIDDEN_TOOLS,
  PLUGIN_LOGO,
  PLUGIN_NAME,
  PLUGIN_SCHEMA_URL,
  READ_ONLY_SHELL_ROLES,
  SHELL_FREE_ROLES,
  VERIFIED_ANTIGRAVITY_TOOL_SET,
  buildAntigravityBundle,
  findAgyBinary,
  formatCustomizationLink,
  installAntigravityPlugin,
  parseAgentFrontmatter,
  resolveMcpServerCommand,
  runDoctor,
  runMcpServerStartupCheck,
  uninstallAntigravityPlugin,
  upgradeAntigravityPlugin,
  validateAntigravityBundle
} from '../src/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const ANTIGRAVITY_PKG_ROOT = path.join(REPO_ROOT, 'packages', 'antigravity-plugin');
const CLI_BIN = path.join(ANTIGRAVITY_PKG_ROOT, 'dist', 'cli.js');
const EXPECTED_TOOLS = [
  'sn_delivery_receipt',
  'sn_plan_finalize',
  'sn_plan_submit',
  'sn_project_control',
  'sn_project_init',
  'sn_project_reset',
  'sn_project_status',
  'sn_proposal_approve',
  'sn_proposal_create',
  'sn_record_research',
  'sn_record_review',
  'sn_record_tests',
  'sn_record_visual_qa',
  'sn_ticket_claim',
  'sn_ticket_transition',
  'sn_ticket_upsert',
  'sn_update_brief',
  'sn_verify_delivery'
];
const EXPECTED_ADDITIVE_TOOLS = new Set([
  'sn_project_init',
  'sn_record_research',
  'sn_plan_submit',
  'sn_ticket_claim',
  'sn_record_tests',
  'sn_record_review',
  'sn_record_visual_qa'
]);
const EXPECTED_AGENTS = [...EXPECTED_SUBAGENT_ROLE_IDS].map((id) => `${PLUGIN_NAME}-${id}`).sort();

function makeTempRoot(prefix: string): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

function copyTree(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      const stat = fs.statSync(srcPath);
      fs.chmodSync(dstPath, stat.mode & 0o777);
    }
  }
}

function collectFiles(rootDir: string, ext: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        files.push(fullPath);
      }
    }
  };
  walk(rootDir);
  return files;
}

function parseToolResponse(result: Record<string, unknown>): {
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

function buildPluginDataEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && key !== 'SECONDNATURE_DATA_DIR') {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

function readProductReviewPrompts(): { maintainerPrompt: string; edgeCasesPrompt: string } {
  const lines = fs.readFileSync(path.join(REPO_ROOT, 'PRODUCT.md'), 'utf8').split(/\r?\n/);
  const line58 = lines[57] ?? '';
  const line60 = lines[59] ?? '';
  assert.ok(line58.startsWith('> '), 'Expected PRODUCT.md line 58 to be a blockquote');
  assert.ok(line60.startsWith('> '), 'Expected PRODUCT.md line 60 to be a blockquote');
  return {
    maintainerPrompt: line58.slice(2),
    edgeCasesPrompt: line60.slice(2)
  };
}

describe('secondnature antigravity-plugin integration & end-of-phase verification', () => {
  it('recognizes the original 1.0.0 runtime layout without accepting incomplete newer bundles', (t) => {
    const temp = makeTempRoot('sn-antigravity-runtime-');
    t.after(temp.cleanup);
    const { pluginDir } = buildAntigravityBundle({ outputDir: temp.dir, version: '1.0.0', runAgyValidate: false });
    const validate = () => validateAntigravityBundle(pluginDir, { runAgyValidate: false });
    assert.equal(validate().valid, true);

    const server = path.join(pluginDir, 'server');
    const saxesDir = path.join(server, 'node_modules', 'saxes');
    const savedSaxes = path.join(temp.dir, 'saxes-backup');
    fs.cpSync(saxesDir, savedSaxes, { recursive: true });
    for (const name of ['saxes', 'xmlchars']) {
      fs.rmSync(path.join(server, 'node_modules', name), { recursive: true });
    }
    const issues = validate().issues.join(' ');
    for (const missing of ['saxes', 'xmlchars']) {
      assert.ok(issues.includes(missing), issues);
    }

    fs.writeFileSync(path.join(server, 'package.json'), JSON.stringify({
      name: 'secondnature-core-runtime', version: '1.0.0', private: true, type: 'module'
    }));
    assert.deepEqual(validate().issues, []);

    const cliDir = path.join(pluginDir, 'cli');
    const savedCli = path.join(temp.dir, 'cli-backup');
    fs.cpSync(cliDir, savedCli, { recursive: true });
    fs.rmSync(path.join(cliDir, 'shared'), { recursive: true, force: true });
    fs.writeFileSync(path.join(cliDir, 'package.json'), JSON.stringify({
      name: 'secondnature-antigravity-cli', version: '1.0.0', private: true, type: 'module'
    }));
    assert.deepEqual(validate().issues, []);
    fs.writeFileSync(path.join(cliDir, 'package.json'), '{not-valid-json');
    assert.match(validate().issues.join(' '), /Invalid bundled cli\/package\.json/);

    fs.rmSync(cliDir, { recursive: true, force: true });
    fs.cpSync(savedCli, cliDir, { recursive: true });
    fs.cpSync(savedSaxes, saxesDir, { recursive: true });
    assert.match(validate().issues.join(' '), /xmlchars/);

    const v2Bundle = buildAntigravityBundle({
      outputDir: path.join(temp.dir, 'v2-cli-check'),
      version: '1.0.0',
      runAgyValidate: false
    });
    const v2CliDir = path.join(v2Bundle.pluginDir, 'cli');
    fs.rmSync(path.join(v2CliDir, 'shared'), { recursive: true, force: true });
    fs.writeFileSync(path.join(v2CliDir, 'package.json'), '{not-valid-json');
    const corruptV2Issues = validateAntigravityBundle(v2Bundle.pluginDir, { runAgyValidate: false }).issues.join(' ');
    assert.match(corruptV2Issues, /Invalid bundled cli\/package\.json/);
    assert.match(corruptV2Issues, /shared\/bundle\.js/);

    fs.writeFileSync(path.join(v2CliDir, 'package.json'), JSON.stringify({
      name: 'secondnature-antigravity-cli', version: '1.0.0', private: true, type: 'module'
    }));
    const strippedImportsIssues = validateAntigravityBundle(v2Bundle.pluginDir, { runAgyValidate: false }).issues.join(' ');
    assert.match(strippedImportsIssues, /#plugin-shared\/\*\.js/);
    assert.match(strippedImportsIssues, /shared\/bundle\.js/);

    const configPath = path.join(pluginDir, 'mcp_config.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.mcpServers.secondnature.args = ['${PLUGIN_ROOT}/server/dist/cli.js', '--extra'];
    fs.writeFileSync(configPath, JSON.stringify(config));
    const badDoc = runDoctor({ pluginDir, runAgyValidate: false });
    assert.equal(badDoc.status, 'issues');
    assert.ok(badDoc.checks.some((c) => c.name === 'mcp-config' && !c.passed));
  });

  it('builds a self-contained Antigravity plugin bundle passing local validation, doctor, and strict agy CLI checks', () => {
    const temp = makeTempRoot('sn-agy-bundle-');
    try {
      const result = buildAntigravityBundle({ outputDir: temp.dir });
      assert.equal(result.version, '1.1.1');
      assert.deepEqual(result.skills, [...EXPECTED_SKILL_NAMES]);
      assert.deepEqual(result.agents, EXPECTED_AGENTS);
      assert.equal(result.agents.length, 14);
      assert.equal(result.stagedReferences.roles.length, 15);
      assert.equal(result.stagedReferences.rubrics.length, 1);
      assert.equal(result.stagedReferences.templates.length, 2);
      assert.ok(result.rulesBytes > 0 && result.rulesBytes < MAX_RULES_BYTES);
      assert.ok(result.bundleSizeBytes > 0 && result.bundleSizeBytes < 10 * 1024 * 1024);

      const pluginJson = JSON.parse(
        fs.readFileSync(path.join(result.pluginDir, 'plugin.json'), 'utf8')
      ) as Record<string, unknown>;
      for (const key of Object.keys(pluginJson)) {
        assert.ok(ALLOWED_PLUGIN_MANIFEST_KEYS.has(key), `Unexpected plugin.json top-level key: ${key}`);
      }
      assert.equal(pluginJson.$schema, PLUGIN_SCHEMA_URL);
      assert.equal(pluginJson.name, PLUGIN_NAME);
      assert.equal(pluginJson.displayName, 'Secondnature');
      assert.equal(pluginJson.version, '1.1.1');
      assert.equal(
        pluginJson.description,
        'Turn an idea into software. Preview the experience, approve the plan and see what independent tests and reviews found.'
      );
      assert.equal(pluginJson.logo, PLUGIN_LOGO);
      assert.equal(pluginJson.license, 'MIT');
      assert.equal(pluginJson.homepage, 'https://secondnature.dev');
      assert.equal(pluginJson.repository, 'https://github.com/aaarslan/secondnature');
      assert.deepEqual(pluginJson.author, { name: 'Secondnature', url: 'https://secondnature.dev' });
      assert.ok(Array.isArray(pluginJson.suggestedPrompts) && pluginJson.suggestedPrompts.length === 3);
      assert.equal(pluginJson.suggestedPrompts[0], 'Use Secondnature to build a personal task board. Let me add tasks, mark them done and keep them after I refresh. Show me a preview before you write project code.');

      const stagedLogoPath = path.join(result.pluginDir, PLUGIN_LOGO);
      const sourceLogoText = fs.readFileSync(path.join(REPO_ROOT, 'assets', 'secondnature-icon.svg'), 'utf8');
      assert.equal(fs.existsSync(stagedLogoPath), true);
      const stagedLogoText = fs.readFileSync(stagedLogoPath, 'utf8');
      assert.ok(stagedLogoText.includes('width="160" height="160" viewBox="-8 -8 80 80"'));
      assert.equal(
        stagedLogoText.slice(stagedLogoText.indexOf('>') + 1),
        sourceLogoText.slice(sourceLogoText.indexOf('>') + 1)
      );

      const mcpConfig = JSON.parse(
        fs.readFileSync(path.join(result.pluginDir, 'mcp_config.json'), 'utf8')
      ) as { mcpServers: Record<string, Record<string, unknown>> };
      assert.deepEqual(Object.keys(mcpConfig), ['mcpServers']);
      const snServer = mcpConfig.mcpServers.secondnature;
      assert.ok(snServer);
      assert.equal('type' in snServer, false);
      assert.equal(snServer.command, 'node');
      assert.deepEqual(snServer.args, ['${PLUGIN_ROOT}/server/dist/cli.js']);
      assert.equal(snServer.cwd, '${PLUGIN_ROOT}');
      assert.equal('env' in snServer, false);

      const rulesRaw = fs.readFileSync(path.join(result.pluginDir, 'rules', 'AGENTS.md'), 'utf8');
      assert.equal(rulesRaw.startsWith('---\n'), false);
      assert.ok(rulesRaw.includes('Explicit Opt-In Only'));
      assert.ok(rulesRaw.includes('Never auto-activate Secondnature'));
      assert.equal(
        rulesRaw.includes('- Use `secondnature` for end-to-end feature or application builds'),
        false
      );
      assert.ok(
        rulesRaw.includes(
          'ONLY when a Secondnature skill is active or when resuming an initialized Secondnature project'
        )
      );
      assert.ok(rulesRaw.includes('ordinary non-Secondnature conversations'));
      assert.ok(rulesRaw.includes('[Secondnature](customization://secondnature)'));
      assert.ok(rulesRaw.includes('~/.gemini/config/config.json'));
      assert.ok(rulesRaw.includes('never retry the same denied call'));
      assert.ok(rulesRaw.includes('mcp(secondnature_secondnature/*)'));
      assert.ok(rulesRaw.includes('timed out waiting for user response after 60s'));
      const skillRaw = fs.readFileSync(path.join(result.pluginDir, 'skills', 'secondnature', 'SKILL.md'), 'utf8');
      assert.ok(Buffer.byteLength(skillRaw, 'utf8') < 13_000);
      assert.ok(skillRaw.includes('GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1'));
      assert.ok(skillRaw.includes('mcp(secondnature_secondnature/*)'));
      const readmeRaw = fs.readFileSync(path.join(result.pluginDir, 'README.md'), 'utf8');
      assert.ok(readmeRaw.includes('mcp(secondnature_secondnature/*)'));
      assert.ok(readmeRaw.includes('https://secondnature.dev/support'));
      assert.ok(readmeRaw.includes('https://secondnature.dev/privacy'));
      assert.ok(readmeRaw.includes('https://secondnature.dev/terms'));
      assert.ok(readmeRaw.includes('https://github.com/aaarslan/secondnature'));
      assert.ok(FLASH_MODEL_ROLES.includes('researcher'));
      assert.ok(rulesRaw.includes('maxConcurrentWorkers'));
      assert.ok(rulesRaw.includes('in parallel when `maxConcurrentWorkers >= 2`, or sequentially when capped at `1`'));
      assert.ok(rulesRaw.includes('queuing any remainder across waves on the same `revisionId` + `manifestToken`'));
      assert.equal(rulesRaw.includes('run blind Planner A and Planner B in parallel'), false);

      const validation = validateAntigravityBundle(result.pluginDir);
      assert.equal(validation.valid, true, `Bundle validation issues: ${validation.issues.join('; ')}`);
      assert.deepEqual(validation.issues, []);
      assert.ok(validation.checks.every((check) => check.passed));

      const doctor = runDoctor({ pluginDir: result.pluginDir });
      assert.equal(doctor.status, 'available');
      assert.deepEqual(doctor.issues, []);
      assert.ok(doctor.checks.every((check) => check.passed));
      assert.equal(doctor.pluginDirName, 'secondnature');
      assert.equal(doctor.customizationLink, '[Secondnature](customization://secondnature)');
      assert.deepEqual(doctor.skills, [...EXPECTED_SKILL_NAMES]);
      assert.deepEqual(doctor.agents, EXPECTED_AGENTS);

      const agyBin = findAgyBinary();
      if (agyBin) {
        const rawStrict = execFileSync(
          agyBin,
          ['plugin', 'validate', '--strict', '--json', result.pluginDir],
          { encoding: 'utf8' }
        );
        const parsedStrict = JSON.parse(rawStrict) as {
          components: { agents: number; skills: number; rules: number; mcpServers: number };
          findings: unknown[];
        };
        assert.deepEqual(parsedStrict.findings, []);
        assert.equal(parsedStrict.components.agents, 14);
        assert.equal(parsedStrict.components.skills, 5);
        assert.equal(parsedStrict.components.rules, 1);
        assert.equal(parsedStrict.components.mcpServers, 1);
        assert.ok(doctor.checks.some((check) => check.name === 'agy-validate' && check.passed));
      }

      const emptyAssetsDir = path.join(temp.dir, 'empty-assets');
      fs.mkdirSync(emptyAssetsDir, { recursive: true });
      assert.throws(
        () => buildAntigravityBundle({ outputDir: path.join(temp.dir, 'missing-logo-out'), assetsDir: emptyAssetsDir }),
        /Missing required plugin icon asset/
      );
    } finally {
      temp.cleanup();
    }
  });

  it('spawns the bundled stdio MCP server via mcp_config.json using PLUGIN_DATA (with SECONDNATURE_DATA_DIR unset) and persists 4 private records', async () => {
    const temp = makeTempRoot('sn-agy-mcp-live-');
    try {
      const bundleOut = path.join(temp.dir, 'bundle');
      const fakeHome = path.join(temp.dir, 'home');
      const pluginDataDir = path.join(temp.dir, 'plugin-data');
      const workspaceDir = path.join(temp.dir, 'user-workspace');
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(pluginDataDir, { recursive: true });
      fs.mkdirSync(workspaceDir, { recursive: true });

      const built = buildAntigravityBundle({ outputDir: bundleOut, runAgyValidate: false });
      const installed = installAntigravityPlugin({
        mode: 'global',
        targetDir: fakeHome,
        bundleDir: built.pluginDir,
        runAgyValidate: false
      });

      const resolvedMcp = resolveMcpServerCommand(installed.pluginDir);
      assert.equal(resolvedMcp.serverName, 'secondnature');
      assert.equal(resolvedMcp.command, 'node');
      assert.equal(resolvedMcp.cwd, installed.pluginDir);
      const entry = path.join(installed.pluginDir, 'server', 'dist', 'cli.js');
      const audit = await import(pathToFileURL(path.join(path.dirname(entry), 'audit.js')).href);
      const junit = audit.parseTestReceipt(installed.pluginDir, {
        command: 'test', exitCode: 0, rawOutput: '<testsuite tests="1"><testcase/></testsuite>'
      });
      assert.equal(junit.parsedReceipt.parsedPassed, true);
      assert.deepEqual(resolvedMcp.args, [entry]);
      const altered = { ...resolvedMcp, args: ['--no-warnings', entry] };
      assert.equal(runMcpServerStartupCheck(installed.pluginDir, altered).passed, false);

      const env = buildPluginDataEnv({
        HOME: fakeHome,
        PLUGIN_ROOT: installed.pluginDir,
        PLUGIN_DATA: pluginDataDir
      });
      assert.equal('SECONDNATURE_DATA_DIR' in env, false);

      const transport = new StdioClientTransport({
        command: resolvedMcp.command,
        args: resolvedMcp.args,
        cwd: resolvedMcp.cwd,
        env,
        stderr: 'pipe'
      });
      const client = new Client({ name: 'antigravity-plugin-verifier', version: '0.1.0' });

      try {
        await client.connect(transport);

        const listed = await client.listTools();
        const names = listed.tools.map((tool) => tool.name).sort();
        assert.deepEqual(names, EXPECTED_TOOLS);

        const readOnlyTools = new Set(['sn_project_status', 'sn_delivery_receipt']);
        for (const tool of listed.tools) {
          assert.ok(tool.annotations, `Expected MCP annotations on tool ${tool.name}`);
          assert.equal(tool.annotations.openWorldHint, false, `${tool.name} openWorldHint`);
          if (readOnlyTools.has(tool.name)) {
            assert.equal(tool.annotations.readOnlyHint, true, `${tool.name} readOnlyHint`);
            assert.equal(tool.annotations.destructiveHint, false, `${tool.name} destructiveHint`);
            assert.equal(tool.annotations.idempotentHint, true, `${tool.name} idempotentHint`);
          } else {
            assert.equal(tool.annotations.readOnlyHint, false, `${tool.name} readOnlyHint`);
            assert.equal(
              tool.annotations.destructiveHint,
              !EXPECTED_ADDITIVE_TOOLS.has(tool.name),
              `${tool.name} destructiveHint`
            );
            assert.equal(
              tool.annotations.idempotentHint,
              tool.name === 'sn_ticket_upsert',
              `${tool.name} idempotentHint`
            );
          }
        }

        const listedResources = await client.listResources();
        const resourceUris = listedResources.resources.map((res) => res.uri).sort();
        assert.deepEqual(resourceUris, [
          'secondnature://references/preview-shell',
          'secondnature://references/secondnature-config',
          'secondnature://references/visual-ux-rubric',
          'ui://secondnature/delivery-receipt',
          'ui://secondnature/proposal-review'
        ]);

        const expectedReferenceFiles: Array<{ uri: string; relPath: string }> = [
          {
            uri: 'secondnature://references/visual-ux-rubric',
            relPath: path.join('skills', 'secondnature', 'references', 'rubrics', 'visual-ux-rubric.md')
          },
          {
            uri: 'secondnature://references/preview-shell',
            relPath: path.join('skills', 'secondnature', 'references', 'templates', 'preview-shell.html')
          },
          {
            uri: 'secondnature://references/secondnature-config',
            relPath: path.join('skills', 'secondnature', 'references', 'templates', 'SECONDNATURE.md')
          }
        ];
        for (const refSpec of expectedReferenceFiles) {
          const readResult = await client.readResource({ uri: refSpec.uri });
          assert.equal(readResult.contents.length, 1);
          const item = readResult.contents[0] as { uri?: string; text?: string };
          assert.equal(item.uri, refSpec.uri);
          assert.equal(
            item.text,
            fs.readFileSync(path.join(installed.pluginDir, refSpec.relPath), 'utf8'),
            `Resource content mismatch for ${refSpec.uri}`
          );
        }

        const originalRequest = 'Build a local bookmark manager with instant search, tags, and light/dark themes.';
        const initRaw = await client.callTool({
          name: 'sn_project_init',
          arguments: {
            workspacePath: workspaceDir,
            originalRequest,
            assignmentType: 'full_build',
            hasUi: true,
            initialRequirements: [
              { id: 'REQ-01', text: 'Add, edit, search, and tag bookmarks with offline persistence.' }
            ]
          }
        });
        const initParsed = parseToolResponse(initRaw as Record<string, unknown>);
        assert.equal(initParsed.isError, false);
        assert.equal(initParsed.data.ok, true);
        assert.equal(initParsed.data.existing, false);

        const projectPaths = getProjectPaths(workspaceDir, pluginDataDir);
        const initRecordPaths = initParsed.data.recordPaths as {
          brief: string;
          decisions: string;
          plan: string;
          tasks: string;
          receipt: string;
          previewsDir: string;
          visualQaDir: string;
        };
        assert.deepEqual(initRecordPaths, {
          brief: projectPaths.briefPath,
          decisions: projectPaths.decisionsPath,
          plan: projectPaths.planPath,
          tasks: projectPaths.tasksPath,
          receipt: projectPaths.receiptPath,
          previewsDir: projectPaths.previewsDir,
          visualQaDir: projectPaths.visualQaDir
        });
        assert.equal(fs.existsSync(initRecordPaths.previewsDir), true);
        assert.equal(fs.statSync(initRecordPaths.previewsDir).isDirectory(), true);
        assert.equal(fs.existsSync(initRecordPaths.visualQaDir), true);
        assert.equal(fs.statSync(initRecordPaths.visualQaDir).isDirectory(), true);

        const initStatus = initParsed.data.status as {
          recordPaths: typeof initRecordPaths;
          deliveryManifestChangedFiles: string[];
        };
        assert.deepEqual(initStatus.recordPaths, initRecordPaths);
        assert.deepEqual(initStatus.deliveryManifestChangedFiles, []);

        assert.ok(projectPaths.projectDir.startsWith(path.join(pluginDataDir, 'projects')));
        assert.equal(fs.existsSync(projectPaths.briefPath), true);
        assert.equal(fs.existsSync(projectPaths.decisionsPath), true);
        assert.equal(fs.existsSync(projectPaths.planPath), true);
        assert.equal(fs.existsSync(projectPaths.tasksPath), true);
        assert.ok(fs.readFileSync(projectPaths.briefPath, 'utf8').includes(originalRequest));
        assert.equal(fs.readdirSync(workspaceDir).length, 0);
        assert.equal(fs.existsSync(path.join(fakeHome, '.local', 'share', 'secondnature')), false);

        fs.writeFileSync(path.join(workspaceDir, 'index.html'), '<title>Bookmarks</title>');
        const manifest = parseToolResponse(await client.callTool({
          name: 'sn_verify_delivery',
          arguments: {
            workspacePath: workspaceDir,
            action: 'record_manifest',
            scope: 'standalone',
            manifest: { revisionId: 'audit', changedFiles: ['index.html'], environment: 'local' }
          }
        }));
        assert.equal(manifest.isError, false);
        const { scope, revisionId, manifestToken, changedFiles } = manifest.data;
        assert.equal(scope, 'standalone');
        assert.equal(revisionId, 'audit');
        assert.deepEqual(changedFiles, ['index.html']);
        const inspection = parseToolResponse(await client.callTool({
          name: 'sn_record_visual_qa',
          arguments: {
            workspacePath: workspaceDir,
            scope,
            reviewerWorkerId: 'visual-inspector',
            revisionId,
            manifestToken,
            surface: 'UNVERIFIED_VISUAL',
            applicable: true,
            rubric: {
              previewFidelity: false,
              visualHierarchyLayout: false,
              typographyContrast: false,
              realisticContentEdgeLengths: false,
              completeUiStates: false,
              responsiveKeyboardAccess: false,
              responsivenessPlatformFit: false
            },
            findings: ['No browser in this stdio test']
          }
        }));
        assert.equal(inspection.isError, false);
        assert.equal(inspection.data.isolatedFromBuild, true);
        assert.equal(inspection.data.passed, false);

        const statusRaw = await client.callTool({
          name: 'sn_project_status',
          arguments: {
            workspacePath: workspaceDir
          }
        });
        const statusParsed = parseToolResponse(statusRaw as Record<string, unknown>);
        assert.equal(statusParsed.isError, false);
        assert.equal(statusParsed.data.ok, true);
        const statusBody = statusParsed.data.status as {
          phase: string;
          assignmentType: string;
          hasUi: boolean;
          originalRequest: string;
          requirementsCount: number;
          recordPaths: typeof initRecordPaths;
          deliveryManifestChangedFiles: string[];
          storage: { recordsDir: string };
        };
        assert.equal(statusBody.phase, 'REQUESTED');
        assert.equal(statusBody.assignmentType, 'full_build');
        assert.equal(statusBody.hasUi, true);
        assert.equal(statusBody.originalRequest, originalRequest);
        assert.equal(statusBody.requirementsCount, 1);
        assert.deepEqual(statusBody.recordPaths, initRecordPaths);
        assert.deepEqual(statusBody.deliveryManifestChangedFiles, []);
        assert.equal(statusBody.storage.recordsDir, projectPaths.projectDir);
      } finally {
        await client.close();
      }
    } finally {
      temp.cleanup();
    }
  });

  it('executes global and workspace install/doctor/upgrade/uninstall lifecycles, preserves siblings/config/records, enforces atomic preflight, and verifies CLI error exits', async () => {
    const temp = makeTempRoot('sn-agy-lifecycle-');
    try {
      const bundleV1Out = path.join(temp.dir, 'bundle-v1');
      const bundleV2Out = path.join(temp.dir, 'bundle-v2');
      const globalHome = path.join(temp.dir, 'global-home');
      const workspaceRepo = path.join(temp.dir, 'workspace-repo');
      const isolatedWorkspace = path.join(temp.dir, 'workspace-solo');
      const pluginDataDir = path.join(temp.dir, 'plugin-data');
      const appWorkspace = path.join(temp.dir, 'tracked-app');

      fs.mkdirSync(path.join(globalHome, '.gemini', 'config', 'plugins', 'other-plugin'), { recursive: true });
      fs.mkdirSync(path.join(workspaceRepo, '.agents', 'plugins', 'other-plugin'), { recursive: true });
      fs.mkdirSync(isolatedWorkspace, { recursive: true });
      fs.mkdirSync(pluginDataDir, { recursive: true });
      fs.mkdirSync(appWorkspace, { recursive: true });

      const v1 = buildAntigravityBundle({ outputDir: bundleV1Out, version: '0.1.0' });
      const v2 = buildAntigravityBundle({ outputDir: bundleV2Out, version: '0.2.0' });

      const globalOtherManifestPath = path.join(
        globalHome,
        '.gemini',
        'config',
        'plugins',
        'other-plugin',
        'plugin.json'
      );
      const globalOtherBytes = Buffer.from(
        '{\n  "name": "other-plugin",\n  "version": "1.2.3",\n  "description": "Preserve untouched"\n}\n',
        'utf8'
      );
      fs.writeFileSync(globalOtherManifestPath, globalOtherBytes);

      const globalConfigPath = path.join(globalHome, '.gemini', 'config', 'config.json');
      const globalConfigBytes = Buffer.from(
        '{\n  "plugins": { "other-plugin": { "enabled": true } },\n  "theme": "system"\n}\n',
        'utf8'
      );
      fs.writeFileSync(globalConfigPath, globalConfigBytes);

      const globalInstall = installAntigravityPlugin({
        mode: 'global',
        targetDir: globalHome,
        bundleDir: v1.pluginDir
      });
      assert.equal(globalInstall.version, '0.1.0');
      assert.equal(globalInstall.pluginDirName, 'secondnature');
      assert.equal(globalInstall.customizationLink, '[Secondnature](customization://secondnature)');
      assert.equal(globalInstall.customizationLink.includes('plugin://'), false);
      assert.deepEqual(globalInstall.preservedPlugins, ['other-plugin']);
      assert.deepEqual(fs.readFileSync(globalOtherManifestPath), globalOtherBytes);
      assert.deepEqual(fs.readFileSync(globalConfigPath), globalConfigBytes);

      const customDirLink = formatCustomizationLink(path.join(temp.dir, 'secondnature-custom'));
      assert.equal(customDirLink.pluginDirName, 'secondnature-custom');
      assert.equal(customDirLink.customizationLink, '[Secondnature](customization://secondnature-custom)');
      assert.equal(customDirLink.customizationLink.includes('plugin://'), false);

      const doctorGlobalV1 = runDoctor({ mode: 'global', targetDir: globalHome });
      assert.equal(doctorGlobalV1.status, 'available');
      assert.equal(doctorGlobalV1.version, '0.1.0');
      assert.deepEqual(doctorGlobalV1.issues, []);
      assert.ok(doctorGlobalV1.checks.some((check) => check.name === 'install-record' && check.passed));

      const mcpCmd = resolveMcpServerCommand(globalInstall.pluginDir);
      const transport = new StdioClientTransport({
        command: mcpCmd.command,
        args: mcpCmd.args,
        cwd: mcpCmd.cwd,
        env: buildPluginDataEnv({
          HOME: globalHome,
          PLUGIN_ROOT: globalInstall.pluginDir,
          PLUGIN_DATA: pluginDataDir
        }),
        stderr: 'pipe'
      });
      const client = new Client({ name: 'lifecycle-seed', version: '0.1.0' });
      try {
        await client.connect(transport);
        const seeded = parseToolResponse(
          (await client.callTool({
            name: 'sn_project_init',
            arguments: {
              workspacePath: appWorkspace,
              originalRequest: 'Keep private 4-record state intact across Antigravity upgrade and uninstall.'
            }
          })) as Record<string, unknown>
        );
        assert.equal(seeded.isError, false);
        assert.equal(seeded.data.ok, true);
      } finally {
        await client.close();
      }

      const projectPaths = getProjectPaths(appWorkspace, pluginDataDir);
      const privateSnapshot = {
        brief: fs.readFileSync(projectPaths.briefPath),
        decisions: fs.readFileSync(projectPaths.decisionsPath),
        plan: fs.readFileSync(projectPaths.planPath),
        tasks: fs.readFileSync(projectPaths.tasksPath)
      };

      const tamperedV2Dir = path.join(temp.dir, 'tampered-v2');
      copyTree(v2.pluginDir, tamperedV2Dir);
      const tamperedManifestPath = path.join(tamperedV2Dir, 'plugin.json');
      const tamperedManifest = JSON.parse(fs.readFileSync(tamperedManifestPath, 'utf8')) as Record<string, unknown>;
      tamperedManifest.unsupportedExtraKey = 'should-fail-preflight';
      fs.writeFileSync(tamperedManifestPath, `${JSON.stringify(tamperedManifest, null, 2)}\n`, 'utf8');

      assert.throws(
        () =>
          upgradeAntigravityPlugin({
            mode: 'global',
            targetDir: globalHome,
            bundleDir: tamperedV2Dir
          }),
        /Refusing to upgrade with invalid Antigravity plugin bundle/
      );
      const stillV1Manifest = JSON.parse(
        fs.readFileSync(path.join(globalInstall.pluginDir, 'plugin.json'), 'utf8')
      ) as { version: string };
      assert.equal(stillV1Manifest.version, '0.1.0');
      assert.deepEqual(fs.readFileSync(globalOtherManifestPath), globalOtherBytes);
      assert.deepEqual(fs.readFileSync(globalConfigPath), globalConfigBytes);
      const pluginsEntriesAfterFailedUpgrade = fs.readdirSync(globalInstall.pluginsDir);
      assert.equal(
        pluginsEntriesAfterFailedUpgrade.some((name) => name.includes('-staging-') || name.includes('-backup-')),
        false
      );

      const globalUpgrade = upgradeAntigravityPlugin({
        mode: 'global',
        targetDir: globalHome,
        bundleDir: v2.pluginDir
      });
      assert.equal(globalUpgrade.previousVersion, '0.1.0');
      assert.equal(globalUpgrade.version, '0.2.0');
      assert.deepEqual(globalUpgrade.preservedPlugins, ['other-plugin']);
      assert.equal(globalUpgrade.customizationLink, '[Secondnature](customization://secondnature)');

      const doctorGlobalV2 = runDoctor({ mode: 'global', targetDir: globalHome });
      assert.equal(doctorGlobalV2.status, 'available');
      assert.equal(doctorGlobalV2.version, '0.2.0');
      assert.deepEqual(doctorGlobalV2.issues, []);

      assert.deepEqual(fs.readFileSync(globalOtherManifestPath), globalOtherBytes);
      assert.deepEqual(fs.readFileSync(globalConfigPath), globalConfigBytes);
      assert.deepEqual(fs.readFileSync(projectPaths.briefPath), privateSnapshot.brief);
      assert.deepEqual(fs.readFileSync(projectPaths.decisionsPath), privateSnapshot.decisions);
      assert.deepEqual(fs.readFileSync(projectPaths.planPath), privateSnapshot.plan);
      assert.deepEqual(fs.readFileSync(projectPaths.tasksPath), privateSnapshot.tasks);

      const cliDoctorOk = spawnSync(
        process.execPath,
        [CLI_BIN, 'doctor', '--plugin-dir', globalInstall.pluginDir, '--json'],
        { encoding: 'utf8' }
      );
      assert.equal(cliDoctorOk.status, 0, `CLI doctor stderr: ${cliDoctorOk.stderr}`);
      const parsedCliDoctor = JSON.parse(cliDoctorOk.stdout) as {
        status: string;
        version: string;
        customizationLink: string;
      };
      assert.equal(parsedCliDoctor.status, 'available');
      assert.equal(parsedCliDoctor.version, '0.2.0');
      assert.equal(parsedCliDoctor.customizationLink, '[Secondnature](customization://secondnature)');

      const cliUnknownCmd = spawnSync(process.execPath, [CLI_BIN, 'not-a-command'], { encoding: 'utf8' });
      assert.notEqual(cliUnknownCmd.status, 0);
      assert.match(cliUnknownCmd.stderr, /Unknown command/);

      const cliInvalidMode = spawnSync(process.execPath, [CLI_BIN, 'doctor', '--mode', 'bogus'], {
        encoding: 'utf8'
      });
      assert.notEqual(cliInvalidMode.status, 0);
      assert.match(cliInvalidMode.stderr, /Invalid --mode/);

      const cliMissingFlagVal = spawnSync(process.execPath, [CLI_BIN, 'doctor', '--plugin-dir'], {
        encoding: 'utf8'
      });
      assert.notEqual(cliMissingFlagVal.status, 0);
      assert.match(cliMissingFlagVal.stderr, /Missing value for option --plugin-dir/);

      const missingPluginDir = path.join(temp.dir, 'does-not-exist');
      const cliMissingTarget = spawnSync(
        process.execPath,
        [CLI_BIN, 'doctor', '--plugin-dir', missingPluginDir, '--json'],
        { encoding: 'utf8' }
      );
      assert.notEqual(cliMissingTarget.status, 0);
      const parsedMissingTarget = JSON.parse(cliMissingTarget.stdout) as { status: string };
      assert.equal(parsedMissingTarget.status, 'unavailable');

      const globalUninstall = uninstallAntigravityPlugin({
        mode: 'global',
        targetDir: globalHome
      });
      assert.equal(globalUninstall.removedPlugin, true);
      assert.deepEqual(globalUninstall.preservedPlugins, ['other-plugin']);
      assert.equal(fs.existsSync(globalInstall.pluginDir), false);
      assert.deepEqual(fs.readFileSync(globalOtherManifestPath), globalOtherBytes);
      assert.deepEqual(fs.readFileSync(globalConfigPath), globalConfigBytes);
      assert.deepEqual(fs.readFileSync(projectPaths.briefPath), privateSnapshot.brief);
      assert.deepEqual(fs.readFileSync(projectPaths.decisionsPath), privateSnapshot.decisions);
      assert.deepEqual(fs.readFileSync(projectPaths.planPath), privateSnapshot.plan);
      assert.deepEqual(fs.readFileSync(projectPaths.tasksPath), privateSnapshot.tasks);

      const doctorAfterGlobalUninstall = runDoctor({ mode: 'global', targetDir: globalHome });
      assert.equal(doctorAfterGlobalUninstall.status, 'unavailable');

      const workspaceSpecPath = path.join(workspaceRepo, 'SECONDNATURE.md');
      const workspaceSpecBytes = Buffer.from('# SECONDNATURE.md\n\n- Max concurrent workers: 2\n', 'utf8');
      fs.writeFileSync(workspaceSpecPath, workspaceSpecBytes);
      const workspaceOtherPath = path.join(workspaceRepo, '.agents', 'plugins', 'other-plugin', 'README.md');
      const workspaceOtherBytes = Buffer.from('# Other Workspace Plugin\n', 'utf8');
      fs.writeFileSync(workspaceOtherPath, workspaceOtherBytes);

      const wsInstall = installAntigravityPlugin({
        mode: 'workspace',
        targetDir: workspaceRepo,
        bundleDir: v1.pluginDir
      });
      assert.equal(wsInstall.pluginDir, path.join(workspaceRepo, '.agents', 'plugins', 'secondnature'));
      assert.equal(wsInstall.customizationLink, '[Secondnature](customization://secondnature)');
      assert.deepEqual(wsInstall.preservedPlugins, ['other-plugin']);

      const wsDoctorV1 = runDoctor({ mode: 'workspace', targetDir: workspaceRepo });
      assert.equal(wsDoctorV1.status, 'available');
      assert.equal(wsDoctorV1.version, '0.1.0');

      const wsUpgrade = upgradeAntigravityPlugin({
        mode: 'workspace',
        targetDir: workspaceRepo,
        bundleDir: v2.pluginDir
      });
      assert.equal(wsUpgrade.previousVersion, '0.1.0');
      assert.equal(wsUpgrade.version, '0.2.0');
      assert.deepEqual(fs.readFileSync(workspaceSpecPath), workspaceSpecBytes);
      assert.deepEqual(fs.readFileSync(workspaceOtherPath), workspaceOtherBytes);

      const wsUninstall = uninstallAntigravityPlugin({
        mode: 'workspace',
        targetDir: workspaceRepo
      });
      assert.equal(wsUninstall.removedPlugin, true);
      assert.deepEqual(wsUninstall.preservedPlugins, ['other-plugin']);
      assert.equal(fs.existsSync(wsInstall.pluginDir), false);
      assert.deepEqual(fs.readFileSync(workspaceSpecPath), workspaceSpecBytes);
      assert.deepEqual(fs.readFileSync(workspaceOtherPath), workspaceOtherBytes);
      assert.equal(runDoctor({ mode: 'workspace', targetDir: workspaceRepo }).status, 'unavailable');

      const soloSpecPath = path.join(isolatedWorkspace, 'SECONDNATURE.md');
      fs.writeFileSync(soloSpecPath, workspaceSpecBytes);
      installAntigravityPlugin({
        mode: 'workspace',
        targetDir: isolatedWorkspace,
        bundleDir: v1.pluginDir,
        runAgyValidate: false
      });
      uninstallAntigravityPlugin({
        mode: 'workspace',
        targetDir: isolatedWorkspace
      });
      assert.equal(fs.existsSync(path.join(isolatedWorkspace, '.agents')), false);
      assert.deepEqual(fs.readFileSync(soloSpecPath), workspaceSpecBytes);
    } finally {
      temp.cleanup();
    }
  });

  it('enforces blind planner isolation, verbatim PRODUCT.md review prompts, and rejects tampered bundles cleanly', () => {
    const temp = makeTempRoot('sn-agy-security-');
    try {
      const built = buildAntigravityBundle({ outputDir: path.join(temp.dir, 'clean-bundle') });

      for (const planner of [
        { file: 'secondnature-planner-a.md', slot: 'A' },
        { file: 'secondnature-planner-b.md', slot: 'B' }
      ]) {
        const raw = fs.readFileSync(path.join(built.pluginDir, 'agents', planner.file), 'utf8');
        const fm = parseAgentFrontmatter(raw);
        assert.equal(fm.model, 'inherit', `${planner.file} model`);
        assert.equal(fm.commandExecutionPolicy, 'off', `${planner.file} commandExecutionPolicy`);
        assert.equal(fm.inheritMcp, true, `${planner.file} inheritMcp`);
        assert.equal(fm.mainAgent, false, `${planner.file} mainAgent`);
        assert.equal(fm.subagent, true, `${planner.file} subagent`);
        assert.deepEqual(fm.tools, ['read_file', 'send_message'], `${planner.file} static tools`);
        for (const forbidden of PLANNER_FORBIDDEN_TOOLS) {
          assert.equal(
            fm.tools.includes(forbidden),
            false,
            `${planner.file} must exclude forbidden tool ${forbidden}`
          );
        }
        for (const dynamicMcpTool of MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER) {
          assert.equal(
            fm.tools.includes(dynamicMcpTool),
            false,
            `${planner.file} must NOT list dynamic MCP tool ${dynamicMcpTool} in static tools:`
          );
        }
        assert.ok(fm.body.includes('sn_plan_submit'));
        assert.ok(
          fm.body.includes(`{ "slot": "${planner.slot}", "briefHash": "<exact-briefHash>", "sealed": true }`)
        );
        assert.ok(fm.body.includes('parent caller ID'));
        assert.ok(fm.body.includes('NEVER message any sibling'));
        assert.ok(fm.body.includes('tasks.json'));
      }

      const noWriteRoleSet = new Set<string>(NO_WRITE_ROLES);
      const shellFreeRoleSet = new Set<string>(SHELL_FREE_ROLES);
      const readOnlyShellRoleSet = new Set<string>(READ_ONLY_SHELL_ROLES);
      const flashModelRoleSet = new Set<string>(FLASH_MODEL_ROLES);

      for (const roleId of EXPECTED_SUBAGENT_ROLE_IDS) {
        const agentFile = path.join(built.pluginDir, 'agents', `${PLUGIN_NAME}-${roleId}.md`);
        const raw = fs.readFileSync(agentFile, 'utf8');
        const fm = parseAgentFrontmatter(raw);
        assert.equal(fm.inheritMcp, true, `${roleId} inheritMcp`);
        assert.equal(
          fm.model,
          flashModelRoleSet.has(roleId) ? 'flash' : 'inherit',
          `${roleId} expected model tier`
        );
        assert.ok(fm.tools.includes('send_message'), `${roleId} must include send_message`);
        for (const dynamicMcpTool of MCP_DYNAMIC_TOOLS_FORBIDDEN_IN_FRONTMATTER) {
          assert.equal(
            fm.tools.includes(dynamicMcpTool),
            false,
            `${roleId} must NOT declare dynamic MCP tool "${dynamicMcpTool}" in static tools:`
          );
        }
        assert.equal(raw.includes('../skills/'), false, `${roleId} must not contain ../skills/ relative links`);
        for (const tool of fm.tools) {
          assert.ok(VERIFIED_ANTIGRAVITY_TOOL_SET.has(tool), `${roleId} has unverified tool ${tool}`);
        }
        if (noWriteRoleSet.has(roleId)) {
          assert.equal(fm.tools.includes('write_file'), false, `${roleId} must exclude write_file`);
          assert.equal(fm.tools.includes('edit_file'), false, `${roleId} must exclude edit_file`);
        }
        if (shellFreeRoleSet.has(roleId)) {
          assert.equal(fm.commandExecutionPolicy, 'off', `${roleId} must set commandExecutionPolicy="off"`);
          assert.equal(fm.tools.includes('run_command'), false, `${roleId} must exclude run_command`);
          assert.equal(fm.tools.includes('manage_task'), false, `${roleId} must exclude manage_task`);
        }
        if (readOnlyShellRoleSet.has(roleId)) {
          assert.equal(fm.commandExecutionPolicy, 'sandbox', `${roleId} must set commandExecutionPolicy="sandbox"`);
          assert.ok(fm.tools.includes('run_command'), `${roleId} must include run_command`);
          assert.ok(fm.tools.includes('manage_task'), `${roleId} must include manage_task`);
          assert.ok(
            fm.body.includes('Antigravity Read-Only Command Discipline'),
            `${roleId} missing read-only command discipline note`
          );
        }
      }

      const previewDesignerRaw = fs.readFileSync(
        path.join(built.pluginDir, 'agents', 'secondnature-preview-designer.md'),
        'utf8'
      );
      const previewDesignerFm = parseAgentFrontmatter(previewDesignerRaw);
      assert.equal(previewDesignerFm.model, 'inherit');
      assert.deepEqual(previewDesignerFm.tools, [
        'read_file',
        'write_file',
        'edit_file',
        'run_command',
        'manage_task',
        'send_message'
      ]);
      assert.equal(previewDesignerFm.tools.includes('invoke_subagent'), false);
      assert.equal(previewDesignerFm.tools.includes('manage_subagents'), false);
      assert.ok(previewDesignerRaw.includes('Antigravity Preview Execution'));
      assert.match(previewDesignerRaw, /nonvisual_demo.*inputs.*outputs.*failure.*recovery/);
      assert.ok(previewDesignerRaw.includes('main orchestrator'));
      assert.ok(previewDesignerRaw.includes('invoke_subagent(TypeName="browser", Model="flash")'));
      assert.ok(previewDesignerRaw.includes('run_command(IsDaemon: true)'));
      assert.ok(previewDesignerRaw.includes('manage_task(Action="kill")'));
      assert.ok(previewDesignerRaw.includes('secondnature://references/preview-shell'));
      assert.ok(previewDesignerRaw.includes('secondnature://references/visual-ux-rubric'));
      assert.ok(previewDesignerRaw.includes('Only when launching a local headless browser yourself to verify the preview'));
      assert.ok(previewDesignerRaw.includes('skip this when browser verification is handled by the orchestrator or no local browser is launched'));

      const visualInspectorRaw = fs.readFileSync(
        path.join(built.pluginDir, 'agents', 'secondnature-visual-ux-inspector.md'),
        'utf8'
      );
      const visualInspectorFm = parseAgentFrontmatter(visualInspectorRaw);
      assert.equal(visualInspectorFm.model, 'inherit');
      assert.equal(visualInspectorFm.commandExecutionPolicy, 'sandbox');
      assert.deepEqual(visualInspectorFm.tools, ['read_file', 'run_command', 'manage_task', 'send_message']);
      assert.equal(visualInspectorFm.tools.includes('invoke_subagent'), false);
      assert.equal(visualInspectorFm.tools.includes('manage_subagents'), false);
      assert.equal(visualInspectorFm.tools.includes('write_file'), false);
      assert.equal(visualInspectorFm.tools.includes('edit_file'), false);
      assert.ok(visualInspectorRaw.includes('Antigravity Live Browser QA (Orchestrator-Driven Capture)'));
      const captureNotes = visualInspectorRaw.slice(visualInspectorRaw.indexOf('## Antigravity Live Browser QA'));
      assert.doesNotMatch(captureNotes, /sn_project_status|deliveryManifestChangedFiles/);
      assert.match(captureNotes, /record_manifest.*revisionId.*manifestToken.*changedFiles/);
      assert.match(captureNotes, /record_visual_qa.*scope/);
      assert.ok(visualInspectorRaw.includes('main orchestrator'));
      assert.ok(visualInspectorRaw.includes('BROWSER_HOST_FACTS'));
      assert.ok(visualInspectorRaw.includes('invoke_subagent(TypeName="browser", Model="flash")'));
      assert.ok(visualInspectorRaw.includes('run_command(IsDaemon: true)'));
      assert.ok(visualInspectorRaw.includes('manage_task(Action="kill")'));
      assert.ok(visualInspectorRaw.includes('secondnature://references/visual-ux-rubric'));
      assert.ok(visualInspectorRaw.includes('When launching a local browser process yourself'));
      assert.ok(
        visualInspectorRaw.includes(
          'skip temp-profile creation when inspecting host-captured screenshots or running read-only without launching a local browser'
        )
      );
      assert.equal(visualInspectorRaw.includes('Always create temporary browser profiles via'), false);

      const integratorAgentRaw = fs.readFileSync(
        path.join(built.pluginDir, 'agents', 'secondnature-integrator.md'),
        'utf8'
      );
      assert.ok(integratorAgentRaw.includes('up to active `maxConcurrentWorkers` ready `ACCEPTED` tickets'));
      assert.ok(integratorAgentRaw.includes('maxConcurrentWorkers === 1'));
      assert.equal(integratorAgentRaw.includes('all at once for Small <= 2-ticket projects'), false);

      for (const skillName of ['secondnature', 'secondnature-design', 'secondnature-review']) {
        const skillText = fs.readFileSync(
          path.join(built.pluginDir, 'skills', skillName, 'SKILL.md'),
          'utf8'
        );
        const sourceSkill = path.join(REPO_ROOT, 'packages', 'methodology', 'skills', skillName, 'SKILL.md');
        assert.ok(skillText.startsWith(fs.readFileSync(sourceSkill, 'utf8').trimEnd()));
        if (skillName === 'secondnature') {
          assert.match(skillText, /sn_project_control\(pausePhase="PAUSED_USER"\).*BLOCKED_PERMISSION.*STOPPED_LIMIT/);
          assert.match(skillText, /non-UI.*requireVisualPreview: false.*nonvisual_demo.*inputs.*outputs.*failure.*recovery/);
        }
        assert.ok(skillText.includes('main orchestrator'), `${skillName} missing main orchestrator browser note`);
        assert.ok(
          skillText.includes('invoke_subagent(TypeName="browser", Model="flash")'),
          `${skillName} missing direct browser invoke note`
        );
        assert.ok(skillText.includes('run_command(IsDaemon: true)'), `${skillName} missing daemon start note`);
        assert.ok(skillText.includes('manage_task(Action="kill")'), `${skillName} missing daemon kill note`);
        assert.ok(skillText.includes('maxConcurrentWorkers'), `${skillName} missing maxConcurrentWorkers guidance`);
        if (skillName === 'secondnature') {
          assert.ok(skillText.includes('Workspace="branch"'));
          assert.ok(skillText.includes('worktreePath'));
        }
      }
      const designSkillText = fs.readFileSync(
        path.join(built.pluginDir, 'skills', 'secondnature-design', 'SKILL.md'),
        'utf8'
      );
      assert.ok(
        designSkillText.includes('in parallel when `maxConcurrentWorkers >= 2`, or sequentially when capped at `1`')
      );
      assert.equal(designSkillText.includes('`secondnature-planner-b` in parallel'), false);
      const reviewSkillText = fs.readFileSync(
        path.join(built.pluginDir, 'skills', 'secondnature-review', 'SKILL.md'),
        'utf8'
      );
      assert.ok(reviewSkillText.includes('BROWSER_HOST_FACTS'));
      assert.match(reviewSkillText, /scope: "standalone".*record_manifest.*revisionId.*manifestToken.*changedFiles/);
      assert.ok(reviewSkillText.includes('ONE batched verification wave'));
      assert.ok(reviewSkillText.includes('Launch Independent Reviewers (Within `maxConcurrentWorkers`)'));
      assert.equal(reviewSkillText.includes('Launch Two Independent Reviewers in Parallel'), false);

      const { maintainerPrompt, edgeCasesPrompt } = readProductReviewPrompts();
      const maintainerFiles = [
        path.join(built.pluginDir, 'skills', 'secondnature-review', 'SKILL.md'),
        path.join(built.pluginDir, 'skills', 'secondnature', 'references', 'roles', 'final-review-maintainer.md'),
        path.join(built.pluginDir, 'agents', 'secondnature-final-review-maintainer.md')
      ];
      for (const filePath of maintainerFiles) {
        assert.ok(
          fs.readFileSync(filePath, 'utf8').includes(maintainerPrompt),
          `Missing verbatim Maintainer Review prompt in ${filePath}`
        );
      }

      const edgeCasesFiles = [
        path.join(built.pluginDir, 'skills', 'secondnature-review', 'SKILL.md'),
        path.join(built.pluginDir, 'skills', 'secondnature', 'references', 'roles', 'final-review-edge-cases.md'),
        path.join(built.pluginDir, 'agents', 'secondnature-final-review-edge-cases.md')
      ];
      for (const filePath of edgeCasesFiles) {
        assert.ok(
          fs.readFileSync(filePath, 'utf8').includes(edgeCasesPrompt),
          `Missing verbatim Edge Case Discovery prompt in ${filePath}`
        );
      }

      const runNegativeCase = (
        name: string,
        mutate: (copyDir: string) => void,
        expectedFailedCheck: string
      ): void => {
        const copyDir = path.join(temp.dir, `neg-${name}`);
        copyTree(built.pluginDir, copyDir);
        mutate(copyDir);
        const validation = validateAntigravityBundle(copyDir);
        assert.equal(validation.valid, false, `Expected negative case "${name}" to fail validateAntigravityBundle`);
        assert.ok(
          validation.checks.some((check) => check.name === expectedFailedCheck && !check.passed),
          `Expected check "${expectedFailedCheck}" to fail for negative case "${name}"`
        );
        const doctor = runDoctor({ pluginDir: copyDir });
        assert.equal(doctor.status, 'issues', `Expected negative case "${name}" to report doctor status="issues"`);
      };

      runNegativeCase(
        'planner-a-write-file',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-planner-a.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - read_file\n', '  - read_file\n  - write_file\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'planner-isolation'
      );

      runNegativeCase(
        'agent-static-call-mcp-tool',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-specialist.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - send_message\n', '  - send_message\n  - call_mcp_tool\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'agents'
      );

      runNegativeCase(
        'planner-b-static-call-mcp-tool',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-planner-b.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - send_message\n', '  - send_message\n  - call_mcp_tool\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'planner-isolation'
      );

      runNegativeCase(
        'agent-static-read-resource',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-researcher.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - send_message\n', '  - send_message\n  - read_resource\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'agents'
      );

      runNegativeCase(
        'visual-inspector-nested-subagent',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-visual-ux-inspector.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - send_message\n', '  - send_message\n  - invoke_subagent\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'agents'
      );

      runNegativeCase(
        'ticket-qa-wrong-model-tier',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-ticket-qa.md');
          const content = fs.readFileSync(p, 'utf8').replace('model: flash\n', 'model: inherit\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'agents'
      );

      runNegativeCase(
        'planner-a-missing-send-message',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-planner-a.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - send_message\n', '');
          fs.writeFileSync(p, content, 'utf8');
        },
        'planner-isolation'
      );

      runNegativeCase(
        'researcher-with-write-file',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-researcher.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - read_file\n', '  - read_file\n  - write_file\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'agents'
      );

      runNegativeCase(
        'discipline-lead-with-run-command',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-discipline-lead.md');
          const content = fs.readFileSync(p, 'utf8').replace('  - read_file\n', '  - read_file\n  - run_command\n');
          fs.writeFileSync(p, content, 'utf8');
        },
        'agents'
      );

      runNegativeCase(
        'ordinary-mcp-calls-allowed',
        (copyDir) => {
          const p = path.join(copyDir, 'rules', 'AGENTS.md');
          const original = fs.readFileSync(p, 'utf8');
          fs.writeFileSync(p, original.replace('or call `sn_*`', 'but call `sn_*`'), 'utf8');
        },
        'rules'
      );

      runNegativeCase(
        'rules-missing-scoping-clause',
        (copyDir) => {
          const p = path.join(copyDir, 'rules', 'AGENTS.md');
          const content = fs
            .readFileSync(p, 'utf8')
            .replaceAll(
              'ONLY when a Secondnature skill is active or when resuming an initialized Secondnature project',
              'Always on'
            );
          fs.writeFileSync(p, content, 'utf8');
        },
        'rules'
      );

      runNegativeCase(
        'agent-unresolvable-skills-link',
        (copyDir) => {
          const p = path.join(copyDir, 'agents', 'secondnature-specialist.md');
          const original = fs.readFileSync(p, 'utf8');
          fs.writeFileSync(
            p,
            `${original}\nSee [Rubric](../skills/secondnature/references/rubrics/visual-ux-rubric.md).\n`,
            'utf8'
          );
        },
        'host-neutrality'
      );

      runNegativeCase(
        'codex-ism-leak-in-skill',
        (copyDir) => {
          const p = path.join(copyDir, 'skills', 'secondnature', 'SKILL.md');
          const original = fs.readFileSync(p, 'utf8');
          fs.writeFileSync(p, `${original}\nNever rely on collaboration.list_agents here.\n`, 'utf8');
        },
        'host-neutrality'
      );

      runNegativeCase(
        'mcp-config-stdio-type',
        (copyDir) => {
          const p = path.join(copyDir, 'mcp_config.json');
          const cfg = JSON.parse(fs.readFileSync(p, 'utf8')) as {
            mcpServers: { secondnature: Record<string, unknown> };
          };
          cfg.mcpServers.secondnature.type = 'stdio';
          fs.writeFileSync(p, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
        },
        'mcp-config'
      );

      runNegativeCase(
        'plugin-manifest-unknown-key',
        (copyDir) => {
          const p = path.join(copyDir, 'plugin.json');
          const manifest = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
          manifest.unknownField = 'strict-violation';
          fs.writeFileSync(p, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        },
        'plugin-manifest'
      );

      runNegativeCase(
        'rules-with-frontmatter',
        (copyDir) => {
          const p = path.join(copyDir, 'rules', 'AGENTS.md');
          const original = fs.readFileSync(p, 'utf8');
          fs.writeFileSync(p, `---\ntrigger: always_on\n---\n\n${original}`, 'utf8');
        },
        'rules'
      );

      runNegativeCase(
        'broken-relative-link',
        (copyDir) => {
          const p = path.join(copyDir, 'skills', 'secondnature', 'SKILL.md');
          const original = fs.readFileSync(p, 'utf8');
          fs.writeFileSync(p, `${original}\nSee [Missing Ref](references/does-not-exist.md).\n`, 'utf8');
        },
        'relative-links'
      );
    } finally {
      temp.cleanup();
    }
  });

  it('passes zero-comment static hygiene across all antigravity-plugin source/test files and staged SVG/HTML assets', () => {
    const srcFiles = collectFiles(path.join(ANTIGRAVITY_PKG_ROOT, 'src'), '.ts');
    const testFiles = collectFiles(path.join(ANTIGRAVITY_PKG_ROOT, 'test'), '.ts');
    assert.ok(srcFiles.length >= 6);
    assert.ok(testFiles.length >= 1);

    const bundlePluginDir = path.join(ANTIGRAVITY_PKG_ROOT, 'dist', 'bundle', PLUGIN_NAME);
    const stagedLogoPath = path.join(bundlePluginDir, PLUGIN_LOGO);
    const stagedPreviewHtmlPath = path.join(
      bundlePluginDir,
      'skills',
      PLUGIN_NAME,
      'references',
      'templates',
      'preview-shell.html'
    );
    assert.equal(fs.existsSync(stagedLogoPath), true);
    assert.equal(fs.existsSync(stagedPreviewHtmlPath), true);

    const sharedFiles = collectFiles(path.join(REPO_ROOT, 'packages', 'plugin-shared'), '.ts');
    assert.ok(sharedFiles.length >= 6);
    const targets = [...sharedFiles, ...srcFiles, ...testFiles, stagedLogoPath, stagedPreviewHtmlPath];
    const allViolations = targets.flatMap((filePath) =>
      scanFileForComments(filePath, path.relative(REPO_ROOT, filePath))
    );
    assert.deepEqual(allViolations, [], `Unexpected comment violations: ${JSON.stringify(allViolations)}`);

    const previewHtml = fs.readFileSync(stagedPreviewHtmlPath, 'utf8');
    const styleMatch = previewHtml.match(/<style>([\s\S]*?)<\/style>/);
    const scriptMatch = previewHtml.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(styleMatch && styleMatch[1]);
    assert.ok(scriptMatch && scriptMatch[1]);
    assert.equal(/<!--|-->/.test(previewHtml), false);
    assert.equal(/\/\*|\*\//.test(styleMatch[1]), false);
    assert.equal(/\/\*|\*\/|(^|[^:\\])\/\//m.test(scriptMatch[1]), false);
  });

  it('refuses cross-host/foreign/symlink/unknown/malformed collisions before mutation, upgrades from v0.1.1, detects staging leftovers, and runs standalone release CLI', () => {
    const temp = makeTempRoot('sn-agy-safety-');
    try {
      const v11Bundle = buildAntigravityBundle({
        outputDir: path.join(temp.dir, 'b-011'),
        version: '0.1.1',
        runAgyValidate: false
      });
      const v12Bundle = buildAntigravityBundle({
        outputDir: path.join(temp.dir, 'b-012'),
        version: '0.1.2',
        runAgyValidate: false
      });

      const snapshotDir = (root: string): Record<string, string> => {
        const out: Record<string, string> = {};
        const walk = (dir: string): void => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(dir, entry.name);
            const rel = path.relative(root, full).split(path.sep).join('/');
            if (entry.isSymbolicLink()) {
              out[rel] = `symlink:${fs.readlinkSync(full)}`;
            } else if (entry.isDirectory()) {
              walk(full);
            } else if (entry.isFile()) {
              out[rel] = fs.readFileSync(full).toString('base64');
            }
          }
        };
        walk(root);
        return out;
      };

      const legacyCodexRepo = path.join(temp.dir, 'legacy-codex-repo');
      const legacyCodexDir = path.join(legacyCodexRepo, '.agents', 'plugins', 'secondnature');
      fs.mkdirSync(path.join(legacyCodexDir, '.codex-plugin'), { recursive: true });
      fs.mkdirSync(path.join(legacyCodexDir, 'server', 'dist'), { recursive: true });
      fs.mkdirSync(path.join(legacyCodexDir, 'skills', 'secondnature'), { recursive: true });
      fs.writeFileSync(path.join(legacyCodexDir, 'plugin.json'), JSON.stringify({ name: 'secondnature', version: '0.1.1' }));
      fs.writeFileSync(path.join(legacyCodexDir, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'secondnature', version: '0.1.1' }));
      fs.writeFileSync(path.join(legacyCodexDir, 'mcp.json'), JSON.stringify({ mcpServers: { secondnature: { command: 'node', args: [] } } }));
      fs.writeFileSync(path.join(legacyCodexDir, 'server', 'dist', 'cli.js'), '#!/usr/bin/env node\n');
      fs.writeFileSync(path.join(legacyCodexDir, 'skills', 'secondnature', 'SKILL.md'), '---\nname: secondnature\ndescription: x\n---\n');
      const codexBefore = snapshotDir(legacyCodexDir);

      assert.throws(
        () =>
          installAntigravityPlugin({
            mode: 'workspace',
            targetDir: legacyCodexRepo,
            bundleDir: v12Bundle.pluginDir,
            runAgyValidate: false
          }),
        /Secondnature for Codex/
      );
      assert.throws(
        () =>
          upgradeAntigravityPlugin({
            mode: 'workspace',
            targetDir: legacyCodexRepo,
            bundleDir: v12Bundle.pluginDir,
            runAgyValidate: false
          }),
        /Secondnature for Codex/
      );
      assert.throws(
        () => uninstallAntigravityPlugin({ mode: 'workspace', targetDir: legacyCodexRepo }),
        /Secondnature for Codex/
      );
      assert.deepEqual(snapshotDir(legacyCodexDir), codexBefore);
      assert.equal(runDoctor({ mode: 'workspace', targetDir: legacyCodexRepo, runAgyValidate: false }).status, 'issues');

      const foreignWs = path.join(temp.dir, 'foreign-ws');
      const foreignDir = path.join(foreignWs, '.agents', 'plugins', 'secondnature');
      fs.mkdirSync(foreignDir, { recursive: true });
      fs.writeFileSync(path.join(foreignDir, 'plugin.json'), JSON.stringify({ name: 'third-party-ext', version: '1.0.0' }));
      fs.writeFileSync(path.join(foreignDir, 'payload.txt'), 'preserve-me');
      const foreignBefore = snapshotDir(foreignDir);
      assert.throws(
        () => installAntigravityPlugin({ mode: 'workspace', targetDir: foreignWs, bundleDir: v12Bundle.pluginDir, runAgyValidate: false }),
        /third-party-ext/
      );
      assert.throws(
        () => uninstallAntigravityPlugin({ mode: 'workspace', targetDir: foreignWs }),
        /third-party-ext/
      );
      assert.deepEqual(snapshotDir(foreignDir), foreignBefore);

      const unknownWs = path.join(temp.dir, 'unknown-ws');
      const unknownDir = path.join(unknownWs, '.agents', 'plugins', 'secondnature');
      fs.mkdirSync(unknownDir, { recursive: true });
      fs.writeFileSync(path.join(unknownDir, 'notes.md'), 'user files');
      const unknownBefore = snapshotDir(unknownDir);
      assert.throws(
        () => installAntigravityPlugin({ mode: 'workspace', targetDir: unknownWs, bundleDir: v12Bundle.pluginDir, runAgyValidate: false }),
        /not a verified Secondnature/
      );
      assert.throws(
        () => uninstallAntigravityPlugin({ mode: 'workspace', targetDir: unknownWs }),
        /not a verified Secondnature/
      );
      assert.deepEqual(snapshotDir(unknownDir), unknownBefore);

      const malformedWs = path.join(temp.dir, 'malformed-ws');
      const malformedDir = path.join(malformedWs, '.agents', 'plugins', 'secondnature');
      copyTree(v12Bundle.pluginDir, malformedDir);
      fs.writeFileSync(path.join(malformedDir, '.secondnature-install.json'), '{ bad json', 'utf8');
      const malformedBefore = snapshotDir(malformedDir);
      assert.throws(
        () => installAntigravityPlugin({ mode: 'workspace', targetDir: malformedWs, bundleDir: v12Bundle.pluginDir, runAgyValidate: false }),
        /malformed/i
      );
      assert.throws(
        () => upgradeAntigravityPlugin({ mode: 'workspace', targetDir: malformedWs, bundleDir: v12Bundle.pluginDir, runAgyValidate: false }),
        /malformed/i
      );
      assert.throws(
        () => uninstallAntigravityPlugin({ mode: 'workspace', targetDir: malformedWs }),
        /malformed/i
      );
      assert.deepEqual(snapshotDir(malformedDir), malformedBefore);
      assert.equal(runDoctor({ mode: 'workspace', targetDir: malformedWs, runAgyValidate: false }).status, 'issues');

      const symlinkWs = path.join(temp.dir, 'symlink-ws');
      const realTarget = path.join(temp.dir, 'real-target');
      fs.mkdirSync(realTarget, { recursive: true });
      fs.writeFileSync(path.join(realTarget, 'safe.txt'), 'do-not-delete');
      fs.mkdirSync(path.join(symlinkWs, '.agents', 'plugins'), { recursive: true });
      fs.symlinkSync(realTarget, path.join(symlinkWs, '.agents', 'plugins', 'secondnature'));
      assert.throws(
        () => installAntigravityPlugin({ mode: 'workspace', targetDir: symlinkWs, bundleDir: v12Bundle.pluginDir, runAgyValidate: false }),
        /symbolic link/
      );
      assert.throws(
        () => uninstallAntigravityPlugin({ mode: 'workspace', targetDir: symlinkWs }),
        /symbolic link/
      );
      assert.equal(fs.readFileSync(path.join(realTarget, 'safe.txt'), 'utf8'), 'do-not-delete');

      const v11UpgradeWs = path.join(temp.dir, 'v11-upgrade-ws');
      const v11InstalledDir = path.join(v11UpgradeWs, '.agents', 'plugins', 'secondnature');
      copyTree(v11Bundle.pluginDir, v11InstalledDir);
      fs.rmSync(path.join(v11InstalledDir, 'cli'), { recursive: true, force: true });
      fs.writeFileSync(
        path.join(v11InstalledDir, '.secondnature-install.json'),
        JSON.stringify({
          pluginName: 'secondnature',
          version: '0.1.1',
          mode: 'workspace',
          targetDir: v11UpgradeWs,
          pluginsDir: path.join(v11UpgradeWs, '.agents', 'plugins'),
          pluginDir: v11InstalledDir,
          installedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z'
        })
      );
      const upgraded = upgradeAntigravityPlugin({
        mode: 'workspace',
        targetDir: v11UpgradeWs,
        bundleDir: v12Bundle.pluginDir,
        runAgyValidate: false
      });
      assert.equal(upgraded.previousVersion, '0.1.1');
      assert.equal(upgraded.version, '0.1.2');
      const upgradedRecord = JSON.parse(
        fs.readFileSync(path.join(v11InstalledDir, '.secondnature-install.json'), 'utf8')
      ) as { host?: string };
      assert.equal(upgradedRecord.host, 'antigravity');

      const manualWs = path.join(temp.dir, 'manual-no-record-ws');
      const manualDir = path.join(manualWs, '.agents', 'plugins', 'secondnature');
      copyTree(v11Bundle.pluginDir, manualDir);
      const manualUpgraded = upgradeAntigravityPlugin({
        mode: 'workspace',
        targetDir: manualWs,
        bundleDir: v12Bundle.pluginDir,
        runAgyValidate: false
      });
      assert.equal(manualUpgraded.previousVersion, '0.1.1');
      assert.equal(manualUpgraded.version, '0.1.2');

      const leftoverDir = path.join(manualWs, '.agents', 'plugins', '.secondnature-staging-12345');
      fs.mkdirSync(leftoverDir, { recursive: true });
      const doctorLeftover = runDoctor({ mode: 'workspace', targetDir: manualWs, runAgyValidate: false });
      assert.equal(doctorLeftover.status, 'issues');
      assert.ok(doctorLeftover.checks.some((c) => c.name === 'staging-hygiene' && !c.passed));
      fs.rmSync(leftoverDir, { recursive: true, force: true });

      const standaloneDir = path.join(temp.dir, 'extracted-release-agy');
      copyTree(v12Bundle.pluginDir, standaloneDir);
      const standaloneCli = path.join(standaloneDir, 'cli', 'cli.js');
      const standaloneTarget = path.join(temp.dir, 'standalone-agy-home');
      fs.mkdirSync(standaloneTarget, { recursive: true });

      const standaloneDoctor = JSON.parse(
        execFileSync(
          process.execPath,
          [standaloneCli, 'doctor', '--plugin-dir', standaloneDir, '--no-agy-validate', '--json'],
          { encoding: 'utf8' }
        )
      ) as { status: string; version: string };
      assert.equal(standaloneDoctor.status, 'available');
      assert.equal(standaloneDoctor.version, '0.1.2');

      const standaloneInstall = JSON.parse(
        execFileSync(
          process.execPath,
          [standaloneCli, 'install', '--mode', 'global', '--target-dir', standaloneTarget, '--no-agy-validate', '--json'],
          { encoding: 'utf8' }
        )
      ) as { version: string; pluginDir: string };
      assert.equal(standaloneInstall.version, '0.1.2');
      assert.equal(
        standaloneInstall.pluginDir,
        path.join(standaloneTarget, '.gemini', 'config', 'plugins', 'secondnature')
      );

      assert.throws(() => {
        execFileSync(process.execPath, [standaloneCli, 'build'], { stdio: 'pipe' });
      });

      const standaloneRemove = JSON.parse(
        execFileSync(
          process.execPath,
          [standaloneCli, 'uninstall', '--mode', 'global', '--target-dir', standaloneTarget, '--json'],
          { encoding: 'utf8' }
        )
      ) as { removedPlugin: boolean };
      assert.equal(standaloneRemove.removedPlugin, true);
    } finally {
      temp.cleanup();
    }
  });

  it('enforces strict CLI flags, destination preflight, swap rollback, and absent-target recovery checks', () => {
    const temp = makeTempRoot('sn-agy-hardening-');
    try {
      const bundle = buildAntigravityBundle({ outputDir: path.join(temp.dir, 'bundle'), runAgyValidate: false });
      const fakeHome = path.join(temp.dir, 'home');
      const wsDir = path.join(temp.dir, 'ws');
      const customPluginsDir = path.join(temp.dir, 'custom-plugins');
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(wsDir, { recursive: true });

      installAntigravityPlugin({ mode: 'global', targetDir: fakeHome, bundleDir: bundle.pluginDir, runAgyValidate: false });
      installAntigravityPlugin({ mode: 'workspace', targetDir: wsDir, bundleDir: bundle.pluginDir, runAgyValidate: false });

      const misspelled = spawnSync(
        process.execPath,
        [CLI_BIN, 'uninstall', '--mod', 'workspace', '--target-dir', wsDir],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(misspelled.status, 0);
      assert.match(misspelled.stderr, /Unknown option --mod/);
      assert.equal(fs.existsSync(path.join(wsDir, '.agents', 'plugins', 'secondnature')), true);

      const invalidCommandFlag = spawnSync(
        process.execPath,
        [CLI_BIN, 'uninstall', '--plugin-dir', path.join(wsDir, '.agents', 'plugins', 'secondnature')],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(invalidCommandFlag.status, 0);
      assert.match(invalidCommandFlag.stderr, /not valid for command "uninstall"/);

      const duplicateFlag = spawnSync(
        process.execPath,
        [CLI_BIN, 'doctor', '--mode', 'global', '--mode', 'workspace'],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(duplicateFlag.status, 0);
      assert.match(duplicateFlag.stderr, /Duplicate option --mode/);

      const conflictingDoctor = spawnSync(
        process.execPath,
        [CLI_BIN, 'doctor', '--plugin-dir', bundle.pluginDir, '--mode', 'global'],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(conflictingDoctor.status, 0);
      assert.match(conflictingDoctor.stderr, /Conflicting options/);

      const badAgyBin = spawnSync(
        process.execPath,
        [CLI_BIN, 'doctor', '--plugin-dir', bundle.pluginDir, '--agy-bin', path.join(temp.dir, 'missing-agy'), '--json'],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(badAgyBin.status, 0);

      const customInstall = JSON.parse(
        execFileSync(
          process.execPath,
          [CLI_BIN, 'install', '--plugins-dir', customPluginsDir, '--bundle-dir', bundle.pluginDir, '--no-agy-validate', '--json'],
          { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
        )
      ) as { pluginDir: string };
      assert.equal(customInstall.pluginDir, path.join(customPluginsDir, 'secondnature'));

      const fileAtPluginsTarget = path.join(temp.dir, 'file-at-plugins');
      fs.mkdirSync(path.join(fileAtPluginsTarget, '.agents'), { recursive: true });
      const ordinaryFile = path.join(fileAtPluginsTarget, '.agents', 'plugins');
      fs.writeFileSync(ordinaryFile, 'keep-me\n', 'utf8');
      assert.throws(
        () => installAntigravityPlugin({ mode: 'workspace', targetDir: fileAtPluginsTarget, bundleDir: bundle.pluginDir, runAgyValidate: false }),
        /not a directory/
      );
      assert.equal(fs.readFileSync(ordinaryFile, 'utf8'), 'keep-me\n');

      const recoveryWs = path.join(temp.dir, 'recovery-only-ws');
      const recoveryBackup = path.join(recoveryWs, '.agents', 'plugins', '.secondnature-backup-8888-fedcba');
      fs.mkdirSync(recoveryBackup, { recursive: true });
      const recDoc = runDoctor({ mode: 'workspace', targetDir: recoveryWs, runAgyValidate: false });
      assert.equal(recDoc.status, 'issues');
      assert.deepEqual(recDoc.recoveryPaths, [recoveryBackup]);
      assert.ok(recDoc.checks.some((c) => c.name === 'recovery-artifacts' && !c.passed));

      if (process.platform !== 'win32') {
        const swapWs = path.join(temp.dir, 'swap-rollback-ws');
        fs.mkdirSync(swapWs, { recursive: true });
        installAntigravityPlugin({ mode: 'workspace', targetDir: swapWs, bundleDir: bundle.pluginDir, runAgyValidate: false });
        const pluginsDir = path.join(swapWs, '.agents', 'plugins');
        const installedManifest = fs.readFileSync(path.join(pluginsDir, 'secondnature', 'plugin.json'), 'utf8');
        fs.chmodSync(pluginsDir, 0o555);
        try {
          assert.throws(() =>
            upgradeAntigravityPlugin({ mode: 'workspace', targetDir: swapWs, bundleDir: bundle.pluginDir, runAgyValidate: false })
          );
        } finally {
          fs.chmodSync(pluginsDir, 0o755);
        }
        assert.equal(fs.readFileSync(path.join(pluginsDir, 'secondnature', 'plugin.json'), 'utf8'), installedManifest);
      }
    } finally {
      temp.cleanup();
    }
  });

});
