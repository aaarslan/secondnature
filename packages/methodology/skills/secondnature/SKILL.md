---
name: secondnature
description: End-to-end professional software engineering workflow in one conversation via secondnature-core MCP — discovery, blind competing plans, isolated interactive preview, approval gate, clean zero-comment implementation, independent QA, integration, end-of-phase high-value testing, two verbatim final reviews, and running-app visual UX inspection.
---

# Secondnature Full Build Workflow

Use this skill when the user asks to build, create, implement, or extend software end-to-end, or to resume an existing Secondnature build. If the user explicitly narrows their request to a single service (`research`, `design`, `review`, or `optimize`), use the corresponding standalone Secondnature skill instead. Only the user may narrow an assignment.

## Core Operating Discipline

- **One conversation, zero context rot:** Act as the [Orchestrator](references/roles/orchestrator.md). Delegate heavy research, planning, implementation, QA, testing, review, and visual inspection to clean subagent contexts. Keep the main chat concise and plain-language; never dump raw transcripts or noisy logs unless requested.
- **Full engineering mandate:** Deliver working, maintainable, professional-grade software matching approved intent — never demo shortcuts, placeholder slop, or silently dropped requirements.
- **Honest host boundary:** Tell the user upfront what the host enforces (OS sandbox, file/command permissions, account quotas/billing) versus what `secondnature-core` enforces (verbatim request tracking, `proposalHash` approval lock, sealed plan storage, structural limits, ownership locks, `author != reviewer`, static comment hygiene). Under Codex `workspace-write`, read-only subagent templates are prompt-enforced rather than OS-enforced, and blind A/B planning relies on sealed `$PLUGIN_DATA` storage plus metadata-only planner replies. Never enable overages, provision paid services, or change billing automatically.
- **Codex execution mechanics:** Spawn clean non-forked subagents for each role (using installed `secondnature-<role>` agent templates when present, or passing the role markdown directly into fresh subagents). Keep every phase grounded in the 12 `secondnature` MCP tools rather than ad-hoc workspace notes.
- **Progressive disclosure:** Load only the reference file needed for the current phase; do not preload all role specifications into the main conversation.
- **Customization:** Honor workspace or user [SECONDNATURE.md](references/templates/SECONDNATURE.md) preferences loaded by `sn_project_init` within hard safety ceilings.

## 13-Step End-to-End Workflow

### 1. Request & Intake
- For a new build, call `sn_project_init` immediately with `workspacePath`, verbatim `originalRequest`, `assignmentType: "full_build"`, `hasUi`, and optional `initialRequirements` / `limitOverrides`.
- For an existing or interrupted build, call `sn_project_status` with `reconcileExpiredLeases: true` and `resume: true`, and reconcile approvals, amendments, active work, limits, and evidence before resuming. Never replay completed side effects.

### 2. Proactive Discovery & Research
- Spawn a clean subagent with [researcher.md](references/roles/researcher.md) (no workspace mutations, no package installs).
- Inspect workspace conventions, local prerequisites, and current primary documentation.
- Persist concise dated findings and primary-source URLs via `sn_record_research`. Ask the user before installing missing prerequisites or changing the environment.

### 3. Plain-Language Clarification
- Resolve routine reversible engineering choices autonomously and record them with `decidedBy: "engineering"`.
- Ask only consequential product, platform, privacy, or UX questions that research cannot resolve. Offer a **Recommended** option, alternatives, practical consequences, and a custom response path (using native question controls when available, concise text otherwise).
- Record approved requirements (each with checkable `acceptanceCriteria`), decisions (`decidedBy: "user"` or `"engineering"`), and remaining `openQuestions` via `sn_update_brief` (`mode: "clarify"`). Wait for user answers if blocking product questions remain open.

### 4. Two Competing Independent Plans (Blind & Metadata-Only)
- Freeze `brief.md` and `decisions.md` at the current `briefHash` returned by `sn_update_brief` / `sn_project_status`.
- When `requireIndependentPlans` is true, spawn two clean, non-forked blind subagents in parallel with distinct `workerId` values:
  - [planner-a.md](references/roles/planner-a.md) (Simplicity & Maintainability) -> `sn_plan_submit` with `slot: "A"`
  - [planner-b.md](references/roles/planner-b.md) (Product Experience & Extensibility) -> `sn_plan_submit` with `slot: "B"`
- Mandatory isolation rules for both planners:
  - Submit ALL architectural content exclusively via `sn_plan_submit` (sealed in private `$PLUGIN_DATA`).
  - NEVER call `list_agents` or `send_message`.
  - Final reply back to the orchestrator MUST contain ONLY the sealed metadata JSON `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }` — NEVER summarize architecture, trade-offs, risks, or decisions in the final reply (because hosts like Codex expose completed replies verbatim via `list_agents`).
