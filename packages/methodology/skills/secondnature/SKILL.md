---
name: secondnature
description: Use Secondnature to build, fix or extend software in one conversation. Choose a plan, show the proposed result, wait for explicit approval, then implement, test and independently review the work. Resume builds without losing decisions or checks.
---

# Secondnature Build Workflow

Use separate skills for discovery, design, review or optimization alone. Only users may narrow scope. Advice or previews never authorize edits.

## Core Discipline

- Root context - **never read `references/roles/orchestrator.md` or child `references/roles/*.md` into the root conversation**. Report progress; keep logs, IDs and hashes private unless asked.
- Honor [SECONDNATURE.md](references/templates/SECONDNATURE.md) within engine ceilings (`strict` default: zero comments, deferred tests; optional `adaptive`/`custom`).
- Disclose upfront: core keeps external records, locks approvals and checks digests (local previews hash bytes; URL/inline bind metadata only). Agents report tests, reviews and visual QA. Hosts control permissions, sandbox, identity and usage. Never change billing.
- Use fresh `secondnature-<role>` agents (no parent history); if unavailable, pass absolute `references/roles/<role>.md` paths to fresh generic workers. Preserve isolation or stop.
- Read this skill once (never slice via sed). Dispatch all independent siblings in **one turn** (up to `maxConcurrentWorkers`; never stagger Planner A/B or wave reviewers), queue remainders on the same revision and wait together. Pass `workspacePath`, `recordPaths` (brief, decisions, plan, tasks, previewsDir, visualQaDir), active IDs (briefHash, ticketId), ownedPaths, `scope: "build"`, latest manifest (revisionId, manifestToken, changedFiles, artifactPaths) and discovered env/browser facts (Chrome path, Node version, server URL, Playwright) so workers stop re-probing. No parent traversal, redundant polls, clean-run control or post-receipt status calls.
- After one browser crash or missing display report `UNVERIFIED_VISUAL`. Pass failures forward, skipping retries only while the sandboxed environment stays unchanged; reinspect when available.

## Pause & Recovery

- On pause, permission block or limits, stop dispatch, cancel workers, verify activity and persist `sn_project_control(pausePhase="PAUSED_USER")`, `BLOCKED_PERMISSION` or `STOPPED_LIMIT` if reachable; preserve stronger holds and report finished/open/unknown work.
- Resume via `sn_project_status` first; keep recorded mode. `CHANGE_REVIEW` needs reapproval. Clear holds via `reconcileExpiredLeases=true, resume=true` + `humanApprovalNote`, `ESCALATED` via `unblockTicketId` + note, cancelled workers via `releaseLeaseId`. Never replay completed effects.

## Host Permission Denial & Timeout

On explicit host denial of `sn_*` (e.g. `approval policy is never` or user refusal):
- Never retry the same denied `sn_*` call this session or probe plugin caches. Quote the error, explain server-wide approval and unavailable guarantees, and end verbatim with *"Would you like to stop and enable Secondnature permissions, or explicitly continue locally without external records, approval locks, digest and hygiene checks, or a delivery receipt?"*
- Only after explicit opt-in continue locally without `sn_*`. Never claim `VERIFIED` in fallback.

On a **60s subagent prompt timeout** (`not an explicit denial`): persist `BLOCKED_PERMISSION` if reachable, suggest server-wide approval and wait; retry on resume (sequentially if prompts remain).

## Root MCP Tool Signatures (All Require `workspacePath`)

Use `compact: true` on init/reset/status/control/verify/receipt (omit for full lists, e.g. `record_manifest`).

