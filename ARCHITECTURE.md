# Secondnature Architecture

**Current source** · v1.1.1 exposes 18 MCP tools and five resources. See [test evidence and delivery receipts](#test-evidence-and-delivery-receipts) and the [host qualification record](evaluation/qualification-matrix.md).

**Previous host qualification** · Local Codex CLI (`codex-cli 0.178.0` with published `@secondnature/cli@0.1.6`) passed 8 of 8 submission scenarios. These covered standalone research, blind A/B planning with a critic, a byte-hashed preview, verified delivery, a focused repair with independent QA and final reviews, read-only drift detection after approval, and three controls with no invocation. Interactive Codex Desktop and Google Antigravity App (`agy 1.5.31`) walkthroughs covered v0.1.1.

**Primary target:** Local Codex (ChatGPT desktop app & `codex-cli`).  
**Secondary target:** Local Google Antigravity App (independent native bundle sharing the same core engine and methodology).  
**Distribution:** Free, MIT-licensed, forkable open-source local package first.

---

## 1. Design Thesis

Secondnature turns an existing AI coding assistant into a disciplined software engineering team inside **one conversation, in one host, with focused, isolated subagent contexts**. The architecture splits cleanly into **80% engineering workflow and craft** and **20% thin deterministic state and guardrails**:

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
                           │ stdio MCP (18 tools + 5 resources)
                           ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 2 — Thin Local State & Gatekeeper                  │
│           (secondnature-core, TypeScript / Node.js ≥ 22) │
│  • 4 compact records: brief, decisions, plan, tasks      │
│  • Verbatim intent, multi-run archives & upgrade-in-place│
│  • Revision-bound approval lock (proposalHash)           │
│  • Sealed Planner A / Planner B submission slots         │
│  • Structural limits: concurrency, depth, retries,       │
│    project reopens, disk growth, preview size, lease TTL │
│  • Ownership locks, author != reviewer, recovery/unblock │
│  • Diff-only comment hygiene (JSX/CSS/shell/HTML) & bloat│
└──────────────────────────┬───────────────────────────────┘
                           │ governs & informs
                           ▼
┌──────────────────────────────────────────────────────────┐
│ Layer 3 — Engineering Methodology & Craft                │
│  • 5 progressive-disclosure skills & 14 specialist roles │
│  • 7-dimension Visual UX/UI Rubric + AI Slop Audit       │
│  • Zero-comment code & end-of-phase high-value testing   │
│  • Customizable human-readable SECONDNATURE.md           │
└──────────────────────────────────────────────────────────┘
```

### Deliberate Non-Goals
- **No custom OS sandbox, VM hypervisor, or shell/file interceptor.** The host owns OS sandboxing and permission prompts.
- **No model proxy or token-billing firewall.** Account allowances and overage settings stay with the host.
- **No workflow database or sprawling repo folders.** Four compact, atomic records live privately outside the user's git tree.

---

## 2. Honest Responsibility & Enforcement Boundary

Every guarantee identifies who enforces it, how it can fail, and how failures are detected:

| Concern | Enforced By | Mechanism | Failure Mode & Detection |
| --- | --- | --- | --- |
| Verbatim request, requirement IDs & anti-drift tracking | `secondnature-core` (deterministic) | Immutable `originalRequest` with default-reject credential scanning (`sensitiveInputHandling: "reject"` default; explicit `"redact"` / `"warn"` overrides) across all persisted tool inputs + explicit requirement ID reservation, duplicate ID rejection, conservative legacy ambiguity flagging, and requirement-to-ticket traceability in `brief.md` and `tasks.json`. | Coordinator skips `sn_project_init` -> entry skill requires an initialized project before any phase starts; detected credentials or duplicate/untraced requirements fail validation or `sn_verify_delivery`. |
| External private storage | `secondnature-core` (deterministic) | Before creating any directory, lock, preview, archive, or record, validates explicit `dataRoot`, `$SECONDNATURE_DATA_DIR`, `$PLUGIN_DATA`, and default data paths against the workspace, containing Git worktree, and `.git` / common Git directory (including through symlinks and non-existing descendants). | Unsafe path -> rejects immediately with `UNSAFE_DATA_ROOT` and actionable guidance without deleting or silently moving existing records. |
| Orthogonal stop/hold states & centralized write guard | `secondnature-core` (deterministic) | Separates explicit `holdState` (`PAUSED_USER`, `BLOCKED_PERMISSION`, `STOPPED_LIMIT`, `CHANGE_REVIEW`) from workflow phase and delivery verdict; enforces one centralized write guard across mutating handlers (`claim`, `transition`, `record_*`, `plan_*`, `proposal_*`, `ticket_upsert`, `update_brief`, build-attached research) before and after restart. `evaluate()` and lock-free read-only `sn_project_status()` / `sn_delivery_receipt()` never clear or downgrade an active hold. | Active hold persists across restarts until explicitly resumed (`sn_project_control(resume=true)`) or resolved. |
| Proposal approval, material ticket reopen, plan freshness & preview freshness | `secondnature-core` (deterministic) | `planReview` binds to current `briefHash` and exact submitted `(planAHash, planBHash)` (with explicit `reaffirm` for non-amendment clarifications and `single_plan` when `requireIndependentPlans: false`). `sn_ticket_claim`, `sn_ticket_transition`, and delivery evidence bind strictly to the active `proposalHash` and verified local preview byte hash on disk. Material `sn_ticket_upsert` edits reopen affected integrated tickets and downstream dependents while unchanged upserts remain no-ops. URL-only previews are labeled `metadata_only`. | Model edits files directly without claiming a ticket, changes a ticket materially after integration, or modifies preview bytes after approval -> live digest and preview hash re-checks block transitions and keep evaluation `OPEN`. |
| Delivery freshness, immutable `manifestToken`, nested worktrees & artifacts | `secondnature-core` (deterministic) | `sn_verify_delivery(record_manifest)` mints an immutable engine-generated `manifestToken` bound to `(runId, proposalHash, previewHash, workspaceDigest, artifactDigest)`, resolves Git paths relative to the containing Git worktree root, preserves declared `artifactPaths` on test-only refreshes (requiring explicit `allowArtifactRemoval: true` + `artifactRemovalReason` to drop declared outputs), hashes POSIX execution-relevant mode bits (`mode & 0o111`), and separates real directory depth (`<=256`, `ARTIFACT_DEPTH_LIMIT_EXCEEDED`) from symlink depth (`<=40`, `ARTIFACT_BROKEN_SYMLINK`). Every `sn_record_tests`, `sn_record_review`, and `sn_record_visual_qa` call must present the exact active `manifestToken`. `sn_project_status` separates `readyToEvaluate` from `currentlyVerified` and stays 100% consistent with `evaluate()` including live hygiene checks. | Stale/late pending reports (even under unchanged Git `HEAD`), `0755 -> 0644` chmod drift, file edits, missing/changed artifacts, or strict comment violations on newly authored tests -> rejected immediately or reported `OPEN` / `currentlyVerified: false`. |
| Visual QA applicability and reviewer independence | `secondnature-core` (deterministic on host-reported IDs) + independent subagents | Derives UI applicability from project state (`hasUi`). Tracks all code-writing contributors (`authorWorkerIds` and `integratorWorkerIds`) in one shared helper and enforces pairwise distinct host-reported worker IDs across code contributors, Ticket QA, tester, required final reviewers (one combined reviewer in Focused, two in Full), and Visual QA reviewer in any submission order, across carryover and restarts. | Missing graphical surface -> stays honestly `OPEN` (`UNVERIFIED_VISUAL`); `hasUi: false` exempts Visual QA cleanly. Note: `secondnature-core` validates reported `workerId` strings and cannot cryptographically authenticate workers without host enforcement. |
| Symmetric ownership locks & standalone isolation | `secondnature-core` (deterministic) | Enforces one symmetric overlapping-path lock rule in both claim directions (`specialist <-> qa`, `specialist <-> integrator`, `specialist <-> specialist`) whenever either role may write, while permitting disjoint concurrent work. Standalone `research` and `review` use `scope: "standalone"` so they never overwrite an active build's manifest, interrupt leases, or force `CHANGE_REVIEW` unless explicitly attached. | Overlapping write claims fail with `OWNERSHIP_CONFLICT`; standalone audits leave active builds undisturbed. |
| Test execution & review substance | Agent-reported evidence + `secondnature-core` structural checks | Engine enforces distinct host-reported worker IDs, exact `manifestToken`, non-empty requirement-traced test suites, fidelity/economy/usability flags, 7 visual rubric flags, file-diff-audited single-use targeted carryover (preserving code reviews only for pure visual asset changes inside reopened ticket ownership and automatically revoking carryover on executable source, config, non-visual artifact, or out-of-scope edits), live digest binding, and explicit `engine_verified` vs `agent_reported` provenance in `sn_delivery_receipt`; actual command execution, test quality, and code-review judgment come from the host subagents. | Weak tests or rubber-stamped review findings -> mitigated by independent subagent contexts, verbatim owner review prompts, and human inspection of the delivery receipt (`receipt.md`). |
| Runaway loops, pause/resume & storage bloat | `secondnature-core` (deterministic) | Hard counters for concurrent workers (default `3`), nesting depth (`2`), per-issue (`issueId`) correction attempts (`2` + identical `failureSignature` stop), project-wide reopens (`maxProjectReopens: 3`, ceiling `1–15`), disk growth (`512 MB`), preview size (`25 MB`), and duplicate `.git` detection. Approved `limitOverrides` persist across pause, resume, and server restarts, and config reloads cannot silently relax approved limits under the same `proposalHash`. | Model spawns untracked subagents -> role prompts bind work to ticket leases; optional host hooks can observe unticketed spawns. |
| Planner A / Planner B isolation | `secondnature-core` + Host | Both bind to the same frozen `briefHash`; plans go to sealed slots in private storage and unlock only to an independent Critic via `sn_plan_finalize`. | Codex exposes sibling replies via `collaboration.list_agents` -> planners forbid `list_agents`/`send_message` and return metadata-only JSON. Antigravity planners run shell-free (`commandExecutionPolicy: "off"`) with static allowlist `['read_file', 'send_message']` and `inheritMcp: true` (parent-only `send_message`), though `$PLUGIN_DATA/.../tasks.json` remains readable via `read_file` -> planners explicitly forbid reading sibling transcripts or `tasks.json` sealed plans. Any leak flags comparison incomplete. |
| Zero stray code comments & deferred tests | Methodology + `secondnature-core` hygiene scan + QA | Specialist and tester roles forbid comments and premature unit tests; `sn_ticket_transition`, `sn_project_status`, and `sn_verify_delivery` run deterministic diff-only comment scanning on pre-existing tracked files (full scan on new files, accurate for JSX/CSS/shell/HTML, preserving mandatory legal/technical directives unless overridden in `SECONDNATURE.md`). | Language edge syntax -> backed up by independent Ticket QA and Maintainer Final Review. |
| OS file/command safety & spending | Host (Codex / Antigravity) & OS | OS sandboxing, tool approval prompts, and account billing settings. Standard host usage applies, and Secondnature never enables overages, provisions paid services, or changes billing. | User grants host unrestricted approval mode -> Secondnature discloses host boundaries upfront and never requests unnecessary privilege escalation. |

> **Verified `codex-cli 0.177.4 / 0.178.0` host boundaries:**
> - **Honest MCP tool annotations & Codex approval policy (`v1.0.0`):** All 18 `sn_*` tools declare `openWorldHint: false` and every `inputSchema` stays `< 4,096 B` (`maxSchema = 2,574 B`). `sn_project_status` and `sn_delivery_receipt` are strictly read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, zero disk/lock writes). Seven strictly additive tools (`sn_project_init`, `sn_record_research`, `sn_plan_submit`, `sn_ticket_claim`, `sn_record_tests`, `sn_record_review`, `sn_record_visual_qa`) declare `readOnlyHint: false`, `destructiveHint: false` and refuse overwrites/archiving/invalidation (`USE_PROJECT_RESET`, `PROPOSAL_INVALIDATION_FORBIDDEN`, `EVIDENCE_ALREADY_RECORDED`). The remaining 9 destructive/state-updating tools (`sn_project_reset`, `sn_project_control`, `sn_update_brief`, `sn_plan_finalize`, `sn_ticket_upsert`, `sn_proposal_create`, `sn_proposal_approve`, `sn_ticket_transition`, `sn_verify_delivery`) declare `destructiveHint: true` (with `sn_ticket_upsert` also `idempotentHint: true`). Interactive Codex (`approval_policy = "on-request"`) prompts before destructive-annotated MCP calls. Under non-interactive `codex exec -s workspace-write -c 'approval_policy="never"'` without user MCP approval, `codex-cli 0.178.0` rejects destructive-annotated `sn_*` calls (`MCP tool call requires approval, but approval policy is never`); non-interactive runs require either `--approve-for-me` or adding `[plugins."secondnature@<marketplace>".mcp_servers.secondnature]` with `default_tools_approval_mode = "approve"` in Codex `config.toml`.
> - **`fork_turns: "none"` for clean subagent isolation:** On `codex-cli 0.178.0`, `collaboration.spawn_agent` defaults to `fork_turns = "all"`. Passing `fork_turns: "none"` with compact `recordPaths` and revision IDs preserves clean-room independence and prevents parent transcript replay across workers.
> - **`--approve-for-me` implies `workspace-write`:** Non-interactive `codex exec` rejects passing `--approve-for-me` together with `-s workspace-write`.
> - **Read-only subagent TOML inheritance:** Under a `workspace-write` parent session, `.codex/agents/*.toml` `sandbox_mode = "read-only"` settings inherit `workspace-write` rather than OS enforcement; read-only roles rely on prompt discipline and workspace diff checks.
> - **Blind planner isolation:** Because `collaboration.list_agents` exposes a finished subagent's final reply verbatim in `agent_status.completed`, Planner A and B submit all architectural content strictly via `sn_plan_submit` into private sealed storage, never call `list_agents` or `send_message`, and return only `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }`.

---

## 3. End-to-End Engineering Workflow

Raw research, command logs, and intermediate diffs stay inside clean subagent contexts so the main conversation remains concise and drift-free.

```mermaid
flowchart TD
    A["1. Intake & Preflight"] --> B["2. Read-Only Research"]
    B --> C["3. Clarify & Freeze Brief"]
    C --> D["4. Blind Plans A & B + Critic"]
    D --> E["5. Ticket DAG & Isolated Preview"]
    E --> F{"6. User Approval (proposalHash)"}
    F -- "Revise affected slice" --> E
    F -- "Approved" --> G["7. Clean Implementation + Ticket QA"]
    G --> H["8. Integration & End-of-Phase Tests"]
    H -- "Defect (max 2/issue, max 3 reopens)" --> G
    H -- "Passed on revisionId" --> I["9. Batched Verification Wave (Reviews A & B + Live Visual QA)"]
    I -- "Blocking defect (targeted or full reopen)" --> G
    I -- "All gates passed" --> J["10. VERIFIED Delivery"]
```

1. **Intake & Preflight (`sn_project_init` / `sn_project_status`):** Captures `originalRequest` verbatim, loads `SECONDNATURE.md`, snapshots dirty git files and disk baseline, returns exact absolute `recordPaths` (`brief`, `decisions`, `plan`, `tasks`, `previewsDir`) and `deliveryManifestChangedFiles`, and detects `full_build` vs. standalone service (`research`, `design`, `review`, `optimize`). Supports in-place standalone-to-`full_build` upgrades (preserving prior research/decisions) and multi-run archiving via `startNewRun: true` (moving finished runs into `runs/`). Resumed runs reconcile expired leases first, allow explicit human recovery of `ESCALATED` tickets via `unblockTicketId` + `humanApprovalNote`, and never replay completed side effects.
2. **Proactive Discovery & Research (`sn_record_research`):** Clean read-only `researcher` audits workspace conventions, local toolchain prerequisites, and current primary docs, storing concise dated conclusions and URLs in `decisions.md`. Never installs packages or mutates files without explicit permission.
3. **Plain-Language Clarification (`sn_update_brief`):** Resolves routine reversible technical decisions autonomously (`decidedBy: "engineering"`). Asks only consequential product, platform, privacy, or UX trade-offs (Recommended option + alternatives + consequences + custom path).
4. **Blind Dual Planning + Independent Critic (`sn_plan_submit`, `sn_plan_finalize`):** Freezes `briefHash` and launches **Planner A** (Simplicity & Maintainability) and **Planner B** (Product Experience & Extensibility) in parallel into sealed slots. An independent **Critic** unlocks both and evaluates them across 8 criteria (`intent`, `usability`, `technical_suitability`, `maintainability`, `complexity`, `reliability`, `resource_efficiency`, `verifiability`), selecting A, selecting B, combining, or rejecting both.
5. **Right-Sized Ticket DAG & Compact Isolated Preview (`sn_ticket_upsert`, `sn_proposal_create`):** **Ticket Planner** derives cycle-free, requirement-traced tickets with disjoint `ownedPaths` using Adaptive Complexity Tiering (e.g., `<= 2` cohesive tickets for small single-runtime apps; 3–5 domain tickets for medium builds; full discipline teams for large multi-service builds). **Preview Designer** builds a compact (`~300–600` lines inside `#preview-stage`, never a 2,000+ line production reimplementation), isolated, visibly labeled interactive UI preview built from `preview-shell.html`, or a non-UI input/output/failure demo. The root agent calls `sn_proposal_create` to lock the revision into `proposalHash`. The engine accepts a raw SHA-256 for a single regular file and stores the canonical digest. URL and inline previews bind metadata only.
6. **Informed User Approval Gate (`sn_proposal_approve`):** Presents scope, exclusions, risks, expected host usage, and preview location, then **stops**. The orchestrator tracks the proposal hash internally. Implementation unlocks only after explicit user approval of the exact `proposalHash`. Pre-approval feedback triggers surgical revision of only the affected slice; post-approval amendments (`sn_update_brief`, `mode: "amend"`) invalidate affected tickets/proposals until re-approved.
7. **Dynamic Teams: Clean Implementation & Independent Ticket QA (`sn_ticket_claim`, `sn_ticket_transition`):** Only needed disciplines activate. Specialists write clean, zero-comment production code without premature unit tests and delete confirmed obsolete code directly. Independent Ticket QA (`author != reviewer`, required for multiple active tickets and optional for one) verifies intent fidelity, interfaces, build/type integrity, and code cleanliness. Rejections carry a stable `issueId` and `failureSignature`, bounded to `maxCorrectionAttempts` (default `2` per distinct `issueId`) with immediate `ESCALATED` stop on repeated identical failure.
8. **Batched Integration & End-of-Phase High-Value Testing (`sn_verify_delivery`):** One batched `integrator` pass wires accepted tickets (automatically releasing sibling integrator leases held by the same worker if any ticket is reopened mid-integration), verifies build/runtime integrity and clean repo hygiene (no stray ad-hoc `checks/` directories in the delivered app root), and records `deliveryManifest` (`revisionId`). An independent tester then authors **only high-value, zero-comment tests** (`e2e`, `integration`, `regression`) under `test/` covering every active requirement on `revisionId`. The tester refreshes the manifest after test changes and calls `sn_record_tests` on the initial run and every reopen.
9. **Batched verification** — Full builds with passing tests and standalone reviews use separate reviewers for the two prompts below. Focused builds assign both prompts to one fresh non-author reviewer. Include the visual inspector for UI work. Dispatch together within worker limits on the same revision and manifest token. The engine accepts `sn_record_visual_qa` once the manifest exists. Wait for the wave to finish before reopening tickets.
   - **Review A — Independent Maintainer Review** *(verbatim)*:
     > If you were the reviewer and long-term maintainer of this repository, would you approve and merge this PR? Independently evaluate the implementation against the original requirements and the existing codebase. Identify any reasons you would hesitate to merge it, explain their practical implications, and support your findings with evidence from the code.
   - **Review B — Evidence-Based Edge Case Discovery** *(verbatim)*:
     > Identify any edge cases, failure modes, or unintended behaviors that the implementation may have overlooked. For every finding, provide concrete evidence that a real user or system can encounter it. Trace the execution path, establish the necessary preconditions, and demonstrate the observable consequences. Clearly distinguish reproducible defects from theoretical concerns.
   - **Running-App Visual UX/UI Inspection + AI Slop Audit (UI builds):** An independent visual inspector evaluates the **actual running deliverable** at `revisionId` against all 7 rubric dimensions and the 7-point AI Slop Audit (Section 5). On Antigravity, the top-level orchestrator captures live screenshots and `BROWSER_HOST_FACTS` directly via `browser` and hands them to `secondnature-visual-ux-inspector`. Without a graphical surface, visual acceptance stays explicitly `UNVERIFIED_VISUAL`.
   - **Scoped Targeted Reopens (`reopenScope: "targeted"`):** Under strict Severity Calibration (`blocking` reopens tickets; `non_blocking` and `theoretical` stay in Residual Risks), all blocking findings from the batched wave are fixed together in one correction pass. For surgical/localized defects after unaffected gates already passed on `revisionId`, `sn_ticket_transition(targetStatus="REOPENED", reopenScope="targeted", invalidateGates=[...])` carries forward unaffected passing approvals from `priorRevisionId` while still mandating fresh `record_manifest`, fresh `sn_record_tests`, and re-verification of every invalidated gate on the new `revisionId` — avoiding 7-subagent full cascades on localized fixes (reserving `reopenScope: "full"` for architectural or cross-cutting reopens).
10. **Verified Delivery & Bounded Optimization:** `sn_verify_delivery(action="evaluate")` returns `VERIFIED` only when every active requirement is tested on `revisionId`, both final reviews approve with zero unresolved `blocking` findings (or carry forward cleanly under `targetedReopen`), visual QA passes (for UI), static hygiene passes, and zero leases remain open. Publication/release stays an explicit separate user decision. Standalone optimization (`secondnature-optimize`) requires a 6-part pre-edit contract (benefit, baseline, target, protected behaviors, single hypothesis, max 2 attempts).

---

## 4. Clean State Machines

### Project Lifecycle (`ProjectPhase`)

`REQUESTED → RESEARCHING → CLARIFYING → PLANNING → PREVIEW_READY → AWAITING_APPROVAL → IMPLEMENTING → INTEGRATING → TESTING → FINAL_REVIEW → VISUAL_QA → VERIFIED → DELIVERED`

Exception / recovery states: `PAUSED_USER`, `CHANGE_REVIEW`, `STOPPED_LIMIT`, `BLOCKED_PERMISSION`, `RECOVERING`, `UNVERIFIED`. A paused, stopped, or unverified state is never reported as `DELIVERED`.

### Ticket Lifecycle (`TicketStatus`)

```mermaid
flowchart LR
    P["PENDING"] --> R["READY"]
    R --> IP["IN_PROGRESS"]
    IP --> QA["IN_QA"]
    QA -- "Pass (author != reviewer)" --> ACC["ACCEPTED"]
    QA -- "Fail (issue attempts < 2, new evidence)" --> REJ["REJECTED"]
    REJ --> IP
    QA -- "Fail (issue attempts = 2 or repeat)" --> ESC["ESCALATED"]
    ACC --> INT["INTEGRATED"]
    INT -- "Tests, reviews & visual QA pass" --> VER["VERIFIED"]
    INT -- "Blocking defect (reopens <= 3)" --> REO["REOPENED"]
    REO --> IP
```

Tickets invalidated or removed by an approved scope amendment may also be marked `WITHDRAWN` via `sn_ticket_upsert`.

---

## 5. Measurable Craft, Code & Visual UX/UI Standards

### Code Craft Gate
- **Zero comments by default (`commentPolicy: "none"`):** Deterministic scanning in `secondnature-core` runs diff-only on pre-existing tracked files (checking only added/modified lines so legacy comments in existing repos are not flagged) and full-file on newly created files, with accurate lexing for JSX, CSS, shell, and HTML alongside C-style/hash/dash languages (preserving only legal/license headers, shebangs, and compiler/linter directives unless overridden in `SECONDNATURE.md`).
- **Deferred high-value tests only (`testingTiming: "end_of_initial_phase"`):** Every test authored after integration must map to an active requirement, real boundary, or reproduced defect. Filler getter tests, mirror-mock tests, and ad-hoc root `checks/` clutter fail review.
- **No demo slop or dead weight:** Stubbed core flows, unused dependencies, speculative abstractions, and archived obsolete copies fail QA and Maintainer Review.

### Visual UX/UI Inspection Rubric (7 Dimensions on Running Builds)

Every UI deliverable must pass all seven measurable dimensions mapped 1-to-1 to `visualQa.rubric` on the live running build:

| # | Dimension (`rubric` Key) | Concrete Pass Standard |
| --- | --- | --- |
| 1 | Preview Fidelity (`previewFidelity`) | Matches the approved preview's layout, navigation IA, visual tone, and core journeys (or documents approved refinements). |
| 2 | Visual Hierarchy & Layout (`visualHierarchyLayout`) | Passes the **Shipped Product Test** (comparable to Linear, Things 3, Raindrop, Raycast, Bear) and **AI Slop Audit**; crisp neutral light-first surfaces (`#ffffff` / `#f8fafc`, plus clean neutral dark unless dark-only is requested), logical top-level nav IA, borderless softly-tinted pills, whisper-subtle hairline card borders, subtle tinted active states, zero overlap/clipping/overflow. |
| 3 | Typography & Contrast (`typographyContrast`) | One coherent modern sans-serif font family across app chrome (serifs reserved strictly for long-form reading/writing apps); accurate WCAG 2.2 AA contrast (`>= 4.5:1` normal & pill text; `>= 3.0:1` strictly where SC 1.4.11 applies: large text, meaningful icons/glyphs, `:focus-visible` rings, and sole-boundary inputs — never forcing `3:1` wireframes on subtle cards/pills/dividers). |
| 4 | Realistic Content & Edge Lengths (`realisticContentEdgeLengths`) | Authentic domain records (zero Lorem ipsum or debug telemetry), real card substance (1–2 line summary + short clean domain), and unbroken layouts across long titles, empty fields, and 0 / 1 / 20+ items. |
| 5 | Complete UI States (`completeUiStates`) | Live populated, clean understated on-canvas empty state (consistent button hierarchy including secondary 1-click "Load sample data" for personal library/productivity apps without faking persistence), loading/pending, inline error + recovery, and non-obscuring human success confirmations. |
| 6 | Responsive & Keyboard Access (`responsiveKeyboardAccess`) | Verified at desktop (`>= 1280px`), tablet (`~768–834px`), and mobile (`~375–390px`) or native window sizes; complete keyboard navigation, visible `:focus-visible` rings, accessible names, and `prefers-reduced-motion` support. |
| 7 | Responsiveness & Platform Fit (`responsivenessPlatformFit`) | Passes the Shipped Product Test and AI Slop Audit; immediate feedback (zero dead clicks/freezes), domain-complete everyday ergonomics, concise functional copy, and zero uncaught console, runtime, or `/favicon.ico` 404 errors. |

### AI Slop Audit (Mandatory Fail Gate)

Visual QA **fails immediately** if any of the seven concrete AI-slop tells appear in live inspection or screenshots:

1. **Mismatched typography or cliché AI theme:** Serif headings glued onto utility/productivity chrome, or generic botanical forest-green + warm cream + leaf logo / neon-gradient templates.
2. **Heavy wireframe or 2px box outlines:** Clunky 2px colored box outlines or heavy wireframe borders around tag pills, badges, cards, active nav items, view toggles, or favorite stars instead of borderless softly-tinted pills, whisper-subtle hairlines, and subtle tinted active states.
3. **Developer/debug telemetry in user-facing copy:** Machine counters in toasts or banners (e.g., `"9 processed · 0 duplicates skipped · 0 reused"`) instead of concise human copy (e.g., `"Loaded 9 sample bookmarks"`).
4. **Visual, layout, IA, and asset glitches:** Broken flex spacing inside buttons, dangling bare text links beside styled buttons, oversized floating empty-state boxes, toasts obscuring primary cards, awkward sidebar truncation beside wasted margin, smart views buried illogically (e.g., `Favorites` under `Tags`), or missing `/favicon.ico` 404s.
5. **Redundant card metadata:** Repeating domain and full raw URL twice on a card while omitting a useful 1–2 line description/summary.
6. **Dark-mode surface disharmony & cramped toolbar rhythm:** Bright light-mode pastel tag/chip backgrounds bleeding onto dark surfaces (must use muted translucent dark-native tints even if automated contrast passes), or cramped right-aligned top toolbar controls lacking balanced breathing room.
7. **Raw native `<select>`, edge-hugging chevrons, & unstyled dropdown menus:** Raw unstyled native OS `<select>` controls, edge-hugging browser chevrons jammed against the right border, and unstyled default browser dropdown menus that clash with the app's design system and theme. All select/dropdown triggers, search inputs, date/form controls, and popovers must match the app's surface/border/radius/theme tokens with balanced right-side chevron inset (`>= 10-12px` from the border and clear spacing from the label) and styled open menus — preferring modern CSS customizable selects (`appearance: base-select` on `<select>` and `::picker(select)` with styled `::picker-icon`, `option`, and `option::checkmark`, paired with a clean non-edge-hugging fallback `appearance: none` + custom inset SVG chevron + `padding-right >= 2.25rem` for unsupported browsers) OR an accessible custom listbox/popover menu (`aria-haspopup="listbox"`, `aria-expanded`, styled floating menu matching app tokens, hover/selected checkmark, viewport-edge placement, keyboard navigation `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Space`/`Escape`, and click-outside dismissal) — with Visual QA inspecting **both closed AND open states** of every dropdown/menu control in both Light and Dark themes (verifying chevron inset spacing, menu surface/radius/elevation, option hover/selected contrast, and zero edge clipping).

---

## 6. Thin Engine Design (`secondnature-core`)

### Runtime & Storage
- **Runtime & Modular Internals:** Strict TypeScript on **Node.js >= 22 LTS** using `@modelcontextprotocol/sdk`, `zod`, and `saxes`, pure ESM with **zero native C++ addons**. Core responsibilities are decomposed into cohesive domain modules with zero circular dependencies: `privacy.ts` (default-reject credential scanning), `carryover.ts` (per-file snapshot diffing and targeted carryover audit), `evidence.ts` (test references, coverage, reviewer identity and verdict checks), `receipt.ts` (structured + Markdown delivery receipt and evidence provenance), `engine-inputs.ts` (exported tool input contracts), `preview.ts` (preview location validation and digest hashing), `engine-state.ts` (shared invariants, locking, hashing, config, and proposal drift), `delivery-evaluation.ts` (eligibility, snapshot evaluation, and status synthesis), `lifecycle.ts` (init, lock-free status, control, research, brief), `planning.ts` (plans, critic, tickets, proposals), `execution.ts` (claims, leases, transitions), `verification.ts` (per-action manifest, tests, reviews, visual QA, evaluation, and lock-free receipt handlers), `comment-scanner.ts`, `git-workspace.ts`, `snapshot.ts`, `hygiene.ts`, `storage.ts`, `config.ts`, and `server.ts`. Shared host-plugin utilities (`packages/plugin-shared/`) compile into each standalone plugin bundle's zero-dependency `cli/shared/` directory via Node subpath imports.
- **Private records and exports** use the first configured location in this order — explicit `dataRoot`, `$SECONDNATURE_DATA_DIR`, `$PLUGIN_DATA`, then `~/.local/share/secondnature`. The engine stores each project under `projects/<sha256(realpath)[0..16]>/` with `0o600` atomic temp-file renames and PID-aware `.lock` concurrency locking.
  - `brief.md` — Verbatim `originalRequest`, approved requirements, amendments, and acceptance criteria.
  - `decisions.md` — Dated primary-source research findings and user/engineering decisions.
  - `plan.md` — Critic verdict, chosen architecture, scope/exclusions, and preview reference.
  - `tasks.json` — Authoritative JSON state: phase, `proposalHash`, ticket DAG, active leases, `ownedPaths`, per-issue retry counts, `totalProjectReopens`, reviews, `deliveryManifest`, and verification evidence.
  - `receipt.md` and `standalone-receipt.md` — Separate Markdown exports of build and standalone evaluations.
  - `previews/` — Bounded temporary preview artifacts (`maxPreviewMb`).
  - `runs/` — Archived prior runs created when `sn_project_init` is called with `startNewRun: true`.
- **MCP Reference Resources:** When `PLUGIN_ROOT` (or `SECONDNATURE_PLUGIN_ROOT`) is set, `secondnature-core` also exposes 3 read-only MCP resources from `$PLUGIN_ROOT/skills/secondnature/references/` so subagents running in any workspace directory can read authoritative references via `read_resource` without brittle relative links:
  - `secondnature://references/visual-ux-rubric`
  - `secondnature://references/preview-shell`
  - `secondnature://references/secondnature-config`

### Complete MCP Tool Surface (18 Tools, Frozen in `v1.0.0`)

All 18 tools declare `openWorldHint: false` with every `inputSchema < 4,096 B`. Two tools (`sn_project_status`, `sn_delivery_receipt`) are lock-free read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`); seven strictly additive tools (`sn_project_init`, `sn_record_research`, `sn_plan_submit`, `sn_ticket_claim`, `sn_record_tests`, `sn_record_review`, `sn_record_visual_qa`) declare `readOnlyHint: false`, `destructiveHint: false`; nine destructive/state-updating tools (`sn_project_reset`, `sn_project_control`, `sn_update_brief`, `sn_plan_finalize`, `sn_ticket_upsert`, `sn_proposal_create`, `sn_proposal_approve`, `sn_ticket_transition`, `sn_verify_delivery`) declare `destructiveHint: true` (with `sn_ticket_upsert` also `idempotentHint: true`). Six payload-heavy tools (`sn_project_init`, `sn_project_reset`, `sn_project_status`, `sn_project_control`, `sn_verify_delivery`, `sn_delivery_receipt`) accept optional `compact: true` to replace large path arrays and per-file hash maps with counts and up to five sample paths while leaving saved state, enforcement gates, and error responses unchanged. On `sn_project_status` and `sn_verify_delivery(action="evaluate")`, `compact: true` compacts both `content` text and `structuredContent`; on `sn_delivery_receipt`, `compact: true` defaults to compacted JSON text (while an explicit `format` still controls Markdown inclusion) and keeps full `structuredContent` for its MCP App within the size limit. Progressive SEP-1865 MCP Apps (`ui://secondnature/proposal-review`, `ui://secondnature/delivery-receipt`) attach to `sn_proposal_create` and `sn_delivery_receipt` alongside `structuredContent` and text output.

| Tool | Responsibility |
| --- | --- |
| `sn_project_init` | Strictly additive project init/attach: preserves verbatim `originalRequest`, optional `initialResearch`/`initialDecisions`, `workflowMode: "full" \| "focused"`, opt-in `strictCriterionCoverage` (default `false`), default-reject credential scanning, optional `compact: true`, external `recordPaths` (including `receipt`, `visualQaDir`). Refuses archiving or proposal-invalidating upgrades (`USE_PROJECT_RESET`). |
| `sn_project_reset` | Destructive lifecycle tool archiving prior runs (`startNewRun: true`, `runRequestId` ring-buffer dedup, `expectedCurrentRunId`), applying proposal-invalidating upgrades (`workflowMode`, `hasUi`, `limitOverrides`), and supporting optional `compact: true`. |
| `sn_project_status` | **Strictly read-only (`readOnlyHint: true`, zero disk/lock writes).** Returns compact anti-drift status (further compacted via optional `compact: true`), `recordPaths`, `activeWorkerLeases` (with `worktreePath`/`branchName` merge-before-kill guidance), `reviewTopology`/`ticketQaMode`, `deliveryManifest`, `readyToEvaluate` vs `currentlyVerified`, `antiRewardHacking`, and `structuredContent`. |
| `sn_project_control` | Mutating control-plane tool to reconcile expired leases, release a specific lease, unblock an `ESCALATED` ticket with `humanApprovalNote`, set orthogonal holds (`PAUSED_USER \| STOPPED_LIMIT \| BLOCKED_PERMISSION`), or `resume` (supports optional `compact: true`). |
| `sn_delivery_receipt` | **Strictly read-only (`readOnlyHint: true`, zero disk/lock writes).** Returns JSON/Markdown receipt (`engine_verified`, `receipt_parsed`, `agent_reported`, `carried_over`, `stale`, `unverified`, `not_applicable`) with `criteriaCoverageLabel`, `antiRewardHacking`, optional `compact: true` text compaction, and full `structuredContent` bound to `ui://secondnature/delivery-receipt`. |
| `sn_record_research` | Strictly additive research append supporting `sources` and/or `localEvidence` without web URLs. Refuses invalidating active proposals (`PROPOSAL_INVALIDATION_FORBIDDEN`). |
| `sn_update_brief` | Apply `mode: "clarify"` (`requirements[].text` optional on existing IDs) or `mode: "amend"` (invalidates affected tickets and proposals into `CHANGE_REVIEW`). |
| `sn_plan_submit` | Strictly additive sealed Planner `A`/`B` slot submission (`string \| string[]` coerced on `tradeOffs`/`risks`/`dependencies`); refuses overwriting a submitted slot. |
| `sn_plan_finalize` | Unlock sealed plans, record critic/single-plan decision (idempotent replays), or reaffirm after non-amendment clarification. |
| `sn_ticket_upsert` | Upsert/withdraw dependency-ordered tickets with disjoint `ownedPaths`, cycle validation, and material reopen propagation (`idempotentHint: true`). |
| `sn_proposal_create` | Lock `workflowMode`/`reviewTopology`/`ticketQaMode`, requirements, tickets, and preview into immutable `proposalHash`; returns `structuredContent` bound to `ui://secondnature/proposal-review`. |
| `sn_proposal_approve` | Record approval/decline/withdrawal bound to exact `proposalHash` (idempotent replays; revokes leases/evidence on withdrawal). |
| `sn_ticket_claim` | Issue one `specialist`/`qa`/`integrator` lease or an ordered, atomic `claims[]` batch. One project lock covers approval, capacity, per-ticket checks, ownership against active and requested leases, and one durable state update. Each entry supports `parentLeaseId`, `worktreePath` validation and `branchName` capture. Single-ticket builds may claim `integrator` from `IN_QA`. |
| `sn_ticket_transition` | Advance `IN_QA`/`ACCEPTED`/`REJECTED`/`INTEGRATED`/`REOPENED` with `worktreePath` hygiene on `IN_QA`/`ACCEPTED`, canonical workspace hygiene + field clear on `INTEGRATED`, retry/reopen caps, and targeted carryover. |
| `sn_verify_delivery` | `record_manifest` (mints immutable `manifestToken`, optional `auditWaivers`) or `evaluate` (authoritative `VERIFIED`/`OPEN` gate, anti-reward-hacking diff audit, external `receipt.md`, `structuredContent`); both actions accept optional `compact: true` (omit on `record_manifest` when full `changedFiles` is needed). |
| `sn_record_tests` | Strictly additive end-of-phase test evidence with optional structured `testReceipt` (`TAP`/`node_test_tap`/`JUnit`/`Vitest JSON`/`Jest JSON` -> `receipt_parsed`, `TEST_RECEIPT_MISMATCH`). |
| `sn_record_review` | Strictly additive final review (`maintainer`/`edge_cases` for Full `dual_parallel` & standalone; `combined` for Focused `combined_single`; Refute-or-Promote fields). |
| `sn_record_visual_qa` | Strictly additive visual inspection bound to `manifestToken`, `hostSurface`, and `browser-facts.json` in `recordPaths.visualQaDir` (`unverified_*` forces `passed = false`). |

### Test evidence and delivery receipts

Builds record test evidence through `sn_record_tests`. The tester supplies one or more suites for the current manifest. Each suite must reference at least one active requirement. A removed or unknown ID rejects the report before it can replace existing evidence.

For a requirement with acceptance criteria, the tester maps each exercised check to its exact approved text. This example shows a single entry in `tests.suites` for a requirement covering export and restore.

```json
{
  "name": "Import CSV",
  "kind": "integration",
  "requirementIds": ["R1"],
  "criteria": [{ "requirementId": "R1", "criterion": "Restore every row" }],
  "passed": false,
  "details": "Two of the three exported bookings were restored."
}
```

Each `criteria` entry must belong to a requirement listed by that suite. Once a requirement has explicit mappings, its approved criteria must all have passing coverage across the submitted suites. The MCP tool accepts one test report per manifest token. Refresh the manifest before recording a replacement. The field stays optional for compatibility. Requirement-only reports can satisfy requirement coverage, with no credit claimed for individual criteria. The receipt’s `tests.passed` reflects current coverage and evidence freshness, even for older saved reports.

`evidence.ts` computes coverage and worker independence. The delivery checks and receipt use the same rules. `sn_delivery_receipt` returns `receipt` for `format: "json"`, `markdown` for `format: "markdown"`, and both by default. It recomputes the live verdict without writing files. Evaluation saves a separate point-in-time Markdown receipt for each scope.

| `requirements[].testStatus` | Meaning |
| --- | --- |
| `passed` | All linked suites pass and any explicit criterion mappings are complete. |
| `failed` | At least one current linked suite failed, even if another passed. |
| `unverified` | No linked test exists or an explicitly mapped requirement lacks coverage for a criterion. |
| `stale` | Linked evidence no longer applies to the approved version, current files, or referenced evidence files. |
| `not_applicable` | Standalone reviews do not certify build tests. |

The receipt lists `passingTestSuites`, `failingTestSuites`, per-criterion results, and `traceability` (`criteria`, `requirement`, or `none`). Only `passed` rows count toward `summary.requirementsVerifiedByPassingTests`. Test outcomes are agent reports. The engine checks their links and freshness.

The `worker_independence` check compares normalized host-reported IDs separately from review verdicts. Its details list missing roles and conflicts. A collision fails the check, missing reports leave it open, and an independent reviewer can still block delivery. Builds exclude contributors and ticket QA from testing and final review. Standalone reviews compare their own reviewers in isolation. Distinct IDs alone cannot establish who performed the work or how thoroughly.

### Structural Limits & Hard Safety Ceilings

`SECONDNATURE.md` and `limitOverrides` are clamped strictly within hard safety ceilings enforced by `secondnature-core`:

| Limit Key | Default | Allowed Range (Hard Safety Ceiling) |
| --- | --- | --- |
| `maxConcurrentWorkers` | `3` | `1 – 10` |
| `maxDelegationDepth` | `2` | `1 – 4` |
| `maxCorrectionAttempts` (per `issueId`) | `2` | `1 – 5` |
| `maxProjectReopens` | `3` | `1 – 15` |
| `maxDiskGrowthMb` | `512 MB` | `32 – 2048 MB` |
| `maxPreviewMb` | `25 MB` | `1 – 100 MB` |
| `leaseTtlSeconds` | `1800 s` | `60 – 7200 s` |

---

## 7. Host Packaging & `SECONDNATURE.md` Customization

One shared engine (`packages/core`) and methodology (`packages/methodology`), two native host bundles:

### 1. Local Codex Package (`packages/codex-plugin` — Implemented)
- **Distribution:** Self-contained local/repository marketplace bundle with default marketplace name `secondnature` (`~/.agents/plugins/secondnature/` + `~/.agents/plugins/marketplace.json` personal; `<repo>/.codex/plugins/secondnature/` + `<repo>/.agents/plugins/marketplace.json` repo, avoiding collision with Antigravity workspace installs), managed by either the source CLI (`packages/codex-plugin/dist/cli.js`) or the bundled standalone release CLI (`<extracted>/cli/cli.js` for `install`, `upgrade`, `uninstall`, `doctor`). Features strict per-command CLI flag validation, `target === HOME` personal-install protection, normalized `source.path` marketplace ownership verification (deleting a catalog file only when positively created by this installation), `(filename, sha256)` agent TOML tracking preserving modified or renamed/untracked copies, preflighted multi-step rollback transactions across plugin/record/marketplace/legacy/agents, and `doctor` checks verifying every compiled runtime module plus an isolated MCP stdio startup probe and absent-target recovery paths.
- **Bundle contents:** Root `plugin.json` (Agent Plugins 1.0.0 schema + `extensions.com.openai.interface` free of promotional pricing/subscription wording), `.codex-plugin/plugin.json` compatibility fallback, `mcp.json` launching bundled `secondnature-core`, standalone `cli/cli.js`, 5 skills in `skills/`, staged references under `skills/secondnature/references/`, and 14 optional `.codex/agents/secondnature-*.toml` templates under `agent-templates/` (explicit opt-in via `--with-agents`, never installed silently).
- **Visual surface:** Local interactive preview and live app inspection in the Codex desktop browser (or local system browser under Codex CLI; `UNVERIFIED_VISUAL` in headless runs).

### 2. Google Antigravity App Package (`packages/antigravity-plugin` — Implemented & Live-Qualified)
- **Distribution:** Native Antigravity plugin bundle installed atomically into global (`~/.gemini/config/plugins/secondnature/`) or workspace (`<repo>/.agents/plugins/secondnature/`) plugin roots via either the source CLI (`packages/antigravity-plugin/dist/cli.js`) or the bundled standalone release CLI (`<extracted>/cli/cli.js`) with strict per-command flag validation, destination preflight, directory-ownership verification (refusing collisions with legacy Codex repo installs, foreign plugins, symlinks, unknown dirs, or malformed records before mutating), atomic rollback, full runtime-module + isolated MCP stdio startup doctor probes, and absent-target recovery path reporting. Never touches `~/.gemini/config/config.json`; users manage lifecycle in **Customizations** via `[Secondnature](customization://secondnature)`.
- **Bundle contents:** `plugin.json` (`https://antigravity.google/schemas/v1/plugin.json` strict top-level fields + `logo: "assets/logo.svg"` + 3 `suggestedPrompts`), `assets/logo.svg`, `README.md`, `LICENSE`, `mcp_config.json` + lean bundled `server/`, standalone `cli/cli.js`, `skills/` (5 skills with Antigravity host notes + staged `skills/secondnature/references/`), 14 bundled `agents/secondnature-*.md` subagents, and session-scoped plain-markdown `rules/AGENTS.md` (`< 24,000` bytes).
- **Verified `agy 1.5.31` schema & live runtime findings:**
  - **`mcp_config.json` transport & server key:** Omits `"type": "stdio"` (which triggers a `--strict` warning) and uses concise server key `"secondnature"` (runtime-namespaced as `secondnature_secondnature`, avoiding longer keys like `"secondnature-core"` that exceed Antigravity's 64-character prefixed tool-name budget). Uses `${PLUGIN_ROOT}` in `args` and `cwd`, relying on Antigravity's automatic `PLUGIN_ROOT` / `PLUGIN_DATA` environment export without duplicating them in `env`. Exposes all 18 `sn_*` tools, the 3 `secondnature://references/*` MCP resources, and the 2 progressive SEP-1865 MCP App UI resources (`ui://secondnature/proposal-review`, `ui://secondnature/delivery-receipt`) so subagents never depend on unresolvable `../skills/` relative links.
  - **Dynamic MCP tool injection (`inheritMcp: true` vs. static `tools:`):** Live Antigravity `1.5.31` crashed subagent startup with `unknown component: tool "call_mcp_tool" not found in registry` (and identically for `list_resources` and `read_resource`) whenever those names appeared in static `tools:` frontmatter — because Antigravity injects MCP bridge tools dynamically at runtime when `inheritMcp: true` is set. All 14 `agents/secondnature-*.md` files therefore set `inheritMcp: true` and strictly omit `call_mcp_tool`, `list_resources`, and `read_resource` from static `tools:`, while `validation.ts` explicitly rejects any agent listing them.
  - **Right-sized `model:` tiers & static tool allowlists:** All 14 subagents set `mainAgent: false`, `subagent: true`, `inheritMcp: true`, and include `send_message` for parent-reply delivery. Discovery and mechanical roles (`researcher`, `ticket-planner`, `integrator`, `ticket-qa`) use `model: flash`; architectural, coding, preview, and final review roles (`planner-a`, `planner-b`, `plan-critic`, `preview-designer`, `discipline-lead`, `specialist`, `e2e-tester`, `final-review-maintainer`, `final-review-edge-cases`, `visual-ux-inspector`) use `model: inherit`:
    - *Shell-free roles* (`planner-a`, `planner-b`, `discipline-lead`): `commandExecutionPolicy: "off"`, excluding `write_file`, `edit_file`, `run_command`, `manage_task`.
    - *Read-only shell inspection roles* (`researcher`, `plan-critic`, `ticket-planner`, `final-review-maintainer`, `final-review-edge-cases`, `ticket-qa`, `visual-ux-inspector`): exclude `write_file`/`edit_file` and use `commandExecutionPolicy: "sandbox"` with `run_command`/`manage_task` strictly for read-only inspection (`ls`, `rg`, `git status`, `git diff`, non-mutating checks).
    - *Sandboxed builders* (`preview-designer`, `specialist`, `integrator`, `e2e-tester`): `commandExecutionPolicy: "sandbox"` with `['read_file', 'write_file', 'edit_file', 'run_command', 'manage_task', 'send_message']`.
  - **Top-level orchestrator `browser` capture & localhost sandbox binding:** Live Antigravity `1.5.31` blocks invoking the built-in `browser` subagent from inside nested subagents, while localhost server binding works inside the macOS sandbox. `preview-designer` and `visual-ux-inspector` therefore exclude `invoke_subagent`/`manage_subagents`; the **main orchestrator** starts the local preview or app server (`run_command(IsDaemon: true)`), invokes `browser` directly (`invoke_subagent(TypeName="browser", Model="flash")`) across desktop (`>=1280px`), mobile (`~390px`), Light & Dark, and closed+open dropdown states, stops the daemon (`manage_task(Action="kill")`), and passes host-verified screenshot paths + `BROWSER_HOST_FACTS` to `secondnature-visual-ux-inspector` in one batched verification wave alongside Final Reviews A and B.
  - **Blind Planner A/B boundary (honest disclosure):** `secondnature-planner-a` and `secondnature-planner-b` run shell-free (`commandExecutionPolicy: "off"`) with strict static allowlist `['read_file', 'send_message']` and `inheritMcp: true` (excluding `write_file`, `edit_file`, `run_command`, `manage_task`, `invoke_subagent`, `manage_subagents`, and all dynamic MCP tool names), using `send_message` strictly to return sealed metadata JSON to the parent caller ID. Because `read_file` can technically read `$PLUGIN_DATA/.../tasks.json`, isolation relies on `sn_plan_submit` sealed storage plus explicit prompt prohibitions against reading sibling transcripts or `tasks.json` sealed plans.
  - **Session-scoped `rules/AGENTS.md`:** Sections 2 and 3 explicitly apply **only** when a Secondnature skill is active or when resuming an initialized Secondnature project, preventing Secondnature workflow gates, `sn_project_init`, or zero-comment defaults from affecting ordinary non-Secondnature conversations.
- **Visual & interaction surfaces:** Native `ask_question` cards, Generative UI / top-level orchestrator 1-shot `browser` subagent capture for previews and running-app visual QA, and reviewable artifacts. Verified live end-to-end on Antigravity App (`0` bundled subagent startup errors across 18 subagents, metadata-only blind planners, real human `proposalHash` approval gate, batched verification wave, `reopenScope: "targeted"` visual fix cycle, `0` stray comments, and authoritative `VERIFIED` delivery in ~30 minutes).

### 3. Human-Readable Configuration (`SECONDNATURE.md`)
Discovered in order: `<workspace>/SECONDNATURE.md` -> `<workspace>/.secondnature.md` -> `~/.config/secondnature/SECONDNATURE.md` (full reference in [packages/methodology/templates/SECONDNATURE.md](packages/methodology/templates/SECONDNATURE.md)):

```markdown
# SECONDNATURE.md

## Code Craft
- Engineering profile: strict
- Prefer native platform tooling, existing repository conventions, and minimal dependencies

## Workflow & Autonomy
- Independent plans: always require
- Interactive visual preview: always require

## Structural Limits
- Max concurrent workers: 3
- Max delegation depth: 2
- Max correction attempts: 2
- Max project reopens: 3
- Max disk growth MB: 512
- Max preview MB: 25
- Lease TTL seconds: 1800
```

`strict` is the default (`none` comments, `end of initial implementation phase` testing); changing `Engineering profile: strict` to `Engineering profile: adaptive` alone permits `allowed` comments and `continuous` testing (matching local conventions also depends on the coding agent), while adding explicit `Comments in generated code:` or `Testing timing:` lines overrides the preset (`custom`).

**Precedence:** Host/OS sandboxing, file/command permissions, and account billing/usage settings -> Explicit user request & approved requirements -> Hard structural safety ceilings enforced by `secondnature-core` -> `SECONDNATURE.md` preferences -> Built-in Secondnature defaults.

---

## 8. Implementation & Verification Roadmap

| Phase | Status | Goal & Verified Outcome |
| --- | --- | --- |
| **Phase 1 — Local Codex Host Spike** | **Done** | Verified stdio MCP launch, local marketplace discovery, subagent delegation, and blind planner canary boundaries on `codex-cli 0.177.4`. |
| **Phase 2 — `secondnature-core` Engine** | **Done** | Implemented the 12-tool TypeScript stdio MCP server, atomic 4-record storage, `SECONDNATURE.md` parser, `proposalHash` lock, DAG/ownership/concurrency/depth/per-issue `issueId` retry/`maxProjectReopens`/disk guards, crash-recovery lease reconciliation, and comment/bloat hygiene scanner (verified by end-of-phase integration tests). |
| **Phase 3 — Methodology & Local Codex Package** | **Done** | Authored 5 progressive-disclosure skills, 14 roles and optional `.toml` templates, 7-dimension Visual UX Rubric + 7-point AI Slop Audit, neutral `preview-shell.html`, and self-contained `secondnature` marketplace bundler + `install`/`upgrade`/`uninstall`/`doctor` CLI (verified by plugin integration tests). |
| **Phase 4 — Local Codex Qualification** | **Done (CLI & Desktop App)** | Verified live plugin install, skill discovery, blind planner isolation, clean end-to-end builds, Codex Desktop App Web preview + Chrome 7-dimension Visual QA (`Cadence`), Codex CLI local Chrome Visual QA (`Folio v3`), and zero-comment/slop gates on `codex-cli 0.177.4 / 0.178.0` and Codex Desktop App (note: after adding conservative `destructiveHint: true` annotations on 11 mutating `sn_*` tools, `codex-cli 0.178.0` rejects those calls under `approval_policy="never"` unless approved via interactive prompts, `--approve-for-me`, or explicit user Codex `config.toml` MCP tool approval). |
| **Phase 5 — Antigravity App Package & Qualification** | **Done (Live Qualified)** | Built and live-qualified the native Antigravity plugin bundle (`packages/antigravity-plugin`: `plugin.json`, `mcp_config.json`, 5 `skills/`, 14 `agents/` with `inheritMcp: true` and zero static dynamic-MCP tool names, `model: flash` for mechanical roles `ticket-planner`/`integrator`/`ticket-qa`, read-only shell under `sandbox` for discovery/review/QA/visual roles, shell-free blind planners with `['read_file', 'send_message']`, top-level orchestrator 1-shot `browser` capture, MCP reference resources, session-scoped `rules/AGENTS.md`, and atomic `install`/`upgrade`/`uninstall`/`doctor` CLI) sharing `secondnature-core` and methodology; verified against `agy 1.5.31 --strict` (`0` errors, `0` warnings), bundled stdio MCP `$PLUGIN_DATA` + reference resources runtime, independent integration tests, and a full live Antigravity App end-to-end build reaching `VERIFIED` (`0` subagent crashes, blind metadata-only planners, human approval lock, batched verification wave, targeted reopen, `0` comments, and passing live `browser` Visual QA). |
| **Phase 6 — Codex Visual Fallback & Fork Readiness** | **Done** | Verified Codex Desktop App Web preview + Chrome Visual QA, Codex CLI local-browser visual fallback (`UNVERIFIED_VISUAL` in headless runs), zero hardcoded machine or publisher runtime dependencies across tracked source and packaged bundles, and clean independent `npm run typecheck && npm run build && npm run package:codex && npm run package:antigravity && npm test` fork-and-build workflow. |
| **Phase 7 — `v0.1.4` Hardening, Receipts & Unified CLI** | **Done** | Closed targeted carryover with per-file snapshot diffing (`carryover.ts`), enforced default-reject secret scanning (`privacy.ts`), split read-only `sn_project_status`/`sn_delivery_receipt` from mutating `sn_project_control`, added external `receipt.md` with explicit evidence provenance + SHA-256 `evidenceFiles` hashing, added explicit opt-in `workflowMode: "focused"`, modularized `engine.ts` into cohesive domain modules, and shipped zero-dependency unified `@secondnature/cli` (`npx @secondnature/cli install\|doctor\|upgrade\|uninstall\|detect`). |
| **Phase 8 — `v0.1.5` Verdict Parity, Carryover & Installer Hardening** | **Done** | Unified build and standalone evaluation/status/receipt logic into single authoritative helpers (`evaluateBuildSnapshot`, `evaluateStandaloneSnapshot`), isolated `standalone-receipt.md`, blocked `src/spec/` and unowned declared visual artifacts from carryover, centralized recursive sensitive-input validation across all 12 mutating tools, hardened CLI scope/custom-marketplace safety, updated stale `sn_project_control` recovery messages, and split `/install` maintenance copy blocks. |
| **Phase 9 — `v0.1.6` Verification Invariants, Index/Union Carryover & Pre-Lock Privacy** | **Done** | Bound `lastVerifiedDelivery` / `lastVerifiedEvaluation` to evidence fingerprints, evaluated `hygieneFiles` scope, and non-revivable `supersededAt` markers; added fail-closed carryover union + Git-index diffing + unexplained-digest-delta revocation; fixed preview-drift and UI-inapplicable receipt rows; moved `recordResearch`/`updateBrief` privacy checks pre-lock and fixed `redact`/`warn` handling; quoted CLI project paths and clarified Codex upgrade/uninstall cache commands plus source staging quickstart. |
| **Phase 10 — `v0.2.0` Criterion Traceability, Clean Isolation & Codex Approval Hardening** | **Done** | Added per-criterion acceptance traceability in `record_tests` and `receipt.md`, repeatable 5-fixture `evaluation/` harness, non-looping host permission-denial degraded mode, `doctor` runtime-permission separation + live-verified Codex `default_tools_approval_mode = "approve"` guidance, Codex `fork_turns: "none"` clean subagent isolation, compact MCP JSON payloads + `string \| string[]` `evidence` coercion, inline MCP tool signatures, Focused `single_plan` / `inline://` & `chat://` preview fixes, permanent test guidance, and safe 1-ticket orchestrator integration while retaining all independent QA, testing, and dual final review gates. |
| **Phase 11 — `v1.0.0-rc.1` Pre-release Candidate (Stages 1–4 + Core Speedup)** | **Historical freeze** | Hardened JSON storage (`stateEpoch`, owner-token locks, `runs/index.json` ring buffer, `schemaVersion: 1`), diff-scoped standalone hygiene, `dirtyFileLineHashes`, `visualQaDir` + `browser-facts.json`, 18-tool `2/7/9` annotation split (`maxSchema = 2,574 B`), 1-ticket QA bypass & Focused `combined_single` topology, `audit.ts` parsed test receipts & anti-reward-hacking diff audit, Codex `onboardingSkill` & `model_reasoning_effort`, MCP `2025-11-25` + progressive SEP-1865 MCP Apps (`proposal-review`, `delivery-receipt`), `worktreePath` for Antigravity `Workspace="branch"`, automated blind `evaluation/runner.mjs` + `qualification-matrix.md`, historical `v0.1.4`/`v0.2.0` migration suite, `O(1)` batched Git diffs / single-pass evaluation / derived-view fsync reduction (`8.9×` lifecycle speedup, `17.1×` `evaluate`), and reproducible `v1.0.0-rc.1` release ZIPs (`strictCriterionCoverage` default frozen at `false`, opt-in `true`). |
| **Phase 12 — v1.0.0** | **Stable** | Both hosts share the same engine and methodology. See [qualification](evaluation/qualification-matrix.md) for CLI and desktop trials, approval behavior, browser limits and local release checks. |
| **Phase 13 — v1.1.0** | **Stable** | Modularized `core/src` and shared `plugin-shared` v2 standalone CLI layout with full `v1.0.0` backwards compatibility, atomic batch `sn_ticket_claim`, `compact: true` MCP payloads, `saxes` JUnit + strict TAP/JSON receipts, durable `storage.ts` writes, carried-over pure-visual evidence-file drift fix, tightened schema/wave/visual-QA ergonomics, and domain-tailored non-indigo visual craft + achromatic `preview-shell.html`. |
| **Phase 14 — v1.1.1** | **Stable** | Google Antigravity Marketplace packaging polish: 10%-padded `160×160` `assets/logo.svg` (`viewBox="-8 -8 80 80"`) with 1:1 square `viewBox` validation, aligned Antigravity manifest description, Support/Privacy/Terms/Repository links in bundled `README.md`, `0644` staged `LICENSE` mode, and `secondnature.dev` code-block overflow fixes. |
