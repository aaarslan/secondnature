---
name: secondnature
description: End-to-end professional software engineering workflow in one conversation via secondnature-core MCP — discovery, blind competing plans, isolated interactive preview, approval gate, clean zero-comment implementation, independent QA, integration, end-of-phase high-value testing, two verbatim final reviews, and running-app visual UX inspection.
---

# Secondnature Full Build Workflow

Use this skill when the user asks to build, create, implement, or extend software end-to-end, or to resume an existing Secondnature build. If the user explicitly narrows their request to a single service (`research`, `design`, `review`, or `optimize`), use the corresponding standalone Secondnature skill instead. Only the user may narrow an assignment.

## Core Operating Discipline

- **One conversation, zero context rot:** Act as the [Orchestrator](references/roles/orchestrator.md). Delegate heavy research, planning, implementation, QA, testing, review, and visual inspection to clean subagent contexts. Keep the main chat concise and plain-language; never dump raw transcripts or noisy logs unless requested.
- **Full engineering mandate:** Deliver working, maintainable, professional-grade software matching approved intent — never demo shortcuts, placeholder slop, or silently dropped requirements.
- **Honest host boundary:** Tell the user upfront what the host enforces (OS sandbox, file/command permissions, account quotas/billing) versus what `secondnature-core` enforces (verbatim request tracking, `proposalHash` approval lock, structural limits, ownership locks, `author != reviewer`, static comment hygiene). Never enable overages, provision paid services, or change billing automatically.
- **Progressive disclosure:** Load only the reference file needed for the current phase; do not preload all role specifications into the main conversation.
- **Customization:** Honor workspace or user [SECONDNATURE.md](references/templates/SECONDNATURE.md) preferences loaded by `sn_project_init` within hard safety ceilings.

## 13-Step End-to-End Workflow

### 1. Request & Intake
- For a new build, call `sn_project_init` with `workspacePath`, verbatim `originalRequest`, `assignmentType: "full_build"`, `hasUi`, and optional `initialRequirements` / `limitOverrides`.
- For an existing or interrupted build, call `sn_project_status` with `reconcileExpiredLeases: true` and `resume: true`, and reconcile approvals, amendments, active work, limits, and evidence before resuming. Never replay completed side effects.

### 2. Proactive Discovery & Research
- Launch a clean subagent with [researcher.md](references/roles/researcher.md).
- Inspect workspace conventions, local prerequisites, and current primary documentation with **zero** unauthorized installs or file mutations.
- Persist concise dated findings and primary-source URLs via `sn_record_research`. Ask the user before installing missing prerequisites or changing the environment.

### 3. Plain-Language Clarification
- Resolve routine reversible engineering choices autonomously and record them.
- Ask only consequential product, platform, privacy, or UX questions that research cannot resolve. Offer a **Recommended** option, alternatives, practical consequences, and a custom response path (using native question controls when available, concise text otherwise).
- Record requirements, decisions (`decidedBy: "user"` or `"engineering"`), and remaining `openQuestions` via `sn_update_brief` (`mode: "clarify"`).

### 4. Two Competing Independent Plans
- Freeze `brief.md` and `decisions.md` at the current `briefHash`.
- When `requireIndependentPlans` is true, launch two clean blind subagents simultaneously with distinct `workerId` values:
  - [planner-a.md](references/roles/planner-a.md) (Simplicity & Maintainability) -> `sn_plan_submit` with `slot: "A"`
  - [planner-b.md](references/roles/planner-b.md) (Product Experience & Extensibility) -> `sn_plan_submit` with `slot: "B"`
- Neither planner may inspect the other's work. If host isolation is unavailable, flag the gap explicitly and leave independent comparison open.

### 5. Independent Plan Critic
- Launch a clean third-party subagent with [plan-critic.md](references/roles/plan-critic.md) and a distinct `reviewerWorkerId`.
- Call `sn_plan_finalize` with `action: "unlock"`, evaluate both plans across all 8 criteria (`intent`, `usability`, `technical_suitability`, `maintainability`, `complexity`, `reliability`, `resource_efficiency`, `verifiability`), and submit `sn_plan_finalize` with `action: "record_review"` (`select_A` | `select_B` | `combine` | `reject_both`).
- If `reject_both`, address concrete gaps in a fresh planning pass.

### 6. Dependency Ticket Graph & Isolated Interactive Preview
- Launch [ticket-planner.md](references/roles/ticket-planner.md) to upsert a cycle-free DAG of requirement-traced tickets with disjoint `ownedPaths`, crisp `interfaces`, and checkable `acceptanceCriteria` via `sn_ticket_upsert`. Delegate focused research for any remaining technical uncertainty.
- Launch [preview-designer.md](references/roles/preview-designer.md):
  - For UI products: build a high-fidelity, zero-comment interactive preview from [preview-shell.html](references/templates/preview-shell.html) covering key journeys, realistic data, empty/loading/error/recovery states, viewports, and light/dark themes. Visibly label simulations and keep strictly isolated from production code/data. Text tables cannot satisfy visual approval.
  - For non-UI products: produce a concrete demonstration of representative inputs, outputs, invalid inputs, and failure/recovery flows.
