import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  captureGitBaseline,
  getProjectPaths,
  parseSecondnatureMarkdown,
  runHygieneScan,
  scanFileForComments
} from '@secondnature/core';
import {
  PLUGIN_BRAND_COLOR,
  PLUGIN_COMPOSER_ICON,
  PLUGIN_LOGO,
  buildCodexBundle,
  installCodexPlugin,
  resolveMcpServerCommand,
  runDoctor,
  uninstallCodexPlugin,
  upgradeCodexPlugin
} from '../src/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const EXPECTED_TOOLS = [
  'sn_plan_finalize',
  'sn_plan_submit',
  'sn_project_init',
  'sn_project_status',
  'sn_proposal_approve',
  'sn_proposal_create',
  'sn_record_research',
  'sn_ticket_claim',
  'sn_ticket_transition',
  'sn_ticket_upsert',
  'sn_update_brief',
  'sn_verify_delivery'
];
const EXPECTED_SKILLS = [
  'secondnature',
  'secondnature-design',
  'secondnature-optimize',
  'secondnature-research',
  'secondnature-review'
];

function makeTempRoot(prefix: string): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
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

function buildSanitizedEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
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

describe('secondnature codex-plugin integration & end-of-phase verification', () => {
  it('builds a self-contained Codex plugin bundle with valid manifests, staged assets, and resolved relative links', () => {
    const temp = makeTempRoot('sn-bundle-test-');
    try {
      const result = buildCodexBundle({ outputDir: temp.dir });
      assert.equal(result.version, '0.1.1');
      assert.deepEqual(result.skills, EXPECTED_SKILLS);
      assert.equal(result.stagedReferences.roles.length, 15);
      assert.equal(result.stagedReferences.rubrics.length, 1);
      assert.equal(result.stagedReferences.templates.length, 2);
      assert.equal(result.agentTemplates.length, 14);
      assert.ok(result.bundleSizeBytes > 0 && result.bundleSizeBytes < 10 * 1024 * 1024);

      const pluginJson = JSON.parse(
        fs.readFileSync(path.join(result.pluginDir, 'plugin.json'), 'utf8')
      ) as {
        $schema: string;
        name: string;
        license: string;
        homepage: string;
        repository: string;
        author: { name: string; url: string };
        skills: string;
        mcpServers: string;
        extensions: {
          'com.openai': {
            interface: {
              displayName: string;
              shortDescription: string;
              longDescription: string;
              developerName: string;
              category: string;
              capabilities: string[];
              websiteURL: string;
              supportURL: string;
              privacyPolicyURL: string;
              termsOfServiceURL: string;
              defaultPrompt: string[];
              brandColor: string;
              composerIcon: string;
              logo: string;
            };
          };
        };
      };
      assert.equal(pluginJson.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
      assert.equal(pluginJson.name, 'secondnature');
      assert.equal(pluginJson.license, 'MIT');
      assert.equal(pluginJson.homepage, 'https://secondnature.dev');
      assert.equal(pluginJson.repository, 'https://github.com/aaarslan/secondnature');
      assert.equal(pluginJson.author.name, 'Secondnature');
      assert.equal(pluginJson.skills, './skills/');
      assert.equal(pluginJson.mcpServers, './mcp.json');
      assert.equal(PLUGIN_BRAND_COLOR, '#15803D');
      const rootIface = pluginJson.extensions['com.openai'].interface;
      assert.equal(rootIface.displayName, 'Secondnature');
      assert.equal(rootIface.shortDescription, 'Preview, build, and verify');
      assert.ok(rootIface.shortDescription.length <= 30);
      assert.ok(rootIface.longDescription.length > 80 && rootIface.longDescription.length <= 4000);
      assert.equal(rootIface.developerName, 'Secondnature');
      assert.equal(rootIface.category, 'Developer Tools');
      assert.deepEqual(rootIface.capabilities, ['Read', 'Write']);
      assert.equal(rootIface.websiteURL, 'https://secondnature.dev');
      assert.equal(rootIface.supportURL, 'https://secondnature.dev/support');
      assert.equal(rootIface.privacyPolicyURL, 'https://secondnature.dev/privacy');
      assert.equal(rootIface.termsOfServiceURL, 'https://secondnature.dev/terms');
      assert.ok(rootIface.defaultPrompt.length >= 1);
      assert.equal(rootIface.brandColor, '#15803D');
      assert.equal(rootIface.composerIcon, PLUGIN_COMPOSER_ICON);
      assert.equal(rootIface.logo, PLUGIN_LOGO);

      const compatJson = JSON.parse(
        fs.readFileSync(path.join(result.pluginDir, '.codex-plugin', 'plugin.json'), 'utf8')
      ) as {
        name: string;
        version: string;
        interface: {
          displayName: string;
          shortDescription: string;
          longDescription: string;
          developerName: string;
          category: string;
          websiteURL: string;
          supportURL: string;
          privacyPolicyURL: string;
          termsOfServiceURL: string;
          brandColor: string;
          composerIcon: string;
          logo: string;
        };
      };
      assert.equal(compatJson.name, 'secondnature');
      assert.equal(compatJson.version, result.version);
      assert.equal(compatJson.interface.shortDescription, rootIface.shortDescription);
      assert.equal(compatJson.interface.longDescription, rootIface.longDescription);
      assert.equal(compatJson.interface.category, 'Developer Tools');
      assert.equal(compatJson.interface.privacyPolicyURL, 'https://secondnature.dev/privacy');
      assert.equal(compatJson.interface.supportURL, 'https://secondnature.dev/support');
      assert.equal(compatJson.interface.termsOfServiceURL, 'https://secondnature.dev/terms');
      assert.equal(compatJson.interface.brandColor, '#15803D');
      assert.equal(compatJson.interface.composerIcon, PLUGIN_COMPOSER_ICON);
      assert.equal(compatJson.interface.logo, PLUGIN_LOGO);

      const stagedIconSvgPath = path.join(result.pluginDir, 'assets', 'icon.svg');
      const stagedLogoPngPath = path.join(result.pluginDir, 'assets', 'logo.png');
      assert.equal(fs.existsSync(stagedIconSvgPath), true);
      assert.equal(fs.existsSync(stagedLogoPngPath), true);
      const sourceSvgBytes = fs.readFileSync(path.join(REPO_ROOT, 'assets', 'secondnature-icon.svg'));
      const sourcePngBytes = fs.readFileSync(path.join(REPO_ROOT, 'assets', 'secondnature-icon.png'));
      assert.ok(sourceSvgBytes.length > 0);
      assert.ok(sourcePngBytes.length > 0);
      assert.deepEqual(fs.readFileSync(stagedIconSvgPath), sourceSvgBytes);
      assert.deepEqual(fs.readFileSync(stagedLogoPngPath), sourcePngBytes);

      const stagedPreviewHtml = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature', 'references', 'templates', 'preview-shell.html'),
        'utf8'
      );
      assert.ok(stagedPreviewHtml.includes('<title>Secondnature — Isolated Preview</title>'));
      const faviconMatch = stagedPreviewHtml.match(
        /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="data:image\/svg\+xml,([^"]+)"\s*>/
      );
      assert.ok(faviconMatch && faviconMatch[1], 'Expected Secondnature inline SVG favicon in staged preview-shell.html');
      const expectedMinifiedSvg = sourceSvgBytes.toString('utf8').replace(/>\s+</g, '><').trim();
      assert.equal(decodeURIComponent(faviconMatch[1]), expectedMinifiedSvg);

      const mcpJson = JSON.parse(
        fs.readFileSync(path.join(result.pluginDir, 'mcp.json'), 'utf8')
      ) as { mcpServers: Record<string, { type: string; command: string; args: string[]; cwd: string }> };
      assert.equal(mcpJson.mcpServers.secondnature?.type, 'stdio');
      assert.equal(mcpJson.mcpServers.secondnature?.command, 'node');
      assert.deepEqual(mcpJson.mcpServers.secondnature?.args, ['${PLUGIN_ROOT}/server/dist/cli.js']);
      assert.equal(mcpJson.mcpServers.secondnature?.cwd, '${PLUGIN_ROOT}');

      const bundleMarketplace = JSON.parse(
        fs.readFileSync(result.marketplacePath, 'utf8')
      ) as { plugins: Array<{ name: string; source: { source: string; path: string } }> };
      const entry = bundleMarketplace.plugins.find((p) => p.name === 'secondnature');
      assert.ok(entry);
      assert.equal(entry.source.source, 'local');
      assert.equal(entry.source.path, './secondnature');
      assert.equal(path.resolve(temp.dir, entry.source.path), path.resolve(result.pluginDir));

      const readOnlyToml = fs.readFileSync(
        path.join(result.pluginDir, 'agent-templates', 'secondnature-researcher.toml'),
        'utf8'
      );
      assert.match(readOnlyToml, /^sandbox_mode = "read-only"$/m);
      const writeToml = fs.readFileSync(
        path.join(result.pluginDir, 'agent-templates', 'secondnature-specialist.toml'),
        'utf8'
      );
      assert.doesNotMatch(writeToml, /^sandbox_mode =/m);

      const previewToml = fs.readFileSync(
        path.join(result.pluginDir, 'agent-templates', 'secondnature-preview-designer.toml'),
        'utf8'
      );
      assert.ok(previewToml.includes('(skills/secondnature/references/templates/preview-shell.html)'));
      assert.equal(previewToml.includes('(../templates/'), false);

      const visualToml = fs.readFileSync(
        path.join(result.pluginDir, 'agent-templates', 'secondnature-visual-ux-inspector.toml'),
        'utf8'
      );
      assert.ok(visualToml.includes('(skills/secondnature/references/rubrics/visual-ux-rubric.md)'));
      assert.equal(visualToml.includes('(../rubrics/'), false);
      assert.ok(visualToml.includes('## Codex Host Visual Inspection Notes'));
      assert.ok(visualToml.includes('Codex desktop browser'));
      assert.ok(visualToml.includes('UNVERIFIED_VISUAL'));
      assert.ok(visualToml.includes('workspace-write'));

      const stagedMainSkill = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature', 'SKILL.md'),
        'utf8'
      );
      assert.ok(stagedMainSkill.includes('## Codex Host Notes'));
      assert.ok(stagedMainSkill.includes('workspace-write'));
      assert.ok(stagedMainSkill.includes('collaboration.list_agents'));
      assert.ok(stagedMainSkill.includes('NEVER call `list_agents` or `send_message`'));
      assert.ok(stagedMainSkill.includes('UNVERIFIED_VISUAL'));

      for (const planner of [
        { file: 'secondnature-planner-a.toml', slot: 'A' },
        { file: 'secondnature-planner-b.toml', slot: 'B' }
      ]) {
        const plannerToml = fs.readFileSync(path.join(result.pluginDir, 'agent-templates', planner.file), 'utf8');
        assert.ok(plannerToml.includes('## Codex Host Isolation Notes'), `${planner.file} missing Codex isolation note`);
        assert.ok(plannerToml.includes('collaboration.list_agents'), `${planner.file} missing list_agents caveat`);
        assert.ok(
          plannerToml.includes('NEVER call `list_agents` or `send_message`'),
          `${planner.file} missing list_agents/send_message restriction`
        );
        assert.ok(plannerToml.includes('workspace-write'), `${planner.file} missing workspace-write caveat`);
        assert.ok(
          plannerToml.includes(`slot\\": \\"${planner.slot}\\"`) || plannerToml.includes(`"slot": "${planner.slot}"`),
          `${planner.file} missing sealed metadata JSON`
        );
      }

      const doctor = runDoctor({ pluginDir: result.pluginDir });
      assert.equal(doctor.status, 'available');
      assert.deepEqual(doctor.issues, []);
      assert.ok(doctor.checks.every((check) => check.passed));
      assert.ok(doctor.checks.some((check) => check.name === 'plugin-icons' && check.passed));
      assert.deepEqual(doctor.skills, EXPECTED_SKILLS);

      fs.unlinkSync(stagedLogoPngPath);
      const doctorMissingLogo = runDoctor({ pluginDir: result.pluginDir });
      assert.equal(doctorMissingLogo.status, 'issues');
      assert.ok(doctorMissingLogo.checks.some((check) => check.name === 'plugin-icons' && !check.passed));

      fs.copyFileSync(path.join(REPO_ROOT, 'assets', 'secondnature-icon.png'), stagedLogoPngPath);
      const tamperedManifest = JSON.parse(
        fs.readFileSync(path.join(result.pluginDir, 'plugin.json'), 'utf8')
      ) as typeof pluginJson;
      tamperedManifest.extensions['com.openai'].interface.shortDescription = 'x'.repeat(31);
      tamperedManifest.extensions['com.openai'].interface.privacyPolicyURL = 'http://secondnature.dev/privacy';
      fs.writeFileSync(
        path.join(result.pluginDir, 'plugin.json'),
        `${JSON.stringify(tamperedManifest, null, 2)}\n`
      );
      const doctorTamperedMeta = runDoctor({ pluginDir: result.pluginDir });
      assert.equal(doctorTamperedMeta.status, 'issues');
      assert.ok(doctorTamperedMeta.issues.some((msg) => msg.includes('shortDescription')));
      assert.ok(doctorTamperedMeta.issues.some((msg) => msg.includes('privacyPolicyURL')));

      const emptyAssetsDir = path.join(temp.dir, 'empty-assets');
      fs.mkdirSync(emptyAssetsDir, { recursive: true });
      assert.throws(
        () => buildCodexBundle({ outputDir: path.join(temp.dir, 'missing-icon-bundle'), assetsDir: emptyAssetsDir }),
        /Missing required plugin icon asset/
      );
    } finally {
      temp.cleanup();
    }
  });

  it('installs cleanly into personal and repo marketplaces, preserves unrelated entries, and backs off on agent collisions', () => {
    const temp = makeTempRoot('sn-install-test-');
    try {
      const bundleOut = path.join(temp.dir, 'bundle');
      const personalHome = path.join(temp.dir, 'personal-home');
      const repoDir = path.join(temp.dir, 'sample-repo');
      fs.mkdirSync(path.join(personalHome, '.agents', 'plugins'), { recursive: true });
      fs.mkdirSync(path.join(personalHome, '.codex', 'agents'), { recursive: true });
      fs.mkdirSync(path.join(repoDir, '.agents', 'plugins'), { recursive: true });

      const built = buildCodexBundle({ outputDir: bundleOut });

      const existingPersonalCatalog = {
        name: 'user-personal-catalog',
        interface: { displayName: 'My Personal Plugins' },
        plugins: [
          {
            name: 'custom-team-tool',
            source: { source: 'local', path: './.agents/plugins/custom-team-tool' },
            policy: { installation: 'AVAILABLE', authentication: 'NONE' },
            category: 'Productivity',
            customMeta: 'keep-me'
          }
        ]
      };
      fs.writeFileSync(
        path.join(personalHome, '.agents', 'plugins', 'marketplace.json'),
        `${JSON.stringify(existingPersonalCatalog, null, 2)}\n`,
        'utf8'
      );

      const collidingUserAgentPath = path.join(personalHome, '.codex', 'agents', 'secondnature-researcher.toml');
      const collidingUserAgentContent = 'name = "secondnature-researcher"\ndescription = "User owned custom agent"\ndeveloper_instructions = "Do not overwrite"\n';
      fs.writeFileSync(collidingUserAgentPath, collidingUserAgentContent, 'utf8');

      const personalInstall = installCodexPlugin({
        mode: 'personal',
        targetDir: personalHome,
        bundleDir: built.pluginDir
      });
      assert.equal(personalInstall.version, '0.1.1');
      assert.deepEqual(personalInstall.installedAgents, []);
      assert.deepEqual(personalInstall.preservedMarketplacePlugins, ['custom-team-tool']);
      assert.equal(fs.readdirSync(path.join(personalHome, '.codex', 'agents')).length, 1);
      assert.equal(fs.readFileSync(collidingUserAgentPath, 'utf8'), collidingUserAgentContent);

      const personalMarketplace = JSON.parse(
        fs.readFileSync(personalInstall.marketplacePath, 'utf8')
      ) as { name: string; plugins: Array<{ name: string; customMeta?: string; source: { path: string } }> };
      assert.equal(personalMarketplace.name, 'user-personal-catalog');
      assert.equal(personalMarketplace.plugins.length, 2);
      const preservedEntry = personalMarketplace.plugins.find((p) => p.name === 'custom-team-tool');
      assert.equal(preservedEntry?.customMeta, 'keep-me');
      const snEntry = personalMarketplace.plugins.find((p) => p.name === 'secondnature');
      assert.equal(snEntry?.source.path, './.agents/plugins/secondnature');

      const personalDoctor = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(personalDoctor.status, 'available');
      assert.deepEqual(personalDoctor.issues, []);
      assert.equal(personalDoctor.installedAgents.length, 0);

      const withAgentsInstall = installCodexPlugin({
        mode: 'personal',
        targetDir: personalHome,
        bundleDir: built.pluginDir,
        withAgents: true
      });
      assert.equal(withAgentsInstall.installedAgents.length, 13);
      assert.deepEqual(withAgentsInstall.skippedAgents, ['secondnature-researcher.toml']);
      assert.equal(fs.readFileSync(collidingUserAgentPath, 'utf8'), collidingUserAgentContent);

      const doctorWithAgents = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(doctorWithAgents.status, 'available');
      assert.equal(doctorWithAgents.installedAgents.length, 13);

      const repoCatalog = {
        name: 'sample-repo-plugins',
        plugins: [
          {
            name: 'repo-linter',
            source: { source: 'local', path: './.agents/plugins/repo-linter' },
            policy: { installation: 'INSTALLED_BY_DEFAULT', authentication: 'NONE' },
            category: 'Coding'
          }
        ]
      };
      fs.writeFileSync(
        path.join(repoDir, '.agents', 'plugins', 'marketplace.json'),
        `${JSON.stringify(repoCatalog, null, 2)}\n`,
        'utf8'
      );
      const userSpecPath = path.join(repoDir, 'SECONDNATURE.md');
      const userSpecContent = '# SECONDNATURE.md\n- Max concurrent workers: 2\n';
      fs.writeFileSync(userSpecPath, userSpecContent, 'utf8');

      const repoInstall = installCodexPlugin({
        mode: 'repo',
        targetDir: repoDir,
        bundleDir: built.pluginDir
      });
      assert.deepEqual(repoInstall.preservedMarketplacePlugins, ['repo-linter']);
      assert.equal(fs.readFileSync(userSpecPath, 'utf8'), userSpecContent);

      const repoDoctor = runDoctor({ mode: 'repo', targetDir: repoDir });
      assert.equal(repoDoctor.status, 'available');
      assert.deepEqual(repoDoctor.issues, []);
    } finally {
      temp.cleanup();
    }
  });

  it('spawns the actual packaged MCP server from installed mcp.json over real StdioClientTransport and initializes project records', async () => {
    const temp = makeTempRoot('sn-mcp-live-');
    try {
      const bundleOut = path.join(temp.dir, 'bundle');
      const personalHome = path.join(temp.dir, 'home');
      const privateDataRoot = path.join(temp.dir, 'private-data');
      const workspaceDir = path.join(temp.dir, 'user-project');
      fs.mkdirSync(personalHome, { recursive: true });
      fs.mkdirSync(privateDataRoot, { recursive: true });
      fs.mkdirSync(workspaceDir, { recursive: true });

      const built = buildCodexBundle({ outputDir: bundleOut });
      const installed = installCodexPlugin({
        mode: 'personal',
        targetDir: personalHome,
        bundleDir: built.pluginDir
      });

      const resolvedMcp = resolveMcpServerCommand(installed.pluginDir);
      assert.equal(resolvedMcp.command, 'node');
      assert.equal(resolvedMcp.cwd, installed.pluginDir);
      assert.equal(resolvedMcp.args.length, 1);
      assert.equal(resolvedMcp.args[0], path.join(installed.pluginDir, 'server', 'dist', 'cli.js'));

      const transport = new StdioClientTransport({
        command: resolvedMcp.command,
        args: resolvedMcp.args,
        cwd: resolvedMcp.cwd,
        env: buildSanitizedEnv({
          HOME: personalHome,
          PLUGIN_ROOT: installed.pluginDir,
          SECONDNATURE_DATA_DIR: privateDataRoot
        }),
        stderr: 'pipe'
      });
      const client = new Client({ name: 'codex-plugin-verifier', version: '0.1.0' });

      try {
        await client.connect(transport);
        const listed = await client.listTools();
        const names = listed.tools.map((tool) => tool.name).sort();
        assert.deepEqual(names, EXPECTED_TOOLS);
        const listedResources = await client.listResources();
        assert.deepEqual(
          listedResources.resources.map((res) => res.uri).sort(),
          [
            'secondnature://references/preview-shell',
            'secondnature://references/secondnature-config',
            'secondnature://references/visual-ux-rubric'
          ]
        );
        const idempotentTools = new Set(['sn_project_init', 'sn_ticket_upsert']);
        for (const tool of listed.tools) {
          assert.ok(tool.annotations, `Expected MCP annotations on tool ${tool.name}`);
          assert.equal(tool.annotations.readOnlyHint, false, `${tool.name} readOnlyHint`);
          assert.equal(tool.annotations.destructiveHint, false, `${tool.name} destructiveHint`);
          assert.equal(tool.annotations.openWorldHint, false, `${tool.name} openWorldHint`);
          assert.equal(
            tool.annotations.idempotentHint,
            idempotentTools.has(tool.name),
            `${tool.name} idempotentHint`
          );
        }

        const originalRequest = 'Build an offline-first recipe organizer with tag filtering and print view.';
        const initRaw = await client.callTool({
          name: 'sn_project_init',
          arguments: {
            workspacePath: workspaceDir,
            originalRequest,
            assignmentType: 'full_build',
            hasUi: true,
            initialRequirements: [
              { id: 'REQ-01', text: 'Create, edit, and filter recipes offline.' }
            ]
          }
        });
        const parsed = parseToolResponse(initRaw as Record<string, unknown>);
        assert.equal(parsed.isError, false);
        assert.equal(parsed.data.ok, true);
        assert.equal(parsed.data.existing, false);

        const paths = getProjectPaths(workspaceDir, privateDataRoot);
        assert.ok(fs.existsSync(paths.briefPath));
        assert.ok(fs.existsSync(paths.decisionsPath));
        assert.ok(fs.existsSync(paths.planPath));
        assert.ok(fs.existsSync(paths.tasksPath));
        assert.ok(fs.readFileSync(paths.briefPath, 'utf8').includes(originalRequest));
        assert.equal(fs.readdirSync(workspaceDir).length, 0);
      } finally {
        await client.close();
      }
    } finally {
      temp.cleanup();
    }
  });

  it('upgrades and uninstalls cleanly while strictly preserving active private project records, user configs, and unrelated marketplace entries', async () => {
    const temp = makeTempRoot('sn-lifecycle-test-');
    try {
      const bundleV1Dir = path.join(temp.dir, 'bundle-v1');
      const bundleV2Dir = path.join(temp.dir, 'bundle-v2');
      const personalHome = path.join(temp.dir, 'home');
      const privateDataRoot = path.join(temp.dir, 'private-data');
      const workspaceDir = path.join(temp.dir, 'workspace');
      fs.mkdirSync(path.join(personalHome, '.agents', 'plugins'), { recursive: true });
      fs.mkdirSync(path.join(personalHome, '.codex', 'agents'), { recursive: true });
      fs.mkdirSync(privateDataRoot, { recursive: true });
      fs.mkdirSync(workspaceDir, { recursive: true });

      const v1 = buildCodexBundle({ outputDir: bundleV1Dir, version: '0.1.0' });
      const v2 = buildCodexBundle({ outputDir: bundleV2Dir, version: '0.2.0' });

      const unrelatedCatalog = {
        name: 'my-workstation-plugins',
        plugins: [
          {
            name: 'unrelated-git-helper',
            source: { source: 'local', path: './.agents/plugins/unrelated-git-helper' },
            policy: { installation: 'AVAILABLE', authentication: 'NONE' },
            category: 'Coding'
          }
        ]
      };
      fs.writeFileSync(
        path.join(personalHome, '.agents', 'plugins', 'marketplace.json'),
        `${JSON.stringify(unrelatedCatalog, null, 2)}\n`,
        'utf8'
      );

      const userAgentPath = path.join(personalHome, '.codex', 'agents', 'my-personal-agent.toml');
      const userAgentText = 'name = "my-personal-agent"\ndescription = "Personal helper"\ndeveloper_instructions = "Keep intact"\n';
      fs.writeFileSync(userAgentPath, userAgentText, 'utf8');

      const userConfigDir = path.join(personalHome, '.config', 'secondnature');
      fs.mkdirSync(userConfigDir, { recursive: true });
      const userConfigPath = path.join(userConfigDir, 'SECONDNATURE.md');
      const userConfigText = '# SECONDNATURE.md\n- Max concurrent workers: 4\n';
      fs.writeFileSync(userConfigPath, userConfigText, 'utf8');

      const installed = installCodexPlugin({
        mode: 'personal',
        targetDir: personalHome,
        bundleDir: v1.pluginDir,
        withAgents: true
      });
      assert.equal(installed.installedAgents.length, 14);

      const mcpCmd = resolveMcpServerCommand(installed.pluginDir);
      const transport = new StdioClientTransport({
        command: mcpCmd.command,
        args: mcpCmd.args,
        cwd: mcpCmd.cwd,
        env: buildSanitizedEnv({
          HOME: personalHome,
          SECONDNATURE_DATA_DIR: privateDataRoot
        }),
        stderr: 'pipe'
      });
      const client = new Client({ name: 'lifecycle-seed-client', version: '0.1.0' });
      try {
        await client.connect(transport);
        const initResult = parseToolResponse(
          (await client.callTool({
            name: 'sn_project_init',
            arguments: {
              workspacePath: workspaceDir,
              originalRequest: 'Preserve my active project records across plugin upgrade and uninstall.'
            }
          })) as Record<string, unknown>
        );
        assert.equal(initResult.data.ok, true);
      } finally {
        await client.close();
      }

      const projectPaths = getProjectPaths(workspaceDir, privateDataRoot);
      const snapshotBefore = {
        brief: fs.readFileSync(projectPaths.briefPath, 'utf8'),
        decisions: fs.readFileSync(projectPaths.decisionsPath, 'utf8'),
        plan: fs.readFileSync(projectPaths.planPath, 'utf8'),
        tasks: fs.readFileSync(projectPaths.tasksPath, 'utf8')
      };

      const upgraded = upgradeCodexPlugin({
        mode: 'personal',
        targetDir: personalHome,
        bundleDir: v2.pluginDir
      });
      assert.equal(upgraded.previousVersion, '0.1.0');
      assert.equal(upgraded.version, '0.2.0');
      assert.equal(upgraded.upgradedAgents.length, 14);
      assert.deepEqual(upgraded.preservedMarketplacePlugins, ['unrelated-git-helper']);

      const doctorAfterUpgrade = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(doctorAfterUpgrade.status, 'available');
      assert.equal(doctorAfterUpgrade.version, '0.2.0');

      assert.equal(fs.readFileSync(projectPaths.briefPath, 'utf8'), snapshotBefore.brief);
      assert.equal(fs.readFileSync(projectPaths.decisionsPath, 'utf8'), snapshotBefore.decisions);
      assert.equal(fs.readFileSync(projectPaths.planPath, 'utf8'), snapshotBefore.plan);
      assert.equal(fs.readFileSync(projectPaths.tasksPath, 'utf8'), snapshotBefore.tasks);
      assert.equal(fs.readFileSync(userConfigPath, 'utf8'), userConfigText);
      assert.equal(fs.readFileSync(userAgentPath, 'utf8'), userAgentText);

      const cliBin = path.join(REPO_ROOT, 'packages', 'codex-plugin', 'dist', 'cli.js');
      const doctorCliOut = execFileSync(
        process.execPath,
        [cliBin, 'doctor', '--mode', 'personal', '--target-dir', personalHome, '--json'],
        { encoding: 'utf8' }
      );
      const parsedDoctorCli = JSON.parse(doctorCliOut) as { status: string; version: string };
      assert.equal(parsedDoctorCli.status, 'available');
      assert.equal(parsedDoctorCli.version, '0.2.0');

      const uninstalled = uninstallCodexPlugin({
        mode: 'personal',
        targetDir: personalHome,
        withAgents: true
      });
      assert.equal(uninstalled.removedPlugin, true);
      assert.equal(uninstalled.updatedMarketplace, true);
      assert.equal(uninstalled.removedMarketplaceFile, false);
      assert.equal(uninstalled.removedAgents.length, 14);
      assert.deepEqual(uninstalled.preservedAgents, ['my-personal-agent.toml']);
      assert.deepEqual(uninstalled.preservedMarketplacePlugins, ['unrelated-git-helper']);
      assert.equal(fs.existsSync(installed.pluginDir), false);

      const catalogAfterUninstall = JSON.parse(
        fs.readFileSync(installed.marketplacePath, 'utf8')
      ) as { plugins: Array<{ name: string }> };
      assert.deepEqual(
        catalogAfterUninstall.plugins.map((p) => p.name),
        ['unrelated-git-helper']
      );

      assert.equal(fs.readFileSync(projectPaths.briefPath, 'utf8'), snapshotBefore.brief);
      assert.equal(fs.readFileSync(projectPaths.decisionsPath, 'utf8'), snapshotBefore.decisions);
      assert.equal(fs.readFileSync(projectPaths.planPath, 'utf8'), snapshotBefore.plan);
      assert.equal(fs.readFileSync(projectPaths.tasksPath, 'utf8'), snapshotBefore.tasks);
      assert.equal(fs.readFileSync(userConfigPath, 'utf8'), userConfigText);
      assert.equal(fs.readFileSync(userAgentPath, 'utf8'), userAgentText);

      const doctorAfterUninstall = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(doctorAfterUninstall.status, 'unavailable');
    } finally {
      temp.cleanup();
    }
  });

  it('refuses to partially mutate plugin directories when an existing marketplace.json is corrupt', () => {
    const temp = makeTempRoot('sn-corrupt-catalog-');
    try {
      const bundleV1 = buildCodexBundle({ outputDir: path.join(temp.dir, 'b1'), version: '0.1.0' });
      const bundleV2 = buildCodexBundle({ outputDir: path.join(temp.dir, 'b2'), version: '0.2.0' });

      const freshHome = path.join(temp.dir, 'fresh-corrupt');
      const freshMarketplace = path.join(freshHome, '.agents', 'plugins', 'marketplace.json');
      fs.mkdirSync(path.dirname(freshMarketplace), { recursive: true });
      fs.writeFileSync(freshMarketplace, '{ broken json', 'utf8');

      assert.throws(
        () =>
          installCodexPlugin({
            mode: 'personal',
            targetDir: freshHome,
            bundleDir: bundleV1.pluginDir
          }),
        /Invalid JSON/
      );
      assert.equal(fs.existsSync(path.join(freshHome, '.agents', 'plugins', 'secondnature')), false);

      const installedHome = path.join(temp.dir, 'installed-corrupt');
      const installed = installCodexPlugin({
        mode: 'personal',
        targetDir: installedHome,
        bundleDir: bundleV1.pluginDir
      });
      fs.writeFileSync(installed.marketplacePath, '{"name":"bad","plugins":"not-an-array"}', 'utf8');

      assert.throws(
        () =>
          upgradeCodexPlugin({
            mode: 'personal',
            targetDir: installedHome,
            bundleDir: bundleV2.pluginDir
          }),
        /non-array "plugins"/
      );
      const stillV1 = JSON.parse(
        fs.readFileSync(path.join(installed.pluginDir, 'plugin.json'), 'utf8')
      ) as { version: string };
      assert.equal(stillV1.version, '0.1.0');

      assert.throws(
        () =>
          uninstallCodexPlugin({
            mode: 'personal',
            targetDir: installedHome
          }),
        /non-array "plugins"/
      );
      assert.equal(fs.existsSync(installed.pluginDir), true);
    } finally {
      temp.cleanup();
    }
  });

  it('supports custom --marketplace-name across build, install, upgrade, doctor, and uninstall without colliding with existing installs', () => {
    const temp = makeTempRoot('sn-marketplace-name-');
    try {
      const bundleV1Dir = path.join(temp.dir, 'bundle-v1');
      const bundleV2Dir = path.join(temp.dir, 'bundle-v2');
      const repoDir = path.join(temp.dir, 'trial-repo');
      const personalHome = path.join(temp.dir, 'personal-home');
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(personalHome, { recursive: true });

      const builtV1 = buildCodexBundle({
        outputDir: bundleV1Dir,
        version: '0.1.0',
        marketplaceName: 'secondnature-next'
      });
      assert.equal(builtV1.marketplaceName, 'secondnature-next');
      const bundleCatalog = JSON.parse(fs.readFileSync(builtV1.marketplacePath, 'utf8')) as {
        name: string;
      };
      assert.equal(bundleCatalog.name, 'secondnature-next');

      const bundleDoctorMatch = runDoctor({
        pluginDir: builtV1.pluginDir,
        marketplaceName: 'secondnature-next'
      });
      assert.equal(bundleDoctorMatch.status, 'available');
      assert.equal(bundleDoctorMatch.marketplaceName, 'secondnature-next');

      const bundleDoctorMismatch = runDoctor({
        pluginDir: builtV1.pluginDir,
        marketplaceName: 'other-marketplace'
      });
      assert.equal(bundleDoctorMismatch.status, 'issues');

      const builtV2 = buildCodexBundle({
        outputDir: bundleV2Dir,
        version: '0.2.0',
        marketplaceName: 'secondnature-next'
      });

      const cliBin = path.join(REPO_ROOT, 'packages', 'codex-plugin', 'dist', 'cli.js');
      const installOut = execFileSync(
        process.execPath,
        [
          cliBin,
          'install',
          '--mode',
          'repo',
          '--target-dir',
          repoDir,
          '--bundle-dir',
          builtV1.pluginDir,
          '--marketplace-name',
          'secondnature-next'
        ],
        { encoding: 'utf8' }
      );
      assert.ok(installOut.includes(`codex plugin marketplace add ${repoDir}`));
      assert.ok(installOut.includes('codex plugin add secondnature@secondnature-next'));

      const installRecord = JSON.parse(
        fs.readFileSync(
          path.join(repoDir, '.agents', 'plugins', 'secondnature', '.secondnature-install.json'),
          'utf8'
        )
      ) as { marketplaceName?: string; createdMarketplace?: boolean };
      assert.equal(installRecord.marketplaceName, 'secondnature-next');
      assert.equal(installRecord.createdMarketplace, true);

      const doctorRepo = runDoctor({
        mode: 'repo',
        targetDir: repoDir,
        marketplaceName: 'secondnature-next'
      });
      assert.equal(doctorRepo.status, 'available');
      assert.equal(doctorRepo.marketplaceName, 'secondnature-next');

      const doctorRepoMismatch = runDoctor({
        mode: 'repo',
        targetDir: repoDir,
        marketplaceName: 'secondnature'
      });
      assert.equal(doctorRepoMismatch.status, 'issues');

      const upgradeOut = execFileSync(
        process.execPath,
        [
          cliBin,
          'upgrade',
          '--mode',
          'repo',
          '--target-dir',
          repoDir,
          '--bundle-dir',
          builtV2.pluginDir
        ],
        { encoding: 'utf8' }
      );
      assert.ok(
        upgradeOut.includes(
          'codex plugin remove secondnature@secondnature-next && codex plugin add secondnature@secondnature-next'
        )
      );

      assert.throws(
        () =>
          uninstallCodexPlugin({
            mode: 'repo',
            targetDir: repoDir,
            marketplaceName: 'secondnature'
          }),
        /belongs to marketplace "secondnature-next"/
      );
      assert.equal(fs.existsSync(path.join(repoDir, '.agents', 'plugins', 'secondnature')), true);

      const uninstalled = uninstallCodexPlugin({
        mode: 'repo',
        targetDir: repoDir
      });
      assert.equal(uninstalled.removedPlugin, true);
      assert.equal(uninstalled.removedMarketplaceFile, true);
      assert.equal(uninstalled.marketplaceName, 'secondnature-next');
      assert.equal(fs.existsSync(path.join(repoDir, '.agents', 'plugins', 'marketplace.json')), false);

      const personalInstallOut = execFileSync(
        process.execPath,
        [
          cliBin,
          'install',
          '--mode',
          'personal',
          '--target-dir',
          personalHome,
          '--bundle-dir',
          builtV1.pluginDir,
          '--marketplace-name',
          'secondnature-personal-dev'
        ],
        { encoding: 'utf8' }
      );
      assert.ok(personalInstallOut.includes('codex plugin add secondnature@secondnature-personal-dev'));
      assert.equal(personalInstallOut.includes('codex plugin marketplace add'), false);
    } finally {
      temp.cleanup();
    }
  });

  it('preserves verbatim owner review prompts, accurate 12-tool methodology references, SECONDNATURE.md parsing, and zero stray code comments', () => {
    const { maintainerPrompt, edgeCasesPrompt } = readProductReviewPrompts();
    const bundlePluginDir = path.join(REPO_ROOT, 'packages', 'codex-plugin', 'dist', 'bundle', 'secondnature');

    const maintainerTargets = [
      path.join(REPO_ROOT, 'packages', 'methodology', 'roles', 'final-review-maintainer.md'),
      path.join(REPO_ROOT, 'packages', 'methodology', 'skills', 'secondnature-review', 'SKILL.md'),
      path.join(bundlePluginDir, 'skills', 'secondnature', 'references', 'roles', 'final-review-maintainer.md'),
      path.join(bundlePluginDir, 'agent-templates', 'secondnature-final-review-maintainer.toml')
    ];
    for (const filePath of maintainerTargets) {
      assert.ok(
        fs.readFileSync(filePath, 'utf8').includes(maintainerPrompt),
        `Missing verbatim Maintainer Review prompt in ${filePath}`
      );
    }

    const edgeCaseTargets = [
      path.join(REPO_ROOT, 'packages', 'methodology', 'roles', 'final-review-edge-cases.md'),
      path.join(REPO_ROOT, 'packages', 'methodology', 'skills', 'secondnature-review', 'SKILL.md'),
      path.join(bundlePluginDir, 'skills', 'secondnature', 'references', 'roles', 'final-review-edge-cases.md'),
      path.join(bundlePluginDir, 'agent-templates', 'secondnature-final-review-edge-cases.toml')
    ];
    for (const filePath of edgeCaseTargets) {
      assert.ok(
        fs.readFileSync(filePath, 'utf8').includes(edgeCasesPrompt),
        `Missing verbatim Edge Case Discovery prompt in ${filePath}`
      );
    }

    const validTools = new Set(EXPECTED_TOOLS);
    const referencedTools = new Set<string>();
    const methodologyMdFiles = collectFiles(path.join(REPO_ROOT, 'packages', 'methodology'), '.md');
    for (const mdFile of methodologyMdFiles) {
      const text = fs.readFileSync(mdFile, 'utf8');
      for (const match of text.matchAll(/\bsn_[a-z_]+\b/g)) {
        const toolName = match[0];
        assert.ok(validTools.has(toolName), `Unknown MCP tool "${toolName}" referenced in ${mdFile}`);
        referencedTools.add(toolName);
      }
    }
    assert.deepEqual([...referencedTools].sort(), EXPECTED_TOOLS);

    const specTemplateRaw = fs.readFileSync(
      path.join(REPO_ROOT, 'packages', 'methodology', 'templates', 'SECONDNATURE.md'),
      'utf8'
    );
    const defaultParsed = parseSecondnatureMarkdown(specTemplateRaw);
    assert.equal(defaultParsed.commentPolicy, 'none');
    assert.equal(defaultParsed.testingTiming, 'end_of_initial_phase');
    assert.equal(defaultParsed.requireIndependentPlans, true);
    assert.equal(defaultParsed.requireVisualPreview, true);
    assert.equal(defaultParsed.structuralLimits.maxConcurrentWorkers, 3);
    assert.equal(defaultParsed.structuralLimits.maxDelegationDepth, 2);
    assert.equal(defaultParsed.structuralLimits.maxCorrectionAttempts, 2);
    assert.equal(defaultParsed.structuralLimits.maxProjectReopens, 3);

    const editedSpec = specTemplateRaw
      .replace('Comments in generated code: none', 'Comments in generated code: allowed')
      .replace('Testing timing: end of initial implementation phase', 'Testing timing: continuous')
      .replace('Independent plans: always require', 'Independent plans: skip')
      .replace('Interactive visual preview: always require', 'Interactive visual preview: skip')
      .replace('Max project reopens: 3', 'Max project reopens: 9');
    const editedParsed = parseSecondnatureMarkdown(editedSpec);
    assert.equal(editedParsed.commentPolicy, 'allowed');
    assert.equal(editedParsed.testingTiming, 'continuous');
    assert.equal(editedParsed.requireIndependentPlans, false);
    assert.equal(editedParsed.requireVisualPreview, false);
    assert.equal(editedParsed.structuralLimits.maxProjectReopens, 9);

    const baseline = captureGitBaseline(REPO_ROOT);
    const hygiene = runHygieneScan(
      REPO_ROOT,
      baseline,
      'none',
      512,
      [
        'packages/codex-plugin/src',
        'packages/codex-plugin/test',
        'packages/methodology/templates/preview-shell.html',
        'assets/secondnature-icon.svg'
      ],
      false
    );
    assert.equal(hygiene.passed, true, `Hygiene violations: ${JSON.stringify(hygiene.commentViolations)}`);
    assert.deepEqual(hygiene.commentViolations, []);
    assert.ok(hygiene.scannedFiles >= 9);
    assert.deepEqual(
      scanFileForComments(path.join(bundlePluginDir, 'assets', 'icon.svg'), 'assets/icon.svg'),
      []
    );

    const previewHtml = fs.readFileSync(
      path.join(REPO_ROOT, 'packages', 'methodology', 'templates', 'preview-shell.html'),
      'utf8'
    );
    const styleMatch = previewHtml.match(/<style>([\s\S]*?)<\/style>/);
    const scriptMatch = previewHtml.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(styleMatch && styleMatch[1]);
    assert.ok(scriptMatch && scriptMatch[1]);
    assert.equal(/<!--|-->/.test(previewHtml), false);
    assert.equal(/\/\*|\*\//.test(styleMatch[1]), false);
    assert.equal(/\/\*|\*\/|(^|[^:\\])\/\//m.test(scriptMatch[1]), false);

    const tomlDir = path.join(bundlePluginDir, 'agent-templates');
    for (const tomlFile of collectFiles(tomlDir, '.toml')) {
      const violations = scanFileForComments(tomlFile, path.basename(tomlFile));
      assert.deepEqual(violations, []);
    }
  });
});
