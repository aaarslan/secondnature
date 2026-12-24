---
name: secondnature-review
description: Standalone Secondnature independent code, edge-case, hygiene, and visual UX review service — runs both verbatim owner final review prompts in isolated reviewer contexts without modifying repository files.
---

# Secondnature Independent Review Service

Use this skill when the user asks for an independent engineering review, pre-merge audit, edge-case hunt, or craft/hygiene check of existing work. Strictly honor review-only scope: **never edit files or apply fixes** unless the user subsequently authorizes edits.

## Verbatim Independent Review Prompts

Both independent reviewers MUST evaluate the target revision directly against these exact owner-supplied questions:

### Review A — Independent Maintainer Review
> If you were the reviewer and long-term maintainer of this repository, would you approve and merge this PR? Independently evaluate the implementation against the original requirements and the existing codebase. Identify any reasons you would hesitate to merge it, explain their practical implications, and support your findings with evidence from the code.

### Review B — Evidence-Based Edge Case Discovery
> Identify any edge cases, failure modes, or unintended behaviors that the implementation may have overlooked. For every finding, provide concrete evidence that a real user or system can encounter it. Trace the execution path, establish the necessary preconditions, and demonstrate the observable consequences. Clearly distinguish reproducible defects from theoretical concerns.

## Severity Calibration

Both independent reviewers apply strict severity calibration so reviews stay sharp, swift, and free of reopening churn:
- **`blocking` ONLY for** (blocks approval without reopening build tickets): broken primary user journeys, data loss or corruption, unhandled crashes or exceptions, security/XSS/injection/path-traversal defects, direct unmet active requirements from `brief.md`, stray code comments under zero-comment policy, or failed WCAG 2.2 AA contrast / broken responsive or keyboard usability.
- **`non_blocking`** (Residual Risks — **MUST NOT** reopen tickets or block delivery; record honestly with concrete evidence): minor hover/focus micro-nits, extreme artificial stress payloads (e.g., 15,000+ row synthetic files when realistic limits work cleanly), rare theoretical race conditions, contrived synthetic inputs outside normal user workflows, or cosmetic tweaks that do not break usability or contrast.
- **`theoretical`**: unverified hypotheses without a reproduced execution path (never blocking).
- Keep edge-case verification focused on realistic user journeys and critical boundaries rather than exhaustive synthetic fuzz marathons.

## Workflow

- **Context & permission discipline:** Use fresh independent `secondnature-<role>` agents without parent history. If named agents are unavailable, resolve `../secondnature/references/roles/<role>.md` from this skill. Give each fresh generic worker the absolute path to read and follow. Preserve isolation or stop. Never read child role files into the root thread. If the host denies any `sn_*` MCP call due to approval policy, stop retrying immediately, do not probe plugin cache files, explain how to enable approval for the whole Secondnature server, disclose unavailable manifest, digest/hygiene, and receipt guarantees, and end by asking whether to stop and enable permissions or explicitly continue with a plain read-only review without Secondnature receipts.

1. **Initialize or Attach (`sn_project_init` / `sn_project_status`):**
   - Prefer `compact: true` on `sn_project_init`, `sn_project_status`, `sn_verify_delivery(action="evaluate")`, and `sn_delivery_receipt` when full path lists are not needed. Omit `compact: true` on `record_manifest` (or status/receipt calls) whenever you need the full `changedFiles` list — compact responses replace full lists with counts and partial samples.
   - Inspect `sn_project_status` first. Preserve any existing build, its leases and phase. Use `scope: "standalone"` on `sn_verify_delivery` (`record_manifest`, `evaluate`), `sn_record_review`, and `sn_record_visual_qa`. Never reopen build tickets.
   - For an uninitialized workspace, initialize read-only tracking via `sn_project_init` with `workspacePath`, verbatim `originalRequest`, `assignmentType: "review"`, and `hasUi`.
   - Call `sn_verify_delivery(action="record_manifest", scope="standalone")`. Pass `workspacePath`, `recordPaths`, the review target, `scope: "standalone"` and the returned `revisionId`, immutable `manifestToken` and `changedFiles` to every reviewer. Never substitute the active build's `deliveryManifest`.
2. **Launch Independent Reviewers (Within `maxConcurrentWorkers`):**
   - Dispatch up to active `maxConcurrentWorkers` independent reviewers per wave (running Reviewer A, Reviewer B, and Visual QA in parallel when capacity permits, or queuing any remainder across sequential waves on the exact same `revisionId` and `manifestToken`, e.g., sequentially when capped at `1`).
   - Assign strictly distinct host-reported `reviewerWorkerId` values (neither may be an implementing specialist or code-writing integrator, neither may share an ID with Visual QA, and neither sees the other's report prior to submission):
     - Reviewer A following [final-review-maintainer.md](../secondnature/references/roles/final-review-maintainer.md) -> `sn_record_review` (`reviewType: "maintainer"`, exact `manifestToken`, `scope: "standalone"`).
     - Reviewer B following [final-review-edge-cases.md](../secondnature/references/roles/final-review-edge-cases.md) -> `sn_record_review` (`reviewType: "edge_cases"`, exact `manifestToken`, `scope: "standalone"`).
   - Both reviewers explicitly verify **product fidelity** (alignment with original requirements and zero drift), **engineering economy** (minimal dependencies, zero stray comments under [SECONDNATURE.md](../secondnature/references/templates/SECONDNATURE.md) `commentPolicy`, zero low-value test bloat, clean removal of dead code), and **real-world usability**.
3. **Static Hygiene, Clean Repo & Drift Check:**
   - Verify changed source files against the active `commentPolicy` (default `none`), check for duplicate `.git` clones or workspace storage bloat, verify unrelated uncommitted work was not disturbed, and confirm no stray ad-hoc `checks/` folders or temporary verification scripts clutter the delivered repo root (runnable verification checks belong cleanly under `test/` or outside the repo).
4. **Running-App Visual UX Check (UI Targets Only — Same Verification Wave):**
   - If the target has a UI and a graphical surface is available, run [visual-ux-inspector.md](../secondnature/references/roles/visual-ux-inspector.md) on the exact same `revisionId` and `manifestToken` (in parallel within active `maxConcurrentWorkers`, or queued in the next wave when capacity is capped) with a third distinct `reviewerWorkerId` against all 7 dimensions and the 7-Point AI Slop Audit in [visual-ux-rubric.md](../secondnature/references/rubrics/visual-ux-rubric.md) (`sn_record_visual_qa`, `scope: "standalone"`, storing captures and `browser-facts.json` in `recordPaths.visualQaDir`).
   - If no graphical surface is available, disclose `UNVERIFIED_VISUAL` honestly.
5. **Present Consolidated Independent Report:**
   - Evaluate the standalone scope via `sn_verify_delivery(action="evaluate", scope="standalone")`. Deliver a clear verdict (`approve` or `block`, blocking only on unresolved `blocking` findings) organized by:
     - Blocking defects (with file/line evidence, preconditions, execution path, and observable consequences)
     - Non-blocking findings & Residual Risks (with concrete evidence, without blocking delivery)
     - Theoretical concerns (strictly separated from reproducible defects)
     - Unverified surfaces or open risks