- If either planner leaks design details or host isolation is compromised, flag the gap explicitly and leave independent comparison open.

### 5. Independent Plan Critic
- Wait for both sealed planner metadata replies, then spawn a clean third-party subagent with [plan-critic.md](references/roles/plan-critic.md) and a distinct `reviewerWorkerId`.
- Call `sn_plan_finalize` with `action: "unlock"`, evaluate both plans across all 8 criteria (`intent`, `usability`, `technical_suitability`, `maintainability`, `complexity`, `reliability`, `resource_efficiency`, `verifiability`), and submit `sn_plan_finalize` with `action: "record_review"` (`select_A` | `select_B` | `combine` | `reject_both`).
- If `reject_both`, run a fresh blind planning pass addressing the critic's concrete deficiencies.

### 6. Dependency Ticket Graph & Isolated Interactive Preview
- Spawn [ticket-planner.md](references/roles/ticket-planner.md) to upsert a right-sized, cycle-free DAG of requirement-traced tickets with disjoint `ownedPaths`, crisp `interfaces`, and checkable `acceptanceCriteria` via `sn_ticket_upsert` following **Adaptive Complexity Tiering** (never split 20–70 line modules into separate micro-tickets):
  - **Small / Single-App (~<= 1,500 LOC, single runtime/app):** **2 cohesive tickets maximum** (e.g., `T-01`: Core data/storage/server + `T-02`: Complete UI experience & styling) with cleanly disjoint `ownedPaths`. Target **~8–10 total worker claims** end-to-end while preserving 100% of gates (1 independent QA pass per ticket, 1 single batched `integrator` pass, 1 end-of-phase testing pass, 2 parallel independent final reviews, and 1 live Visual QA pass).
  - **Medium (~1,500–5,000 LOC):** 3–5 domain-aligned tickets; parallel disjoint specialists; batched integration.
  - **Large / Multi-Service:** Full dynamic discipline leads & parallel specialist teams.
- Delegate focused research for any remaining technical uncertainty.
- Spawn [preview-designer.md](references/roles/preview-designer.md):
  - For UI products: build a restrained, modern, zero-comment interactive preview inserting the product's own bespoke UI into `#preview-stage` of the thin neutral [preview-shell.html](references/templates/preview-shell.html) wrapper, rivaling shipped consumer/pro tools (Linear, Things 3, Raindrop, Raycast, Bear) — crisp neutral light-first surfaces (`#ffffff` / `#f8fafc`, plus clean neutral dark unless dark-only is requested), one coherent modern sans-serif font family, outlawing both sterile "ascetic dark-box engineering utility" looks and AI-slop clichés, covering principal journeys, domain ergonomics, realistic data with concise descriptions, clean understated on-canvas empty states (consistent button hierarchy including 1-click "Load sample data" for personal library/productivity apps without faking persistence), loading/error/recovery states, responsive viewports, and light/dark themes. Visibly label simulations and keep the preview strictly isolated from production code/data (outside the production source tree, under `maxPreviewMb`). Text tables cannot satisfy visual approval.
  - For non-UI products: produce a concrete demonstration of representative inputs, outputs, invalid inputs, and failure/recovery flows.
- Lock the proposal via `sn_proposal_create` to validate full requirement coverage and isolated preview metadata and compute the immutable `proposalHash`.

### 7. Informed User Approval Gate (Mandatory STOP)
- Present plain-language scope, exclusions, chosen approach, acceptance criteria, expected host usage, risks, the exact preview path/how to open it, and the locked `proposalHash` to the user.
- **STOP HERE.** End your turn and wait for the user's explicit response. Never claim tickets, modify production code, or auto-approve in the same turn.
- Call `sn_proposal_approve` with the exact `proposalHash` and `approved: true` **only** after the user explicitly approves in a subsequent turn. Silence, dismissal, or a stale hash keeps implementation paused. Approval cannot grant missing host permissions.
- On user feedback before approval, surgically revise only the affected brief/plan/preview/tickets, call `sn_proposal_create` for a fresh `proposalHash`, and STOP again for approval.
- On mid-build scope changes after approval, call `sn_update_brief` (`mode: "amend"`), surgically update affected tickets/preview, call `sn_proposal_create`, and STOP to obtain fresh `sn_proposal_approve` before resuming affected tickets.