- Lock the proposal via `sn_proposal_create` to validate requirement coverage and isolated preview metadata and compute `proposalHash`.

### 7. Informed User Approval Gate
- Present plain-language scope, exclusions, approach, acceptance criteria, expected host usage, risks, and the interactive preview to the user.
- Call `sn_proposal_approve` with the exact `proposalHash` and `approved: true` **only** upon explicit user approval. Silence, dismissal, or a stale hash leaves implementation paused. Approval cannot grant missing host permissions.
- On user feedback before approval, surgically revise only the affected brief/plan/preview/tickets and issue a fresh `proposalHash`.
- On mid-build scope changes after approval, call `sn_update_brief` (`mode: "amend"`), surgically update affected tickets/preview, call `sn_proposal_create`, and obtain fresh `sn_proposal_approve` before resuming affected tickets.

### 8. Dynamic Teams: Clean Implementation & Independent Ticket QA
- Use [discipline-lead.md](references/roles/discipline-lead.md) to activate only the disciplines the project needs and dispatch ready tickets via `sn_ticket_claim` (`role: "specialist"`) within structural limits (`maxConcurrentWorkers`, `maxDelegationDepth`, `maxDiskGrowthMb`, disjoint `ownedPaths`).
- Each [specialist.md](references/roles/specialist.md) writes clean, maintainable production code with **zero code comments by default** (keeping only mandatory legal/compiler directives), **no premature unit-test suites** during initial implementation, and direct deletion of confirmed obsolete code within scope, then submits via `sn_ticket_transition` (`targetStatus: "IN_QA"`).
- Dispatch a fresh independent [ticket-qa.md](references/roles/ticket-qa.md) (`workerId` never in `ticket.authorWorkerIds`) via `sn_ticket_claim` (`role: "qa"`). QA reviews intent, interfaces, real build/typecheck integrity, and zero-comment/zero-slop craft without demanding premature unit tests, transitioning via `sn_ticket_transition` to `ACCEPTED` or `REJECTED` (bounded to `maxCorrectionAttempts`, default 2, with immediate `ESCALATED` stop on repeated identical failure).

### 9. Integration & Assembly
- Once active tickets are `ACCEPTED`, launch [integrator.md](references/roles/integrator.md) to claim `role: "integrator"`, assemble the real deliverable, verify the full build, transition tickets to `INTEGRATED`, and record the authoritative `deliveryManifest` (`revisionId`, `gitHead`, `changedFiles`, `artifactPaths`, `environment`) via `sn_verify_delivery` (`action: "record_manifest"`).

### 10. End-of-Initial-Phase High-Value Testing
- Launch an independent [e2e-tester.md](references/roles/e2e-tester.md) (`testerWorkerId` strictly distinct from all implementing authors).
- Author and execute **only high-value, zero-comment tests** (`e2e`, `integration`, `regression`) covering every active requirement in `brief.md` against `deliveryManifest.revisionId` — zero filler or mock-mirror bloat.
- Record results via `sn_verify_delivery` (`action: "record_tests"`). On failure, reopen only affected tickets via `sn_ticket_transition` (`targetStatus: "REOPENED"`).

### 11. Two Independent Final Reviews (Verbatim Prompts)
- Launch two clean, distinct reviewers (neither an implementing author, neither seeing the other's report before submission):
  - [final-review-maintainer.md](references/roles/final-review-maintainer.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "maintainer"`)
  - [final-review-edge-cases.md](references/roles/final-review-edge-cases.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "edge_cases"`)
- Any unresolved `blocking` finding reopens affected tickets via `sn_ticket_transition` (`targetStatus: "REOPENED"`), followed by re-integration and fresh verification.

### 12. Running-App Visual UX/UI Inspection
- For UI products, launch [visual-ux-inspector.md](references/roles/visual-ux-inspector.md) against the **actual running deliverable** at `deliveryManifest.revisionId` using all 7 dimensions of [visual-ux-rubric.md](references/rubrics/visual-ux-rubric.md), recording via `sn_verify_delivery` (`action: "record_visual_qa"`).
- If no graphical surface exists in the host environment, explicitly record or leave open as `UNVERIFIED_VISUAL` — never fabricate visual passes.

### 13. Verified Delivery
- Call `sn_verify_delivery` (`action: "evaluate"`) to run the authoritative gate (all requirements tested on `revisionId`, both final reviews approved with fidelity/economy/usability checked, visual QA passed for UI, zero stray code comments, zero duplicate `.git` dirs, disk within bounds, zero open leases).
- Present delivery summary only when `verdict` is `"VERIFIED"` (or report exact `unmetConditions` honestly if open): what was delivered, where it lives, how to run/use it, what passed on the delivered revision, any stops, and residual risks. Publication/release always remains a separate user decision.
