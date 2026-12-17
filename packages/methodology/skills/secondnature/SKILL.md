---
name: secondnature
description: End-to-end professional software engineering workflow in one conversation via secondnature-core MCP — discovery, blind competing plans, isolated interactive preview, approval gate, clean zero-comment implementation, independent QA, integration, end-of-phase high-value testing, two verbatim final reviews, and running-app visual UX inspection.
---

# Secondnature Full Build Workflow

Use this skill when the user asks to build, create, implement, or extend software end-to-end, or to resume an existing Secondnature build. If the user explicitly narrows their request to a single service (`research`, `design`, `review`, or `optimize`), use the corresponding standalone Secondnature skill instead. Only the user may narrow an assignment.

## Core Operating Discipline

- **One conversation, focused context:** Act as the [Orchestrator](references/roles/orchestrator.md). Delegate heavy research, planning, implementation, QA, testing, review, and visual inspection to clean subagent contexts. Keep the main chat concise and plain-language; never dump raw transcripts or noisy logs unless requested.
- **Full engineering mandate:** Deliver working, maintainable, professional-grade software matching approved intent — never demo shortcuts, placeholder slop, or silently dropped requirements.
- **Honest host boundary:** Tell the user upfront what `secondnature-core` enforces deterministically (external workflow storage outside the workspace and containing Git worktree, verbatim request tracking, revision-locked `proposalHash` binding claims/leases/evidence with revocation and live local preview byte checks, preserved approved limit overrides across resume/restart, sealed plan storage, structural limits, ownership locks, `author != reviewer` on Ticket QA and Visual QA, static comment hygiene, readable declared `artifactPaths`, single-use targeted carryover, and live workspace + artifact digest verification at capture, evidence recording, status inspection, and evaluation), what the host enforces (OS sandbox, file/command permissions, and account usage/billing — Secondnature adds no separate subscription, and standard host usage still applies), and what relies on agent-reported evidence (test execution summaries, review findings, and visual inspection verdicts). Where a host sandbox permits writes inside read-only roles, enforce read-only discipline via role instructions and diff checks; blind A/B planning relies on sealed `$PLUGIN_DATA` storage plus metadata-only planner replies; URL-only previews cannot have remote bytes verified locally and are labeled metadata-only. Never enable overages, provision paid services, or change billing automatically.
- **Subagent & MCP discipline:** Spawn clean, non-forked subagents for each role (using installed `secondnature-<role>` agent definitions when available, or passing the role markdown directly into fresh subagents). Ground every phase in the 12 `secondnature-core` MCP tools and the exact `recordPaths` returned by `sn_project_init` / `sn_project_status` rather than ad-hoc workspace notes.
- **Progressive disclosure:** Load only the reference file needed for the current phase; do not preload all role specifications into the main conversation.
- **Customization:** Honor workspace or user [SECONDNATURE.md](references/templates/SECONDNATURE.md) preferences loaded by `sn_project_init` within hard safety ceilings (`strict` profile by default with zero comments and deferred end-of-phase testing; optional `adaptive` or `custom` profiles available).

## 13-Step End-to-End Workflow

### 1. Request & Intake
- For a new build, call `sn_project_init` immediately with `workspacePath`, verbatim `originalRequest`, `assignmentType: "full_build"`, `hasUi`, and optional `initialRequirements` / `limitOverrides` (passing `startNewRun: true` when starting a fresh build in a workspace with a completed prior run).
- For an existing or interrupted build, call `sn_project_status` with `reconcileExpiredLeases: true` and `resume: true`, and reconcile approvals, amendments, active work, limits, and evidence before resuming. Never replay completed side effects.

### 2. Proactive Discovery & Research
- Spawn a clean subagent with [researcher.md](references/roles/researcher.md) (no workspace mutations, no package installs).
- Inspect and record the workspace directory layout, conventions, local prerequisites, and current primary documentation via `sn_record_research` so shell-free blind planners have complete repository context in `decisions.md`. Ask the user before installing missing prerequisites or changing the environment.