- `sn_project_status`; `sn_project_control` (`pausePhase?`, `resume?`, `unblockTicketId?`, `reconcileExpiredLeases?`, `releaseLeaseId?`, `humanApprovalNote?`)
- `sn_project_init` (`originalRequest`, `assignmentType: "full_build"`, never "fix", `workflowMode?: "full"|"focused"`, `hasUi?`, `initialRequirements?: [{ id, text, acceptanceCriteria? }]`, `initialResearch?`, `initialDecisions?`); `sn_project_reset` (`originalRequest`, `workflowMode?`)
- `sn_record_research` (`topic`, `conclusion`, `sources?`, `localEvidence?`, `alternatives?`, `constraints?`, `scope?`); `sn_update_brief` (`mode: "clarify"|"amend"`, `requirements?`, `decisions?`, `openQuestions?`, `amendment?`)
- `sn_plan_submit` (`slot: "A"|"B"`, `workerId`, `title`, `summary`, `architecture`, `tradeOffs`, `risks`, `dependencies`); `sn_plan_finalize` (`action: "unlock"|"record_review"|"reaffirm"`, `reviewerWorkerId`, `decision?`, `selectedTitle?`, `selectedArchitecture?`, `rationale?`, `criteriaAssessment?`, `expectedBriefHash?`; title/arch/rationale required on `single_plan`/selections)
- `sn_ticket_upsert` (`tickets: [{ id, title, description, discipline, requirementIds, ownedPaths, interfaces?, acceptanceCriteria, dependencies? }]`)
- `sn_proposal_create` (`scopeSummary`, `exclusions`, `risks`, `preview: { kind, location, summary, journeys, simulationsLabeled, isolatedFromProduction }`); `sn_proposal_approve` (`proposalHash`, `approved`, `approvalNote?`)
- `sn_ticket_claim` (`ticketId`, `workerId`, `role`, `parentLeaseId?`, `worktreePath?` or `claims: [{...}]`); `sn_ticket_transition` (`ticketId`, `leaseId?`, `workerId`, `targetStatus`, `summary?`, `evidence?` [both required for `REOPENED`], `issueId?`, `failureSignature?`, `reopenScope?`, `invalidateGates?`)
- `sn_verify_delivery` (`action: "record_manifest"|"evaluate"`, `manifest?: { revisionId, changedFiles, environment, baseRef?, gitHead?, artifactPaths?, auditWaivers? }`, `hygieneFiles?`, `scope?`); `sn_delivery_receipt` (`format?: "markdown"|"json"|"both"`, `scope?`)
- `sn_record_tests` (`testerWorkerId`, `manifestToken`, `revisionId`, `summary`, `suites`, `testReceipt?`); `sn_record_review` (`reviewType: "maintainer"|"edge_cases"|"combined"`, `reviewerWorkerId`, `manifestToken`, `revisionId`, `verdict`, `findings`, `productFidelityChecked`, `engineeringEconomyChecked`, `usabilityChecked`); `sn_record_visual_qa` (`reviewerWorkerId`, `manifestToken`, `revisionId`, `surface`, `hostSurface?`, `browserFacts?`, `browserFactsFile?`, `applicable`, `rubric`, `findings`)

## 13-Step Workflow

