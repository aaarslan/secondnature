# Secondnature Architecture

**Status:** Approved for implementation.  
**Primary target:** Local Codex in the ChatGPT desktop app.  
**Secondary target:** Local Google Antigravity App (independent native bundle sharing the same core engine and methodology).  
**Distribution:** Free, MIT-licensed, forkable open-source local package first.

---

## 1. Design Thesis

Secondnature turns the AI coding assistant the user already uses into a disciplined, multidisciplinary software team — accessible from **one conversation, in one host, with zero context rot**. The goal is finished, maintainable, professional-grade software every time — never bare-minimum demo porn, placeholder slop, or lowered bars.

To avoid both extremes (a fragile prompt-only plugin that drifts and loses state vs. a six-month custom agent runtime), the architecture splits cleanly into **80% engineering workflow and craft** and **20% thin deterministic state and guardrails**:

```text
USER (one conversation, one host)
  │
  ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 1 — Host Native Capabilities (Codex / Antigravity) │
│  • Conversation, subagents & clean worker contexts       │
│  • OS file/command sandbox & host permission prompts     │
│  • Native questions, interactive previews & browser/UI   │
│  • Account models, quotas & billing settings             │
└──────────────────────────┬───────────────────────────────┘
                           │ stdio MCP (12 focused tools)
                           ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 2 — Thin Local State & Gatekeeper                  │
│           (secondnature-core, TypeScript / Node.js ≥ 22) │
│  • 4 compact records: brief, decisions, plan, tasks      │
│  • Verbatim intent anchor & anti-drift traceability      │
│  • Revision-bound approval lock (proposal_hash)          │
│  • Sealed Planner A / Planner B submission slots         │
│  • Structural limits: concurrency, depth, retries, disk  │
│  • File ownership locks, author ≠ reviewer, crash resume │
│  • Static hygiene check (stray comments, temp bloat)     │
└──────────────────────────┬───────────────────────────────┘
                           │ governs & informs
                           ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 3 — Engineering Methodology & Craft                │
│  • Progressive-disclosure skills & specialist roles      │
│  • High-bar Visual UX/UI rubric & exact review prompts   │
│  • Zero-comment code & end-of-phase high-value testing   │
│  • Customizable human-readable SECONDNATURE.md           │
└──────────────────────────────────────────────────────────┘
```

### What we deliberately do NOT build
- **No custom OS sandbox, VM hypervisor, or shell/file interceptor.** The host already enforces OS-level sandboxing and command/file permissions.
- **No model proxy or token-billing firewall.** Token spend is not a hard constraint when delivering polished software; account-level usage and overage settings stay with the host.
- **No heavy workflow database or sprawling artifact folders.** Just four compact, inspectable project records stored privately outside the user's git tree.

---

## 2. Honest Responsibility & Enforcement Boundary

Every guarantee names who enforces it, how it can fail, and how failures are detected:

