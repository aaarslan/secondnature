# Secondnature for Local Codex

Build maintainable, professional-grade software in **one conversation inside local Codex** (ChatGPT desktop app), with zero external publisher service, zero extra subscription, and zero separate inference key.

This package builds a **self-contained, MIT-licensed, forkable local Codex plugin bundle** containing:

- Portable root `plugin.json` (Agent Plugins 1.0.0 schema with `extensions.com.openai.interface`) plus `.codex-plugin/plugin.json` compatibility fallback.
- `mcp.json` launching the bundled local `secondnature-core` stdio MCP server (`node ${PLUGIN_ROOT}/server/dist/cli.js`) with all 12 `sn_*` state and guardrail tools.
- Five progressive-disclosure skills in `skills/` (`secondnature`, `secondnature-research`, `secondnature-design`, `secondnature-review`, `secondnature-optimize`) with all roles, rubrics, and templates staged under `skills/secondnature/references/`.
- Optional `.codex/agents/secondnature-*.toml` subagent role templates staged under `agent-templates/` — **never installed silently**.

## Prerequisites

- **Node.js >= 22.0.0** (pure ESM, zero native C++ addons)
- Local **Codex** in the ChatGPT desktop app (for local plugin marketplaces, stdio MCP execution, and desktop browser visual previews)

## Build the Self-Contained Bundle

From the repository root:

```bash
npm run package:codex
```

This compiles `@secondnature/core` and `@secondnature/codex-plugin`, assembles the self-contained plugin at `packages/codex-plugin/dist/bundle/secondnature/`, generates the local marketplace catalog at `packages/codex-plugin/dist/bundle/.agents/plugins/marketplace.json`, and validates every manifest, MCP entrypoint, skill frontmatter, and relative link.

## Install Locally in Codex

You can install Secondnature into either your **personal marketplace** (available across all local projects) or a **repository marketplace** (scoped to one project). Both modes preserve existing unrelated plugins in `marketplace.json`.

### Option A: Personal Marketplace (All Your Projects)

```bash
node packages/codex-plugin/dist/cli.js install --mode personal
```

Pass `--marketplace-name <name>` (default: `secondnature-local`) when installing side by side with an existing marketplace (such as a previous `secondnature-local` install) so catalog names do not collide. The chosen name is persisted in `.secondnature-install.json` for future `upgrade`, `doctor`, and `uninstall` runs.

What this writes:
- `~/.agents/plugins/secondnature/` — self-contained plugin bundle
- `~/.agents/plugins/marketplace.json` — adds or updates the `secondnature` entry while preserving all other entries

Activate in Codex CLI (personal marketplaces are auto-discovered from `~/.agents/plugins/marketplace.json`):

```bash
codex plugin add secondnature@secondnature-local
```

### Option B: Repository Marketplace (One Project)

```bash
node packages/codex-plugin/dist/cli.js install --mode repo --target-dir /path/to/your-repo --marketplace-name my-repo-secondnature
```

What this writes:
- `<repo>/.agents/plugins/secondnature/` — self-contained plugin bundle
- `<repo>/.agents/plugins/marketplace.json` — adds or updates the `secondnature` entry while preserving all other entries

Activate in Codex CLI (repo marketplaces are not auto-discovered and must be registered explicitly):

```bash
codex plugin marketplace add /path/to/your-repo
codex plugin add secondnature@my-repo-secondnature
```

### Option C: Optional Custom Subagent Templates

Secondnature never modifies `.codex/agents/` silently. If you want Codex custom subagent definitions (`secondnature-*.toml`, tagging research, planning, QA, and review roles with `sandbox_mode = "read-only"` — note that under `codex-cli 0.177.4` `workspace-write`, read-only subagent sandboxing is prompt-enforced rather than OS-enforced by the host) installed alongside the plugin, opt in explicitly:

```bash
node packages/codex-plugin/dist/cli.js install --mode personal --with-agents
```

If an unrelated non-Secondnature `.toml` file already exists at a target filename, the installer backs off safely without overwriting it unless you explicitly pass `--force`.

### Activating and Refreshing in Codex

In verified `codex-cli 0.177.4`, Codex exposes `codex plugin marketplace add|list|upgrade|remove` and `codex plugin add|list|remove`:

- **Personal mode:** `~/.agents/plugins/marketplace.json` is auto-discovered; activate with `codex plugin add secondnature@<marketplace-name>`.
- **Repo mode or standalone bundle:** Register the directory first with `codex plugin marketplace add <repo-or-bundle-dir>`, then activate with `codex plugin add secondnature@<marketplace-name>`.
- **ChatGPT / Codex desktop app:** Restart or refresh your local plugin picker after activating.

## Verify, Upgrade, and Uninstall

### Check Installation Health (`doctor`)

```bash
node packages/codex-plugin/dist/cli.js doctor --mode personal
```

For a repository install or standalone bundle inspection:

```bash
node packages/codex-plugin/dist/cli.js doctor --mode repo --target-dir /path/to/your-repo
node packages/codex-plugin/dist/cli.js doctor --plugin-dir packages/codex-plugin/dist/bundle/secondnature
```

`doctor` reports `available`, `unavailable`, or `issues`, checking the Node.js runtime, `plugin.json`, `.codex-plugin/plugin.json`, `mcp.json`, bundled `secondnature-core` entrypoint and runtime modules, skills, references, every relative markdown link, optional TOML templates, portable paths, and marketplace registration.