### 8. Dynamic Teams: Clean Implementation & Independent Ticket QA
- Use [discipline-lead.md](references/roles/discipline-lead.md) to activate only the disciplines the project actually needs (matching the project's complexity tier) and dispatch ready tickets via `sn_ticket_claim` (`role: "specialist"`) within structural limits (`maxConcurrentWorkers`, `maxDelegationDepth`, `maxCorrectionAttempts` per issue, `maxProjectReopens`, `maxDiskGrowthMb`, disjoint `ownedPaths`).
- Each [specialist.md](references/roles/specialist.md) writes clean, maintainable production code with **zero code comments by default** (keeping only mandatory legal/compiler directives), **no premature unit-test suites** during initial implementation, studio-grade UI polish (never downgrading to a sterile dark-box utility look), and direct deletion of confirmed obsolete code within scope, then submits via `sn_ticket_transition` (`targetStatus: "IN_QA"`).
- Immediately spawn 1 fresh independent [ticket-qa.md](references/roles/ticket-qa.md) per ticket (`workerId` never in `ticket.authorWorkerIds`) via `sn_ticket_claim` (`role: "qa"`). QA reviews intent, interfaces, real build/typecheck integrity, and zero-comment/zero-slop craft without demanding premature unit tests, transitioning via `sn_ticket_transition` to `ACCEPTED` or `REJECTED` — passing a concise stable `issueId` per distinct finding alongside `failureSignature` (bounded to `maxCorrectionAttempts`, default 2 per distinct `issueId`, `maxProjectReopens` default 6, with immediate `ESCALATED` stop on repeated identical failure).

### 9. Integration & Assembly
- Once all active tickets are `ACCEPTED`, spawn **1 single batched** [integrator.md](references/roles/integrator.md) pass to claim `role: "integrator"` across accepted tickets (batching within `maxConcurrentWorkers` if more than 3 tickets), wire and build the real deliverable once end-to-end, verify runtime/build integrity and clean delivered repo hygiene (zero stray ad-hoc `checks/` folders cluttering the app root), transition tickets to `INTEGRATED`, and record the authoritative `deliveryManifest` (`revisionId`, `gitHead`, `changedFiles`, `artifactPaths`, `environment`) via `sn_verify_delivery` (`action: "record_manifest"`).

### 10. End-of-Initial-Phase High-Value Testing
- Spawn 1 independent [e2e-tester.md](references/roles/e2e-tester.md) pass (`testerWorkerId` strictly distinct from all implementing authors).
- Author and execute **only high-value, zero-comment tests** (`e2e`, `integration`, `regression`) cleanly under `test/` covering every active requirement in `brief.md` against `deliveryManifest.revisionId` — zero filler, zero mock-mirror bloat, and zero ad-hoc `checks/` folders in the user's app root.
- Record results via `sn_verify_delivery` (`action: "record_tests"`). On failure, reopen only affected tickets via `sn_ticket_transition` (`targetStatus: "REOPENED"`) with a concise stable `issueId` per distinct finding alongside `failureSignature`.

### 11. Two Independent Final Reviews (Verbatim Prompts)
- Spawn 2 clean, distinct reviewers in parallel (neither an implementing author, neither seeing the other's report before submission):
  - [final-review-maintainer.md](references/roles/final-review-maintainer.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "maintainer"`)
  - [final-review-edge-cases.md](references/roles/final-review-edge-cases.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "edge_cases"`)
- Apply strict **Severity Calibration**: only unresolved `blocking` findings reopen affected tickets via `sn_ticket_transition` (`targetStatus: "REOPENED"`, passing a concise stable `issueId` per distinct finding alongside `failureSignature`), followed by re-integration and fresh verification. Record `non_blocking` and `theoretical` findings honestly under Residual Risks without reopening tickets or blocking delivery.

### 12. Running-App Visual UX/UI Inspection
- For UI products, spawn 1 live [visual-ux-inspector.md](references/roles/visual-ux-inspector.md) pass against the **actual running deliverable** at `deliveryManifest.revisionId` using all 7 dimensions and the **AI Slop Audit** in [visual-ux-rubric.md](references/rubrics/visual-ux-rubric.md) (including the Shipped Product Test and zero stray `checks/` clutter in the delivered repo root), recording via `sn_verify_delivery` (`action: "record_visual_qa"`).
- If any rubric dimension fails, reopen only affected UI tickets via `sn_ticket_transition` (`targetStatus: "REOPENED"`) with a concise stable `issueId` per distinct finding alongside `failureSignature`. If no graphical surface exists in the host environment, explicitly record or leave open as `UNVERIFIED_VISUAL` — never fabricate visual passes.

### 13. Verified Delivery
- Call `sn_verify_delivery` (`action: "evaluate"`) to run the authoritative gate (all requirements tested on `revisionId`, both final reviews approved with fidelity/economy/usability checked, visual QA passed for UI, zero stray code comments, zero duplicate `.git` dirs, disk within bounds, zero open leases).
- Present delivery summary only when `verdict` is `"VERIFIED"` (or report exact `unmetConditions` honestly if open): what was delivered, where it lives, how to run/use it, what passed on the delivered revision, any stops, and residual risks (including any `non_blocking` review notes). Publication/release always remains a separate user decision.