| Concern | Enforced By | Mechanism | Failure Mode & Detection |
| --- | --- | --- | --- |
| Verbatim request & anti-drift tracking | `secondnature-core` (deterministic) | Immutable request record + requirement-to-ticket traceability in `brief.md` and `tasks.json`. | Coordinator skips calling `sn_project_init` → entry skill requires an active project ID before any phase starts; missing link fails `sn_verify_delivery`. |
| Proposal approval before coding | `secondnature-core` (deterministic) | `sn_ticket_claim` rejects all implementation tickets until `sn_proposal_approve` matches the current `proposal_hash`. | Model directly edits files via native tools without claiming a ticket → host permission prompts + workspace baseline diff on integration/QA catches untracked edits. |
| Preventing runaway loops & storage bloat | `secondnature-core` (deterministic) | Hard counters for concurrent workers (default 3), nesting depth (default 2), correction attempts per issue (default 2 + duplicate-failure stop), and pre-dispatch disk headroom check; zero duplicate repo clones or per-worker build trees. | Model spawns untracked subagents directly → role prompts bind all work to ticket IDs; optional host hooks (when installed) can observe or warn on unticketed spawns. |
| Author cannot accept own ticket | `secondnature-core` (deterministic on tracked worker IDs) | `sn_ticket_transition` rejects `ACCEPTED` when `reviewer_worker_id == author_worker_id`. | Host does not supply cryptographic worker IDs → mitigated by dispatching QA in a fresh subagent context with its own assigned lease token issued by `secondnature-core`. |
| Planner A / Planner B isolation | `secondnature-core` + Host | Both receive the same frozen `brief_hash`; submissions go into separate sealed slots and unlock to the Critic only after both submit. On Antigravity, bundled planner agents use explicit tool allowlists excluding peer messaging and transcript reads. | Host allows a subagent to browse sibling artifacts → verified explicitly during Phase 1 host spike using canary markers; if leaked on a host, comparison is flagged incomplete. |
| Zero stray code comments & no premature tests | Methodology + `secondnature-core` static check + Independent QA | Coding roles forbid comments and early unit-test suites; `sn_verify_delivery` runs a deterministic comment scanner over changed source files (preserving only legal/technical directives unless opted in via `SECONDNATURE.md`); Ticket QA rejects violations. | Language-specific edge syntax in comment scanning → backed up by independent Ticket QA and Maintainer Review. |
| OS file/command safety & spending/overages | Host (Codex / Antigravity) | Host sandbox, permission prompts, and user account settings (overages disabled). Secondnature never enables overages, provisions paid services, or changes billing. | User grants host unrestricted approval mode → Secondnature discloses the host boundary upfront and never requests unnecessary privilege escalation. |

> **Observed `codex-cli 0.177.4` host boundaries:** Under a `workspace-write` parent session, custom `.codex/agents/*.toml` `sandbox_mode = "read-only"` settings inherit `workspace-write` rather than being OS-enforced by the host, so read-only subagent roles rely on prompt discipline and workspace diff checks. In parallel subagent runs, `collaboration.list_agents` exposes a finished subagent's final reply verbatim in `agent_status.completed`; blind Planner A/B isolation is therefore maintained by submitting all architectural content exclusively via `sn_plan_submit` into private sealed `$PLUGIN_DATA` storage, forbidding `list_agents` / `send_message`, and returning only sealed metadata JSON (`{ "slot": "A"|"B", "briefHash": "...", "sealed": true }`) in planner final messages.

---

## 3. End-to-End Engineering Workflow

Every phase keeps raw research, terminal output, and failed intermediate attempts inside clean subagent contexts. The main conversation stays short, calm, and free of context rot.

```mermaid
flowchart TD
    A["1. Request & Intake"] --> B["2. Research Worker"]
    B --> C["3. Clarify Product Decisions"]
    C --> D["4. Independent Plans: A & B"]
    D --> E["5. Independent Plan Critic"]
    E --> F["6. Dependency Ticket Graph & Interactive Preview"]
    F --> G{"7. User Approval"}
    G -- "Revise affected slice" --> F
    G -- "Approved (proposal_hash locked)" --> H["8. Dynamic Teams: Clean Implementation + Ticket QA"]
    H --> I["9. Integration & Assembly"]
    I --> J["10. End-of-Phase High-Value Testing"]
    J -- "Defect found (max 2 retries)" --> H
    J -- "Passed on delivered revision" --> K["11. Two Independent Final Reviews"]
    K -- "Blocking finding" --> H
    K -- "Passed" --> L["12. Running-App Visual UX/UI Inspection"]
    L -- "Discrepancy found" --> H
    L -- "Passed" --> M["13. Verified Delivery"]
```

### Phase-by-phase breakdown

1. **Intake & Environment Preflight**
   - `sn_project_init` preserves the user's request verbatim, locates or creates the private project state, loads `SECONDNATURE.md` (if present), checks existing uncommitted git changes (protected baseline), and records workspace disk baseline.
   - Identifies whether the user asked for a **full build** or an **individual service** (`research`, `design`, `review`, `optimize`). Only the user can narrow an assignment.

2. **Proactive Discovery & Research (Clean Subagent)**
   - A `researcher` subagent inspects the repo conventions, local toolchain/prerequisites, current primary documentation, platform constraints, privacy/security risks, and viable stack options — without installing anything or modifying files.
   - Stores concise, dated conclusions and source URLs in `decisions.md`. Main chat receives a brief summary, never raw search dumps.