### 3. Plain-Language Clarification
- Resolve routine reversible engineering choices autonomously and record them with `decidedBy: "engineering"`.
- Ask only consequential product, platform, privacy, or UX questions that research cannot resolve. Offer a **Recommended** option, alternatives, practical consequences, and a custom response path (using native question controls when available, concise text otherwise).
- Record approved requirements (each with checkable `acceptanceCriteria`), decisions (`decidedBy: "user"` or `"engineering"`), and remaining `openQuestions` via `sn_update_brief` (`mode: "clarify"`). Wait for user answers if blocking product questions remain open.

### 4. Two Competing Independent Plans (Blind & Metadata-Only)
- Freeze `brief.md` and `decisions.md` at the current `briefHash` returned by `sn_update_brief` / `sn_project_status`.
- When `requireIndependentPlans` is true, spawn two clean, non-forked blind subagents in parallel with distinct `workerId` values:
  - [planner-a.md](references/roles/planner-a.md) (Simplicity & Maintainability) -> `sn_plan_submit` with `slot: "A"`
  - [planner-b.md](references/roles/planner-b.md) (Product Experience & Extensibility) -> `sn_plan_submit` with `slot: "B"`
- Mandatory isolation rule for both planners:
  - NEVER inspect, message, or read the outputs/transcripts of any sibling planner or peer agent; submit all architectural content strictly via `sn_plan_submit` and return ONLY `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }` to the parent orchestrator.
- If either planner leaks design details or host isolation is compromised, flag the gap explicitly and leave independent comparison open.

### 5. Independent Plan Critic
- Wait for both sealed planner metadata replies, then spawn a clean third-party subagent with [plan-critic.md](references/roles/plan-critic.md) and a distinct `reviewerWorkerId`.
- Call `sn_plan_finalize` with `action: "unlock"`, evaluate both plans across all 8 criteria (`intent`, `usability`, `technical_suitability`, `maintainability`, `complexity`, `reliability`, `resource_efficiency`, `verifiability`), and submit `sn_plan_finalize` with `action: "record_review"` (`select_A` | `select_B` | `combine` | `reject_both`).
- If `reject_both`, run a fresh blind planning pass addressing the critic's concrete deficiencies.

### 6. Dependency Ticket Graph & Isolated Interactive Preview
- Spawn [ticket-planner.md](references/roles/ticket-planner.md) to upsert a right-sized, cycle-free DAG of requirement-traced tickets with disjoint `ownedPaths`, crisp `interfaces`, and checkable `acceptanceCriteria` via `sn_ticket_upsert` following **Adaptive Complexity Tiering** (never split 20-70 line modules into micro-tickets):
  - **Small / Single-App (~<= 1,500 LOC, single runtime/app):** **2 cohesive tickets maximum** with cleanly disjoint `ownedPaths`. Target **~8-10 total worker claims** end-to-end while preserving 100% of gates (direct orchestrator dispatch without `discipline-lead`, 1 independent QA pass per ticket, 1 single batched `integrator` pass, 1 end-of-phase testing pass, and 1 batched verification wave covering both independent final reviews plus live Visual QA).
  - **Medium (~1,500-5,000 LOC):** 3-5 domain-aligned tickets; parallel disjoint specialists coordinated via `discipline-lead`; batched integration.
  - **Large / Multi-Service:** Full dynamic discipline leads & parallel specialist teams.
- Delegate focused research for any remaining technical uncertainty.
- Spawn [preview-designer.md](references/roles/preview-designer.md):
  - For UI products: build a crisp, compact, zero-comment interactive prototype (~300–600 lines of clean HTML/CSS/JS inside `#preview-stage` — never a 2,000+ line production-sized reimplementation) inside `recordPaths.previewsDir` built from [preview-shell.html](references/templates/preview-shell.html) and meeting all standards in [visual-ux-rubric.md](references/rubrics/visual-ux-rubric.md) (Shipped Product Test, 7-Point AI Slop Audit, realistic domain data, all 4 UI states, Desktop/Tablet/Mobile viewports, Light/Dark themes, visible simulation labeling, and strict production isolation under `maxPreviewMb`). Text tables cannot satisfy visual approval.
  - For non-UI products: produce a concrete demonstration of representative inputs, outputs, invalid inputs, and failure/recovery flows.
- Lock the proposal via `sn_proposal_create` to validate full requirement coverage and isolated preview metadata and compute the immutable `proposalHash`.

