---
name: secondnature
description: Use Secondnature to build, fix or extend software in one conversation. Choose a plan, show the proposed result, wait for explicit approval, then implement, test and independently review the work. Resume builds without losing decisions or checks.
---

# Secondnature Build Workflow

Use separate skills for discovery, design, review or optimization alone. Only users may narrow scope. Advice or previews never authorize edits.

## Core Discipline

- Root context — **never read `references/roles/orchestrator.md` or child `references/roles/*.md` into the root conversation**. Report progress. Keep logs, IDs and hashes private unless asked.
- Honor [SECONDNATURE.md](references/templates/SECONDNATURE.md) within engine ceilings (`strict` default: zero comments, deferred tests; optional `adaptive`/`custom`).
- Disclose upfront that core stores external records, locks approvals and checks digests (local previews use file bytes, URL/inline use metadata only). Agents report tests, reviews and visual QA. Hosts control permissions, sandbox, identity and usage. Never change billing.
- Use fresh independent `secondnature-<role>` agents (no parent history). If unavailable, pass absolute `references/roles/<role>.md` paths to fresh generic workers. Preserve isolation or stop.
- Read this skill once in full (never slice via sed). Dispatch up to `maxConcurrentWorkers` siblings per turn, queue the rest on the same revision and wait together. Pass exact `workspacePath`, `recordPaths` (brief, decisions, plan, tasks, previewsDir, visualQaDir), active IDs (briefHash, ticketId), ownedPaths, `scope: "build"` and latest manifest (revisionId, manifestToken, changedFiles, artifactPaths). No parent traversal, redundant polls, clean-run control calls or post-receipt status calls.
- After one browser crash or missing display report `UNVERIFIED_VISUAL`. Pass failures forward, skipping retries only while the sandboxed environment stays unchanged. Reinspect when available.

## Pause & Recovery

- On pause, missing permission or limits, stop dispatch, cancel workers, verify outstanding activity and persist `sn_project_control(pausePhase="PAUSED_USER")`, `BLOCKED_PERMISSION` or `STOPPED_LIMIT` if reachable. Preserve stronger holds. Report finished, open and unknown work.
- Resume via `sn_project_status` first. Keep recorded mode. `CHANGE_REVIEW` needs reapproval. Resolve holds with `reconcileExpiredLeases=true, resume=true` + `humanApprovalNote`, `ESCALATED` with explicit `unblockTicketId` + note. Use `releaseLeaseId` for cancelled workers. Never replay completed effects.

## Host Permission Denial & Timeout

On explicit host denial of `sn_*` (e.g. `approval policy is never` or user refusal):
- Never retry the same denied `sn_*` call this session or probe plugin caches. Quote the error, explain server-wide approval and unavailable guarantees, and end verbatim with *"Would you like to stop and enable Secondnature permissions, or explicitly continue locally without external records, approval locks, digest and hygiene checks, or a delivery receipt?"*
- Only after explicit opt-in continue locally without `sn_*`. Never claim `VERIFIED` in fallback.

On a **60s subagent prompt timeout** (`not an explicit denial`):
- Persist `BLOCKED_PERMISSION` if reachable. Suggest server-wide approval and wait for the user. Retry after resume, sequentially if prompts remain.

## Root MCP Tool Signatures (All Require `workspacePath`)

Use `compact: true` on init/reset/status/control/verify/receipt (omit for full lists, e.g. `record_manifest`).