3. **Plain-Language Clarification**
   - Secondnature resolves routine, reversible engineering choices itself.
   - Asks only consequential questions that change the user's experience, ownership, platform, or risk — offering a **Recommended** option, clear alternatives, trade-offs, and a custom answer path (using native question controls where supported, concise text otherwise).
   - Answers update `brief.md` with clear separation between **original request**, **approved requirements**, **amendments**, **decisions**, and **open questions**.

4. **Two Competing Independent Plans + Critic**
   - Freezes `brief.md` + `decisions.md` into `brief_hash`.
   - Launches two clean planners simultaneously:
     - **Planner A (Simplicity & Maintainability):** minimal dependencies, native platform fit, straightforward architecture, lowest operational burden.
     - **Planner B (Product Experience & Extensibility):** elevated UX opportunities, clean extensibility, performance, thoughtful alternatives.
   - Both write to sealed slots via `sn_plan_submit`. Neither sees the other's work.
   - **Independent Critic** evaluates both against **intent, usability, technical suitability, maintainability, complexity, reliability, resource efficiency, and verifiability**, then selects A, selects B, merges specific pieces, or rejects both with concrete reasons.

5. **Dependency-Ordered Tickets & Isolated High-Fidelity Preview**
   - **Ticket Planner** creates dependency-ordered tickets in `tasks.json`. Every ticket traces back to an approved requirement or explicit technical dependency, specifies file/interface ownership, and lists acceptance criteria. Focused research subagents resolve any remaining technical unknowns before implementation.
   - **Preview Designer** creates an isolated, high-fidelity preview:
     - **UI products:** an interactive HTML/CSS/JS prototype (or platform preview) exercising principal journeys, realistic content, empty/loading/error/recovery states, and responsive breakpoints, with simulations clearly labeled and strictly isolated from production code and real data.
     - **Non-UI products:** representative input, output, invalid-input, and failure/recovery demonstrations.
   - `sn_proposal_create` computes `proposal_hash` over `(brief + plan + preview + tickets + structural limits)`.

6. **Informed Approval & Targeted Revision**
   - User reviews plain-language scope, exclusions, risks, and interacts directly with the preview.
   - Feedback triggers a **surgical revision** of only the affected brief/plan/preview/tickets (never regenerating unaffected work) and produces a new `proposal_hash`.
   - Implementation unlocks only on explicit approval of the current `proposal_hash`. Any later scope change puts affected tickets into `CHANGE_REVIEW`, invalidates stale evidence, and requires re-approval of the delta.

7. **Dynamic Teams: Clean Implementation + Lightweight Independent Ticket QA**
   - Only the disciplines the project actually needs are activated (e.g., UX/UI, client, backend, data, security). Small projects stay lean.
   - Leads coordinate shared interfaces and dispatch tickets via `sn_ticket_claim`, which enforces:
     - All prerequisite dependencies `ACCEPTED`
     - Disjoint file/interface ownership locks (overlapping edits serialize automatically)
     - Concurrent worker limit (default 3) and depth limit (default 2)
     - Workspace disk check (rejects duplicate repo clones or multi-copy build trees)
   - **Specialist Implementation Rules:**
     - Write clean, readable, production-grade code that fits existing conventions.
     - **Zero comments left in generated code by default** (preserve only legally or technically mandatory directives unless explicitly enabled in `SECONDNATURE.md`).
     - **Do not author unit tests during initial implementation.** Focus cleanly on building the working architecture and interfaces so coding agents never drift, hallucinate, or waste cycles fixing stale early tests.
     - Delete confirmed obsolete code within scope directly instead of archiving old copies.
   - **Independent Ticket QA (Author ≠ Reviewer):**
     - Reviews the diff against approved intent (anti-drift check), interface contracts, build/type/lint cleanliness, and the zero-comment / zero-slop standard.
     - Does **not** demand premature unit test suites per ticket.
     - Failure routes concrete evidence back to the responsible discipline (`REJECTED → IN_PROGRESS`), bounded to **max 2 correction attempts per issue** (stopping immediately if the exact same failure repeats without new evidence).

