---
name: secondnature
description: Use Secondnature to build, fix or extend software in one conversation. Choose a plan, show the proposed result, wait for explicit approval, then implement, test and independently review the work. Resume builds without losing decisions or checks.
---

# Secondnature Build Workflow

Route standalone discovery, design, review or optimization to their own skills. Only the user may narrow scope. Advice or preview requests never authorize implementation.

## Core Discipline

- Self-contained contract: **never read `references/roles/orchestrator.md` or child `references/roles/*.md` into the root conversation**. Report observable progress; keep logs, IDs and hashes private unless asked.
- Honor [SECONDNATURE.md](references/templates/SECONDNATURE.md) within engine ceilings (`strict` default: zero comments, deferred tests; optional `adaptive`/`custom`).
- State upfront that `secondnature-core` stores external records, locks approvals and checks file digests; previews bind metadata only; tests, reviews and visual QA are agent reports; host controls sandboxing, permissions, usage and identity. Never alter billing.
- Use fresh independent `secondnature-<role>` agents (no parent history). If unavailable, pass absolute `references/roles/<role>.md` paths to fresh generic workers. Preserve isolation or stop.
- Dispatch up to `maxConcurrentWorkers` siblings in one turn; queue the rest on the same revision. Pass `workspacePath`, `recordPaths` (`brief`, `decisions`, `plan`, `tasks`, `previewsDir`, `visualQaDir`), IDs (`briefHash`, `ticketId`, `ownedPaths`), `scope: "build"` and latest `record_manifest` (`revisionId`, `manifestToken`, `changedFiles`, `artifactPaths`). Read this skill once in full (never `sed`-slice). Wait on parallel batches together. No parent traversal or redundant polls. Skip `sn_project_control` on clean runs and post-receipt `sn_project_status`.
- After one browser crash or missing display, report `surface: "UNVERIFIED_VISUAL"`. Pass that failure forward; skip re-probing only while the sandboxed environment stays unchanged, and re-inspect once graphical access returns.

## Pause & Recovery

- On pause, missing permission or limit, stop dispatch and cancel active workers. Persist `sn_project_control(pausePhase="PAUSED_USER")`, `BLOCKED_PERMISSION` or `STOPPED_LIMIT` when reachable. Preserve stronger holds; report finished vs open work.
- On resume call `sn_project_status` first and keep the recorded mode. `CHANGE_REVIEW` needs fresh proposal approval. Unblock `ESCALATED` tickets only via explicit `unblockTicketId` + `humanApprovalNote`. Use `reconcileExpiredLeases=true, resume=true` + `humanApprovalNote` for resolved holds, and `releaseLeaseId` for cancelled workers. Never replay completed side effects.

## Host Permission Denial & Timeout

On explicit host denial of `sn_*` (e.g. `approval policy is never` or user refusal):
- Never retry the same denied `sn_*` call this session or probe plugin caches. Quote the error, explain server-wide approval and unavailable guarantees, and end verbatim with *"Would you like to stop and enable Secondnature permissions, or explicitly continue locally without external records, approval locks, digest and hygiene checks, or a delivery receipt?"*
- Only after explicit opt-in continue locally without `sn_*`. Never claim `VERIFIED` in fallback.

On a **60s subagent prompt timeout** (`not an explicit denial`):
- Persist `BLOCKED_PERMISSION` when reachable, suggest server-wide approval (e.g. `mcp(secondnature_secondnature/*)` via `/permissions` on Antigravity), and stop until the user replies. After resume, retry is allowed (sequentially if per-call prompts remain active).

## Root MCP Tool Signatures (All Require `workspacePath`)

