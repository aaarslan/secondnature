<p align="center">
  <img src="assets/secondnature-banner.jpg" alt="Secondnature — Make great software second nature." width="100%">
</p>

<p align="center">
  <strong>Make great software second nature.</strong> · <a href="https://secondnature.dev">secondnature.dev</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-15803D?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-0F172A?style=flat-square" alt="Node.js >= 22">
  <img src="https://img.shields.io/badge/Codex_Plugin-Ready-15803D?style=flat-square" alt="Codex Plugin Ready">
  <img src="https://img.shields.io/badge/Antigravity_App-Ready-15803D?style=flat-square" alt="Antigravity App Ready">
</p>

**Secondnature** turns the AI coding assistant you already use into a disciplined software team — inside **one conversation, in one host, with zero context rot**. Bring an idea and Secondnature runs primary-source research, blind competing architecture plans, an isolated interactive preview with exact-hash approval, clean zero-comment implementation, independent QA, end-of-phase high-value testing, two independent final reviews, and live running-app visual inspection. Free, MIT-licensed, and forkable, with no Secondnature cloud service, no extra subscription, and no separate API key.

---

## Why Secondnature

Most AI coding sessions jump straight into code, drift from the original request, bloat the repo with narrating comments and brittle mock tests, and call a half-wired prototype "done." Secondnature replaces prompt-only guesswork with deterministic local guardrails (`secondnature-core`) and explicit engineering gates:

| Typical AI Session | Secondnature |
| --- | --- |
| Starts editing files on the first vague prompt | **Interactive preview + exact-hash approval before coding** — UI work ships an isolated, clickable preview (non-UI ships a concrete I/O + failure demo) locked to a SHA-256 `proposalHash`. Implementation tickets cannot be claimed until you explicitly approve that exact revision. |
| Single tunnel-vision plan | **Blind dual planning + independent Critic** — Planner A (simplicity & maintainability) and Planner B (product experience & extensibility) submit to sealed storage without seeing each other; a third-party Critic compares both across 8 criteria before anything is selected. |
| Cluttered code full of narrating comments | **Zero code comments by default** — deterministic diff-only scanning on pre-existing tracked files (full scan on new files, accurate across JSX, CSS, shell, and HTML) fails delivery on newly introduced stray comments while preserving legacy repo comments and mandatory legal/compiler directives unless overridden in `SECONDNATURE.md`. |
| Premature per-ticket unit tests that rot and stall builds | **Deferred end-of-phase high-value tests** — specialists build clean, settled interfaces first; once integrated, an independent tester authors real E2E journeys, boundary integration tests, failure/recovery checks, and focused regressions. |
| Model rubber-stamps its own diff | **Independent QA + two verbatim final reviews** — `author != reviewer` is enforced on every ticket, followed by two isolated final reviewers running verbatim **Maintainer PR Review** and **Evidence-Based Edge-Case Discovery** prompts. |
| Generic AI templates, broken states, or sterile boxes | **Live Visual UX/UI Inspection + AI Slop Audit** — inspects the actual running build against a 7-dimension rubric, the Shipped Product Test, and a 7-point AI Slop Audit across viewports, keyboard navigation, and light/dark themes. |
| Context rot and markdown sprawl inside your repo | **Private 4-record anti-drift memory outside git** — `brief.md`, `decisions.md`, `plan.md`, and `tasks.json` live outside your repository so your git tree stays clean and every requirement traces to the delivered revision. |

---

## How It Works

Heavy research, planning, implementation, QA, testing, review, and visual inspection run in clean subagent contexts. Your main conversation stays concise, plain-language, and free of raw log dumps.

```mermaid
flowchart LR
    A["1. Intake & Research"] --> B["2. Clarify & Freeze Brief"]
    B --> C["3. Blind Plans A & B + Critic"]
    C --> D["4. Ticket DAG & Live Preview"]
    D --> E{"5. Approve proposalHash"}
    E -- "Revise slice" --> D
    E -- "Approved" --> F["6. Clean Build + Ticket QA"]
    F --> G["7. Integrate & End-of-Phase Tests"]
    G --> H["8. Batched Verification Wave (Reviews A+B & Visual QA)"]
    H -- "Targeted / Full Reopen" --> F
    H --> I["9. VERIFIED Delivery"]
```