### 7. Informed User Approval Gate (Mandatory STOP)
- Present plain-language scope, exclusions, chosen approach, acceptance criteria, expected host usage, risks, the exact preview path/how to open it, and the locked `proposalHash` to the user.
- **STOP HERE.** End your turn and wait for the user's explicit response. Never claim tickets, modify production code, or auto-approve in the same turn.
- Call `sn_proposal_approve` with the exact `proposalHash` and `approved: true` **only** after the user explicitly approves in a subsequent turn. Silence, dismissal, or a stale hash keeps implementation paused. Approval cannot grant missing host permissions.
- On user feedback before approval, surgically revise only the affected brief/plan/preview/tickets, call `sn_proposal_create` for a fresh `proposalHash`, and STOP again for approval.
- On mid-build scope changes after approval, call `sn_update_brief` (`mode: "amend"`), surgically update affected tickets/preview, call `sn_proposal_create`, and STOP to obtain fresh `sn_proposal_approve` before resuming affected tickets.

### 8. Dynamic Teams: Clean Implementation & Independent Ticket QA
- **Small (<= 2 ticket) builds:** Dispatch specialists (`sn_ticket_claim(role="specialist")`) and independent Ticket QA directly from the orchestrator **without spawning `discipline-lead`**.
- **Medium / Large builds:** Use [discipline-lead.md](references/roles/discipline-lead.md) to activate only the disciplines the project actually needs and dispatch ready tickets within structural limits (`maxConcurrentWorkers`, `maxDelegationDepth`, `maxCorrectionAttempts` per issue, `maxProjectReopens`, `maxDiskGrowthMb`, disjoint `ownedPaths`).
- Each [specialist.md](references/roles/specialist.md) writes clean, maintainable production code with **zero code comments by default** (keeping only mandatory legal/compiler directives), **no premature unit-test suites** during initial implementation, full UI craft compliance per [visual-ux-rubric.md](references/rubrics/visual-ux-rubric.md), and direct deletion of confirmed obsolete code within scope, then submits via `sn_ticket_transition` (`targetStatus: "IN_QA"`).
- Immediately spawn 1 fresh independent [ticket-qa.md](references/roles/ticket-qa.md) per ticket (`workerId` never in `ticket.authorWorkerIds`) via `sn_ticket_claim` (`role: "qa"`). QA reviews intent, interfaces, real build/typecheck integrity, and zero-comment/craft standards without demanding premature unit tests, transitioning via `sn_ticket_transition` to `ACCEPTED` or `REJECTED` — passing a concise stable `issueId` per distinct finding alongside `failureSignature`.

### 9. Integration & Assembly
- Once all active tickets are `ACCEPTED`, spawn **1 single batched** [integrator.md](references/roles/integrator.md) pass to claim `role: "integrator"` across accepted tickets (batching within `maxConcurrentWorkers` if more than 3 tickets), wire and build the real deliverable once end-to-end, verify runtime/build integrity and clean delivered repo hygiene (zero stray ad-hoc `checks/` folders cluttering the app root), transition tickets to `INTEGRATED`, and record the authoritative `deliveryManifest` (`revisionId`, `gitHead`, `changedFiles`, `artifactPaths`, `environment`) via `sn_verify_delivery` (`action: "record_manifest"`).

### 10. End-of-Initial-Phase High-Value Testing
- Spawn 1 independent [e2e-tester.md](references/roles/e2e-tester.md) pass (`testerWorkerId` strictly distinct from all implementing authors).
- Author and execute **only high-value, zero-comment tests** (`e2e`, `integration`, `regression`) cleanly under `test/` covering every active requirement in `brief.md` against `deliveryManifest.revisionId` — zero filler, zero mock-mirror bloat, and zero ad-hoc `checks/` folders in the user's app root. If new test files are authored in the workspace after integration, refresh `sn_verify_delivery(action="record_manifest")` with those test paths included before calling `record_tests` so the live workspace digest stays pinned across tests, reviews, visual QA, and `evaluate`.
- Record results via `sn_verify_delivery` (`action: "record_tests"`). On failure, reopen only affected tickets via `sn_ticket_transition` (`targetStatus: "REOPENED"`) with a concise stable `issueId` per distinct finding alongside `failureSignature` (default `reopenScope: "full"` before post-integration reviews exist, or `reopenScope: "targeted"` with explicit `invalidateGates` if fixing a localized defect during targeted re-verification).