- `sn_project_status` (`workspacePath`) · `sn_project_control` (`pausePhase?`, `resume?`, `unblockTicketId?`, `reconcileExpiredLeases?`, `releaseLeaseId?`, `humanApprovalNote?`)
- `sn_project_init` (`originalRequest`, `assignmentType`: `"full_build"`, never "fix", `workflowMode?`: `"full"|"focused"`, `hasUi?`, `initialRequirements?`, `initialResearch?`, `initialDecisions?`) · `sn_project_reset`
- `sn_record_research` (`topic`, `conclusion`, `sources?`, `localEvidence?`, `alternatives?`, `constraints?`, `scope?`)
- `sn_update_brief` (`mode: "clarify"|"amend"`, `requirements?`, `decisions?`, `openQuestions?`, `amendment?`)
- `sn_plan_submit` (`slot: "A"|"B"`, `workerId`, `title`, `summary`, `architecture`, `tradeOffs|risks|dependencies`) · `sn_plan_finalize` (`action: "unlock"|"record_review"|"reaffirm"`, `reviewerWorkerId`, `decision?`, `selectedTitle?`, `selectedArchitecture?`, `rationale?`, `criteriaAssessment?`, `expectedBriefHash?`; `selectedTitle`/`selectedArchitecture`/`rationale` required for `single_plan` & selections)
- `sn_ticket_upsert` (`tickets: [{ id, title, description, discipline, requirementIds, ownedPaths, interfaces?, acceptanceCriteria, dependencies? }]`)
- `sn_proposal_create` (`scopeSummary`, `exclusions`, `risks`, `preview: { kind, location, summary, journeys, simulationsLabeled, isolatedFromProduction }`) · `sn_proposal_approve` (`proposalHash`, `approved`, `approvalNote?`)
- `sn_ticket_claim` (`ticketId`, `workerId`, `role`) · `sn_ticket_transition` (`ticketId`, `leaseId?`, `workerId`, `targetStatus`, `summary?`, `evidence?`, `issueId?`, `failureSignature?`, `reopenScope?`, `invalidateGates?`)
- `sn_verify_delivery` (`action: "record_manifest"|"evaluate"`, `manifest?: { revisionId, changedFiles, environment, baseRef?, gitHead?, artifactPaths?, auditWaivers? }`, `hygieneFiles?`, `scope?`) · `sn_delivery_receipt` (`format: "markdown"|"json"`, `scope?`)
- `sn_record_tests` (`testerWorkerId`, `manifestToken`, `revisionId`, `summary`, `suites`, `testReceipt?`) · `sn_record_review` (`reviewType: "maintainer"|"edge_cases"|"combined"`, `reviewerWorkerId`, `manifestToken`, `revisionId`, `verdict`, `findings`, `productFidelityChecked`, `engineeringEconomyChecked`, `usabilityChecked`) · `sn_record_visual_qa` (`reviewerWorkerId`, `manifestToken`, `revisionId`, `surface`, `hostSurface?`, `browserFacts?`, `browserFactsFile?`, `applicable`, `rubric`, `findings`)

## 13-Step Workflow

1. **Intake & Mode:** Call `sn_project_status` first (`PROJECT_NOT_INITIALIZED` = new). Recommend mode + relative effort: **Full** is default for apps, UIs (`hasUi: true`), multi-file features, financial/security/auth/data-integrity work, uncertainty or cross-system edits; **Focused** needs explicit opt-in for small, isolated, single-module low-risk fixes or utilities. Never infer opt-in or downgrade Full; if risk grows, agree to upgrade via `sn_project_reset(workflowMode="full")`, replan and re-approve. Initialize with verbatim `originalRequest` (default `sensitiveInputHandling: "reject"`). Only delete records inside `status.storage.recordsDir`.
2. **Discovery:** On empty workspaces with self-contained stdlib specs or tiny (`<= 2` file) `focused` fixes read by root, call `sn_record_research` directly (`localEvidence` allowed) in both `focused` and small `full` builds. Otherwise run [researcher.md](references/roles/researcher.md).
3. **Clarification:** Own routine reversible choices (`decidedBy: "engineering"`). Ask only consequential product/UX trade-offs. Record `acceptanceCriteria` via `sn_update_brief(mode="clarify")`.
4. **Blind Plans:** If `requireIndependentPlans` is `true`, launch [planner-a.md](references/roles/planner-a.md) (`slot="A"`) and [planner-b.md](references/roles/planner-b.md) (`slot="B"`) against frozen `briefHash` (distinct `workerId`s; sealed submit; reply only `{ "slot": "A"|"B", "briefHash": "...", "sealed": true }`).
5. **Plan Critic / Single Plan:** If `requireIndependentPlans` is `true`, run [plan-critic.md](references/roles/plan-critic.md) (`unlock` -> `record_review`; replan on `reject_both`). Otherwise call `record_review(decision="single_plan")`. Reaffirm clarifications via `reaffirm`.
6. **Tickets & Preview:**
   - Small (`<= 1,500 LOC`) = max 2 tickets, no `discipline-lead`; Medium = 3–5; Large = discipline teams. Use [ticket-planner.md](references/roles/ticket-planner.md) for multi-ticket plans; on 1-ticket non-UI builds (Full or Focused), root upserts directly.
   - For `hasUi: true` and `requireVisualPreview: true`, run [preview-designer.md](references/roles/preview-designer.md) (`~300–600` lines in `#preview-stage`, zero comments) in `recordPaths.previewsDir` using [preview-shell.html](references/templates/preview-shell.html) and [visual-ux-rubric.md](references/rubrics/visual-ux-rubric.md).
   - For non-UI builds or `requireVisualPreview: false`, record a labeled `nonvisual_demo` (inputs, outputs, failure/recovery). Reserve `preview-designer` for `hasUi: true` or multi-ticket Full demos; root records 1-ticket non-UI demos directly via `inline://chat` or `previewsDir`. Lock via `sn_proposal_create`.