| Stage | What Happens | Deterministic Gate (`secondnature-core`) |
| --- | --- | --- |
| **Intake & Research** | Preserves your verbatim request, loads `SECONDNATURE.md`, snapshots git/disk baseline, and audits repo conventions & primary docs read-only. | `sn_project_init`, `sn_record_research`, `sn_update_brief` |
| **Dual Plans & Critic** | Two blind planners submit competing designs for the frozen `briefHash`; an independent Critic unlocks and evaluates both. | `sn_plan_submit`, `sn_plan_finalize` |
| **Compact Preview & Approval** | Right-sized dependency ticket graph + compact (`~300–600` lines inside `#preview-stage`) isolated interactive preview (or non-UI demo). Stops and waits for your explicit approval. | `sn_ticket_upsert`, `sn_proposal_create`, `sn_proposal_approve` |
| **Build & Independent QA** | Dynamic specialist teams implement clean, comment-free code within disjoint file ownership; fresh QA verifies each ticket. | `sn_ticket_claim`, `sn_ticket_transition` (`author != reviewer`, bounded retries) |
| **Integrate, Test & Batched Verification** | Batched integration -> end-of-phase high-value tests -> **one batched verification wave** (Maintainer Review + Edge-Case Review + live Visual UX & AI Slop Audit on the same `revisionId`), with scoped `reopenScope: "targeted"` + `invalidateGates` avoiding 7-subagent full cascades on surgical fixes -> `VERIFIED` delivery. | `sn_verify_delivery` (manifest, tests, reviews, visual rubric, targeted carryover, hygiene scan) |

---

## Quick Start (Local Codex)

### Prerequisites

- **Node.js >= 22.0.0** (pure ESM, zero native C++ addons)
- **Local Codex** (`codex-cli` or Codex in the ChatGPT desktop app)

### 1. Build and Package the Self-Contained Bundle

```bash
npm install && npm run build && npm run package:codex
```

This compiles `@secondnature/core` and `@secondnature/codex-plugin`, assembles the self-contained plugin at `packages/codex-plugin/dist/bundle/secondnature/` (including root `plugin.json`, `.codex-plugin/plugin.json` compatibility manifest, `mcp.json` launching `secondnature-core`, all 5 skills, staged references, and optional agent templates), generates the local marketplace catalog at `packages/codex-plugin/dist/bundle/.agents/plugins/marketplace.json`, and validates every manifest, entrypoint, and link.

### 2. Install and Activate in Codex

Install into either your **personal marketplace** (all local projects) or a **repository marketplace** (scoped to one project). Both modes preserve unrelated plugins already listed in `marketplace.json`.

#### Option A — Personal Marketplace (All Projects)

```bash
node packages/codex-plugin/dist/cli.js install --mode personal --marketplace-name secondnature --with-agents
codex plugin add secondnature@secondnature
```

- Writes the bundle to `~/.agents/plugins/secondnature/` and registers it in `~/.agents/plugins/marketplace.json` (auto-discovered by Codex).
- `--marketplace-name` defaults to `secondnature` and is persisted in `.secondnature-install.json` for future `upgrade`, `doctor`, and `uninstall` runs.
- `--with-agents` explicitly opts in to installing Secondnature's `.codex/agents/secondnature-*.toml` subagent role templates. Secondnature never writes `.codex/agents/` silently and backs off without overwriting colliding non-Secondnature `.toml` files unless you pass `--force`.

#### Option B — Repository Marketplace (Single Project)

```bash
node packages/codex-plugin/dist/cli.js install --mode repo --target-dir /path/to/your-repo --marketplace-name secondnature --with-agents
codex plugin marketplace add /path/to/your-repo
codex plugin add secondnature@secondnature
```

- Writes the bundle to `<repo>/.agents/plugins/secondnature/` and updates `<repo>/.agents/plugins/marketplace.json`.
- Repository marketplaces are not auto-discovered by Codex and must be registered once with `codex plugin marketplace add <repo>`.
- In the **ChatGPT / Codex desktop app**, restart or refresh the local plugin picker after activating.

### 3. Verify, Upgrade, and Uninstall

#### Health Check (`doctor`)

