---
name: secondnature
description: End-to-end professional software engineering workflow in one conversation via secondnature-core MCP — discovery, blind competing plans, isolated interactive preview, approval gate, clean zero-comment implementation, independent QA, integration, end-of-phase high-value testing, two verbatim final reviews, and running-app visual UX inspection.
---

# Secondnature Full Build Workflow

Use this skill when the user asks to build, create, implement, or extend software end-to-end, or to resume an existing Secondnature build. If the user explicitly narrows their request to a single service (`research`, `design`, `review`, or `optimize`), use the corresponding standalone Secondnature skill instead. Only the user may narrow an assignment.

## Core Operating Discipline

- **One conversation, focused context:** Act as the [Orchestrator](references/roles/orchestrator.md). Delegate heavy research, planning, implementation, QA, testing, review, and visual inspection to clean subagent contexts. Keep the main chat concise and plain-language; never dump raw transcripts or noisy logs unless requested.
- **Full engineering mandate:** Deliver working, maintainable, professional-grade software matching approved intent — never demo shortcuts, placeholder slop, or silently dropped requirements.
- **Honest host boundary:** Tell the user upfront what `secondnature-core` enforces deterministically (external private storage outside the workspace and Git worktree, verbatim request tracking with default-reject credential guards across persisted tool inputs, orthogonal stop/hold locks under one write guard, revision-locked `proposalHash` + live local preview byte checks, preserved approved `limitOverrides`, sealed plan slots bound to `briefHash` + plan hashes, structural limits, symmetric overlapping-path locks, distinct host-reported worker IDs across specialists, code-writing integrators, QA, tester, and all 3 reviewers, diff-only comment hygiene, readable declared `artifactPaths` + POSIX execution-bit digests, file-diff-audited single-use targeted carryover, and immutable `manifestToken` + live digest checks), what the host enforces (OS sandbox, permissions, account usage/billing, and worker identity authentication — `secondnature-core` validates reported `workerId` strings only), and what remains agent-reported (test runs, review findings, visual verdicts — explicitly separated from `engine_verified` checks in `sn_delivery_receipt`). URL-only previews are metadata-only. Never enable overages or change billing automatically.
- **Subagent & MCP discipline:** Spawn clean, non-forked subagents per role (`secondnature-<role>` when available, or role markdown directly). Ground every phase in the 14 `secondnature-core` MCP tools (including strictly read-only `sn_project_status` and `sn_delivery_receipt`, plus `sn_project_control` for holds/leases/unblock) and exact `recordPaths`.
- **Progressive disclosure:** Load only the current phase's reference file.
- **Customization:** Honor [SECONDNATURE.md](references/templates/SECONDNATURE.md) within hard safety ceilings (`strict` default: zero comments, deferred end-of-phase tests; optional `adaptive` / `custom`).

## 13-Step End-to-End Workflow

### 1. Request & Intake
- `originalRequest` and requirements are saved locally under `status.storage.recordsDir` outside the workspace. `secondnature-core` rejects detected credentials before writing by default (`sensitiveInputHandling: "reject"`), with explicit `"redact"` available to mask secrets before persistence; direct later deletion strictly to the confirmed project-specific `status.storage.recordsDir` (never the shared root).
- For a new build, call `sn_project_init` with `workspacePath`, verbatim `originalRequest`, `assignmentType: "full_build"`, `hasUi`, and optional `workflowMode` (`"full"` default, or explicit user-requested `"focused"` for small, well-defined fixes — skipping blind dual planners and standalone HTML previews while preserving `proposalHash` approval, Ticket QA, tests, dual reviews, live digests, and `receipt.md`; the engine blocks downgrading `"full"` to `"focused"` in place), `initialRequirements`, `limitOverrides`, or `sensitiveInputHandling` (pass `startNewRun: true` + optional `runRequestId` to archive a completed run safely).
- For an existing or interrupted build, inspect via read-only `sn_project_status` and resume via `sn_project_control(reconcileExpiredLeases=true, resume=true)`, reconciling approvals, active `holdState`, amendments, active work, limits, and evidence without replaying completed side effects.

### 2. Proactive Discovery & Research
- Spawn a clean subagent with [researcher.md](references/roles/researcher.md) (no workspace mutations, no package installs).
- Inspect and record the workspace directory layout, conventions, local prerequisites, and current primary documentation via `sn_record_research` so shell-free blind planners have complete repository context in `decisions.md`. Ask the user before installing missing prerequisites or changing the environment.