### 11 & 12. Batched Verification Wave (Two Independent Final Reviews + Running-App Visual QA)
- **Run Steps 11 and 12 together in ONE batched verification wave** on the exact same `deliveryManifest.revisionId` after integration and end-of-phase tests pass — **BEFORE reopening any ticket**:
  - **Step 11 — Two Independent Final Reviews (Verbatim Prompts):** Spawn 2 clean, distinct reviewers in parallel (neither an implementing author, neither seeing the other's report before submission):
    - [final-review-maintainer.md](references/roles/final-review-maintainer.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "maintainer"`)
    - [final-review-edge-cases.md](references/roles/final-review-edge-cases.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "edge_cases"`)
  - **Step 12 — Running-App Visual UX/UI Inspection (UI Products):** In the same batched wave on `deliveryManifest.revisionId` (`sn_verify_delivery` permits `action: "record_visual_qa"` as soon as `deliveryManifest` is recorded), spawn 1 independent [visual-ux-inspector.md](references/roles/visual-ux-inspector.md) pass (`reviewerWorkerId` strictly distinct from all implementing ticket authors) against the **actual running deliverable** using all 7 dimensions, the Shipped Product Test, and the 7-Point AI Slop Audit in [visual-ux-rubric.md](references/rubrics/visual-ux-rubric.md). On a UI project (`hasUi: true`), `applicable: false` is rejected and if no graphical surface exists in the host environment, record `surface: "UNVERIFIED_VISUAL"` honestly — never fabricate visual passes.
- **Strict Severity Calibration:** Only unresolved `blocking` findings (broken primary user journeys, data loss/corruption, unhandled crashes/exceptions, security/XSS/path-traversal defects, direct unmet active requirements, stray comments under zero-comment policy, or genuine WCAG 2.2 AA contrast / rubric usability failures) justify reopening tickets. Record `non_blocking` findings (minor hover/focus micro-nits, extreme synthetic stress payloads, rare theoretical races, cosmetic tweaks) and `theoretical` concerns honestly under Residual Risks without reopening tickets or blocking delivery.
- **Batched Fix Pass & Scoped Targeted Reopens:** Wait until the batched verification wave finishes before reopening tickets so all blocking code, edge-case, and visual defects are fixed together in **ONE batched correction pass** rather than serial reopen loops (respecting default `maxProjectReopens: 3`):
  - For **localized defects** (e.g., a small UI/CSS/DOM tweak or single-ticket bug fix) after unaffected gates already passed on `revisionId`, reopen only the affected ticket(s) via `sn_ticket_transition` with `targetStatus: "REOPENED"`, `reopenScope: "targeted"`, explicit `invalidateGates` (subset of `["maintainer", "edge_cases", "visual_qa"]` — e.g. `["visual_qa"]` or `["edge_cases"]`), `issueId`, and `failureSignature`. Unaffected approvals carry forward strictly from `priorRevisionId` to the single authorized replacement `revisionId` under the same approved `proposalHash` and preview digest (retiring carryover so any subsequent revision must be freshly re-verified), while fresh integration (`record_manifest`), end-of-phase test re-run (`record_tests`), and re-verification of only the invalidated gate(s) remain mandatory on the replacement revision.
  - Use `reopenScope: "full"` only for **architectural or cross-cutting reopens** that require full re-review across every gate.

### 13. Verified Delivery
- Call `sn_verify_delivery` (`action: "evaluate"`) to run the authoritative gate (all requirements tested on `revisionId`, both final reviews approved with fidelity/economy/usability checked, visual QA passed for UI, zero stray code comments, zero duplicate `.git` dirs, disk within bounds, zero open leases).
- Present delivery summary only when `verdict` is `"VERIFIED"` (or report exact `unmetConditions` honestly if open): what was delivered, where it lives, how to run/use it, what passed on the delivered revision, any stops, and residual risks (including any `non_blocking` review notes). Publication/release always remains a separate user decision.