```bash
node packages/codex-plugin/dist/cli.js doctor --mode personal
node packages/codex-plugin/dist/cli.js doctor --mode repo --target-dir /path/to/your-repo
node packages/codex-plugin/dist/cli.js doctor --plugin-dir packages/codex-plugin/dist/bundle/secondnature
```

Reports `available`, `unavailable`, or `issues` across Node.js runtime, manifests, `mcp.json`, bundled `secondnature-core` server, skills, staged references, relative links, portable paths, optional agent templates, and marketplace registration.

#### Upgrade (Preserves Project State)

```bash
npm run package:codex
node packages/codex-plugin/dist/cli.js upgrade --mode personal
codex plugin remove secondnature@secondnature && codex plugin add secondnature@secondnature
```

`upgrade` atomically replaces only Secondnature-owned plugin files and managed agent templates while keeping unrelated marketplace entries, `SECONDNATURE.md`, and private project records untouched. Because Codex caches installed plugin runtimes by version under `$CODEX_HOME/plugins/cache/`, run `codex plugin remove && codex plugin add` after an in-place upgrade to refresh the cache.

#### Clean Uninstall

```bash
node packages/codex-plugin/dist/cli.js uninstall --mode personal
codex plugin remove secondnature@secondnature
```

Pass `--with-agents` (or `--remove-agents`) to also delete Secondnature-owned `.codex/agents/secondnature-*.toml` files. Uninstalling strictly preserves private project records (`brief.md`, `decisions.md`, `plan.md`, `tasks.json`), `SECONDNATURE.md`, unrelated marketplace entries, and unrelated custom agents.

---

## Quick Start (Google Antigravity App)

> **Status:** Native Antigravity plugin packaging, strict `agy 1.5.31` schema validation (`0` errors, `0` warnings), bundled stdio MCP runtime, and **full live end-to-end Antigravity App qualification** (`0` bundled subagent crashes, metadata-only blind planners, human `proposalHash` approval gate, batched verification wave, targeted visual reopen, `0` comments, and authoritative `VERIFIED` delivery) are verified.

### 1. Build and Package the Native Bundle

```bash
npm install && npm run build && npm run package:antigravity
```

This assembles the self-contained Antigravity plugin at `packages/antigravity-plugin/dist/bundle/secondnature/` (`plugin.json`, `assets/logo.svg`, `mcp_config.json` launching bundled `secondnature-core` under server key `secondnature` with 12 `sn_*` tools + 3 `secondnature://references/*` MCP resources, all 5 skills + staged references, all 14 `agents/secondnature-*.md` subagents with `inheritMcp: true` — keeping dynamically injected MCP tools out of static `tools:` frontmatter — `model: flash` for mechanical roles `ticket-planner`, `integrator`, and `ticket-qa`, `model: inherit` for architectural/coding/preview/review roles, read-only shell under `sandbox` for discovery/review/QA/visual roles, and shell-free blind planners, plus session-scoped `rules/AGENTS.md`) and validates it locally (including `agy plugin validate --strict --json` when `agy` is available).

### 2. Install, Verify, Upgrade, and Uninstall

```bash
# Global install (~/.gemini/config/plugins/secondnature)
node packages/antigravity-plugin/dist/cli.js install --mode global

# Workspace install (<repo>/.agents/plugins/secondnature)
node packages/antigravity-plugin/dist/cli.js install --mode workspace --target-dir /path/to/your-repo

# Health check & strict Antigravity CLI validation
node packages/antigravity-plugin/dist/cli.js doctor --plugin-dir packages/antigravity-plugin/dist/bundle/secondnature
agy plugin validate --strict --json packages/antigravity-plugin/dist/bundle/secondnature

# Upgrade (atomic swap) or clean uninstall
node packages/antigravity-plugin/dist/cli.js upgrade --mode global
node packages/antigravity-plugin/dist/cli.js uninstall --mode global
```

- Manage or toggle the installed plugin from Antigravity's **Customizations** UI via `[Secondnature](customization://secondnature)` (keyed on the install directory name). Secondnature never reads or modifies `~/.gemini/config/config.json`.
- `install`, `upgrade`, and `uninstall` strictly preserve unrelated plugins, `SECONDNATURE.md`, and private 4-record project state outside git.

---

## Skills

Secondnature ships five progressive-disclosure skills so only the current phase's instructions load into context:

| Skill | Purpose | Edits Production Code? |
| --- | --- | --- |
| `secondnature` | Full end-to-end engineering workflow — discovery, blind competing plans, isolated interactive preview, `proposalHash` approval gate, clean zero-comment build, independent QA, integration, end-of-phase high-value testing, dual verbatim final reviews, live Visual UX inspection, and `VERIFIED` delivery. | Only after explicit `proposalHash` approval |
| `secondnature-research` | Standalone discovery, workspace/prerequisite audit, and primary-source stack comparison recorded concisely into `decisions.md`. | No (strictly read-only) |
| `secondnature-design` | Standalone blind architecture comparison and isolated interactive UI preview (or non-visual demo) before any build commitment. | No (isolated preview only) |
| `secondnature-review` | Standalone independent pre-merge audit running both verbatim owner final review prompts (Maintainer + Edge-Case Discovery), static hygiene scan, and running-app Visual QA. | No (strictly read-only) |
| `secondnature-optimize` | Standalone bounded optimization and dead-code removal enforcing a pre-edit contract (user benefit, reproducible baseline, measurable target, protected behaviors, single hypothesis, max 2 attempts). | Only after contract is recorded |

---

## Customize with `SECONDNATURE.md`

Secondnature works out of the box with high-craft defaults. To tailor conventions, stack preferences, or structural bounds, drop an optional `SECONDNATURE.md` at `<workspace>/SECONDNATURE.md`, `<workspace>/.secondnature.md`, or `~/.config/secondnature/SECONDNATURE.md` (first match wins; see [packages/methodology/templates/SECONDNATURE.md](packages/methodology/templates/SECONDNATURE.md) for the full template):

```markdown
# SECONDNATURE.md

## Code Craft
- Engineering profile: strict
- Comments in generated code: none
- Testing timing: end of initial implementation phase
- Prefer native platform tooling, existing repository conventions, and minimal dependencies

## Workflow & Autonomy
- Independent plans: always require
- Interactive visual preview: always require
- Make routine reversible technical choices autonomously and record them in decisions.md

## Structural Limits
- Max concurrent workers: 3
- Max delegation depth: 2
- Max correction attempts: 2
- Max project reopens: 3
- Max disk growth MB: 512
- Max preview MB: 25
- Lease TTL seconds: 1800
```