- `sn_project_status` (`workspacePath`) · `sn_project_control` (`pausePhase?`, `resume?`, `unblockTicketId?`, `reconcileExpiredLeases?`, `releaseLeaseId?`, `humanApprovalNote?`)
- `sn_project_init` (`originalRequest`, `assignmentType: "full_build"`, never "fix", `workflowMode?: "full"|"focused"`, `hasUi?`, `initialRequirements?`, `initialResearch?`, `initialDecisions?`) · `sn_project_reset` (`originalRequest`, `workflowMode?`)
- `sn_record_research` (`topic`, `conclusion`, `sources?`, `localEvidence?`, `alternatives?`, `constraints?`, `scope?`)
- `sn_update_brief` (`mode: "clarify"|"amend"`, `requirements?`, `decisions?`, `openQuestions?`, `amendment?`)
- `sn_plan_submit` (`slot: "A"|"B"`, `workerId`, `title`, `summary`, `architecture`, `tradeOffs`, `risks`, `dependencies`) · `sn_plan_finalize` (`action: "unlock"|"record_review"|"reaffirm"`, `reviewerWorkerId`, `decision?`, `selectedTitle?`, `selectedArchitecture?`, `rationale?`, `criteriaAssessment?`, `expectedBriefHash?`; `selectedTitle`/`selectedArchitecture`/`rationale` required for `single_plan` & selections)
- `sn_ticket_upsert` (`tickets: [{ id, title, description, discipline, requirementIds, ownedPaths, interfaces?, acceptanceCriteria, dependencies? }]`)
- `sn_proposal_create` (`scopeSummary`, `exclusions`, `risks`, `preview: { kind, location, summary, journeys, simulationsLabeled, isolatedFromProduction }`) · `sn_proposal_approve` (`proposalHash`, `approved`, `approvalNote?`)
- `sn_ticket_claim` (`ticketId`, `workerId`, `role`, `parentLeaseId?`, `worktreePath?` or atomic `claims: [{ ticketId, workerId, role, parentLeaseId?, worktreePath? }]`) · `sn_ticket_transition` (`ticketId`, `leaseId?`, `workerId`, `targetStatus`, `summary?`, `evidence?`, `issueId?`, `failureSignature?`, `reopenScope?`, `invalidateGates?`)
- `sn_verify_delivery` (`action: "record_manifest"|"evaluate"`, `manifest?: { revisionId, changedFiles, environment, baseRef?, gitHead?, artifactPaths?, auditWaivers? }`, `hygieneFiles?`, `scope?`) · `sn_delivery_receipt` (`format?: "markdown"|"json"|"both"`, `scope?`)
- `sn_record_tests` (`testerWorkerId`, `manifestToken`, `revisionId`, `summary`, `suites`, `testReceipt?`) · `sn_record_review` (`reviewType: "maintainer"|"edge_cases"|"combined"`, `reviewerWorkerId`, `manifestToken`, `revisionId`, `verdict`, `findings`, `productFidelityChecked`, `engineeringEconomyChecked`, `usabilityChecked`) · `sn_record_visual_qa` (`reviewerWorkerId`, `manifestToken`, `revisionId`, `surface`, `hostSurface?`, `browserFacts?`, `browserFactsFile?`, `applicable`, `rubric`, `findings`)

## 13-Step Workflow