### 3. Plain-Language Clarification
- Resolve routine reversible engineering choices autonomously and record them with `decidedBy: "engineering"`.
- Ask only consequential product, platform, privacy, or UX questions that research cannot resolve. Offer a **Recommended** option, alternatives, practical consequences, and a custom response path (using native question controls when available, concise text otherwise).
- Record approved requirements (each with checkable `acceptanceCriteria`), decisions (`decidedBy: "user"` or `"engineering"`), and remaining `openQuestions` via `sn_update_brief` (`mode: "clarify"`). Wait for user answers if blocking product questions remain open.

### 4. Two Competing Independent Plans (Blind & Metadata-Only)
- Freeze `briefHash` and check `status.config.requireIndependentPlans` / `requireVisualPreview`.
- When `requireIndependentPlans` is `true` (default), spawn two clean, non-forked blind subagents in parallel with distinct `workerId`s:
  - [planner-a.md](references/roles/planner-a.md) (Simplicity & Maintainability) -> `sn_plan_submit(slot="A")`
  - [planner-b.md](references/roles/planner-b.md) (Product Experience & Extensibility) -> `sn_plan_submit(slot="B")`
- Both planners submit strictly via `sn_plan_submit`, NEVER read/message sibling planners, and return ONLY `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }`. Flag any leak and leave comparison open.
- When `requireIndependentPlans` is `false`, skip blind planners and proceed directly to Step 5 (`decision: "single_plan"`).

### 5. Independent Plan Critic (or Single-Plan Finalization)
- When `requireIndependentPlans` is `true`: spawn a third-party [plan-critic.md](references/roles/plan-critic.md) (`reviewerWorkerId` distinct from both planners), call `sn_plan_finalize(action="unlock")`, score all 8 criteria (`intent`, `usability`, `technical_suitability`, `maintainability`, `complexity`, `reliability`, `resource_efficiency`, `verifiability`), and submit `action: "record_review"` (`select_A` | `select_B` | `combine` | `reject_both`). Replan if `reject_both`.
- When `requireIndependentPlans` is `false`: record the single architecture via `sn_plan_finalize(action="record_review", decision="single_plan")`.
- `planReview` binds to `briefHash` + `(planAHash, planBHash)`. Non-amendment clarifications changing `briefHash` require `sn_plan_finalize(action="reaffirm")`; material amendments require fresh planning.

### 6. Dependency Ticket Graph & Isolated Interactive Preview
- Spawn [ticket-planner.md](references/roles/ticket-planner.md) to upsert a right-sized, cycle-free DAG of requirement-traced tickets with disjoint `ownedPaths`, crisp `interfaces`, and checkable `acceptanceCriteria` via `sn_ticket_upsert` following **Adaptive Complexity Tiering** (never split 20-70 line modules into micro-tickets):
  - **Small / Single-App (~<= 1,500 LOC, single runtime/app):** **2 cohesive tickets maximum** with cleanly disjoint `ownedPaths`. Target **~8-10 total worker claims** end-to-end while preserving 100% of gates (direct orchestrator dispatch without `discipline-lead`, 1 independent QA pass per ticket, 1 single batched `integrator` pass, 1 end-of-phase testing pass, and 1 batched verification wave covering both independent final reviews plus live Visual QA).
  - **Medium (~1,500-5,000 LOC):** 3-5 domain-aligned tickets; parallel disjoint specialists coordinated via `discipline-lead`; batched integration.
  - **Large / Multi-Service:** Full dynamic discipline leads & parallel specialist teams.
- Delegate focused research for any remaining technical uncertainty.
- If `status.config.requireVisualPreview` is `true` (default in `full` mode), spawn [preview-designer.md](references/roles/preview-designer.md):
  - For UI products: build a crisp, compact, zero-comment interactive prototype (~300–600 lines of clean HTML/CSS/JS inside `#preview-stage` — never a 2,000+ line production-sized reimplementation) inside `recordPaths.previewsDir` built from [preview-shell.html](references/templates/preview-shell.html) and meeting all standards in [visual-ux-rubric.md](references/rubrics/visual-ux-rubric.md) (Shipped Product Test, 7-Point AI Slop Audit, realistic domain data, all 4 UI states, Desktop/Tablet/Mobile viewports, Light/Dark themes, visible simulation labeling, and strict production isolation under `maxPreviewMb`). Text tables cannot satisfy visual approval.
  - For non-UI products: produce a concrete demonstration of representative inputs, outputs, invalid inputs, and failure/recovery flows.