- **Engineering profiles:** `strict` (default — zero comments in generated code because the code is the coding agent's memory and stale comments mislead implementation models, plus deferred end-of-phase high-value tests), `adaptive` (follows existing repository conventions with `allowed` comments and `continuous` testing), or `custom` (any explicit combination of comment and test overrides).

**Precedence:** Host/OS permissions -> Explicit user request & approved requirements -> Hard structural safety ceilings -> `SECONDNATURE.md` preferences -> Built-in defaults. A specification sheet can tune craft style and bounded limits within safety ceilings, never grant missing host permissions, bypass approval, or mark an unperformed check complete.

---

## Architecture & Honest Host Boundaries

Secondnature splits into **three lean layers** (detailed in [ARCHITECTURE.md](ARCHITECTURE.md)):

1. **Layer 1 — Host Native Capabilities (Codex / Antigravity):** Conversation UI, subagent execution, OS file/command sandboxing, permission prompts, interactive preview/browser surfaces, and account billing/quotas.
2. **Layer 2 — `secondnature-core` (TypeScript / Node.js >= 22 stdio MCP):** 12 focused `sn_*` tools plus 3 MCP reference resources (`secondnature://references/{visual-ux-rubric,preview-shell,secondnature-config}`) managing deterministic state transitions, exact `recordPaths` / `deliveryManifestChangedFiles`, multi-run archiving (`startNewRun: true`) and in-place standalone-to-`full_build` upgrades, revision-bound approvals, sealed plan slots, file ownership locks, batched integrator sibling lease release, bounded retries with human `unblockTicketId` recovery for `ESCALATED` tickets, crash recovery, and diff-only static comment/bloat hygiene (JSX/CSS/shell/HTML accurate).
3. **Layer 3 — Engineering Methodology & Craft:** Five progressive-disclosure skills, 14 specialist role prompts, the 7-dimension Visual UX/UI Rubric + AI Slop Audit, neutral interactive preview shell, and `SECONDNATURE.md` configuration.

### Private 4-Record State (Outside Your Git Tree)

Project memory is stored atomically outside your repository (`$SECONDNATURE_DATA_DIR/projects/<repo-id>/`, `$PLUGIN_DATA/projects/<repo-id>/`, or `~/.local/share/secondnature/projects/<repo-id>/`) so Secondnature never clutters git status:

| Record | Contents |
| --- | --- |
| `brief.md` | Verbatim original request, approved requirements, amendments, and acceptance criteria. |
| `decisions.md` | Dated primary-source research conclusions, clarified user choices, and engineering decisions. |
| `plan.md` | Critic comparison, chosen architecture, scope/exclusions, and isolated preview reference. |
| `tasks.json` | Current phase, `proposalHash`, dependency ticket graph, worker leases, ownership locks, per-issue retries, reviews, delivery manifest, and verification evidence (with isolated `previews/` and archived prior `runs/` alongside). |

### Enforcement Split

| Boundary | Enforced By | What It Covers |
| --- | --- | --- |
| **Workflow, approval & digest guardrails** | `secondnature-core` (deterministic) | Verbatim intent capture, multi-run archiving (`startNewRun: true`) & standalone-to-`full_build` upgrade, `proposalHash` approval lock with withdrawal revocation, live preview-file & scope-hash freshness checks, sealed Planner A/B slots, disjoint `ownedPaths` locks, batched integrator sibling lease release, `author != reviewer`, concurrency/depth/per-issue retry/reopen (`default 3`, ceiling `1–15`)/disk caps with human `unblockTicketId` recovery, live workspace + artifact content digest verification (`VERIFIED` invalidated immediately on uncommitted edits, artifact drift, or new commits), scoped `reopenScope: "targeted"` + `invalidateGates` verification carryover, crash-recovery lease reconciliation, and diff-only comment/bloat hygiene scanning. |
| **Evidence substance** | Independent host subagents (pinned by core) | Running real test suites, reviewing code for defects/edge cases, and inspecting live rendered UIs. `secondnature-core` enforces reviewer independence, required check structure, and live digest match; the agents produce the underlying test and review evidence. |
| **OS safety, execution & spend** | Host (Codex / Antigravity) & OS | OS sandboxing, filesystem/network/command approval prompts, subagent isolation, graphical browser surfaces, and account quotas/billing. Secondnature never enables overages, provisions paid services, or alters billing. |

### Verified Local Codex Findings (`codex-cli 0.177.4 / 0.178.0`)

Verified live on local Codex (`codex-cli 0.177.4 / 0.178.0`) and the ChatGPT/Codex Desktop App. Five observed host behaviors are explicitly accounted for in the plugin design:

- **MCP tool annotations under `approval_policy="never"`:** Because every `sn_*` tool declares explicit MCP annotations (`destructiveHint: false`, `openWorldHint: false`), all 12 tools execute directly under `codex exec -s workspace-write -c 'approval_policy="never"'` without requiring `--approve-for-me`.
- **`--approve-for-me` implies `workspace-write`:** In non-interactive `codex exec`, do not pass `--approve-for-me` alongside `-s workspace-write` — Codex rejects the combination because `--approve-for-me` selects `workspace-write` automatically.
- **Read-only subagent TOML inheritance:** Under a `workspace-write` parent session, custom `.codex/agents/*.toml` files declaring `sandbox_mode = "read-only"` inherit `workspace-write` rather than receiving OS-level read-only enforcement. Read-only roles therefore combine prompt discipline with workspace diff checks.
- **Blind Planner A/B isolation via metadata-only replies:** Because `collaboration.list_agents` exposes a completed subagent's final reply verbatim in `agent_status.completed`, planners write all architectural content exclusively into private sealed storage via `sn_plan_submit`, never call `list_agents` or `send_message`, and return only `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }` in their final message.
- **Headless vs. graphical Visual QA:** Both Codex Desktop App Web preview + Chrome Visual QA (`Cadence`) and Codex CLI local Chrome Visual QA (`Folio v3`) are live-verified. In headless/terminal runs without a graphical inspection surface, visual acceptance remains explicitly marked `UNVERIFIED_VISUAL` rather than fabricating a pass.

### Live-Observed Antigravity Runtime Findings (`agy 1.5.31`)

Live diagnostics on Google Antigravity `1.5.31` surfaced four host runtime behaviors directly enforced by `packages/antigravity-plugin`:

- **Dynamic MCP tool injection (`inheritMcp: true`):** `call_mcp_tool`, `list_resources`, and `read_resource` are injected dynamically at runtime by `inheritMcp: true` and are **not** static `tools:` registry keys. Listing them in agent `tools:` frontmatter causes startup failure (`unknown component: tool "..." not found in registry`); all 14 bundled agents set `inheritMcp: true` and omit those 3 names from static `tools:` (validated and rejected on tamper).
- **Top-level orchestrator 1-shot `browser` capture (no nested `browser`):** Live Antigravity blocks invoking the built-in `browser` subagent from inside nested subagents. `preview-designer` and `visual-ux-inspector` exclude `invoke_subagent`/`manage_subagents`; the **main orchestrator** starts the local server (`run_command(IsDaemon: true)`), invokes `browser` directly (`invoke_subagent(TypeName="browser", Model="flash")`) to capture the complete visual checklist in one pass (desktop `>=1280px` & mobile `~390px` Light/Dark with `scrollWidth <= clientWidth`, empty/populated/inline-validation error states, closed+open dropdown menus, keyboard traversal, and zero console/404 errors + `BROWSER_HOST_FACTS`), stops the daemon (`manage_task(Action="kill")`), and passes host-verified screenshots + facts to `secondnature-visual-ux-inspector` in one batched verification wave.
- **Right-sized `model:` tiers:** Mechanical roles (`ticket-planner`, `integrator`, `ticket-qa`) run on `model: flash`, while architectural, coding, preview, and final review roles (`researcher`, `planner-a`, `planner-b`, `plan-critic`, `preview-designer`, `discipline-lead`, `specialist`, `e2e-tester`, `final-review-maintainer`, `final-review-edge-cases`, `visual-ux-inspector`) stay on `model: inherit`.
- **Localhost sandbox server binding:** Binding local preview and app dev servers on `localhost` inside the macOS sandbox is verified, allowing direct top-level `browser` inspection without lifting OS sandboxing.

### Host Decisions

1. **Local Codex first (primary — live-qualified on CLI & Desktop App):** Full workflow built and live-qualified on both `codex-cli 0.177.4 / 0.178.0` and the Codex Desktop App (including Web preview and live Chrome Visual QA) using an independently installable, MIT-licensed local/repository marketplace so safeguards are never stripped for public directory eligibility.
2. **Google Antigravity App second (Phase 5 — live-qualified):** Independent native Antigravity plugin bundle (`packages/antigravity-plugin`: `plugin.json`, `mcp_config.json`, `skills/`, 14 bundled `agents/secondnature-*.md` subagents with `inheritMcp: true` and zero static dynamic-MCP tool names, `model: flash` for mechanical roles, no-write read-only shell under `sandbox` for discovery/review/QA/visual roles, shell-free blind planners with static `['read_file', 'send_message']` allowlists — noting honestly that `$PLUGIN_DATA/.../tasks.json` remains technically readable via `read_file` — top-level orchestrator 1-shot `browser` capture, MCP `secondnature://references/*` resources, and session-scoped `rules/AGENTS.md` that never affects ordinary non-Secondnature chats) sharing the exact same `secondnature-core` engine and methodology. Verified across `agy 1.5.31 --strict` validation, bundled MCP runtime, integration tests, and a live end-to-end Antigravity App build reaching `VERIFIED`. Users stay cleanly in one host. Gemini Apps and deprecated Gemini CLI stay off the target list.

See [PRODUCT.md](PRODUCT.md) for full product requirements, [ARCHITECTURE.md](ARCHITECTURE.md) for the complete technical reference, and [AGENTS.md](AGENTS.md) for repository working agreements.

---

## Forking & License

Secondnature requires zero original-publisher infrastructure. To fork, customize, and install your own build:

```bash
npm run typecheck && npm run build && npm run package:codex && npm run package:antigravity && npm test
```

Edit methodology skills, roles, rubrics, or templates under `packages/methodology/`, or adjust engine rules under `packages/core/`, then install or upgrade directly into your personal or team repository marketplace.

Released under the [MIT License](LICENSE).