8. **Integration & End-of-Initial-Phase High-Value Testing**
   - **Integration Lead** wires all accepted components together, verifies real interface behavior, produces the clean build, and records a **delivery manifest** (exact source revision + artifact identity).
   - **Independent Tester (End of Initial Implementation Phase):**
     - Once the assembled system and interfaces have settled, writes **only high-value tests** — zero filler, zero brittle mock-mirror tests:
       - End-to-end user journeys covering every approved requirement
       - Integration tests across real module, persistence, and service boundaries
       - Setup, persistence, invalid-input, failure, recovery, and upgrade/migration checks
       - Focused regression tests only for non-trivial invariants or reproduced defects
     - Executes them against the exact assembled revision and logs compact evidence via `sn_verify_delivery`. Any failure reopens only the affected ticket(s) under the bounded retry rule.

9. **Independent Final Reviews (Verbatim Prompts)**
   Two clean, separate reviewers evaluate the integrated revision independently (neither sees the other's report before submission):
   - **Review A — Independent Maintainer Review** *(verbatim)*:
     > If you were the reviewer and long-term maintainer of this repository, would you approve and merge this PR? Independently evaluate the implementation against the original requirements and the existing codebase. Identify any reasons you would hesitate to merge it, explain their practical implications, and support your findings with evidence from the code.
   - **Review B — Evidence-Based Edge Case Discovery** *(verbatim)*:
     > Identify any edge cases, failure modes, or unintended behaviors that the implementation may have overlooked. For every finding, provide concrete evidence that a real user or system can encounter it. Trace the execution path, establish the necessary preconditions, and demonstrate the observable consequences. Clearly distinguish reproducible defects from theoretical concerns.
   - Both reviews explicitly verify **product fidelity** (no drift from original request), **engineering economy** (no unnecessary deps, abstractions, comments, or low-value test bloat), and **real-world usability**.

10. **High-Bar Visual UX/UI Inspection (Running App)**
    For every UI product, an independent visual reviewer inspects the **actual running build** (not source code alone) using the measurable rubric in Section 5. Discrepancies reopen targeted fixes, followed by fresh visual inspection and affected verification checks. If no graphical inspection surface is available, visual acceptance stays explicitly `UNVERIFIED_VISUAL`.

11. **Verified Delivery (and Bounded Improvement Loops)**
    - `sn_verify_delivery` passes only when every approved requirement has valid evidence on the exact delivered revision, end-of-phase tests pass, both independent final reviews have zero unresolved blockers, visual QA passes (for UI), static hygiene checks pass (zero stray comments, no leftover disposable temp files), and active leases are reconciled.
    - Returns: what was delivered, where it lives, how to run/use it, what passed on this exact revision, and residual risks. **Publication/release always remains a separate explicit user decision.**
    - Standalone optimization/improvement requests enforce the full improvement contract before any edit (user benefit, baseline, measurable target, protected behaviors, single hypothesis, equivalent comparison, max 2 attempts).

---

## 4. Clean State Machines

### Project Lifecycle

`REQUESTED → RESEARCHING → CLARIFYING → PLANNING → PREVIEW_READY → AWAITING_APPROVAL → IMPLEMENTING → INTEGRATING → TESTING → FINAL_REVIEW → VISUAL_QA → VERIFIED → DELIVERED`

Any active state may transition cleanly to `PAUSED_USER`, `CHANGE_REVIEW`, `STOPPED_LIMIT`, `BLOCKED_PERMISSION`, `RECOVERING`, or `UNVERIFIED`. A stop or pause is never reported as `DELIVERED`.

### Ticket Lifecycle

```mermaid
flowchart LR
    P["PENDING"] --> R["READY"]
    R --> IP["IN_PROGRESS"]
    IP --> QA["IN_QA"]
    QA -- "Pass (author ≠ reviewer)" --> ACC["ACCEPTED"]
    QA -- "Fail (attempt < 2, new evidence)" --> REJ["REJECTED"]
    REJ --> IP
    QA -- "Fail (attempt = 2 or repeat)" --> ESC["ESCALATED"]
    ACC --> INT["INTEGRATED"]
    INT -- "End-of-phase tests, reviews & visual QA pass" --> VER["VERIFIED"]
    INT -- "Defect found in integration/testing/review/visual QA" --> REO["REOPENED"]
    REO --> IP
```

---

## 5. Measurable Craft, Code & Visual UX/UI Standards

Quality cannot rely on vague prompts like "make it nice." Secondnature ships concrete, checkable gates:

### Code Craft Gate
- **Zero comments in codebase by default:** Automated diff scan fails `sn_verify_delivery` if comments were added in modified source files (exempting only explicit legal/license headers, compiler/linter directives, or explicit project overrides in `SECONDNATURE.md`).
- **Zero low-value tests:** Every test authored at the end of the initial implementation phase must declare which approved requirement, real boundary, or reproduced defect it protects. Trivial getter/setter tests, framework-behavior tests, and mirror-mock tests are rejected by review.
- **No demo porn, slop, or dead weight:** Placeholder layouts, stubbed "coming soon" core interactions, unused dependencies, orphaned files, speculative abstractions, and archived old implementations fail QA and Review A.

### Visual UX/UI Inspection Rubric (For Running Apps)
Every UI build must pass all seven measurable checks on the actual running deliverable:

| Dimension | Concrete Pass Standard |
| --- | --- |
| 1. Preview fidelity | Matches the approved interactive preview's layout, navigation structure, visual tone, and key journeys (or documents approved refinements). |
| 2. Visual hierarchy & layout | Clear primary/secondary focal points, consistent spacing scale, clean alignment, zero awkward overlap, clipping, or unintended horizontal scrollbars. |
| 3. Typography & contrast | Readable font scale and line height; WCAG 2.2 AA contrast (≥ 4.5:1 normal text, ≥ 3:1 large text and interactive UI controls) across supported light/dark themes. |
| 4. Realistic content & edge lengths | Inspected with realistic domain data (never placeholder Latin) plus long labels, multi-item lists, and small/large content extremes without layout breakage. |
| 5. Complete UI states | Verified live: populated state, empty state (with clear next action), loading/pending feedback, invalid input/error state with recovery, and success confirmation. |
| 6. Responsive & keyboard access | Works across target viewports/window sizes; complete keyboard navigation, logical tab order, visible focus indicators, semantic controls, and reduced-motion support where animation exists. |
| 7. Responsiveness & platform fit | Immediate visual feedback on actions (no dead clicks or frozen frames), crisp styling native to the target platform (web, macOS, etc.), and zero console/runtime UI errors. |

---

## 6. Thin Engine Design (`secondnature-core`)

### Runtime Decision — TypeScript on Node.js (≥ 22 LTS)
- Built in strict **TypeScript** running on **Node.js ≥ 22 LTS** using the official **`@modelcontextprotocol/sdk`** reference SDK and **zero native C++ addons**.
- **Rationale:**
  - **Protocol stability & exact schemas:** Uses the reference MCP SDK with compile-time TypeScript types and runtime schema validation (`zod`) so tool calls return deterministic, well-typed responses.
  - **Fast in practice:** A stdio MCP server starts once per session (~100 ms) and serves local file/state calls in < 5 ms — imperceptible relative to multi-second LLM turns.
  - **Zero distribution friction & maximum forkability:** Avoids macOS Gatekeeper notarization failures on unsigned compiled binaries, avoids cross-compilation matrices, and makes the entire 12-tool core easy to read, verify, and fork. If a zero-dependency standalone binary is ever needed later, the small 12-tool contract can be packaged or ported cleanly without changing any plugin interface.

### Minimal Durable Storage (4 Canonical Records)
Stored privately outside the user's git repository (`$PLUGIN_DATA/projects/<repo-id>/` on Antigravity; `~/.local/share/secondnature/projects/<repo-id>/` on Codex) so Secondnature **never pollutes the user's repository** with internal workflow files. Writes use atomic temp-file rename plus a lightweight lockfile for safe concurrent worker updates.

| File | Role |
| --- | --- |
| `brief.md` | Verbatim original request, approved requirements, amendments, and acceptance criteria. |
| `decisions.md` | Dated primary-source research conclusions, clarified user choices, and architectural rationale. |
| `plan.md` | Frozen critic comparison, selected architecture, scope/exclusions, and preview reference. |
| `tasks.json` | Project phase, `proposal_hash`, dependency-ordered tickets, active worker leases, ownership locks, retry counts, review findings, delivery manifest, and compact verification evidence. |

Previews and disposable inspection captures live in a strictly bounded temporary preview directory cleaned up on delivery. Users can export a readable summary of the four records at any time.

### Complete MCP Tool Surface (12 Tools)

| Tool | Responsibility |
| --- | --- |
| `sn_project_init` | Initialize/attach project by workspace path, save verbatim request, load `SECONDNATURE.md`, snapshot git baseline & disk headroom. |
| `sn_project_status` | Return compact current phase, active/blocked tickets, structural counters, and crash-recovery reconciliation status for main chat. |
| `sn_record_research` | Store concise dated research findings + primary source URLs into `decisions.md`. |
| `sn_update_brief` | Record clarified decisions or user amendments in `brief.md` (automatically invalidating affected downstream tickets/evidence on amendment). |
| `sn_plan_submit` | Submit Planner A or Planner B into sealed storage tied to `brief_hash`. |
| `sn_plan_finalize` | Unlock sealed plans for Critic, record comparison + selected `plan.md`. |
| `sn_proposal_create` | Validate ticket coverage/DAG + preview ref and compute immutable `proposal_hash`. |
| `sn_proposal_approve` | Record explicit user approval bound to exact `proposal_hash` (unlocks implementation). |
| `sn_ticket_upsert` | Create/update dependency-ordered tickets with requirement links and file ownership scopes. |
| `sn_ticket_claim` | Atomically issue a worker lease after checking approval, DAG readiness, disjoint ownership lock, max concurrency (3), max depth (2), and disk headroom. |
| `sn_ticket_transition` | Advance ticket (`IN_QA`, `ACCEPTED`, `REJECTED`, `ESCALATED`, `INTEGRATED`, `REOPENED`); enforces `author ≠ reviewer`, max 2 retries, and identical-failure early stop. |
| `sn_verify_delivery` | Record delivery manifest, end-of-phase high-value test results, both final reviews, visual rubric check, and deterministic comment/bloat scan; compute authoritative `VERIFIED` / `OPEN` verdict. |

---

## 7. Host Packaging & `SECONDNATURE.md` Customization

One shared core (`secondnature-core` + shared methodology templates), two independently validated native plugin packages:

### 1. Local Codex Package (Primary — ChatGPT Desktop App)
- **Distribution:** Open-source local/repository marketplace (`.agents/plugins/marketplace.json` / `codex plugin marketplace add`), MIT-licensed, forkable with zero publisher dependency.
- **Bundle contents:** `plugin.json`, `mcp.json` (stdio launch of `secondnature-core`), `skills/` (entry workflow + standalone services using progressive disclosure), optional custom agent role templates (`.codex/agents/` via explicit opt-in setup, never silently overwriting global user config), and optional lightweight `hooks.json` for local installs.
- **Visual surface:** Isolated local HTML/app preview opened in the Codex desktop browser for both proposal approval and running-app visual UX/UI inspection.
- **Codex CLI:** Qualified separately after desktop using the user's local system browser for visual previews/QA; marks visual acceptance `UNVERIFIED_VISUAL` in headless environments.

### 2. Google Antigravity App Package (Secondary)
- **Distribution:** Native Antigravity plugin bundle (`~/.gemini/config/plugins/secondnature/` or workspace `.agents/plugins/secondnature/`).
- **Bundle contents:** `plugin.json`, `mcp_config.json` (using `$PLUGIN_ROOT` and `$PLUGIN_DATA`), `skills/`, `agents/` (native bundled specialist agents with **explicit tool allowlists** so Planner A/B cannot read sibling transcripts or send peer messages), `rules/AGENTS.md`, and optional `hooks.json`.
- **Visual & interaction surfaces:** Native `ask_question` cards for clarifying choices, Generative UI / built-in browser for isolated interactive previews and running-app visual inspection, and native reviewable artifacts.

### 3. Human-Readable Specification (`SECONDNATURE.md`)
Works out of the box with strong defaults for non-experts. Any user or team can drop an optional `SECONDNATURE.md` in their repo or user config to tailor the methodology:

```markdown
# SECONDNATURE.md

## Code Craft
- Comments in generated code: none (keep only mandatory legal/compiler directives)
- Testing timing: end of initial implementation phase (high-value integration & E2E only)
- Prefer native platform tooling and minimal dependencies

## Workflow & Autonomy
- Always compare two independent plans for new features or apps
- Require an interactive visual preview before coding UI changes
- Make routine reversible technical choices autonomously; ask only about product trade-offs

## Structural Limits
- Max concurrent workers: 3
- Max delegation depth: 2
- Max correction attempts per issue: 2

## Visual Quality Bar
- Strict WCAG AA contrast, responsive layout, realistic content, full empty/loading/error states
```

**Precedence:** Host/OS permissions → Explicit user request & approved requirements → Structural safety defaults → `SECONDNATURE.md` preferences → Built-in defaults. A spec sheet can customize style and rigor, never waive an approved requirement or grant missing host permissions.

---

## 8. Implementation & Verification Roadmap

Every phase is ordered strictly by dependency and risk, with zero circularity and focused verification at the right boundary:

| Phase | Goal | Concrete Exit Criteria |
| --- | --- | --- |
| **Phase 1 — Local Codex Host Spike** *(tiny disposable probe)* | Validate the 3 real host unknowns on local Codex desktop before wiring the full plugin: (1) local stdio MCP launch from a local marketplace plugin, (2) clean subagent delegation + canary-marker check for planner isolation, (3) local HTML preview in Codex desktop browser. | Observed pass/fail report for all 3 host behaviors on the exact local Codex desktop client. Any host quirk is documented and accounted for. |
| **Phase 2 — `secondnature-core` Engine** | Build the 12-tool TypeScript stdio MCP server, atomic 4-record storage, `SECONDNATURE.md` parser, `proposal_hash` approval lock, DAG/ownership/concurrency/depth/retry/disk guards, crash-recovery reconciliation, and comment/bloat static scanner. | High-value end-of-phase integration tests verify state transitions, ownership conflict rejection, retry/repeat-failure stops, amendment invalidation, crash recovery without duplicate effects, and comment scanner accuracy. Zero stray code comments. |
| **Phase 3 — Engineering Methodology & Codex Package** | Author the progressive-disclosure skills, specialist role prompts (with zero-comment + end-of-phase testing rules), exact verbatim final review prompts, measurable Visual UX/UI rubric, preview templates, and local Codex marketplace package + clean installer/uninstaller. | Fresh local Codex install loads cleanly; active version and tools visible; upgrade and uninstall preserve private project records. |
| **Phase 4 — Complete Local Codex Qualification** | Exercise the actual installed Codex plugin end-to-end across real scenarios: (a) greenfield visual app (e.g., local-first bookmark manager), (b) existing repo with uncommitted edits, (c) non-UI CLI/service, (d) mid-build scope change, (e) QA rejection + bounded retry, (f) interrupted resume, (g) standalone `review` and `optimize` services. | Clean main chat throughout; independent plans & preview approved before coding; zero stray comments; high-value tests authored at end of initial implementation; both verbatim final reviews + running-app visual rubric passed on exact delivered revision; zero disk bloat. |
| **Phase 5 — Antigravity App Package & Qualification** | Build the native Antigravity plugin bundle (`agents/` with strict tool allowlists for blind planners, `skills/`, `mcp_config.json`, `rules/AGENTS.md`, native question/preview wiring) against the exact same `secondnature-core`. | Canary-marker planner isolation verified on Antigravity; independent end-to-end qualification passes on Antigravity App using Gemini models without depending on Codex. |
| **Phase 6 — Codex CLI & Open-Source Fork Readiness** | Qualify Codex CLI visual preview/fallback path, verify clean fork-and-build workflow without original publisher infrastructure, and complete installation/customization docs. | Independent fork packages and installs cleanly; publication to any public directory remains a separate owner decision. |