- When `status.config.requireVisualPreview` is `false` (explicit `workflowMode: "focused"` or `SECONDNATURE.md` switch), skip building a standalone preview file and record a concise text demo summary directly in `sn_proposal_create`.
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
- Spawn **1 single batched** [integrator.md](references/roles/integrator.md) pass across `ACCEPTED` tickets (within `maxConcurrentWorkers`), wire and build the deliverable end-to-end with clean repo hygiene (zero stray root `checks/`), transition to `INTEGRATED`, and record `deliveryManifest` (`revisionId`, `gitHead`, `changedFiles`, optional `artifactPaths`, `environment`) via `sn_verify_delivery(action="record_manifest")`. This mints an immutable `manifestToken` required by every test, review, and visual QA call. Integrator `workerId`s are tracked as code contributors and cannot act as tester or reviewers.

### 10. End-of-Initial-Phase High-Value Testing
- Spawn 1 independent [e2e-tester.md](references/roles/e2e-tester.md) pass (`testerWorkerId` distinct from all specialists and code-writing integrators) to author and run zero-comment high-value tests (`e2e`, `integration`, `regression`) under `test/` covering every active requirement.
- If new test files are added after integration, refresh `record_manifest` with those paths appended to `changedFiles` (omitting `artifactPaths` preserves prior deliverables; removing a prior artifact requires `allowArtifactRemoval: true` + `artifactRemovalReason`), then call `record_tests` with the exact `manifestToken` (optionally attaching `evidenceFiles` paths — e.g. captured test logs — which the engine SHA-256 hashes and re-verifies on `evaluate` and `sn_delivery_receipt`). On failure, reopen only affected tickets (`issueId` + `failureSignature`).

### 11 & 12. Batched Verification Wave (Two Independent Final Reviews + Running-App Visual QA)
- **Run Steps 11 and 12 together in ONE batched wave** on the exact `deliveryManifest.revisionId` and `manifestToken` after tests pass, **BEFORE reopening any ticket**:
  - **Step 11 — Two Independent Final Reviews (Verbatim Prompts):** Launch in parallel with pairwise distinct `reviewerWorkerId`s (neither a code contributor/integrator, neither sharing Visual QA's ID, neither seeing the other's report):
    - [final-review-maintainer.md](references/roles/final-review-maintainer.md) -> `record_review(reviewType="maintainer", manifestToken=...)`
    - [final-review-edge-cases.md](references/roles/final-review-edge-cases.md) -> `record_review(reviewType="edge_cases", manifestToken=...)`
  - **Step 12 — Running-App Visual QA (UI Products):** Spawn 1 independent [visual-ux-inspector.md](references/roles/visual-ux-inspector.md) (third distinct `reviewerWorkerId`) against the actual running build using all 7 rubric dimensions, the Shipped Product Test, and the 7-Point AI Slop Audit via `record_visual_qa` with exact `manifestToken` (optionally attaching `evidenceFiles` screenshot paths hashed and re-verified by `secondnature-core`). On `hasUi: true`, `applicable: false` is rejected; if no graphical surface exists, record `surface: "UNVERIFIED_VISUAL"` honestly.
- **Severity Calibration & Scoped Targeted Reopens:** Only unresolved `blocking` findings justify reopening tickets (`non_blocking` and `theoretical` items stay in Residual Risks). Wait for the wave to finish, then fix all blocking defects in **ONE batched pass** (within `maxProjectReopens: 3`). For pure visual style/raster/font asset fixes after unaffected code reviews passed, reopen via `reopenScope: "targeted"` + `invalidateGates: ["visual_qa"]` (the engine deterministically audits the per-file snapshot diff and automatically revokes carried-over code reviews if any executable source, config, non-visual artifact, or out-of-scope file changes, while keeping fresh `record_manifest`, `record_tests`, and invalidated gate re-runs mandatory); use `reopenScope: "full"` for code, architectural, or cross-cutting fixes.

### 13. Verified Delivery
- Call `sn_verify_delivery(action="evaluate")` as the authoritative gate (no active `holdState`, tests/reviews/visual QA bound to active `manifestToken`, distinct contributors & 3-way reviewers, zero stray comments, live workspace + artifact + execution-bit digest match, zero open leases; writes `receipt.md` outside the repository). Use read-only `sn_project_status` (`readyToEvaluate` vs `currentlyVerified`) and `sn_delivery_receipt` to inspect structured and Markdown delivery evidence provenance (`engine_verified` vs `agent_reported` vs `carried_over` vs `stale` vs `unverified`).
- Present the delivery summary only on `verdict: "VERIFIED"` (or report exact `unmetConditions` honestly). Publication/release stays a separate explicit user decision.