1. **Intake** - `sn_project_status` first (`PROJECT_NOT_INITIALIZED` = new). Explain effort. Default Full for apps, UI (`hasUi: true`), multi-file, security/auth/financial/data-integrity, cross-system or uncertain work. Focused needs explicit opt-in for small isolated low-risk single-module fixes/utilities. Never downgrade Full; if risk grows, agree on `sn_project_reset(workflowMode="full")`, replan and reapprove. Init with verbatim request (default `sensitiveInputHandling: "reject"`), populating `initialRequirements` (with `acceptanceCriteria`) and `initialResearch`/`initialDecisions` directly when known instead of chaining `sn_update_brief`. Record only product needs as `REQ-N` (exclude preview gate). Delete records only if asked, inside `status.storage.recordsDir`.
2. **Discovery** - Root may record `initialResearch` or `sn_record_research` with `localEvidence` for empty self-contained stdlib builds or tiny (<=2 files) Focused fixes it inspected; else run [researcher](references/roles/researcher.md).
3. **Clarification** - Own routine reversible choices (`decidedBy: "engineering"`). Ask only consequential product/UX trade-offs. Call `sn_update_brief(mode="clarify")` only for updates not already in `sn_project_init`.
4. **Blind plans** - If `requireIndependentPlans`, launch [planner-a](references/roles/planner-a.md) and [planner-b](references/roles/planner-b.md) in **one turn** (never staggered) on frozen `briefHash`. Distinct IDs, sealed submissions, replies only `{"slot":"A"|"B","briefHash":"...","sealed":true}`.
5. **Decision** - Run [plan-critic](references/roles/plan-critic.md) for blind plans (replan on `reject_both`), else `record_review(decision="single_plan")`. Use `reaffirm` after clarifications.
6. **Tickets & Preview**
   - Small (<=1,500 LOC) max 2 tickets, no lead; Medium 3-5; Large discipline teams. Use [ticket-planner](references/roles/ticket-planner.md) for >=2 tickets. For 1 cohesive ticket (UI or non-UI), root may upsert directly from `plan.md` in parallel with preview-designer.
   - UI with required preview uses [preview-designer](references/roles/preview-designer.md) in `recordPaths.previewsDir` (~300-600 lines in `#preview-stage`, zero comments), using [shell](references/templates/preview-shell.html) and [rubric](references/rubrics/visual-ux-rubric.md).
   - For non-UI or `requireVisualPreview: false`, show a labeled `nonvisual_demo` with inputs, outputs, failure and recovery (designer for multi-ticket Full, root for others: `inline://chat` or previewsDir).
   - **Root** calls `sn_proposal_create` with/after status updates so the card renders in main chat; omit `preview.contentHash` for auto-hashing.
7. **STOP for approval** - Present revision, scope, exclusions, approach, checks, effort, risks and preview/demo. No edits, claims, same-turn approval or asking users to copy hashes. Require later-turn consent (confirm once in chat for `untrusted_input`). Recheck run and `proposalHash` via `sn_project_status` before `sn_proposal_approve(approved=true)`. Amendments use `sn_update_brief(mode="amend")`, replanning (fresh A/B + Critic when required), refreshed tickets/preview and re-proposal.
8. **Build** - Dispatch [specialist](references/roles/specialist.md) (<=2 tickets) or [discipline-lead](references/roles/discipline-lead.md) (>2). Strict: zero comments, deferred tests, then `IN_QA`. [Ticket QA](references/roles/ticket-qa.md) is required for >=2 active tickets, optional for 1 (author != reviewer, `ACCEPTED`/`REJECTED`).
9. **Integrate** - [Integrator](references/roles/integrator.md) verifies build/hygiene, transitions `INTEGRATED` and records manifest. For 1 ticket root may claim `role="integrator"`, `workerId="orchestrator"` from `IN_QA`.
10. **Test** - After integration and every reopen, a fresh [e2e-tester](references/roles/e2e-tester.md) writes/runs zero-comment tests under `test/` traced to requirements/criteria, refreshes `record_manifest` (omit `artifactPaths` to preserve) and calls `sn_record_tests` with `testReceipt`. Never attribute root runs to another tester.
11. **& 12. Verify** - Dispatch all independent reviewers in **one turn** (never staggered) on current `revisionId` + `manifestToken`. Full (`dual_parallel`): distinct [maintainer](references/roles/final-review-maintainer.md) and [edge-case](references/roles/final-review-edge-cases.md); Focused (`combined_single`): one fresh non-author (`reviewType="combined"`). For UI include [visual inspector](references/roles/visual-ux-inspector.md) with captures + `browser-facts.json` in `visualQaDir`, populate `browserFacts` and stop temp servers. Reopen only for `blocking` findings (`reopenScope: "targeted"` + `invalidateGates: ["visual_qa"]` for pure visual assets only, else `"full"`).
13. **Deliver** - `sn_verify_delivery(action="evaluate")` writes external `receipt.md` and returns `unmetConditions`; call `sn_delivery_receipt` only after `evaluate` reaches `VERIFIED`. Report capabilities, engine vs agent results, gaps and receipt path. Deliver only on `VERIFIED`; publishing needs separate approval.
