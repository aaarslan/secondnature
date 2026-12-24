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

**Secondnature** turns Codex or Google Antigravity into a software team you can work with in one conversation. Describe your idea in everyday language. Try a preview, ask for changes and approve the version you want. After the build, see which parts passed testing, what reviewers found and what still needs work.

The plugin is free, MIT licensed and runs locally. You use the coding app with your existing account and its normal usage limits. Secondnature needs no extra subscription, hosted service or API key.

## Build your first project

1. **Choose a coding app.** ChatGPT users can [open Codex](https://developers.openai.com/codex/quickstart/). Gemini and Google AI users can [get Google Antigravity](https://antigravity.google/download/). Check that your account can access the app. The plugin runs inside the coding app, outside the regular chat website.
2. **Check your setup.** Open a terminal and run `node --version`. If it is missing or below 22, [install Node.js](https://nodejs.org/en/download) and reopen your terminal.
3. **Run just the command for your app.** In Windows PowerShell, use `npx.cmd` in place of `npx`.

| Your app | Install from npm | After the check passes |
| --- | --- | --- |
| Codex | `npx @secondnature/cli@1.0.0 install --host codex` | Refresh the desktop plugin picker and enable Secondnature. For Codex CLI, follow the printed activation command. |
| Google Antigravity | `npx @secondnature/cli@1.0.0 install --host antigravity` | Open **Customizations → Installed** and enable Secondnature. |

4. **Open an empty project folder** and start a new conversation with this request.

> Use Secondnature to build a personal task board. Let me add tasks, mark them done and keep them after I refresh. Show me a preview before you write project code.

Try the preview. Request changes or say “Yes, build it” when the proposal is right. Approval applies only to that revision. Once the app is ready, check off a task and reload it. Look for evidence that completed tasks stayed checked in the [delivery receipt](#reading-a-delivery-receipt). Publishing requires separate approval.

**Need help?** Use the [installation guide](https://secondnature.dev/install) or [CLI diagnostics](packages/cli/README.md). A passing `doctor` checks local installation files and server startup. Enable the plugin and try a request to confirm it works inside your app.

The installer and ZIP instructions below use the stable release [Secondnature v1.0.0](https://github.com/aaarslan/secondnature/releases/tag/v1.0.0). You can also [run the installer from source](#run-the-installer-from-source).

## Choose how to work

**Full** is the default for new apps, UIs, multi-file features, or changes with meaningful architectural or data-safety risks. Two planners work independently, a third agent compares their approaches, and you get a preview or concrete demonstration before project code changes. Because Full runs competing plans and independent checks across separate workers, it uses substantially more host allowance than a single-turn chat and pays off most on real applications and complex features rather than tiny standalone utility functions.

**Focused** is an option for an isolated, low-risk fix or small single-module utility with clear checks. Secondnature can recommend it before work starts. You have to opt in. It uses a single plan and demonstration. An independent tester checks the result, then one fresh reviewer applies both final review prompts. An active Full run cannot be downgraded.

**Strict** is the default engineering profile. For an existing project that expects comments or continuous tests, [choose Adaptive or specify your conventions](#customize-with-secondnaturemd). These choices do not remove the verification requirements.

---

## Why Secondnature

The local engine enforces approval, ownership and evidence rules. The host runs the agents and reports who did the work. The table below describes the problems each check is designed to catch.

| Risk | How Secondnature handles it |
| --- | --- |
| Starts editing files on the first vague prompt | **Interactive preview + exact-hash approval before coding** — UI work ships an isolated, clickable preview (non-UI ships a concrete I/O + failure demo) locked to a SHA-256 `proposalHash`. Implementation tickets cannot be claimed until you explicitly approve that exact revision. |
| Single tunnel-vision plan | **Blind dual planning + independent Critic** — Planner A (simplicity & maintainability) and Planner B (product experience & extensibility) submit to sealed storage without seeing each other; a third-party Critic compares both across 8 criteria before anything is selected. |
| Cluttered code full of narrating comments | **Zero code comments by default** — deterministic diff-only scanning on pre-existing tracked files (full scan on new files, accurate across JSX, CSS, shell, and HTML) fails delivery on newly introduced stray comments while preserving legacy repo comments and mandatory legal/compiler directives unless overridden in `SECONDNATURE.md`. |
| Premature per-ticket unit tests that rot and stall builds | **Deferred end-of-phase high-value tests** — specialists build clean, settled interfaces first; once integrated, an independent tester authors real E2E journeys, boundary integration tests, failure/recovery checks, and focused regressions. |
| Model rubber-stamps its own diff | **Independent verification** — the engine checks reported worker IDs. Full uses separate maintainability and edge-case reviewers. Focused uses one independent reviewer for both prompts. Tests, reviews and visual QA bind to the delivery manifest. |
| Generic AI templates, broken states, or sterile boxes | **Live Visual UX/UI Inspection + AI Slop Audit** — inspects the actual running build against a 7-dimension rubric, the Shipped Product Test, and a 7-point AI Slop Audit across viewports, keyboard navigation, and light/dark themes. |
| Context bloat and markdown sprawl inside your repo | **Private 4-record anti-drift memory outside your Git worktree** — `brief.md`, `decisions.md`, `plan.md`, and `tasks.json` are enforced outside your workspace and containing Git worktree so your repo stays clean and every requirement traces to the delivered revision. |

---

## How It Works

In the default Full workflow, research, planning, implementation, QA, testing, review, and visual inspection run in clean subagent contexts. Your main conversation stays concise, plain-language, and free of raw log dumps.

```mermaid
flowchart LR
    A["1. Intake & Research"] --> B["2. Clarify & Freeze Brief"]
    B --> C["3. Blind Plans A & B + Critic"]
    C --> D["4. Ticket DAG & Live Preview"]
    D --> E{"5. Approve this revision"}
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
| **Build & Independent QA** | Dynamic specialist teams implement clean, comment-free code within disjoint file ownership; independent ticket QA is required for multiple active tickets and optional for one. | `sn_ticket_claim`, `sn_ticket_transition` (`author != reviewer`, bounded retries) |
| **Integrate, Test & Batched Verification** | Batched integration -> end-of-phase high-value tests -> **one batched verification wave** (Maintainer Review + Edge-Case Review + live Visual UX & AI Slop Audit on the same `revisionId` and immutable `manifestToken`), with file-diff-audited `reopenScope: "targeted"` preserving code-review carryover only for pure visual asset fixes inside reopened ticket ownership -> `VERIFIED` delivery + inspectable `receipt.md`. | `sn_verify_delivery`, `sn_record_tests`, `sn_record_review`, `sn_record_visual_qa`, read-only `sn_delivery_receipt` (immutable `manifestToken`, tests, 3-way distinct reviews, visual rubric, file-diff carryover audit, POSIX mode-bit & hygiene scan) |

---

## Quick Start (One-Command CLI — Codex & Antigravity)

Requires **Node.js >= 22.0.0** on `PATH` (pure ESM, zero runtime dependencies). The unified `@secondnature/cli` auto-detects Local Codex and Google Antigravity, reuses an existing compatible Codex marketplace catalog if present, runs the exact transactional installers, verifies runtime + isolated 18-tool MCP startup via `doctor`, and preserves all unrelated plugins and configs:

```bash
npx @secondnature/cli@1.0.0 install
```

Activate in your host right after install:
- **Local Codex CLI:** run the printed `codex plugin add secondnature@<marketplace>` command (for example `codex plugin add secondnature@secondnature`, or your existing marketplace name such as `@dev-tools`).
- **ChatGPT / Codex Desktop App:** restart or refresh the local plugin picker and enable **Secondnature**.
- **Google Antigravity:** open **Customizations** and toggle `[Secondnature](customization://secondnature)`.

Run individual management commands separately (`--host auto|codex|antigravity|all`; project installs require both `--scope project --target-dir /path/to/repo`):

Detect installed hosts:

```bash
npx @secondnature/cli@1.0.0 detect
```

Diagnose an existing installation:

```bash
npx @secondnature/cli@1.0.0 doctor
```

Upgrade an existing installation:

```bash
npx @secondnature/cli@1.0.0 upgrade
```

Uninstall Secondnature (preserves unrelated plugins, configs, `SECONDNATURE.md`, and private records):

```bash
npx @secondnature/cli@1.0.0 uninstall
```

### Run the installer from source

From a checkout of this repository, choose one host. For Google Antigravity replace `codex` with `antigravity`.

```bash
npm ci && npm run build && npm --workspace=@secondnature/cli run stage && node packages/cli/dist/cli.js install --host codex
```

---

## Quick Start (Local Codex)

### Prerequisites

- **Node.js >= 22.0.0** on `PATH` (pure ESM, zero native C++ addons)
- **POSIX shell** (`bash` or `zsh`), `unzip`, and either `shasum` (macOS) or `sha256sum` (Linux) for release verification
- **Local Codex** (`codex-cli` for terminal activation commands below, or Codex in the ChatGPT desktop app)

### Route A — Install from a Release (`v1.0.0` Archive, No Source Checkout Required)

1. **Download, verify exact archive checksum, extract cleanly, and run bundle doctor:** Download [`secondnature-codex-v1.0.0.zip`](https://github.com/aaarslan/secondnature/releases/download/v1.0.0/secondnature-codex-v1.0.0.zip) and [`SHA256SUMS.txt`](https://github.com/aaarslan/secondnature/releases/download/v1.0.0/SHA256SUMS.txt) from the [`v1.0.0` GitHub Release](https://github.com/aaarslan/secondnature/releases/tag/v1.0.0) into the same folder, then run this fail-fast verification command (stops immediately if the checksum tool, exact filename entry, digest, fresh directory check, or extraction fails):

```bash
( FILE="secondnature-codex-v1.0.0.zip" &&
  DIR="./secondnature-codex-v1.0.0" &&
  ENTRY="$(awk -v f="$FILE" '{sub(/\r$/,"")} NF==2 && length($1)==64 && $1~/^[0-9a-fA-F]+$/ && $2==f {c++; line=$0} END {if (c==1) print line; else exit 1}' SHA256SUMS.txt)" &&
  test -f "$FILE" && test ! -e "$DIR" && test ! -L "$DIR" &&
  { if command -v shasum >/dev/null 2>&1; then printf '%s\n' "$ENTRY" | shasum -a 256 -c -; elif command -v sha256sum >/dev/null 2>&1; then printf '%s\n' "$ENTRY" | sha256sum -c -; else echo "Missing shasum or sha256sum" >&2; exit 1; fi; } &&
  unzip -q "$FILE" -d "$DIR" &&
  node "$DIR/cli/cli.js" doctor --plugin-dir "$DIR"
)
```

2. **Install (choose ONE scope):**

Personal scope (`~/.agents/plugins/secondnature` + `~/.agents/plugins/marketplace.json`, all local projects):

```bash
node ./secondnature-codex-v1.0.0/cli/cli.js install --mode personal --marketplace-name secondnature --with-agents
```

Repository scope (`<repo>/.codex/plugins/secondnature` + `<repo>/.agents/plugins/marketplace.json`, one project — avoids colliding with Google Antigravity workspace installs at `<repo>/.agents/plugins/secondnature`; pass a distinct `--marketplace-name` such as `secondnature-repo` if coexisting with a personal install):

```bash
node ./secondnature-codex-v1.0.0/cli/cli.js install --mode repo --target-dir /path/to/your-repo --marketplace-name secondnature --with-agents
```

- `--with-agents` opts in to installing `.codex/agents/secondnature-*.toml` role templates without overwriting colliding or user-edited `.toml` files unless `--force` is passed.

3. **Activate in Codex (`codex-cli`, or restart/refresh the ChatGPT / Codex desktop app without needing the CLI):**

Personal scope activation (`codex-cli`; desktop-only users can skip this command and restart/refresh the local plugin picker after Step 2 because personal scope registers `~/.agents/plugins/marketplace.json` automatically):

```bash
codex plugin add secondnature@secondnature
```

Repository scope activation (`codex-cli`; desktop-only users without `codex` CLI can skip this command, open `/path/to/your-repo` in the ChatGPT / Codex desktop app, and enable the repository plugin from its local marketplace picker):

```bash
codex plugin marketplace add /path/to/your-repo && codex plugin add secondnature@secondnature
```

4. **Diagnose (`doctor`):**

Personal scope:

```bash
node ./secondnature-codex-v1.0.0/cli/cli.js doctor --mode personal
```

Repository scope:

```bash
node ./secondnature-codex-v1.0.0/cli/cli.js doctor --mode repo --target-dir /path/to/your-repo
```

5. **Optional command-line diagnostic:** Open a disposable empty project folder in Codex and run:

```text
Use Secondnature to build a tiny CLI calculator in Node.js with add and multiply commands. Pause at the preview and approval gate before writing code.
```

You should see Secondnature run research, planning, and a non-UI preview demo, then **stop** at `AWAITING_APPROVAL` with a `proposalHash` before editing any workspace file. Approve that revision in chat. The engine checks the hash and reports `VERIFIED` only after the required tests and reviews pass.

#### Maintenance (Upgrade, Recovery & Uninstall — One Scope Per Command)

6. **Upgrade (atomic replacement, preserving customized agents and migrating verified `v0.1.1` repo installs; desktop-only users without `codex` CLI simply restart/refresh the desktop app after `upgrade`):**

Personal scope upgrade:

```bash
node ./secondnature-codex-v1.0.0/cli/cli.js upgrade --mode personal && if command -v codex >/dev/null 2>&1; then (codex plugin remove secondnature@secondnature || true) && codex plugin add secondnature@secondnature; fi
```

Repository scope upgrade (if you chose a distinct `--marketplace-name` to coexist with personal scope, replace `@secondnature` accordingly):

```bash
node ./secondnature-codex-v1.0.0/cli/cli.js upgrade --mode repo --target-dir /path/to/your-repo && if command -v codex >/dev/null 2>&1; then codex plugin marketplace add /path/to/your-repo && (codex plugin remove secondnature@secondnature || true) && codex plugin add secondnature@secondnature; fi
```

7. **Recovery & ownership safety:** Before mutating any target directory, the installer validates CLI flags strictly, checks directory and marketplace ownership, verifies `(path, sha256)` agent tracking, and executes plugin, record, marketplace, and agent updates under a single preflighted rollback transaction. If a previous run was killed externally, run `doctor --mode personal` (or `--mode repo --target-dir /path/to/your-repo`) — even if the target directory is absent, `doctor` reports nearby `.secondnature-staging-*` / `.secondnature-backup-*` recovery paths and verifies runtime modules plus an isolated MCP startup probe.

8. **Uninstall (choose ONE scope; preserves unrelated marketplace entries, `SECONDNATURE.md`, and private project records):**

> **Agent template safety:** `uninstall --with-agents` tracks managed `.codex/agents/*.toml` files by path and SHA-256 hash, preserving any customized or renamed copies automatically.

Personal scope uninstall:

```bash
node ~/.agents/plugins/secondnature/cli/cli.js uninstall --mode personal --with-agents && if command -v codex >/dev/null 2>&1; then codex plugin remove secondnature@secondnature || true; fi
```

Repository scope uninstall:

```bash
node /path/to/your-repo/.codex/plugins/secondnature/cli/cli.js uninstall --mode repo --target-dir /path/to/your-repo --with-agents && if command -v codex >/dev/null 2>&1; then codex plugin remove secondnature@secondnature || true; fi
```

### Route B — Build from Source

Requires `git`, `npm`, Node.js >= 22 on `PATH`, POSIX shell (`bash` or `zsh`), and local `codex` CLI (or ChatGPT/Codex desktop app).

Build and package locally:

```bash
npm ci && npm run build && npm run package:codex
```

Install personal scope from source:

```bash
node packages/codex-plugin/dist/cli.js install --mode personal --marketplace-name secondnature --with-agents
```

Activate personal scope in Codex CLI (or restart/refresh the desktop app):

```bash
codex plugin add secondnature@secondnature
```

Install repository scope from source:

```bash
node packages/codex-plugin/dist/cli.js install --mode repo --target-dir /path/to/your-repo --marketplace-name secondnature --with-agents
```

Activate repository scope in Codex CLI:

```bash
codex plugin marketplace add /path/to/your-repo && codex plugin add secondnature@secondnature
```

`doctor`, `upgrade`, and `uninstall` accept the same flags via `node packages/codex-plugin/dist/cli.js <command>`. Uninstalling strictly preserves private project records (`brief.md`, `decisions.md`, `plan.md`, `tasks.json`), `SECONDNATURE.md`, unrelated marketplace entries, and unrelated or user-edited custom agents.

---

## Quick Start (Google Antigravity App)

> **Status:** Native Antigravity plugin packaging, strict `agy` schema validation (`0` errors, `0` warnings), bundled stdio MCP runtime, isolated doctor startup probe, and standalone release CLI (`cli/cli.js`) are verified locally. Full live end-to-end Antigravity App workflow qualification was previously completed on `v0.1.1` (`agy 1.5.31`).

### Prerequisites

- **Node.js >= 22.0.0** on `PATH`
- **POSIX shell** (`bash` or `zsh`), `unzip`, and either `shasum` (macOS) or `sha256sum` (Linux) for release verification
- **Google Antigravity** (Desktop App; optional `agy` CLI if you want strict CLI validation)

### Route A — Install from a Release (`v1.0.0` Archive, No Source Checkout Required)

1. **Download, verify exact archive checksum, extract cleanly, and run bundle doctor:** Download [`secondnature-antigravity-v1.0.0.zip`](https://github.com/aaarslan/secondnature/releases/download/v1.0.0/secondnature-antigravity-v1.0.0.zip) and [`SHA256SUMS.txt`](https://github.com/aaarslan/secondnature/releases/download/v1.0.0/SHA256SUMS.txt) from the [`v1.0.0` GitHub Release](https://github.com/aaarslan/secondnature/releases/tag/v1.0.0) into the same folder, then run this fail-fast verification command:

```bash
( FILE="secondnature-antigravity-v1.0.0.zip" &&
  DIR="./secondnature-antigravity-v1.0.0" &&
  ENTRY="$(awk -v f="$FILE" '{sub(/\r$/,"")} NF==2 && length($1)==64 && $1~/^[0-9a-fA-F]+$/ && $2==f {c++; line=$0} END {if (c==1) print line; else exit 1}' SHA256SUMS.txt)" &&
  test -f "$FILE" && test ! -e "$DIR" && test ! -L "$DIR" &&
  { if command -v shasum >/dev/null 2>&1; then printf '%s\n' "$ENTRY" | shasum -a 256 -c -; elif command -v sha256sum >/dev/null 2>&1; then printf '%s\n' "$ENTRY" | sha256sum -c -; else echo "Missing shasum or sha256sum" >&2; exit 1; fi; } &&
  unzip -q "$FILE" -d "$DIR" &&
  node "$DIR/cli/cli.js" doctor --plugin-dir "$DIR"
)
```

2. **Install (choose ONE scope):**

Global scope (`~/.gemini/config/plugins/secondnature`):

```bash
node ./secondnature-antigravity-v1.0.0/cli/cli.js install --mode global
```

Workspace scope (`<repo>/.agents/plugins/secondnature`):

```bash
node ./secondnature-antigravity-v1.0.0/cli/cli.js install --mode workspace --target-dir /path/to/your-repo
```

3. **Activate in Google Antigravity:** Open Antigravity's **Customizations** pane and toggle `[Secondnature](customization://secondnature)` (keyed on the install directory name). Secondnature never reads or modifies `~/.gemini/config/config.json`.

4. **Diagnose (`doctor` — automatically runs `agy plugin validate --strict --json` when `agy` CLI is installed; pass `--no-agy-validate` to skip):**

Global scope:

```bash
node ./secondnature-antigravity-v1.0.0/cli/cli.js doctor --mode global
```

Workspace scope:

```bash
node ./secondnature-antigravity-v1.0.0/cli/cli.js doctor --mode workspace --target-dir /path/to/your-repo
```

5. **Optional command-line diagnostic:** Open a disposable empty project folder in Google Antigravity and run:

```text
Use Secondnature to build a tiny CLI calculator in Node.js with add and multiply commands. Pause at the preview and approval gate before writing code.
```

You should see Secondnature create private records outside your repo, run discovery, planning, and a non-UI preview demo, and **stop** in `AWAITING_APPROVAL` with an exact `proposalHash` before editing any project file. Approve that revision in chat or from the proposal card. The engine checks the hash before implementation and requires passing evidence before reporting `VERIFIED`.

#### Maintenance (Upgrade, Recovery & Uninstall — One Scope Per Command)

6. **Upgrade (choose ONE scope):**

Global scope upgrade:

```bash
node ./secondnature-antigravity-v1.0.0/cli/cli.js upgrade --mode global
```

Workspace scope upgrade:

```bash
node ./secondnature-antigravity-v1.0.0/cli/cli.js upgrade --mode workspace --target-dir /path/to/your-repo
```

7. **Recovery & ownership safety:** Before mutating any target directory, the Antigravity installer validates CLI flags strictly, checks directory ownership, refuses collisions with legacy `v0.1.1` Codex repo directories, foreign plugins, or symlinks, and executes swaps atomically with rollback protection. If a previous run was interrupted externally, run `doctor --mode global` (or `--mode workspace --target-dir /path/to/your-repo`) — even if the target directory is absent, `doctor` reports nearby `.secondnature-staging-*` / `.secondnature-backup-*` recovery paths and verifies runtime modules plus an isolated MCP startup probe.

8. **Uninstall (choose ONE scope; preserves unrelated plugins, `~/.gemini/config/config.json`, `SECONDNATURE.md`, and private project records):**

Global scope uninstall:

```bash
node ~/.gemini/config/plugins/secondnature/cli/cli.js uninstall --mode global
```

Workspace scope uninstall:

```bash
node /path/to/your-repo/.agents/plugins/secondnature/cli/cli.js uninstall --mode workspace --target-dir /path/to/your-repo
```

- If a workspace still contains a legacy `v0.1.1` Codex repo install at `<repo>/.agents/plugins/secondnature`, the Antigravity installer refuses to overwrite or delete it, names `Secondnature for Codex` as the owner, and directs you to upgrade Codex to `v0.1.2+` (moving Codex to `.codex/plugins/secondnature`), install Antigravity globally (`--mode global`), or pass a separate `--plugins-dir`.

### Route B — Build from Source

Requires `git`, `npm`, Node.js >= 22 on `PATH`, POSIX shell (`bash` or `zsh`), and Google Antigravity Desktop App (optional `agy` CLI for strict schema checks).

Build and package locally:

```bash
npm ci && npm run build && npm run package:antigravity
```

Install global scope from source:

```bash
node packages/antigravity-plugin/dist/cli.js install --mode global
```

Diagnose global scope from source:

```bash
node packages/antigravity-plugin/dist/cli.js doctor --mode global
```

Install workspace scope from source:

```bash
node packages/antigravity-plugin/dist/cli.js install --mode workspace --target-dir /path/to/your-repo
```

Diagnose workspace scope from source:

```bash
node packages/antigravity-plugin/dist/cli.js doctor --mode workspace --target-dir /path/to/your-repo
```

`install`, `upgrade`, and `uninstall` validate flags strictly, verify directory ownership before mutating, swap atomically with rollback protection, and strictly preserve unrelated plugins, `~/.gemini/config/config.json`, `SECONDNATURE.md`, and private 4-record project state outside your workspace and Git worktree.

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

- **Engineering profiles & workflow modes:** `strict` (default — sets `none` comments and deferred `end of initial implementation phase` testing), `adaptive` (changing `Engineering profile: strict` to `Engineering profile: adaptive` alone permits `allowed` comments and `continuous` testing; matching local repository conventions also depends on the coding agent), or `custom` (add explicit `Comments in generated code: none | minimal | allowed` and/or `Testing timing: end of initial implementation phase | continuous` lines to override the preset). For small, well-defined fixes where blind dual planning and a standalone HTML preview would be overkill, users can explicitly opt into **`workflowMode: "focused"`** on `sn_project_init` (the engine blocks silently downgrading an active `"full"` run to `"focused"` in place) — keeping `proposalHash` approval, multi-ticket QA, independent tests, one combined final review, live workspace/artifact/evidence-file digests, and `receipt.md` fully intact. Setting `Independent plans: skip` (`requireIndependentPlans: false`) in `SECONDNATURE.md` likewise routes planning cleanly to `single_plan`; `sn_project_status` exposes both effective switches (`requireIndependentPlans`, `requireVisualPreview`) and `workflowMode`. Use the standalone `secondnature-research`, `secondnature-design`, `secondnature-review`, or `secondnature-optimize` skills for narrower non-build tasks (isolated from active builds via `scope: "standalone"`).

**Precedence:** Host/OS sandboxing, file/command permissions, and account billing/usage settings -> Explicit user request & approved requirements -> Hard structural safety ceilings enforced by `secondnature-core` -> `SECONDNATURE.md` preferences -> Built-in Secondnature defaults. A specification sheet can tune craft style and bounded limits within safety ceilings, never grant missing host permissions, bypass approval, or mark an unperformed check complete.

---

## Architecture & Honest Host Boundaries

Secondnature splits into **three lean layers** (detailed in [ARCHITECTURE.md](ARCHITECTURE.md)):

1. **Layer 1 — Host Native Capabilities (Codex / Antigravity):** Conversation UI, subagent execution, OS file/command sandboxing, permission prompts, interactive preview/browser surfaces, and account billing/quotas.
2. **Layer 2 — `secondnature-core` (TypeScript / Node.js >= 22 stdio MCP):** 18 focused `sn_*` tools (`2` read-only `sn_project_status` / `sn_delivery_receipt`, `7` strictly additive `destructiveHint: false`, `9` destructive `destructiveHint: true`; every `inputSchema < 4,096 B`) and 5 MCP resources (`3` `secondnature://references/*` + `2` progressive SEP-1865 MCP Apps `ui://secondnature/{proposal-review,delivery-receipt}`) managing deterministic state transitions, exact `recordPaths` (including external `receipt.md` and `visualQaDir`), default-reject credential scanning across all persisted tool inputs, file-diff-audited targeted carryover, `sn_project_reset` archiving/upgrades (`runRequestId` ring-buffer dedup), revision-bound approvals, sealed plan slots, file ownership locks, `worktreePath` isolation for Antigravity `Workspace="branch"`, parsed test receipts (`receipt_parsed`), anti-reward-hacking diff audit with `DEC-xx` waivers, `browser-facts.json` + honest `hostSurface`, opt-in `strictCriterionCoverage` (default `false`), bounded retries with human `unblockTicketId` recovery, crash recovery (`stateEpoch` + owner-token lockfile), and diff-only static comment/bloat hygiene.
3. **Layer 3 — Engineering Methodology & Craft:** Five progressive-disclosure skills, 14 specialist role prompts, the 7-dimension Visual UX/UI Rubric + AI Slop Audit, neutral interactive preview shell, and `SECONDNATURE.md` configuration.

### Claiming several tickets together

In a build, a dispatcher that knows all the assignments can request several leases in one `sn_ticket_claim` call. Keep each ticket's optional `parentLeaseId` and `worktreePath` on its own entry.

```json
{
  "workspacePath": "/path/to/project",
  "claims": [
    { "ticketId": "T1", "workerId": "worker_a", "role": "specialist" },
    { "ticketId": "T2", "workerId": "worker_b", "role": "specialist" }
  ]
}
```

Submit distinct, ready tickets within the remaining worker capacity. The engine checks ownership against active leases and within the batch. If any entry fails validation, no ticket in the batch gets a lease. On success, `claims` contains one `{ lease, ticket, craftPolicy }` result per entry in request order. Pass each worker its own lease and transition each ticket separately. If the response is lost, check `sn_project_status` before retrying.

For one ticket, keep sending `ticketId`, `workerId`, and `role` alongside `workspacePath`. The response still returns `lease`, `ticket`, and `craftPolicy` at the top level.

### Compact MCP responses

Add `"compact": true` to `sn_project_init`, `sn_project_reset`, `sn_project_status`, `sn_project_control`, `sn_verify_delivery`, or `sn_delivery_receipt` to reduce context use. Omitting the flag or setting it to `false` keeps the original response. The flag applies to one call. It never changes the saved project, approval rules, checks, or error responses.

Compact evaluation keeps the verdict, unmet conditions, live integrity results, manifest identity, and receipt path. The engine still checks every file. Instead of returning per-file hash maps, it reports counts and up to five paths per list, such as `changedFilesCount` and `changedFilesSample`. Use the read-only `sn_project_status` or `sn_delivery_receipt` without the flag for full detail. Do not repeat a mutation to expand a result. The complete snapshot remains in the private `tasks.json` record.

Compact receipts default to JSON text with gate statuses, evidence levels, and residual risks. An explicit `format` still controls Markdown inclusion. The receipt app receives full structured data within its existing size limit.

### Reading a delivery receipt

Ask your assistant, **“Show me what passed, what failed, and what still needs checking.”** The receipt opens with a verdict, test results for each requirement, review approvals, and any remaining work. The engineering details name the tests, show the checks they cover, and list the files and version behind the result.

Suppose you asked for booking export and restore, with a separate check for each operation. Export passes, but restore drops a row. The receipt shows both results and marks the requirement **failed**. A separate passing search requirement still gets credit. If only the export check has a reported result, the requirement stays **unverified**. If the tested files change, the previous result becomes **stale**.

Secondnature checks the approved version, file digests, evidence links, and distinct worker IDs. Agents report which tests they ran and what they observed. A reviewer can block delivery while passing the independence check. Older reports linked only to a requirement keep that label, with individual criteria unverified.

`sn_delivery_receipt` returns a fresh view in Markdown, JSON, or both without modifying the saved receipt. `sn_verify_delivery` with `action: "evaluate"` saves the result for that moment. A standalone review has its own verdict and cannot certify a build. See the [evidence contract](ARCHITECTURE.md#test-evidence-and-delivery-receipts) for field names and examples.

### Private records and receipts outside the workspace

Secondnature requires **no Secondnature account, cloud service, or separate API key**. However, because it records your verbatim request, requirements, research notes, and delivery receipts locally in `brief.md`, `decisions.md`, `plan.md`, `tasks.json`, `receipt.md`, and `standalone-receipt.md` (stored with `0o600` permissions outside your workspace and containing Git worktree under `$SECONDNATURE_DATA_DIR/projects/<repo-id>/`, `$PLUGIN_DATA/projects/<repo-id>/`, or `~/.local/share/secondnature/projects/<repo-id>/`), avoid pasting secrets, tokens, or private keys into prompts. By default (`sensitiveInputHandling: "reject"`), `secondnature-core` **rejects detected credential-shaped values before writing anything to disk** across all persisted tool inputs (requests, requirements, decisions, research, plans, tickets, proposals, transitions, reviews, visual QA, and control notes). On `sn_project_init`, `sn_update_brief`, and `sn_record_research`, you can explicitly pass `sensitiveInputHandling: "redact"` to mask detected secrets with deterministic placeholders while recording a redaction notice, or `"warn"` only for verified non-secret placeholders.

To remove a single project's private records, inspect the confirmed project-specific directory returned by `sn_project_status` (`storage.recordsDir`) and delete only that directory — never delete the shared root (`~/.local/share/secondnature`) blindly if other projects store state there. Before creating any directory, lock, preview, archive, or record, `secondnature-core` validates that the resolved storage root (including across symlinks and non-existing descendants) does not overlap the workspace, containing Git worktree, or `.git` directory, rejecting unsafe paths with `UNSAFE_DATA_ROOT` without deleting or silently moving legacy files:

| Record | Contents |
| --- | --- |
| `brief.md` | Verbatim original request, approved requirements, amendments, and acceptance criteria. |
| `decisions.md` | Dated primary-source research conclusions, clarified user choices, and engineering decisions. |
| `plan.md` | Critic comparison, chosen architecture, scope/exclusions, and isolated preview reference. |
| `tasks.json` | Current phase, `proposalHash`, dependency ticket graph, worker leases, ownership locks, per-issue retries, reviews, delivery manifest, and verification evidence (with isolated `previews/` and archived prior `runs/` alongside). |
| `receipt.md` | Build evaluation with the verdict, requirement outcomes, review evidence, residual risks, and blockers. |
| `standalone-receipt.md` | Separate evaluation of a standalone review. Build tests are marked `not_applicable`. |

### Enforcement Split

| Boundary | Enforced By | What It Covers |
| --- | --- | --- |
| **Workflow, approval & digest guardrails** | `secondnature-core` (deterministic) | External storage enforcement (`UNSAFE_DATA_ROOT`), verbatim intent capture with default-reject credential scanning across all persisted tool inputs (`sensitiveInputHandling: "reject"` default; explicit `"redact"` / `"warn"` overrides), explicit opt-in `workflowMode: "full" | "focused"` (anti-downgrade guard blocking `full -> focused` in place), requirement ID reservation & duplicate rejection, orthogonal stop/hold states (`PAUSED_USER`, `BLOCKED_PERMISSION`, `STOPPED_LIMIT`, `CHANGE_REVIEW`) enforced by a centralized write guard, strictly read-only lock-free `sn_project_status` and `sn_delivery_receipt` tools separated from mutating `sn_project_control`, multi-run archiving (`startNewRun: true` with retry deduplication) & standalone isolation (`scope: "standalone"`), `proposalHash` approval lock binding claims, leases, and evidence (with withdrawal revocation, replacement invalidation, material `ticketUpsert` reopen + downstream dependents, and live local preview byte verification — URL-only previews are labeled metadata-only), preserved approved `limitOverrides` across pause/resume/restart, sealed Planner A/B slots bound to `briefHash` and submitted plan hashes (plus coherent `single_plan` when `requireIndependentPlans: false`), symmetric overlapping-path ownership locks, batched integrator sibling lease release, distinct host-reported worker IDs across code contributors (specialists + code-writing integrators), Ticket QA, testing, Maintainer, Edge-Case, and Visual QA reviewers (plus `hasUi: true` rejecting `applicable: false` and `UNVERIFIED_VISUAL`), immutable engine-minted `manifestToken` binding all delivery evidence, optional `evidenceFiles` SHA-256 hashing on test/review/visual reports (invalidated on file tamper or removal), preserved declared `artifactPaths` with explicit auditable removal, POSIX execution-bit digests (`0755 -> 0644` invalidates) and separated directory depth (`<=256`) vs symlink depth (`<=40`), file-diff-audited single-use `reopenScope: "targeted"` carryover (preserving code reviews only for pure visual style/raster/font asset edits inside reopened ticket ownership and automatically revoking carryover on executable source, config, non-visual artifact, or out-of-scope changes), honest `readyToEvaluate` vs `currentlyVerified` status aligned with live workspace + artifact + evidence-file + hygiene checks, crash-recovery lease reconciliation, and diff-only comment/bloat hygiene scanning. |
| **Evidence substance & worker authentication** | Independent host subagents (pinned by core) | Running real test suites, reviewing code for defects/edge cases, inspecting live rendered UIs, and isolating subagent identities. `secondnature-core` enforces distinctness on reported `workerId` strings, required check structure, and live digest / `manifestToken` match, but cannot cryptographically authenticate worker identities without host enforcement. |
| **OS safety, execution & spend** | Host (Codex / Antigravity) & OS | OS sandboxing, filesystem/network/command approval prompts, subagent isolation, graphical browser surfaces, and account quotas/billing. Standard host usage applies, and Secondnature never enables overages, provisions paid services, or alters billing. |

### Verified Local Codex Findings (`codex-cli 0.177.4 / 0.178.0`)

The following observations come from previous releases on local Codex (`codex-cli 0.177.4 / 0.178.0`) and the ChatGPT/Codex Desktop App. They do not qualify a new build. Six observed host behaviors are explicitly accounted for in the plugin design:

- **Honest MCP tool annotations (`v1.0.0`) & Codex approval policy:** All 18 `sn_*` tools declare `openWorldHint: false` with every `inputSchema < 4,096 B`. `sn_project_status` and `sn_delivery_receipt` are strictly read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, zero disk/lock writes). Seven strictly additive tools (`sn_project_init`, `sn_record_research`, `sn_plan_submit`, `sn_ticket_claim`, `sn_record_tests`, `sn_record_review`, `sn_record_visual_qa`) declare `readOnlyHint: false`, `destructiveHint: false` and refuse overwrites/archiving/invalidation (`USE_PROJECT_RESET`, `PROPOSAL_INVALIDATION_FORBIDDEN`, `EVIDENCE_ALREADY_RECORDED`). The remaining 9 destructive/state-updating tools (`sn_project_reset`, `sn_project_control`, `sn_update_brief`, `sn_plan_finalize`, `sn_ticket_upsert`, `sn_proposal_create`, `sn_proposal_approve`, `sn_ticket_transition`, `sn_verify_delivery`) declare `destructiveHint: true` (with `sn_ticket_upsert` also `idempotentHint: true`). Interactive Codex (`approval_policy = "on-request"`) prompts the user before destructive-annotated MCP calls. Under non-interactive `codex exec -s workspace-write -c 'approval_policy="never"'` without user MCP approval, `codex-cli 0.178.0` rejects destructive-annotated `sn_*` calls (`MCP tool call requires approval, but approval policy is never`). Non-interactive runs require either `--approve-for-me` or explicit user-configured MCP approval in Codex `config.toml` — verified live on `codex-cli 0.178.0`:
  ```toml
  [plugins."secondnature@secondnature".mcp_servers.secondnature]
  default_tools_approval_mode = "approve"
  ```
  (Replace `@secondnature` if you installed under a custom `--marketplace-name`; Secondnature never edits `config.toml` automatically.)
- **Clean subagent isolation (`fork_turns: "none"`):** On `codex-cli 0.178.0`, `collaboration.spawn_agent` defaults to `fork_turns = "all"`, inheriting the full parent history unless explicitly disabled. Secondnature instructs Codex to pass `fork_turns: "none"` with compact handoff paths/IDs so blind planners, specialists, testers, and reviewers stay truly independent and avoid replaying parent conversation history.
- **`--approve-for-me` implies `workspace-write`:** In non-interactive `codex exec`, do not pass `--approve-for-me` alongside `-s workspace-write` — Codex rejects the combination because `--approve-for-me` selects `workspace-write` automatically.
- **Read-only subagent TOML inheritance:** Under a `workspace-write` parent session, custom `.codex/agents/*.toml` files declaring `sandbox_mode = "read-only"` inherit `workspace-write` rather than receiving OS-level read-only enforcement. Read-only roles therefore combine prompt discipline with workspace diff checks.
- **Blind Planner A/B isolation via metadata-only replies:** Because `collaboration.list_agents` exposes a completed subagent's final reply verbatim in `agent_status.completed`, planners write all architectural content exclusively into private sealed storage via `sn_plan_submit`, never call `list_agents` or `send_message`, and return only `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }` in their final message.
- **Headless vs. graphical Visual QA:** Both Codex Desktop App Web preview + Chrome Visual QA (`Cadence`) and Codex CLI local Chrome Visual QA (`Folio v3`) are live-verified. In headless/terminal runs without a graphical inspection surface, visual acceptance remains explicitly marked `UNVERIFIED_VISUAL` rather than fabricating a pass.

### Live-Observed Antigravity Runtime Findings (`agy 1.5.31`)

Earlier live diagnostics on Google Antigravity `1.5.31` surfaced four host runtime behaviors directly enforced by `packages/antigravity-plugin`:

- **Dynamic MCP tool injection (`inheritMcp: true`):** `call_mcp_tool`, `list_resources`, and `read_resource` are injected dynamically at runtime by `inheritMcp: true` and are **not** static `tools:` registry keys. Listing them in agent `tools:` frontmatter causes startup failure (`unknown component: tool "..." not found in registry`); all 14 bundled agents set `inheritMcp: true` and omit those 3 names from static `tools:` (validated and rejected on tamper).
- **Top-level orchestrator 1-shot `browser` capture (no nested `browser`):** Live Antigravity blocks invoking the built-in `browser` subagent from inside nested subagents. `preview-designer` and `visual-ux-inspector` exclude `invoke_subagent`/`manage_subagents`; the **main orchestrator** starts the local server (`run_command(IsDaemon: true)`), invokes `browser` directly (`invoke_subagent(TypeName="browser", Model="flash")`) to capture the complete visual checklist in one pass (desktop `>=1280px` & mobile `~390px` Light/Dark with `scrollWidth <= clientWidth`, empty/populated/inline-validation error states, closed+open dropdown menus, keyboard traversal, and zero console/404 errors + `BROWSER_HOST_FACTS`), stops the daemon (`manage_task(Action="kill")`), and passes host-verified screenshots + facts to `secondnature-visual-ux-inspector` in one batched verification wave.
- **Right-sized `model:` tiers:** Discovery and mechanical roles (`researcher`, `ticket-planner`, `integrator`, `ticket-qa`) run on `model: flash`, while architectural, coding, preview, and final review roles (`planner-a`, `planner-b`, `plan-critic`, `preview-designer`, `discipline-lead`, `specialist`, `e2e-tester`, `final-review-maintainer`, `final-review-edge-cases`, `visual-ux-inspector`) stay on `model: inherit`.
- **Localhost sandbox server binding:** Binding local preview and app dev servers on `localhost` inside the macOS sandbox is verified, allowing direct top-level `browser` inspection without lifting OS sandboxing.

### Host Decisions

The [v1.0.0 qualification matrix](evaluation/qualification-matrix.md) separates local release checks from the December 19 CLI and desktop trials. Both desktop apps rendered proposal cards. If Codex Desktop marks a click as `untrusted_input`, confirm once in chat. The Antigravity App accepted approval from the card. CLI users can approve in text. Without a working browser, visual QA stays unverified.

1. **Local Codex first (primary — live-qualified on CLI & Desktop App):** Full workflow built and live-qualified on both `codex-cli 0.177.4 / 0.178.0` and the Codex Desktop App (including Web preview and live Chrome Visual QA) using an independently installable, MIT-licensed local/repository marketplace so safeguards are never stripped for public directory eligibility.
2. **Google Antigravity App second (Phase 5 — live-qualified):** Independent native Antigravity plugin bundle (`packages/antigravity-plugin`: `plugin.json`, `mcp_config.json`, `skills/`, 14 bundled `agents/secondnature-*.md` subagents with `inheritMcp: true` and zero static dynamic-MCP tool names, `model: flash` for discovery and mechanical roles, no-write read-only shell under `sandbox` for discovery/review/QA/visual roles, shell-free blind planners with static `['read_file', 'send_message']` allowlists — noting honestly that `$PLUGIN_DATA/.../tasks.json` remains technically readable via `read_file` — top-level orchestrator 1-shot `browser` capture, MCP `secondnature://references/*` resources, and session-scoped `rules/AGENTS.md` that instructs the host to activate Secondnature only on explicit requests or when continuing an active run) sharing the exact same `secondnature-core` engine and methodology. Verified across `agy 1.5.31 --strict` validation, bundled MCP runtime, integration tests, and a live end-to-end Antigravity App build reaching `VERIFIED`. Users stay cleanly in one host. Gemini Apps and deprecated Gemini CLI stay off the target list.

See [PRODUCT.md](PRODUCT.md) for full product requirements, [ARCHITECTURE.md](ARCHITECTURE.md) for the complete technical reference, and [AGENTS.md](AGENTS.md) for repository working agreements.

---

## Testing and comparing builds

Run `npm run typecheck && npm run build && npm test` after installing dependencies with `npm ci`. The test command includes the local site routes, setup guide and content security policy. To run just the site checks use `npm run test:site`. For a browser preview run `node site/serve.mjs` and open the printed local address.

The [evaluation guide](evaluation/README.md) includes five fixed projects, independent checks and a blank scorecard. See the [qualification record](evaluation/qualification-matrix.md) for trial results, timeouts and baseline limitations. Running live trials consumes host usage and requires separate authorization.

## Forking & License

Secondnature requires zero original-publisher infrastructure. To fork, customize, and install your own build:

```bash
npm run typecheck && npm run build && npm run package:codex && npm run package:antigravity && npm test
```

Edit methodology skills, roles, rubrics, or templates under `packages/methodology/`, or adjust engine rules under `packages/core/`, then install or upgrade directly into your personal or team repository marketplace.

Released under the [MIT License](LICENSE).
