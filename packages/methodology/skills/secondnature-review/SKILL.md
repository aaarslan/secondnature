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
- **`blocking` ONLY for** (reopens ticket & blocks `VERIFIED`): broken primary user journeys, data loss or corruption, unhandled crashes or exceptions, security/XSS/injection/path-traversal defects, direct unmet active requirements from `brief.md`, stray code comments under zero-comment policy, or failed WCAG 2.2 AA contrast / broken responsive or keyboard usability.
- **`non_blocking`** (Residual Risks — **MUST NOT** reopen tickets or block delivery; record honestly with concrete evidence): minor hover/focus micro-nits, extreme artificial stress payloads (e.g., 15,000+ row synthetic files when realistic limits work cleanly), rare theoretical race conditions, contrived synthetic inputs outside normal user workflows, or cosmetic tweaks that do not break usability or contrast.
- **`theoretical`**: unverified hypotheses without a reproduced execution path (never blocking).
- Keep edge-case verification focused on realistic user journeys and critical boundaries rather than exhaustive synthetic fuzz marathons.

## Workflow

1. **Initialize or Attach (`sn_project_init` / `sn_project_status`):**
   - If the workspace already has an active or pending Secondnature build, inspect current state via `sn_project_status` and pass `scope: "standalone"` to EVERY `sn_verify_delivery` call (`record_manifest`, `record_review`, `record_visual_qa`, `evaluate`) so standalone review records stay strictly isolated and never overwrite the active build's `deliveryManifest`, interrupt active leases, or mutate the build's phase.
   - Otherwise initialize read-only tracking via `sn_project_init` with `workspacePath`, verbatim `originalRequest`, `assignmentType: "review"`, and `hasUi`.
   - Lock the reviewed revision identity first via `sn_verify_delivery` (`action: "record_manifest"`, with `scope: "standalone"` when running alongside a build or standalone audit) and pass the returned immutable `manifestToken` to every reviewer call.
2. **Launch Two Independent Reviewers in Parallel:**
   - Assign strictly distinct host-reported `reviewerWorkerId` values (neither may be an implementing specialist or code-writing integrator, neither may share an ID with Visual QA, and neither sees the other's report prior to submission):
     - Reviewer A following [final-review-maintainer.md](../secondnature/references/roles/final-review-maintainer.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "maintainer"`, exact `manifestToken`, `scope: "standalone"` when isolated).
     - Reviewer B following [final-review-edge-cases.md](../secondnature/references/roles/final-review-edge-cases.md) -> `sn_verify_delivery` (`action: "record_review"`, `reviewType: "edge_cases"`, exact `manifestToken`, `scope: "standalone"` when isolated).
   - Both reviewers explicitly verify **product fidelity** (alignment with original requirements and zero drift), **engineering economy** (minimal dependencies, zero stray comments under [SECONDNATURE.md](../secondnature/references/templates/SECONDNATURE.md) `commentPolicy`, zero low-value test bloat, clean removal of dead code), and **real-world usability**.
3. **Static Hygiene, Clean Repo & Drift Check:**
   - Verify changed source files against the active `commentPolicy` (default `none`), check for duplicate `.git` clones or workspace storage bloat, verify unrelated uncommitted work was not disturbed, and confirm no stray ad-hoc `checks/` folders or temporary verification scripts clutter the delivered repo root (runnable verification checks belong cleanly under `test/` or outside the repo).
4. **Running-App Visual UX Check (UI Targets Only — Same Batched Wave):**
   - If the target has a UI and a graphical surface is available, run [visual-ux-inspector.md](../secondnature/references/roles/visual-ux-inspector.md) in the same batched verification wave on the exact same `revisionId` and `manifestToken` with a third distinct `reviewerWorkerId` against all 7 dimensions and the 7-Point AI Slop Audit in [visual-ux-rubric.md](../secondnature/references/rubrics/visual-ux-rubric.md) (`sn_verify_delivery`, `action: "record_visual_qa"`, `scope: "standalone"` when isolated).
   - If no graphical surface is available, disclose `UNVERIFIED_VISUAL` honestly.
5. **Present Consolidated Independent Report:**
   - Deliver a clear verdict (`approve` or `block`, blocking only on unresolved `blocking` findings) organized by:
     - Blocking defects (with file/line evidence, preconditions, execution path, and observable consequences)
     - Non-blocking findings & Residual Risks (with concrete evidence, without blocking delivery)
     - Theoretical concerns (strictly separated from reproducible defects)
     - Unverified surfaces or open risks