1. **Intake** — `sn_project_status` first (`PROJECT_NOT_INITIALIZED` = new). Explain effort. Default to Full for apps, UI (`hasUi: true`), multi-file, financial, security, auth, data integrity, cross-system or uncertain work. Focused requires explicit opt-in for small isolated low-risk single-module fixes or utilities. Never downgrade Full. If risk grows, agree on `sn_project_reset(workflowMode="full")`, replan and reapprove. Initialize with verbatim request (default `sensitiveInputHandling: "reject"`). Record only product needs as `REQ-N`, excluding the workflow preview gate. Delete records only on explicit request within `status.storage.recordsDir`.
2. **Discovery** — Root may call `sn_record_research` directly with `localEvidence` in either mode for empty self-contained stdlib builds or tiny (≤2 files) Focused fixes it inspected. Otherwise run [researcher](references/roles/researcher.md).
3. **Clarification** — Own routine reversible choices (`decidedBy: "engineering"`). Ask only consequential product/UX trade-offs. Record `acceptanceCriteria` via `sn_update_brief(mode="clarify")`.
4. **Blind plans** — If `requireIndependentPlans`, launch [planner-a](references/roles/planner-a.md) and [planner-b](references/roles/planner-b.md) against frozen `briefHash`. Distinct IDs, sealed submissions, replies only `{"slot":"A"|"B","briefHash":"...","sealed":true}`.
5. **Decision** — For blind plans run [plan-critic](references/roles/plan-critic.md) to unlock and record review. Replan on `reject_both`. Otherwise use `record_review(decision="single_plan")`. Use `reaffirm` for clarifications.
6. **Tickets & Preview**
   - Small (≤1,500 LOC) max 2 tickets, no lead. Medium 3–5. Large discipline teams. Use [ticket-planner](references/roles/ticket-planner.md) for multiple tickets. Root upserts single non-UI tickets.
   - UI with required preview uses [preview-designer](references/roles/preview-designer.md) in `recordPaths.previewsDir` (~300–600 lines in `#preview-stage`, zero comments). Use [shell](references/templates/preview-shell.html) and [rubric](references/rubrics/visual-ux-rubric.md).
   - For non-UI or `requireVisualPreview: false`, show a labeled `nonvisual_demo` with inputs, outputs, failure and recovery. Use designer for UI or multi-ticket Full, root for other non-UI demos (`inline://chat` or previewsDir).
   - **Root** calls `sn_proposal_create` with or after status updates so the card renders in main chat. Omit `preview.contentHash` for automatic hashing.
7. **STOP for approval** — Present revision, scope, exclusions, approach, checks, effort, risks and preview/demo. No edits, claims, same-turn approval or asking users to copy hashes. Require explicit later-turn consent (confirm once in chat for `untrusted_input` clicks). Recheck run and `proposalHash` via `sn_project_status` before `sn_proposal_approve(approved=true)`. Amend via `sn_update_brief(mode="amend")`, repeat planning (fresh blind A/B + Critic in Full when independent plans apply), refresh tickets and preview, then re-propose.
8. **Build** — Dispatch [specialist](references/roles/specialist.md) for ≤2 tickets or [discipline-lead](references/roles/discipline-lead.md) otherwise. Strict means zero comments, deferred tests, then `IN_QA`. [Ticket QA](references/roles/ticket-qa.md) is required for ≥2 active tickets, optional for one (author ≠ reviewer, `ACCEPTED`/`REJECTED`).
9. **Integrate** — [Integrator](references/roles/integrator.md) verifies build and hygiene, moves accepted tickets to `INTEGRATED` and records manifest. For one ticket root may claim `role="integrator"`, `workerId="orchestrator"` and do this from `IN_QA`.
10. **Test** — After integration and every reopen, a fresh independent [e2e-tester](references/roles/e2e-tester.md) writes and runs self-contained, zero-comment tests under `test/` traced to requirements and criteria, refreshes `record_manifest` (omit `artifactPaths` to preserve) and calls `sn_record_tests` with `testReceipt`. Never attribute root runs to another tester.
11. **& 12. Verify** — Dispatch independent reviewers in **one turn** on current `revisionId` + `manifestToken`. Full (`dual_parallel`) uses distinct [maintainer](references/roles/final-review-maintainer.md) and [edge-case](references/roles/final-review-edge-cases.md) reviewers. Focused (`combined_single`) uses one fresh non-author maintainer covering both prompts (`reviewType="combined"`). For UI include [visual inspector](references/roles/visual-ux-inspector.md) with screenshots and `browser-facts.json` in `recordPaths.visualQaDir`. Populate `browserFacts` and stop temporary servers. Reopen only for `blocking` findings. Use `reopenScope: "targeted"` + `invalidateGates: ["visual_qa"]` only for pure visual asset fixes, else `"full"`.
13. **Deliver** — `sn_verify_delivery(action="evaluate")` writes external `receipt.md`. Inspect `sn_delivery_receipt`. Report capabilities, engine vs agent results, gaps and receipt path. Deliver only on `VERIFIED`. Publication needs separate approval.
