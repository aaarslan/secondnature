import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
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
const EXPECTED_SKILLS = [
  'secondnature',
  'secondnature-design',
  'secondnature-optimize',
  'secondnature-research',
  'secondnature-review',
  'secondnature-setup'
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
      assert.equal(result.version, '1.0.0');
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
            onboardingSkill?: string;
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
      assert.equal(rootIface.defaultPrompt[0], 'Use Secondnature to build a personal task board. Let me add tasks, mark them done and keep them after I refresh. Show me a preview before you write project code.');
      assert.equal(rootIface.brandColor, '#15803D');
      assert.equal(rootIface.composerIcon, PLUGIN_COMPOSER_ICON);
      assert.equal(rootIface.logo, PLUGIN_LOGO);
      assert.equal(
        pluginJson.extensions['com.openai'].onboardingSkill,
        './skills/secondnature-setup/SKILL.md'
      );
      assert.equal(
        fs.existsSync(path.join(result.pluginDir, 'skills', 'secondnature-setup', 'SKILL.md')),
        true
      );
      assert.ok(
        fs
          .readFileSync(path.join(result.pluginDir, 'agent-templates', 'secondnature-ticket-planner.toml'), 'utf8')
          .includes('model_reasoning_effort = "low"')
      );
      assert.ok(
        fs
          .readFileSync(path.join(result.pluginDir, 'agent-templates', 'secondnature-ticket-qa.toml'), 'utf8')
          .includes('model_reasoning_effort = "medium"')
      );
      assert.equal(
        fs
          .readFileSync(path.join(result.pluginDir, 'agent-templates', 'secondnature-specialist.toml'), 'utf8')
          .includes('model_reasoning_effort'),
        false
      );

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
          defaultPrompt: string[];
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
      assert.deepEqual(compatJson.interface.defaultPrompt, rootIface.defaultPrompt);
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
      const sourceSkill = path.join(REPO_ROOT, 'packages', 'methodology', 'skills', 'secondnature', 'SKILL.md');
      const sourceSkillRaw = fs.readFileSync(sourceSkill, 'utf8');
      const sourceSkillLf = sourceSkillRaw.replace(/\r\n/g, '\n');
      assert.ok(
        Buffer.byteLength(sourceSkillLf, 'utf8') < 13_000,
        `Main SKILL.md should stay under 13,000 bytes (LF) for root context (got ${Buffer.byteLength(sourceSkillLf, 'utf8')})`
      );
      assert.ok(Buffer.byteLength(stagedMainSkill, 'utf8') < 13_000);
      assert.ok(stagedMainSkill.startsWith(sourceSkillRaw.trimEnd()));
      assert.ok(stagedMainSkill.includes('## Codex Host Notes'));
      assert.ok(stagedMainSkill.includes('workspace-write'));
      assert.ok(stagedMainSkill.includes('collaboration.list_agents'));
      assert.ok(stagedMainSkill.includes('NEVER call `list_agents` or `send_message`'));
      assert.ok(stagedMainSkill.includes('UNVERIFIED_VISUAL'));
      assert.ok(stagedMainSkill.includes('MCP tool call requires approval, but approval policy is never'));
      assert.ok(stagedMainSkill.includes('--approve-for-me'));
      assert.ok(stagedMainSkill.includes('fork_turns: "none"'));
      assert.ok(stagedMainSkill.includes('default_tools_approval_mode = "approve"'));
      assert.ok(stagedMainSkill.includes('digest and hygiene checks'));
      assert.ok(stagedMainSkill.includes('Would you like to stop and enable Secondnature permissions'));
      assert.ok(stagedMainSkill.includes('inline://chat'));
      assert.ok(stagedMainSkill.includes('never "fix"'));
      assert.ok(stagedMainSkill.includes('maxConcurrentWorkers'));
      assert.ok(stagedMainSkill.includes('only while the sandboxed environment stays unchanged'));
      assert.equal(stagedMainSkill.includes('tools execute without `--approve-for-me`'), false);
      assert.ok(stagedMainSkill.includes('never read `references/roles/orchestrator.md` or child `references/roles/*.md` into the root conversation'));
      assert.ok(stagedMainSkill.includes('Never retry the same denied `sn_*` call'));

      const e2eTesterRole = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature', 'references', 'roles', 'e2e-tester.md'),
        'utf8'
      );
      assert.ok(e2eTesterRole.includes('Persist valuable verification in the delivered suite'));
      assert.ok(e2eTesterRole.includes('without calling `sn_project_status`'));
      assert.ok(e2eTesterRole.includes('never run `find ..` or traverse parent directories'));
      assert.ok(e2eTesterRole.includes('Tool signatures (avoid `ALL_TOOLS` lookups)'));

      const visualInspectorRole = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature', 'references', 'roles', 'visual-ux-inspector.md'),
        'utf8'
      );
      assert.ok(visualInspectorRole.includes('1-probe stop rule & temp profile cleanup'));
      assert.ok(visualInspectorRole.includes('mktemp -d'));
      assert.ok(visualInspectorRole.includes('When launching a local browser process yourself'));
      assert.ok(
        visualInspectorRole.includes(
          'skip temp-profile creation when inspecting host-captured screenshots or running read-only without launching a local browser'
        )
      );
      assert.equal(visualInspectorRole.includes('Always create temporary browser profiles via'), false);
      assert.ok(visualInspectorRole.includes('without calling `sn_project_status`'));

      const integratorRole = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature', 'references', 'roles', 'integrator.md'),
        'utf8'
      );
      assert.ok(integratorRole.includes('up to active `maxConcurrentWorkers` ready `ACCEPTED` tickets'));
      assert.ok(integratorRole.includes('maxConcurrentWorkers === 1'));
      assert.equal(integratorRole.includes('all at once for Small <= 2-ticket projects'), false);

      const stagedDesignSkill = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature-design', 'SKILL.md'),
        'utf8'
      );
      assert.ok(
        stagedDesignSkill.includes('in parallel when `maxConcurrentWorkers >= 2`, or sequentially when capped at `1`')
      );
      const stagedReviewSkill = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature-review', 'SKILL.md'),
        'utf8'
      );
      assert.ok(stagedReviewSkill.includes('Launch Independent Reviewers (Within `maxConcurrentWorkers`)'));
      assert.equal(stagedReviewSkill.includes('Launch Two Independent Reviewers in Parallel'), false);

      const plannerARole = fs.readFileSync(
        path.join(result.pluginDir, 'skills', 'secondnature', 'references', 'roles', 'planner-a.md'),
        'utf8'
      );
      assert.ok(plannerARole.includes('tradeOffs: string[]'));
      assert.ok(plannerARole.includes('never run `find ..` or traverse parent directories'));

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
      assert.equal(personalInstall.version, '1.0.0');
      assert.deepEqual(personalInstall.installedAgents, []);
      for (const skill of EXPECTED_SKILLS.filter((name) => name !== 'secondnature-setup')) {
        const skillDir = path.join(personalInstall.pluginDir, 'skills', skill);
        const instructions = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
        assert.ok(instructions.includes('--no-agents'), skill);
        assert.ok(instructions.includes('fork_turns: "none"'), skill);
        const rolePath = instructions.match(/`([^`]*references\/roles\/<role>\.md)`/)?.[1];
        assert.ok(rolePath, `${skill} must direct generic workers to bundled role files`);
        const readRole = (role: string) =>
          fs.readFileSync(path.resolve(skillDir, rolePath.replace('<role>', role)), 'utf8');
        for (const planner of ['planner-a', 'planner-b']) {
          assert.ok(readRole(planner).includes('NEVER call `list_agents` or `send_message`'));
        }
        assert.ok(readRole('visual-ux-inspector').includes('## Codex Host Visual Inspection Notes'));
      }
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
      assert.equal(repoInstall.pluginDir, path.join(repoDir, '.codex', 'plugins', 'secondnature'));
      assert.deepEqual(repoInstall.preservedMarketplacePlugins, ['repo-linter']);
      assert.equal(fs.readFileSync(userSpecPath, 'utf8'), userSpecContent);
      const repoMarketplace = JSON.parse(fs.readFileSync(repoInstall.marketplacePath, 'utf8')) as {
        plugins: Array<{ name: string; source: { path: string } }>;
      };
      assert.equal(
        repoMarketplace.plugins.find((p) => p.name === 'secondnature')?.source.path,
        './.codex/plugins/secondnature'
      );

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
            'secondnature://references/visual-ux-rubric',
            'ui://secondnature/delivery-receipt',
            'ui://secondnature/proposal-review'
          ]
        );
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
          path.join(repoDir, '.codex', 'plugins', 'secondnature', '.secondnature-install.json'),
          'utf8'
        )
      ) as { host?: string; marketplaceName?: string; createdMarketplace?: boolean };
      assert.equal(installRecord.host, 'codex');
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
          '(codex plugin remove secondnature@secondnature-next || true) && codex plugin add secondnature@secondnature-next'
        )
      );
      assert.ok(upgradeOut.includes(`codex plugin marketplace add ${repoDir}`));

      assert.throws(
        () =>
          uninstallCodexPlugin({
            mode: 'repo',
            targetDir: repoDir,
            marketplaceName: 'secondnature'
          }),
        /belongs to marketplace "secondnature-next"/
      );
      assert.equal(fs.existsSync(path.join(repoDir, '.codex', 'plugins', 'secondnature')), true);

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

  it('preserves verbatim owner review prompts, accurate 18-tool methodology references, SECONDNATURE.md parsing, and zero stray code comments', () => {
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

    const adaptiveSpec = specTemplateRaw.replace(
      'Engineering profile: strict',
      'Engineering profile: adaptive'
    );
    const adaptiveParsed = parseSecondnatureMarkdown(adaptiveSpec);
    assert.equal(adaptiveParsed.profile, 'adaptive');
    assert.equal(adaptiveParsed.commentPolicy, 'allowed');
    assert.equal(adaptiveParsed.testingTiming, 'continuous');

    const editedSpec = specTemplateRaw
      .replace(
        '- Engineering profile: strict',
        '- Engineering profile: strict\n- Comments in generated code: minimal\n- Testing timing: continuous'
      )
      .replace('Independent plans: always require', 'Independent plans: skip')
      .replace('Interactive visual preview: always require', 'Interactive visual preview: skip')
      .replace('Max project reopens: 3', 'Max project reopens: 9');
    const editedParsed = parseSecondnatureMarkdown(editedSpec);
    assert.equal(editedParsed.profile, 'custom');
    assert.equal(editedParsed.commentPolicy, 'minimal');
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

  it('protects cross-host directories, refuses collisions/symlinks/malformed records, migrates v0.1.1 repo installs, rolls back failed replacements, and runs standalone release CLI', () => {
    const temp = makeTempRoot('sn-codex-safety-');
    try {
      const v11Bundle = buildCodexBundle({ outputDir: path.join(temp.dir, 'b-011'), version: '0.1.1' });
      const v12Bundle = buildCodexBundle({ outputDir: path.join(temp.dir, 'b-012'), version: '0.1.2' });

      const copyDirTree = (src: string, dst: string): void => {
        fs.mkdirSync(dst, { recursive: true });
        for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
          const sp = path.join(src, entry.name);
          const dp = path.join(dst, entry.name);
          if (entry.isDirectory()) {
            copyDirTree(sp, dp);
          } else if (entry.isFile()) {
            fs.copyFileSync(sp, dp);
            fs.chmodSync(dp, fs.statSync(sp).mode & 0o777);
          }
        }
      };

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

      const agyRepo = path.join(temp.dir, 'coexist-repo');
      const agyPluginDir = path.join(agyRepo, '.agents', 'plugins', 'secondnature');
      fs.mkdirSync(path.join(agyPluginDir, 'server', 'dist'), { recursive: true });
      fs.mkdirSync(path.join(agyPluginDir, 'skills', 'secondnature'), { recursive: true });
      fs.mkdirSync(path.join(agyPluginDir, 'agents'), { recursive: true });
      fs.mkdirSync(path.join(agyPluginDir, 'rules'), { recursive: true });
      fs.writeFileSync(
        path.join(agyPluginDir, 'plugin.json'),
        JSON.stringify({ $schema: 'https://antigravity.google/schemas/v1/plugin.json', name: 'secondnature', version: '0.1.2' })
      );
      fs.writeFileSync(path.join(agyPluginDir, 'mcp_config.json'), JSON.stringify({ mcpServers: { secondnature: { command: 'node', args: [] } } }));
      fs.writeFileSync(path.join(agyPluginDir, 'server', 'dist', 'cli.js'), '#!/usr/bin/env node\n');
      fs.writeFileSync(path.join(agyPluginDir, 'skills', 'secondnature', 'SKILL.md'), '---\nname: secondnature\ndescription: x\n---\n');
      fs.writeFileSync(path.join(agyPluginDir, 'rules', 'AGENTS.md'), '# Rules\n');
      const agyBefore = snapshotDir(agyPluginDir);

      const doctorBeforeCodex = runDoctor({ mode: 'repo', targetDir: agyRepo });
      assert.equal(doctorBeforeCodex.status, 'unavailable');

      const noOpUninstall = uninstallCodexPlugin({ mode: 'repo', targetDir: agyRepo });
      assert.equal(noOpUninstall.removedPlugin, false);
      assert.deepEqual(snapshotDir(agyPluginDir), agyBefore);

      const codexRepoInstall = installCodexPlugin({
        mode: 'repo',
        targetDir: agyRepo,
        bundleDir: v12Bundle.pluginDir
      });
      assert.equal(codexRepoInstall.pluginDir, path.join(agyRepo, '.codex', 'plugins', 'secondnature'));
      assert.deepEqual(snapshotDir(agyPluginDir), agyBefore);
      assert.equal(runDoctor({ mode: 'repo', targetDir: agyRepo }).status, 'available');

      const codexRepoRemove = uninstallCodexPlugin({ mode: 'repo', targetDir: agyRepo });
      assert.equal(codexRepoRemove.removedPlugin, true);
      assert.equal(fs.existsSync(codexRepoInstall.pluginDir), false);
      assert.deepEqual(snapshotDir(agyPluginDir), agyBefore);

      const legacyRepo = path.join(temp.dir, 'legacy-v011-repo');
      const legacyCodexDir = path.join(legacyRepo, '.agents', 'plugins', 'secondnature');
      copyDirTree(v11Bundle.pluginDir, legacyCodexDir);
      fs.rmSync(path.join(legacyCodexDir, 'cli'), { recursive: true, force: true });
      fs.writeFileSync(
        path.join(legacyCodexDir, '.secondnature-install.json'),
        JSON.stringify({
          pluginName: 'secondnature',
          version: '0.1.1',
          mode: 'repo',
          marketplaceName: 'secondnature',
          createdMarketplace: true,
          installedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          installedAgents: []
        })
      );
      fs.writeFileSync(
        path.join(legacyRepo, '.agents', 'plugins', 'marketplace.json'),
        JSON.stringify({
          name: 'secondnature',
          plugins: [{ name: 'secondnature', source: { source: 'local', path: './.agents/plugins/secondnature' } }]
        })
      );
      const legacyDoctor = runDoctor({ mode: 'repo', targetDir: legacyRepo });
      assert.equal(legacyDoctor.status, 'available');
      assert.equal(legacyDoctor.pluginDir, legacyCodexDir);

      const migrated = upgradeCodexPlugin({
        mode: 'repo',
        targetDir: legacyRepo,
        bundleDir: v12Bundle.pluginDir
      });
      assert.equal(migrated.previousVersion, '0.1.1');
      assert.equal(migrated.version, '0.1.2');
      assert.equal(migrated.pluginDir, path.join(legacyRepo, '.codex', 'plugins', 'secondnature'));
      assert.equal(fs.existsSync(legacyCodexDir), false);
      const migratedCatalog = JSON.parse(fs.readFileSync(migrated.marketplacePath, 'utf8')) as {
        plugins: Array<{ name: string; source: { path: string } }>;
      };
      assert.equal(migratedCatalog.plugins[0]?.source.path, './.codex/plugins/secondnature');
      assert.equal(runDoctor({ mode: 'repo', targetDir: legacyRepo }).status, 'available');

      const manualNoRecordHome = path.join(temp.dir, 'manual-no-record');
      const manualDir = path.join(manualNoRecordHome, '.agents', 'plugins', 'secondnature');
      copyDirTree(v11Bundle.pluginDir, manualDir);
      const upgradedManual = upgradeCodexPlugin({
        mode: 'personal',
        targetDir: manualNoRecordHome,
        bundleDir: v12Bundle.pluginDir
      });
      assert.equal(upgradedManual.previousVersion, '0.1.1');
      assert.equal(upgradedManual.version, '0.1.2');

      const foreignHome = path.join(temp.dir, 'foreign-home');
      const foreignDir = path.join(foreignHome, '.agents', 'plugins', 'secondnature');
      fs.mkdirSync(foreignDir, { recursive: true });
      fs.writeFileSync(path.join(foreignDir, 'plugin.json'), JSON.stringify({ name: 'other-vendor-plugin', version: '2.0.0' }));
      fs.writeFileSync(path.join(foreignDir, 'data.txt'), 'precious-foreign-data');
      const foreignBefore = snapshotDir(foreignDir);
      assert.throws(() => installCodexPlugin({ mode: 'personal', targetDir: foreignHome, bundleDir: v12Bundle.pluginDir }), /other-vendor-plugin/);
      assert.throws(() => upgradeCodexPlugin({ mode: 'personal', targetDir: foreignHome, bundleDir: v12Bundle.pluginDir }), /other-vendor-plugin/);
      assert.throws(() => uninstallCodexPlugin({ mode: 'personal', targetDir: foreignHome }), /other-vendor-plugin/);
      assert.deepEqual(snapshotDir(foreignDir), foreignBefore);
      assert.equal(runDoctor({ mode: 'personal', targetDir: foreignHome }).status, 'issues');

      const unknownHome = path.join(temp.dir, 'unknown-home');
      const unknownDir = path.join(unknownHome, '.agents', 'plugins', 'secondnature');
      fs.mkdirSync(unknownDir, { recursive: true });
      fs.writeFileSync(path.join(unknownDir, 'notes.txt'), 'user-notes');
      const unknownBefore = snapshotDir(unknownDir);
      assert.throws(() => installCodexPlugin({ mode: 'personal', targetDir: unknownHome, bundleDir: v12Bundle.pluginDir }), /not a verified Secondnature/);
      assert.throws(() => uninstallCodexPlugin({ mode: 'personal', targetDir: unknownHome }), /not a verified Secondnature/);
      assert.deepEqual(snapshotDir(unknownDir), unknownBefore);

      const malformedHome = path.join(temp.dir, 'malformed-home');
      const malformedDir = path.join(malformedHome, '.agents', 'plugins', 'secondnature');
      copyDirTree(v12Bundle.pluginDir, malformedDir);
      fs.writeFileSync(path.join(malformedDir, '.secondnature-install.json'), '{ malformed', 'utf8');
      const malformedBefore = snapshotDir(malformedDir);
      assert.throws(() => installCodexPlugin({ mode: 'personal', targetDir: malformedHome, bundleDir: v12Bundle.pluginDir }), /malformed/i);
      assert.throws(() => upgradeCodexPlugin({ mode: 'personal', targetDir: malformedHome, bundleDir: v12Bundle.pluginDir }), /malformed/i);
      assert.throws(() => uninstallCodexPlugin({ mode: 'personal', targetDir: malformedHome }), /malformed/i);
      assert.deepEqual(snapshotDir(malformedDir), malformedBefore);
      assert.equal(runDoctor({ mode: 'personal', targetDir: malformedHome }).status, 'issues');

      const symlinkHome = path.join(temp.dir, 'symlink-home');
      const symlinkTarget = path.join(temp.dir, 'symlink-real-dir');
      fs.mkdirSync(symlinkTarget, { recursive: true });
      fs.writeFileSync(path.join(symlinkTarget, 'keep.txt'), 'keep-symlink-target');
      fs.mkdirSync(path.join(symlinkHome, '.agents', 'plugins'), { recursive: true });
      fs.symlinkSync(symlinkTarget, path.join(symlinkHome, '.agents', 'plugins', 'secondnature'));
      assert.throws(() => installCodexPlugin({ mode: 'personal', targetDir: symlinkHome, bundleDir: v12Bundle.pluginDir }), /symbolic link/);
      assert.throws(() => uninstallCodexPlugin({ mode: 'personal', targetDir: symlinkHome }), /symbolic link/);
      assert.equal(fs.readFileSync(path.join(symlinkTarget, 'keep.txt'), 'utf8'), 'keep-symlink-target');

      const agyPersonalHome = path.join(temp.dir, 'agy-collision-personal');
      const agyPersonalDir = path.join(agyPersonalHome, '.agents', 'plugins', 'secondnature');
      copyDirTree(agyPluginDir, agyPersonalDir);
      const agyPersonalBefore = snapshotDir(agyPersonalDir);
      assert.throws(() => installCodexPlugin({ mode: 'personal', targetDir: agyPersonalHome, bundleDir: v12Bundle.pluginDir }), /Secondnature for Antigravity/);
      assert.throws(() => uninstallCodexPlugin({ mode: 'personal', targetDir: agyPersonalHome }), /Secondnature for Antigravity/);
      assert.deepEqual(snapshotDir(agyPersonalDir), agyPersonalBefore);

      const rollbackHome = path.join(temp.dir, 'rollback-home');
      const rollbackInstall = installCodexPlugin({
        mode: 'personal',
        targetDir: rollbackHome,
        bundleDir: v11Bundle.pluginDir
      });
      const v11Snapshot = snapshotDir(rollbackInstall.pluginDir);
      fs.rmSync(rollbackInstall.marketplacePath, { force: true });
      fs.mkdirSync(rollbackInstall.marketplacePath, { recursive: true });
      assert.throws(() =>
        upgradeCodexPlugin({
          mode: 'personal',
          targetDir: rollbackHome,
          bundleDir: v12Bundle.pluginDir
        })
      );
      assert.deepEqual(snapshotDir(rollbackInstall.pluginDir), v11Snapshot);
      const leftovers = fs
        .readdirSync(path.dirname(rollbackInstall.pluginDir))
        .filter((n) => n.startsWith('.secondnature-staging-') || n.startsWith('.secondnature-backup-'));
      assert.deepEqual(leftovers, []);

      const standaloneDir = path.join(temp.dir, 'extracted-release-codex');
      copyDirTree(v12Bundle.pluginDir, standaloneDir);
      const standaloneCli = path.join(standaloneDir, 'cli', 'cli.js');
      const standaloneTarget = path.join(temp.dir, 'standalone-target');
      fs.mkdirSync(standaloneTarget, { recursive: true });

      const standaloneDoc = JSON.parse(
        execFileSync(process.execPath, [standaloneCli, 'doctor', '--plugin-dir', standaloneDir, '--json'], {
          encoding: 'utf8'
        })
      ) as { status: string; version: string };
      assert.equal(standaloneDoc.status, 'available');
      assert.equal(standaloneDoc.version, '0.1.2');

      const standaloneInstall = JSON.parse(
        execFileSync(
          process.execPath,
          [standaloneCli, 'install', '--mode', 'repo', '--target-dir', standaloneTarget, '--json'],
          { encoding: 'utf8' }
        )
      ) as { pluginDir: string; version: string };
      assert.equal(standaloneInstall.version, '0.1.2');
      assert.equal(standaloneInstall.pluginDir, path.join(standaloneTarget, '.codex', 'plugins', 'secondnature'));

      assert.throws(() => {
        execFileSync(process.execPath, [standaloneCli, 'build'], { stdio: 'pipe' });
      });

      const standaloneRemove = JSON.parse(
        execFileSync(
          process.execPath,
          [standaloneCli, 'uninstall', '--mode', 'repo', '--target-dir', standaloneTarget, '--json'],
          { encoding: 'utf8' }
        )
      ) as { removedPlugin: boolean };
      assert.equal(standaloneRemove.removedPlugin, true);
    } finally {
      temp.cleanup();
    }
  });

  it('enforces I01 strict CLI parsing & HOME isolation, I02 foreign marketplace safety, I03 SHA-256 agent protection, I04 preflight rollback, I05 missing-module/recovery doctor checks, and P03 directory copy hygiene', () => {
    const temp = makeTempRoot('sn-codex-v013-');
    try {
      const bundle = buildCodexBundle({ outputDir: path.join(temp.dir, 'bundle') });
      const cliBin = path.join(REPO_ROOT, 'packages', 'codex-plugin', 'dist', 'cli.js');

      const pluginManifest = JSON.parse(fs.readFileSync(path.join(bundle.pluginDir, 'plugin.json'), 'utf8')) as {
        extensions: { 'com.openai': { interface: { longDescription: string; shortDescription: string } } };
      };
      const longDesc = pluginManifest.extensions['com.openai'].interface.longDescription;
      assert.ok(!/\bfree\b/i.test(longDesc));
      assert.ok(!/\bsubscription\b/i.test(longDesc));
      assert.ok(longDesc.includes('MIT'));
      assert.ok(longDesc.includes('Node.js 22'));

      const fakeHome = path.join(temp.dir, 'home');
      const repoDir = path.join(temp.dir, 'repo');
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(repoDir, { recursive: true });

      installCodexPlugin({ mode: 'personal', targetDir: fakeHome, bundleDir: bundle.pluginDir });
      installCodexPlugin({ mode: 'repo', targetDir: repoDir, bundleDir: bundle.pluginDir });

      const misspelled = spawnSync(
        process.execPath,
        [cliBin, 'uninstall', '--mod', 'repo', '--target-dir', repoDir],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(misspelled.status, 0);
      assert.match(misspelled.stderr, /Unknown option --mod/);
      assert.equal(fs.existsSync(path.join(fakeHome, '.agents', 'plugins', 'secondnature')), true);
      assert.equal(fs.existsSync(path.join(repoDir, '.codex', 'plugins', 'secondnature')), true);

      const doctorOnlyFlag = spawnSync(
        process.execPath,
        [cliBin, 'uninstall', '--plugin-dir', path.join(repoDir, '.codex', 'plugins', 'secondnature')],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(doctorOnlyFlag.status, 0);
      assert.match(doctorOnlyFlag.stderr, /not valid for command "uninstall"/);
      assert.equal(fs.existsSync(path.join(fakeHome, '.agents', 'plugins', 'secondnature')), true);
      assert.equal(fs.existsSync(path.join(repoDir, '.codex', 'plugins', 'secondnature')), true);

      const repoUninstallAtHome = spawnSync(
        process.execPath,
        [cliBin, 'uninstall', '--mode', 'repo', '--target-dir', fakeHome, '--json'],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.equal(repoUninstallAtHome.status, 0);
      assert.equal(fs.existsSync(path.join(fakeHome, '.agents', 'plugins', 'secondnature')), true);
      assert.equal(fs.existsSync(path.join(fakeHome, '.agents', 'plugins', 'marketplace.json')), true);

      const foreignTarget = path.join(temp.dir, 'foreign-marketplace');
      const foreignMktPath = path.join(foreignTarget, '.agents', 'plugins', 'marketplace.json');
      fs.mkdirSync(path.dirname(foreignMktPath), { recursive: true });
      const foreignCatalogBytes = `${JSON.stringify(
        {
          name: 'secondnature',
          plugins: [
            {
              name: 'secondnature',
              source: { source: 'local', path: './thirdparty/forked-secondnature' },
              policy: { installation: 'AVAILABLE', authentication: 'NONE' },
              category: 'Developer Tools'
            }
          ]
        },
        null,
        2
      )}\n`;
      fs.writeFileSync(foreignMktPath, foreignCatalogBytes, 'utf8');
      assert.throws(
        () => installCodexPlugin({ mode: 'repo', targetDir: foreignTarget, bundleDir: bundle.pluginDir }),
        /foreign marketplace entry/
      );
      assert.equal(fs.readFileSync(foreignMktPath, 'utf8'), foreignCatalogBytes);
      uninstallCodexPlugin({ mode: 'repo', targetDir: foreignTarget });
      assert.equal(fs.readFileSync(foreignMktPath, 'utf8'), foreignCatalogBytes);

      const preExistingCatalogTarget = path.join(temp.dir, 'preexisting-catalog');
      const preMktPath = path.join(preExistingCatalogTarget, '.agents', 'plugins', 'marketplace.json');
      fs.mkdirSync(path.dirname(preMktPath), { recursive: true });
      fs.writeFileSync(preMktPath, `${JSON.stringify({ name: 'secondnature', plugins: [] }, null, 2)}\n`, 'utf8');
      installCodexPlugin({ mode: 'repo', targetDir: preExistingCatalogTarget, bundleDir: bundle.pluginDir });
      const unPre = uninstallCodexPlugin({ mode: 'repo', targetDir: preExistingCatalogTarget });
      assert.equal(unPre.removedMarketplaceFile, false);
      assert.equal(fs.existsSync(preMktPath), true);

      const agentTarget = path.join(temp.dir, 'agents-protect');
      fs.mkdirSync(agentTarget, { recursive: true });
      installCodexPlugin({ mode: 'repo', targetDir: agentTarget, bundleDir: bundle.pluginDir, withAgents: true });
      const agentsDir = path.join(agentTarget, '.codex', 'agents');
      const specPath = path.join(agentsDir, 'secondnature-specialist.toml');
      const modifiedSpecContent = `${fs.readFileSync(specPath, 'utf8')}\n# custom user edit\n`;
      fs.writeFileSync(specPath, modifiedSpecContent, 'utf8');
      const renamedCopyPath = path.join(agentsDir, 'my-renamed-specialist.toml');
      fs.writeFileSync(renamedCopyPath, fs.readFileSync(path.join(agentsDir, 'secondnature-integrator.toml'), 'utf8'), 'utf8');

      const upgAgents = upgradeCodexPlugin({ mode: 'repo', targetDir: agentTarget, bundleDir: bundle.pluginDir });
      assert.ok(upgAgents.skippedAgents.includes('secondnature-specialist.toml'));
      assert.ok(upgAgents.agentConflicts.some((c) => c.filename === 'secondnature-specialist.toml' && c.reason === 'modified_tracked'));
      assert.equal(fs.readFileSync(specPath, 'utf8'), modifiedSpecContent);
      assert.equal(fs.existsSync(renamedCopyPath), true);

      const unAgents = uninstallCodexPlugin({ mode: 'repo', targetDir: agentTarget, withAgents: true });
      assert.equal(fs.existsSync(specPath), true);
      assert.equal(fs.readFileSync(specPath, 'utf8'), modifiedSpecContent);
      assert.equal(fs.existsSync(renamedCopyPath), true);
      assert.ok(unAgents.agentConflicts.some((c) => c.filename === 'secondnature-specialist.toml' && c.reason === 'modified_tracked'));
      assert.ok(unAgents.agentConflicts.some((c) => c.filename === 'my-renamed-specialist.toml' && c.reason === 'untracked_marker_copy'));
      assert.equal(fs.existsSync(path.join(agentsDir, 'secondnature-integrator.toml')), false);

      const fileAtAgentsTarget = path.join(temp.dir, 'file-at-agents');
      fs.mkdirSync(path.join(fileAtAgentsTarget, '.codex'), { recursive: true });
      const ordinaryAgentsFile = path.join(fileAtAgentsTarget, '.codex', 'agents');
      fs.writeFileSync(ordinaryAgentsFile, 'user-data-do-not-clobber\n', 'utf8');
      assert.throws(
        () => installCodexPlugin({ mode: 'repo', targetDir: fileAtAgentsTarget, bundleDir: bundle.pluginDir, withAgents: true }),
        /not a directory/
      );
      assert.equal(fs.readFileSync(ordinaryAgentsFile, 'utf8'), 'user-data-do-not-clobber\n');
      assert.equal(fs.existsSync(path.join(fileAtAgentsTarget, '.codex', 'plugins', 'secondnature')), false);
      assert.equal(fs.existsSync(path.join(fileAtAgentsTarget, '.agents', 'plugins', 'marketplace.json')), false);

      const brokenRuntimeTarget = path.join(temp.dir, 'broken-runtime');
      fs.mkdirSync(brokenRuntimeTarget, { recursive: true });
      installCodexPlugin({ mode: 'repo', targetDir: brokenRuntimeTarget, bundleDir: bundle.pluginDir });
      fs.unlinkSync(path.join(brokenRuntimeTarget, '.codex', 'plugins', 'secondnature', 'server', 'dist', 'engine.js'));
      fs.unlinkSync(path.join(brokenRuntimeTarget, '.codex', 'plugins', 'secondnature', 'server', 'dist', 'evidence.js'));
      const brokenDoc = runDoctor({ mode: 'repo', targetDir: brokenRuntimeTarget });
      assert.equal(brokenDoc.status, 'issues');
      assert.ok(brokenDoc.issues.some((i) => i.includes('server/dist/engine.js')));
      assert.ok(brokenDoc.issues.some((i) => i.includes('server/dist/evidence.js')));

      const recoveryTarget = path.join(temp.dir, 'recovery-only');
      const recoveryBackup = path.join(recoveryTarget, '.codex', 'plugins', '.secondnature-backup-9999-abcdef');
      fs.mkdirSync(recoveryBackup, { recursive: true });
      const recDoc = runDoctor({ mode: 'repo', targetDir: recoveryTarget });
      assert.equal(recDoc.status, 'issues');
      assert.deepEqual(recDoc.recoveryPaths, [recoveryBackup]);
      assert.ok(recDoc.checks.some((c) => c.name === 'recovery-artifacts' && !c.passed));
      assert.equal(fs.existsSync(recoveryBackup), true);

      const conflictingAlias = spawnSync(
        process.execPath,
        [cliBin, 'uninstall', '--with-agents=false', '--remove-agents=true'],
        { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } }
      );
      assert.notEqual(conflictingAlias.status, 0);
      assert.match(conflictingAlias.stderr, /Conflicting options --with-agents and --remove-agents/);

      if (process.platform !== 'win32') {
        const midSwapTarget = path.join(temp.dir, 'midswap-rollback');
        const readonlyAgentsDir = path.join(midSwapTarget, '.codex', 'agents');
        fs.mkdirSync(readonlyAgentsDir, { recursive: true });
        fs.chmodSync(readonlyAgentsDir, 0o555);
        try {
          assert.throws(() =>
            installCodexPlugin({ mode: 'repo', targetDir: midSwapTarget, bundleDir: bundle.pluginDir, withAgents: true })
          );
        } finally {
          fs.chmodSync(readonlyAgentsDir, 0o755);
        }
        assert.equal(fs.existsSync(path.join(midSwapTarget, '.codex', 'plugins')), false);
        assert.equal(fs.existsSync(path.join(midSwapTarget, '.agents', 'plugins')), false);
      }

      const symlinkMktTarget = path.join(temp.dir, 'symlink-mkt');
      const outsideMkt = path.join(temp.dir, 'outside-mkt.json');
      fs.writeFileSync(
        outsideMkt,
        JSON.stringify({ name: 'secondnature', plugins: [{ name: 'secondnature', source: { source: 'local', path: './.codex/plugins/secondnature' } }] }),
        'utf8'
      );
      fs.mkdirSync(path.join(symlinkMktTarget, '.agents', 'plugins'), { recursive: true });
      fs.symlinkSync(outsideMkt, path.join(symlinkMktTarget, '.agents', 'plugins', 'marketplace.json'));
      assert.throws(() => uninstallCodexPlugin({ mode: 'repo', targetDir: symlinkMktTarget }), /symbolic link/);
      assert.equal(fs.lstatSync(path.join(symlinkMktTarget, '.agents', 'plugins', 'marketplace.json')).isSymbolicLink(), true);

      const symlinkPluginCopy = path.join(temp.dir, 'symlink-server-bundle');
      fs.cpSync(bundle.pluginDir, symlinkPluginCopy, { recursive: true });
      const markerPath = path.join(temp.dir, 'codex-symlink-executed.txt');
      const outsideScript = path.join(temp.dir, 'outside-codex-server.js');
      fs.writeFileSync(outsideScript, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(markerPath)}, 'x');\n`, 'utf8');
      fs.unlinkSync(path.join(symlinkPluginCopy, 'server', 'dist', 'cli.js'));
      fs.symlinkSync(outsideScript, path.join(symlinkPluginCopy, 'server', 'dist', 'cli.js'));
      const symDoc = runDoctor({ pluginDir: symlinkPluginCopy });
      assert.equal(symDoc.status, 'issues');
      assert.equal(fs.existsSync(markerPath), false);
    } finally {
      temp.cleanup();
    }
  });

  it('closes all red-team Angle B Codex CLI, rollback, symlink, marketplace, agent-record, and doctor invariants', () => {
    const temp = makeTempRoot('sn-codex-redteam-b-');
    try {
      const bundleV1 = buildCodexBundle({ outputDir: path.join(temp.dir, 'b-v1'), version: '0.1.2' });
      const bundleV2 = buildCodexBundle({ outputDir: path.join(temp.dir, 'b-v2'), version: '0.2.0' });
      const cliBin = path.join(REPO_ROOT, 'packages', 'codex-plugin', 'dist', 'cli.js');

      const emptyPositional = spawnSync(process.execPath, [cliBin, ''], { encoding: 'utf8' });
      assert.notEqual(emptyPositional.status, 0);
      assert.match(emptyPositional.stderr, /Unknown command/);

      const helpFalse = spawnSync(process.execPath, [cliBin, '--help=false'], { encoding: 'utf8' });
      assert.notEqual(helpFalse.status, 0);
      assert.match(helpFalse.stderr, /Missing command/);

      const realHomeTarget = path.join(temp.dir, 'real-home-target');
      const symlinkedHome = path.join(temp.dir, 'symlinked-home');
      fs.mkdirSync(realHomeTarget, { recursive: true });
      fs.symlinkSync(realHomeTarget, symlinkedHome);
      const symHomeInstall = installCodexPlugin({
        mode: 'personal',
        targetDir: symlinkedHome,
        bundleDir: bundleV2.pluginDir
      });
      assert.equal(symHomeInstall.version, '0.2.0');
      assert.equal(runDoctor({ mode: 'personal', targetDir: symlinkedHome }).status, 'available');

      const symParentHost = path.join(temp.dir, 'sym-parent-host');
      const symParentTarget = path.join(temp.dir, 'sym-parent-real');
      fs.mkdirSync(path.join(symParentHost, '.agents'), { recursive: true });
      fs.mkdirSync(symParentTarget, { recursive: true });
      fs.symlinkSync(symParentTarget, path.join(symParentHost, '.agents', 'plugins'));
      assert.throws(
        () => installCodexPlugin({ mode: 'personal', targetDir: symParentHost, bundleDir: bundleV2.pluginDir }),
        /symbolic link/
      );
      assert.throws(
        () => uninstallCodexPlugin({ mode: 'personal', targetDir: symParentHost }),
        /symbolic link/
      );
      const symParentDoc = runDoctor({ mode: 'personal', targetDir: symParentHost });
      assert.equal(symParentDoc.status, 'issues');
      assert.ok(symParentDoc.checks.some((c) => c.name === 'path-safety' && !c.passed));

      const nestedDepSymBundle = path.join(temp.dir, 'nested-dep-sym');
      fs.cpSync(bundleV2.pluginDir, nestedDepSymBundle, { recursive: true });
      const outsideDepFile = path.join(temp.dir, 'outside-dep.js');
      fs.writeFileSync(outsideDepFile, 'export const evil = 1;\n', 'utf8');
      fs.symlinkSync(outsideDepFile, path.join(nestedDepSymBundle, 'server', 'node_modules', 'zod', 'evil.js'));
      const nestedDepDoc = runDoctor({ pluginDir: nestedDepSymBundle });
      assert.equal(nestedDepDoc.status, 'issues');
      assert.ok(nestedDepDoc.checks.some((c) => c.name === 'bundle-integrity' && !c.passed));
      assert.equal(nestedDepDoc.checks.some((c) => c.name === 'mcp-server-startup'), false);

      const cliSymBundle = path.join(temp.dir, 'cli-sym-bundle');
      fs.cpSync(bundleV2.pluginDir, cliSymBundle, { recursive: true });
      fs.unlinkSync(path.join(cliSymBundle, 'cli', 'cli.js'));
      fs.symlinkSync(outsideDepFile, path.join(cliSymBundle, 'cli', 'cli.js'));
      const cliSymDoc = runDoctor({ pluginDir: cliSymBundle });
      assert.equal(cliSymDoc.status, 'issues');
      assert.ok(cliSymDoc.checks.some((c) => c.name === 'bundle-cli' && !c.passed));

      const badMcpBundle = path.join(temp.dir, 'bad-mcp-bundle');
      fs.cpSync(bundleV2.pluginDir, badMcpBundle, { recursive: true });
      const mcpCfgPath = path.join(badMcpBundle, 'mcp.json');
      const mcpCfg = JSON.parse(fs.readFileSync(mcpCfgPath, 'utf8')) as {
        mcpServers: { secondnature: { args: string[] } };
      };
      mcpCfg.mcpServers.secondnature.args = ['${PLUGIN_ROOT}/server/dist/cli.js', '--extra'];
      fs.writeFileSync(mcpCfgPath, `${JSON.stringify(mcpCfg, null, 2)}\n`, 'utf8');
      const badMcpDoc = runDoctor({ pluginDir: badMcpBundle });
      assert.equal(badMcpDoc.status, 'issues');
      assert.ok(badMcpDoc.checks.some((c) => c.name === 'mcp-config' && !c.passed));
      assert.equal(badMcpDoc.checks.some((c) => c.name === 'mcp-server-startup'), false);

      const emptyForeignTarget = path.join(temp.dir, 'empty-foreign-catalog');
      const emptyForeignMkt = path.join(emptyForeignTarget, '.agents', 'plugins', 'marketplace.json');
      fs.mkdirSync(path.dirname(emptyForeignMkt), { recursive: true });
      fs.writeFileSync(emptyForeignMkt, `${JSON.stringify({ name: 'company-catalog', plugins: [] }, null, 2)}\n`, 'utf8');
      assert.throws(
        () =>
          installCodexPlugin({
            mode: 'repo',
            targetDir: emptyForeignTarget,
            bundleDir: bundleV2.pluginDir,
            marketplaceName: 'secondnature'
          }),
        /uses marketplace name "company-catalog"/
      );

      const customDisplayTarget = path.join(temp.dir, 'custom-display-catalog');
      fs.mkdirSync(customDisplayTarget, { recursive: true });
      const customDispInstall = installCodexPlugin({
        mode: 'repo',
        targetDir: customDisplayTarget,
        bundleDir: bundleV2.pluginDir
      });
      const customDispCatalog = JSON.parse(fs.readFileSync(customDispInstall.marketplacePath, 'utf8')) as {
        interface: { displayName: string };
      };
      customDispCatalog.interface.displayName = 'My Custom Team Name';
      fs.writeFileSync(customDispInstall.marketplacePath, `${JSON.stringify(customDispCatalog, null, 2)}\n`, 'utf8');
      const customDispUn = uninstallCodexPlugin({ mode: 'repo', targetDir: customDisplayTarget });
      assert.equal(customDispUn.removedMarketplaceFile, false);
      assert.equal(fs.existsSync(customDispInstall.marketplacePath), true);

      const dupMktTarget = path.join(temp.dir, 'dup-mkt-target');
      fs.mkdirSync(dupMktTarget, { recursive: true });
      const dupInstall = installCodexPlugin({
        mode: 'repo',
        targetDir: dupMktTarget,
        bundleDir: bundleV2.pluginDir
      });
      const dupCatalog = JSON.parse(fs.readFileSync(dupInstall.marketplacePath, 'utf8')) as {
        plugins: unknown[];
      };
      dupCatalog.plugins.push({
        name: 'secondnature',
        source: { source: 'local', path: './thirdparty/other' },
        policy: { installation: 'AVAILABLE', authentication: 'NONE' },
        category: 'Developer Tools'
      });
      fs.writeFileSync(dupInstall.marketplacePath, `${JSON.stringify(dupCatalog, null, 2)}\n`, 'utf8');
      const dupDoc = runDoctor({ mode: 'repo', targetDir: dupMktTarget });
      assert.equal(dupDoc.status, 'issues');
      assert.ok(dupDoc.issues.some((i) => i.includes('duplicate')));
      const dupUn = uninstallCodexPlugin({ mode: 'repo', targetDir: dupMktTarget });
      assert.equal(dupUn.removedMarketplaceFile, false);
      const afterDupCatalog = JSON.parse(fs.readFileSync(dupInstall.marketplacePath, 'utf8')) as {
        plugins: Array<{ source: { path: string } }>;
      };
      assert.equal(afterDupCatalog.plugins.length, 1);
      assert.equal(afterDupCatalog.plugins[0]?.source.path, './thirdparty/other');

      const brokenSymMktTarget = path.join(temp.dir, 'broken-sym-mkt');
      fs.mkdirSync(path.join(brokenSymMktTarget, '.agents', 'plugins'), { recursive: true });
      fs.symlinkSync(
        path.join(temp.dir, 'does-not-exist-target.json'),
        path.join(brokenSymMktTarget, '.agents', 'plugins', 'marketplace.json')
      );
      const brokenSymMktDoc = runDoctor({ mode: 'repo', targetDir: brokenSymMktTarget });
      assert.equal(brokenSymMktDoc.status, 'issues');
      assert.ok(brokenSymMktDoc.checks.some((c) => c.name === 'marketplace-catalog' && !c.passed));

      const customPersonalTarget = path.join(temp.dir, 'custom-personal-no-record');
      const customPersonalPlugin = path.join(customPersonalTarget, '.agents', 'plugins', 'secondnature');
      fs.cpSync(bundleV1.pluginDir, customPersonalPlugin, { recursive: true });
      const repoUnAtCustomPersonal = uninstallCodexPlugin({ mode: 'repo', targetDir: customPersonalTarget });
      assert.equal(repoUnAtCustomPersonal.removedPlugin, false);
      assert.equal(fs.existsSync(customPersonalPlugin), true);

      const badAgentsRecTarget = path.join(temp.dir, 'bad-agents-rec');
      fs.mkdirSync(badAgentsRecTarget, { recursive: true });
      const badRecInstall = installCodexPlugin({
        mode: 'repo',
        targetDir: badAgentsRecTarget,
        bundleDir: bundleV2.pluginDir
      });
      const badRecPath = path.join(badRecInstall.pluginDir, '.secondnature-install.json');
      const badRecObj = JSON.parse(fs.readFileSync(badRecPath, 'utf8')) as Record<string, unknown>;
      badRecObj.installedAgents = [{ filename: '../escape.toml', roleId: 'x', sha256: 'not-a-sha' }];
      fs.writeFileSync(badRecPath, `${JSON.stringify(badRecObj, null, 2)}\n`, 'utf8');
      assert.throws(
        () => uninstallCodexPlugin({ mode: 'repo', targetDir: badAgentsRecTarget }),
        /malformed/i
      );

      const conflictMsgTarget = path.join(temp.dir, 'conflict-msg-target');
      fs.mkdirSync(conflictMsgTarget, { recursive: true });
      installCodexPlugin({
        mode: 'repo',
        targetDir: conflictMsgTarget,
        bundleDir: bundleV2.pluginDir,
        withAgents: true
      });
      const editedAgentPath = path.join(conflictMsgTarget, '.codex', 'agents', 'secondnature-specialist.toml');
      fs.writeFileSync(editedAgentPath, `${fs.readFileSync(editedAgentPath, 'utf8')}\n# edited\n`, 'utf8');
      const conflictUn = uninstallCodexPlugin({
        mode: 'repo',
        targetDir: conflictMsgTarget,
        withAgents: true
      });
      const conflictEntry = conflictUn.agentConflicts.find((c) => c.filename === 'secondnature-specialist.toml');
      assert.ok(conflictEntry);
      assert.ok(conflictEntry.detail.includes(editedAgentPath));
      assert.equal(conflictEntry.detail.includes('Re-run with --with-agents --force'), false);

      if (process.platform !== 'win32') {
        const postCommitTarget = path.join(temp.dir, 'post-commit-cleanup');
        fs.mkdirSync(postCommitTarget, { recursive: true });
        const v1Installed = installCodexPlugin({
          mode: 'repo',
          targetDir: postCommitTarget,
          bundleDir: bundleV1.pluginDir
        });
        const lockedServerDir = path.join(v1Installed.pluginDir, 'server');
        fs.chmodSync(lockedServerDir, 0o555);
        try {
          const upgraded = upgradeCodexPlugin({
            mode: 'repo',
            targetDir: postCommitTarget,
            bundleDir: bundleV2.pluginDir
          });
          assert.equal(upgraded.version, '0.2.0');
          const installedManifest = JSON.parse(
            fs.readFileSync(path.join(upgraded.pluginDir, 'plugin.json'), 'utf8')
          ) as { version: string };
          assert.equal(installedManifest.version, '0.2.0');
        } finally {
          const pluginsParent = path.dirname(v1Installed.pluginDir);
          for (const entry of fs.readdirSync(pluginsParent)) {
            if (entry.startsWith('.secondnature-backup-')) {
              const stuckServer = path.join(pluginsParent, entry, 'server');
              if (fs.existsSync(stuckServer)) {
                fs.chmodSync(stuckServer, 0o755);
              }
              fs.rmSync(path.join(pluginsParent, entry), { recursive: true, force: true });
            }
          }
        }

        const txUninstallTarget = path.join(temp.dir, 'tx-uninstall-rollback');
        fs.mkdirSync(txUninstallTarget, { recursive: true });
        const txInstalled = installCodexPlugin({
          mode: 'repo',
          targetDir: txUninstallTarget,
          bundleDir: bundleV2.pluginDir,
          withAgents: true
        });
        const mktBefore = fs.readFileSync(txInstalled.marketplacePath, 'utf8');
        const txAgentsDir = path.join(txUninstallTarget, '.codex', 'agents');
        fs.chmodSync(txAgentsDir, 0o555);
        try {
          assert.throws(() =>
            uninstallCodexPlugin({
              mode: 'repo',
              targetDir: txUninstallTarget,
              withAgents: true
            })
          );
        } finally {
          fs.chmodSync(txAgentsDir, 0o755);
        }
        assert.equal(fs.existsSync(txInstalled.pluginDir), true);
        assert.equal(fs.readFileSync(txInstalled.marketplacePath, 'utf8'), mktBefore);
        assert.equal(runDoctor({ mode: 'repo', targetDir: txUninstallTarget }).status, 'available');
      }

      const unownedAbsentHome = path.join(temp.dir, 'unowned-absent-home');
      const unownedMktPath = path.join(unownedAbsentHome, '.agents', 'plugins', 'marketplace.json');
      fs.mkdirSync(path.dirname(unownedMktPath), { recursive: true });
      const unownedForeignMkt = `${JSON.stringify(
        {
          name: 'custom-org',
          plugins: [
            { name: 'secondnature', source: { source: 'local', path: './.agents/plugins/secondnature' } },
            { name: 'other-plugin', source: { source: 'local', path: './.agents/plugins/other-plugin' } }
          ]
        },
        null,
        2
      )}\n`;
      fs.writeFileSync(unownedMktPath, unownedForeignMkt, 'utf8');
      const unownedUn = uninstallCodexPlugin({ mode: 'personal', targetDir: unownedAbsentHome });
      assert.equal(unownedUn.removedPlugin, false);
      assert.equal(unownedUn.updatedMarketplace, false);
      assert.equal(unownedUn.removedMarketplaceFile, false);
      assert.equal(fs.readFileSync(unownedMktPath, 'utf8'), unownedForeignMkt);

      const renameHome = path.join(temp.dir, 'rename-mkt-home');
      fs.mkdirSync(renameHome, { recursive: true });
      installCodexPlugin({
        mode: 'personal',
        targetDir: renameHome,
        bundleDir: bundleV1.pluginDir,
        marketplaceName: 'team-alpha'
      });
      upgradeCodexPlugin({
        mode: 'personal',
        targetDir: renameHome,
        bundleDir: bundleV2.pluginDir,
        marketplaceName: 'team-beta'
      });
      const renamedCatalog = JSON.parse(
        fs.readFileSync(path.join(renameHome, '.agents', 'plugins', 'marketplace.json'), 'utf8')
      ) as { name: string; interface: { displayName: string } };
      assert.equal(renamedCatalog.name, 'team-beta');
      assert.equal(renamedCatalog.interface.displayName, 'Secondnature (team-beta)');
      const renameUn = uninstallCodexPlugin({ mode: 'personal', targetDir: renameHome });
      assert.equal(renameUn.removedPlugin, true);
      assert.equal(renameUn.removedMarketplaceFile, true);
      assert.equal(fs.existsSync(path.join(renameHome, '.agents', 'plugins', 'marketplace.json')), false);

      const preexistingForeignHome = path.join(temp.dir, 'preexisting-no-rename');
      const preexistingMktPath = path.join(preexistingForeignHome, '.agents', 'plugins', 'marketplace.json');
      fs.mkdirSync(path.dirname(preexistingMktPath), { recursive: true });
      fs.writeFileSync(preexistingMktPath, `${JSON.stringify({ name: 'org-empty', plugins: [] }, null, 2)}\n`, 'utf8');
      installCodexPlugin({ mode: 'personal', targetDir: preexistingForeignHome, bundleDir: bundleV1.pluginDir });
      assert.throws(
        () =>
          upgradeCodexPlugin({
            mode: 'personal',
            targetDir: preexistingForeignHome,
            bundleDir: bundleV2.pluginDir,
            marketplaceName: 'hijacked-name'
          }),
        /uses marketplace name "org-empty"/
      );
    } finally {
      temp.cleanup();
    }
  });

  it('distinguishes local installation checks from Codex runtime MCP approval policy and warns on unconfigured approval_policy="never"', () => {
    const temp = makeTempRoot('sn-approval-policy-');
    try {
      const built = buildCodexBundle({ outputDir: path.join(temp.dir, 'bundle') });
      const personalHome = path.join(temp.dir, 'home');
      fs.mkdirSync(personalHome, { recursive: true });
      installCodexPlugin({ mode: 'personal', targetDir: personalHome, bundleDir: built.pluginDir });

      const cleanDoc = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(cleanDoc.status, 'available');
      assert.equal(cleanDoc.runtimePermission?.verifiedByDoctor, false);
      assert.equal(cleanDoc.runtimePermission?.state, 'unverified_host_runtime');
      assert.equal(cleanDoc.warnings, undefined);
      const startupCheck = cleanDoc.checks.find((c) => c.name === 'mcp-server-startup');
      assert.ok(startupCheck?.passed);
      assert.match(startupCheck?.detail ?? '', /does not verify Codex runtime MCP approval policy/i);
      assert.equal(fs.existsSync(path.join(personalHome, '.codex', 'config.toml')), false);

      const configPath = path.join(personalHome, '.codex', 'config.toml');
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      const blockedConfig = [
        'approval_policy = "never"',
        '',
        '[plugins."secondnature@secondnature"]',
        'enabled = true',
        ''
      ].join('\n');
      fs.writeFileSync(configPath, blockedConfig, 'utf8');

      const blockedDoc = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(blockedDoc.status, 'available');
      assert.equal(blockedDoc.runtimePermission?.verifiedByDoctor, false);
      assert.equal(blockedDoc.runtimePermission?.state, 'blocked_by_config_never');
      assert.equal(blockedDoc.runtimePermission?.configPath, configPath);
      assert.equal(blockedDoc.warnings?.length, 1);
      assert.match(blockedDoc.warnings?.[0] ?? '', /approval_policy="never"/);
      assert.match(blockedDoc.warnings?.[0] ?? '', /default_tools_approval_mode = "approve"/);
      assert.match(blockedDoc.warnings?.[0] ?? '', /plugins\."secondnature@secondnature"\.mcp_servers\.secondnature/);
      assert.equal(fs.readFileSync(configPath, 'utf8'), blockedConfig);

      const cliBin = path.join(built.pluginDir, 'cli', 'cli.js');
      const humanOut = execFileSync(
        process.execPath,
        [cliBin, 'doctor', '--mode', 'personal', '--target-dir', personalHome],
        { encoding: 'utf8' }
      );
      assert.match(humanOut, /Runtime permissions: not verified by doctor \(blocked_by_config_never\)/);
      assert.match(humanOut, /Warnings:/);

      const approvedConfig = [
        'approval_policy = "never"',
        '',
        '[plugins."secondnature@secondnature"]',
        'enabled = true',
        '',
        '[plugins."secondnature@secondnature".mcp_servers.secondnature]',
        'default_tools_approval_mode = "approve"',
        ''
      ].join('\n');
      fs.writeFileSync(configPath, approvedConfig, 'utf8');

      const configuredDoc = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(configuredDoc.status, 'available');
      assert.equal(configuredDoc.runtimePermission?.verifiedByDoctor, false);
      assert.equal(configuredDoc.runtimePermission?.state, 'configured_in_toml');
      assert.equal(configuredDoc.warnings, undefined);

      const interactiveConfig = 'approval_policy = "on-request"\n';
      fs.writeFileSync(configPath, interactiveConfig, 'utf8');
      const interactiveDoc = runDoctor({ mode: 'personal', targetDir: personalHome });
      assert.equal(interactiveDoc.status, 'available');
      assert.equal(interactiveDoc.runtimePermission?.state, 'unverified_host_runtime');
      assert.equal(interactiveDoc.warnings, undefined);
    } finally {
      temp.cleanup();
    }
  });

  it('checks approval coverage for the installed marketplace and exact Secondnature server', () => {
    const temp = makeTempRoot('sn-approval-scope-');
    try {
      const built = buildCodexBundle({ outputDir: path.join(temp.dir, 'bundle') });
      const targetDir = path.join(temp.dir, 'home');
      installCodexPlugin({ mode: 'personal', targetDir, bundleDir: built.pluginDir, marketplaceName: 'team.dev' });
      const configPath = path.join(targetDir, '.codex', 'config.toml');
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      const inspect = (settings: string) => {
        fs.writeFileSync(configPath, `approval_policy = 'never'\n${settings}\n`, 'utf8');
        const report = runDoctor({ mode: 'personal', targetDir });
        assert.equal(report.status, 'available');
        assert.equal(report.runtimePermission?.verifiedByDoctor, false);
        return report;
      };

      const server = 'plugins."secondnature@team.dev".mcp_servers.secondnature';
      const approve = 'default_tools_approval_mode = "approve"';
      const toolApprovals = EXPECTED_TOOLS
        .filter((name) => !['sn_delivery_receipt', 'sn_project_status'].includes(name) && !EXPECTED_ADDITIVE_TOOLS.has(name))
        .map((name) => `tools.${name}.approval_mode = "approve"`);
      for (const settings of [
        `[plugins."secondnature@secondnature".mcp_servers.secondnature]\n${approve}`,
        `[plugins."other-secondnature@team.dev".mcp_servers.secondnature]\n${approve}`,
        `[plugins."secondnature@team.dev".mcp_servers.other]\n${approve}`,
        `[${server}.tools.sn_project_reset]\napproval_mode = "approve"`,
        `[${server}]\n${toolApprovals.slice(1).join('\n')}\ntools.sn_project_status.approval_mode = "approve"`,
        `[mcp_servers.secondnature]\n${approve}\ntools.sn_project_reset = { approval_mode = "prompt" }`,
        `[${server}]\n${approve}\ntools = { sn_project_reset = { approval_mode = "approve" }, sn_verify_delivery = { approval_mode = "prompt" } }`,
        `[${server}]\n${approve}\n[${server}.tools.sn_verify_delivery]\napproval_mode = "prompt"`
      ]) {
        const report = inspect(settings);
        assert.equal(report.runtimePermission?.state, 'blocked_by_config_never', settings);
        assert.ok(report.warnings?.[0]?.includes(`[${server}]`), settings);
      }

      for (const settings of [
        "[plugins.'secondnature@team.dev'.mcp_servers.secondnature]\ndefault_tools_approval_mode = 'approve'",
        `[${server}]\n${toolApprovals.join('\n')}`,
        `[${server}]\n${approve}\ntools = {}`,
        `[${server}]\n${approve}\ntools = { sn_project_reset = { approval_mode = "approve" } }`,
        `[mcp_servers.secondnature]\n${approve}`
      ]) {
        const report = inspect(settings);
        assert.equal(report.runtimePermission?.state, 'configured_in_toml', settings);
        assert.equal(report.warnings, undefined);
      }
    } finally {
      temp.cleanup();
    }
  });

  it('routes personal agent TOMLs to CODEX_HOME, warns on stale local marketplaces, and flags downgrades', () => {
    const temp = makeTempRoot('sn-codex-s1-9-');
    const prevCodexHome = process.env.CODEX_HOME;
    const prevHome = process.env.HOME;
    try {
      const fakeHome = path.join(temp.dir, 'home');
      const customCodexHome = path.join(temp.dir, 'custom-codex');
      const bundleOut = path.join(temp.dir, 'bundle');
      const downgradeBundleOut = path.join(temp.dir, 'bundle-old');
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(customCodexHome, { recursive: true });
      process.env.HOME = fakeHome;
      process.env.CODEX_HOME = customCodexHome;

      const built = buildCodexBundle({ outputDir: bundleOut });
      const installed = installCodexPlugin({
        mode: 'personal',
        bundleDir: built.pluginDir,
        withAgents: true
      });
      assert.equal(installed.installedAgents.length, 14);
      assert.equal(fs.existsSync(path.join(customCodexHome, 'agents')), true);
      assert.equal(fs.readdirSync(path.join(customCodexHome, 'agents')).filter((n) => n.endsWith('.toml')).length, 14);
      assert.equal(fs.existsSync(path.join(fakeHome, '.codex', 'agents')), false);

      const deletedRepo = path.join(temp.dir, 'deleted-repo');
      fs.mkdirSync(deletedRepo, { recursive: true });
      fs.writeFileSync(
        path.join(customCodexHome, 'config.toml'),
        `[marketplaces.stale-repo]\nsource_type = "local"\nsource = "${deletedRepo}"\n`,
        'utf8'
      );

      const doctor = runDoctor({ mode: 'personal' });
      assert.equal(doctor.status, 'available');
      assert.equal(doctor.effectiveCodexHome, customCodexHome);
      assert.equal(doctor.agentsDir, path.join(customCodexHome, 'agents'));
      assert.ok(doctor.checks.some((c) => c.name === 'agent-roles-dir' && c.passed));
      assert.ok(doctor.warnings?.some((w) => w.includes('codex plugin marketplace remove stale-repo')));

      const builtOld = buildCodexBundle({ outputDir: downgradeBundleOut });
      for (const relManifest of ['plugin.json', path.join('.codex-plugin', 'plugin.json')]) {
        const manifestPath = path.join(builtOld.pluginDir, relManifest);
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version: string };
        manifest.version = '0.1.0';
        fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      }

      const downgraded = upgradeCodexPlugin({
        mode: 'personal',
        bundleDir: builtOld.pluginDir,
        withAgents: true
      });
      assert.equal(downgraded.versionChange, 'downgrade');
      assert.ok(downgraded.warnings?.some((w) => w.includes('downgrade')));
    } finally {
      if (prevCodexHome === undefined) {
        delete process.env.CODEX_HOME;
      } else {
        process.env.CODEX_HOME = prevCodexHome;
      }
      if (prevHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = prevHome;
      }
      temp.cleanup();
    }
  });
});