### Upgrade Without Losing Project State

```bash
npm run package:codex
node packages/codex-plugin/dist/cli.js upgrade --mode personal
```

`upgrade` atomically replaces only Secondnature-owned plugin files, preserves the persisted `marketplaceName` and all unrelated marketplace entries, upgrades only Secondnature-owned agent templates (if installed), and **never touches** your private project records (`~/.local/share/secondnature/` or `$SECONDNATURE_DATA_DIR`) or any `SECONDNATURE.md` file.

Because Codex caches installed plugins by version under `$CODEX_HOME/plugins/cache/`, refresh cached runtime files after an in-place `upgrade` (or bump the plugin version before re-adding):

```bash
codex plugin remove secondnature@<marketplace-name> && codex plugin add secondnature@<marketplace-name>
```

### Uninstall Cleanly

```bash
node packages/codex-plugin/dist/cli.js uninstall --mode personal
```

Pass `--with-agents` (or `--remove-agents`) if you also want Secondnature-owned `.codex/agents/secondnature-*.toml` files removed. Uninstalling **strictly preserves** unrelated marketplace entries, unrelated custom agents, your `SECONDNATURE.md`, and all private project records (`brief.md`, `decisions.md`, `plan.md`, `tasks.json`).

## Customizing with `SECONDNATURE.md`

Secondnature works out of the box with strong engineering defaults. To tailor code craft, workflow rules, visual targets, or structural bounds for a project (or globally), copy the template from `skills/secondnature/references/templates/SECONDNATURE.md` (or `packages/methodology/templates/SECONDNATURE.md`) to:

- `<your-project>/SECONDNATURE.md` (project-specific overrides), or
- `~/.config/secondnature/SECONDNATURE.md` (user-level defaults)

Precedence order:
1. Host and OS permissions
2. Explicit user request and approved requirements
3. Structural safety bounds
4. `SECONDNATURE.md` preferences
5. Built-in defaults

A `SECONDNATURE.md` file can customize conventions and rigor, but it can never grant missing host permissions, waive an approved requirement, or mark an unperformed check complete.

## Forking and Rebuilding Independently

Secondnature requires zero original-publisher infrastructure:

1. Fork or clone the repository.
2. Customize roles, rubrics, templates, or skills under `packages/methodology/`, or adjust engine behavior in `packages/core/`.
3. Rebuild and verify locally:
   ```bash
   npm run typecheck
   npm run package:codex
   npm test
   ```
4. Install your fork directly into your personal or team repository marketplace with `install` or `upgrade`.

## Honest Host Boundary Disclosure

Secondnature separates what it enforces deterministically from what Codex and your OS enforce:

- **Enforced locally by `secondnature-core` (deterministic):**
  - Verbatim user request capture and requirement-to-ticket traceability across 4 private records (`brief.md`, `decisions.md`, `plan.md`, `tasks.json`) stored outside your git tree (`~/.local/share/secondnature/projects/<repo-id>/` or `$SECONDNATURE_DATA_DIR`)
  - Revision-bound proposal approval (`proposalHash`) required before implementation tickets can be claimed
  - Sealed Planner A / Planner B slots unlocked only on critic finalization
  - Structural bounds: concurrent worker cap (default 3), nesting depth cap (default 2), max 2 correction attempts per issue with duplicate-failure stop, project-wide reopen cap (default 6), disjoint file ownership locks, author != reviewer QA enforcement, and workspace disk growth checks
  - Automated static comment and bloat scanning on delivery verification
- **Enforced by Codex / your operating system (host-owned):**
  - OS sandboxing, filesystem/network/command approval prompts, and subagent execution isolation
  - Model availability, account usage allowances, quotas, and billing settings (Secondnature never enables overages, provisions paid services, or changes billing)
  - Desktop browser surface for interactive previews and running-app Visual UX/UI inspection (in headless/terminal environments without a graphical inspection surface, visual QA stays explicitly marked `UNVERIFIED_VISUAL`)
- **Verified `codex-cli 0.177.4` host boundaries:**
  - Under a `workspace-write` parent session, custom `.codex/agents/*.toml` `sandbox_mode = "read-only"` settings are not OS-enforced by the host (read-only roles are prompt-enforced and backed by workspace diff inspection).
  - Blind Planner A/B isolation relies on sealed `$PLUGIN_DATA` storage (`sn_plan_submit`) plus strict metadata-only planner replies (`{ "slot": "A"|"B", "briefHash": "...", "sealed": true }`) and forbidding `list_agents` / `send_message`, because `collaboration.list_agents` exposes a finished subagent's final reply verbatim in `agent_status.completed`.
  - With Secondnature's explicit MCP tool annotations (`destructiveHint: false`, `openWorldHint: false`), `sn_*` MCP tools execute directly under `codex exec -s workspace-write -c 'approval_policy="never"'` without `--approve-for-me`.
  - When running non-interactive `codex exec` with `--approve-for-me`, do **not** combine `--approve-for-me` with `-s workspace-write` (Codex rejects passing both flags together because `--approve-for-me` automatically selects `workspace-write`).

Bundle installation, MCP execution, skill discovery, and subagent behavior have been verified live on `codex-cli 0.177.4`; ChatGPT desktop UI visual qualification is tracked separately.