7. **Approval Gate — STOP:** Present revision, scope, exclusions, approach, checks, risks and preview/demo, then **STOP**. Never edit project code, claim tickets, auto-approve same turn or ask users to copy hashes. Only after explicit approval in a later turn, confirm `proposalHash` via `sn_project_status` and call `sn_proposal_approve(approved=true)`. Post-approval changes use `sn_update_brief(mode="amend")` + re-approval.
8. **Implementation & Ticket QA:** Dispatch [specialist.md](references/roles/specialist.md) (`<= 2` tickets) or [discipline-lead.md](references/roles/discipline-lead.md) (`strict`: zero comments, deferred tests -> `IN_QA`). On **`>= 2` tickets**, ALWAYS run [ticket-qa.md](references/roles/ticket-qa.md) (`author != reviewer` -> `ACCEPTED`/`REJECTED`). On **1-ticket** builds, Ticket QA is optional — integrate from `IN_QA`.
9. **Integration:** On `>= 2` tickets, run [integrator.md](references/roles/integrator.md) (`ACCEPTED -> INTEGRATED` + `record_manifest`). On **1-ticket** builds, root may claim `role="integrator"` (`workerId="orchestrator"`), verify build/hygiene, transition `INTEGRATED` and record manifest.
10. **End-of-Phase Testing:** Spawn 1 independent [e2e-tester.md](references/roles/e2e-tester.md) to write and run zero-comment tests under `test/` traced to active requirements/criteria. Refresh `record_manifest` if test files changed (omitting `artifactPaths` keeps deliverables), then call `sn_record_tests` with structured `testReceipt` for `receipt_parsed` verification and diff audit.
11. **& 12. Batched Verification Wave:** On active `revisionId` + `manifestToken`, spawn independent reviewers in **ONE turn**: **Full (`dual_parallel`):** distinct [final-review-maintainer.md](references/roles/final-review-maintainer.md) + [final-review-edge-cases.md](references/roles/final-review-edge-cases.md), plus [visual-ux-inspector.md](references/roles/visual-ux-inspector.md) if `hasUi: true`. **Focused (`combined_single`):** 1 fresh non-author reviewer (`reviewType="combined"`), plus `visual-ux-inspector` if `hasUi: true`. Store screenshots and `browser-facts.json` in `recordPaths.visualQaDir` (`UNVERIFIED_VISUAL`/`unverified_sandboxed_cli` after 1-probe stop if blocked). Reopen only for `blocking` findings (`reopenScope: "targeted"` + `invalidateGates: ["visual_qa"]` only for pure visual asset fixes; `"full"` otherwise).
13. **Verified Delivery:** Call `sn_verify_delivery(action="evaluate")` (writes external `receipt.md`) and inspect `sn_delivery_receipt`. Report capabilities, engine vs agent results, open items and `receipt.md`. Declare delivery only on `verdict: "VERIFIED"`. Publication needs separate approval.
