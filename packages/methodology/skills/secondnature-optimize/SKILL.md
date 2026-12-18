---
name: secondnature-optimize
description: Standalone Secondnature bounded optimization and code improvement service — enforces measurable user benefit, reproducible baseline, target, protected behaviors, single-hypothesis iteration, independent verification, and max 2 attempts before any edit.
---

# Secondnature Bounded Optimization Service

Use this skill when the user asks to speed up, simplify, remove dead code from, or otherwise improve an existing codebase. Every improvement loop must have an objective exit condition and a hard stop before a single line of code changes.

## Mandatory Pre-Edit Improvement Contract

Before authorizing **any** code edit, establish and record all 6 contract elements (using [researcher.md](../secondnature/references/roles/researcher.md) read-only profiling/call-graph inspection first):

1. **User benefit:** Concrete value to real users or maintainers (faster startup, lower latency/memory, removal of confirmed dead code, or resolving a specific maintenance defect).
2. **Reproducible baseline:** Exact local measurement command, input/dataset, environment, and observed baseline numbers (including variance across repeated runs where timing is involved).
3. **Measurable target:** Objective pass threshold clearly beyond observed noise (for example, `>= 20%` lower median cold-launch time, or clean deletion of confirmed unused symbols/dependencies with all builds and journeys green).
4. **Protected behaviors:** Explicit invariants and user journeys that **must not regress**:
   - Startup speedups must not shift latency onto the first click, degrade slow runs, or spike memory.
   - Dead-code removal must trace callers, public exports, dynamic loading, and build variants, deleting confirmed unused code directly without breaking external callers or archiving old copies.
   - Code simplification must preserve behavior with focused checks, avoiding cosmetic churn, line-count quotas, or weakened tests.
5. **Independent check:** Objective verification command plus independent review (`author != reviewer`).
6. **Finite budget:** Strictly **one hypothesis at a time** and at most **2 attempts** (`maxCorrectionAttempts: 2`). Workers cannot reset retry limits by delegating.

## Workflow

- **Context & permission discipline:** Use fresh independent `secondnature-<role>` agents without parent history. If named agents are unavailable, resolve `../secondnature/references/roles/<role>.md` from this skill. Give each fresh generic worker the absolute path to read and follow. Preserve isolation or stop. Never read child role files into the root thread. If the host denies any `sn_*` MCP call due to approval policy, stop retrying immediately, do not probe plugin cache files, explain how to enable approval for the whole Secondnature server, disclose unavailable recording, approval-lock, digest/hygiene, and receipt guarantees, and end by asking whether to stop and enable permissions or explicitly continue with a plain local analysis without Secondnature state.

1. **Initialize & Record Contract (`sn_project_init`, `sn_record_research`, `sn_update_brief`):**
   - Call `sn_project_init` with `workspacePath`, verbatim `originalRequest`, `assignmentType: "optimize"`, and `hasUi`.
   - Record baseline measurements and call-graph/profiling findings via `sn_record_research`.
   - Record the approved target and protected behaviors as requirements via `sn_update_brief` (`mode: "clarify"`).
   - Confirm the improvement contract (or lock proposal via `sn_ticket_upsert` + `sn_proposal_create` + `sn_proposal_approve` when applying changes under tracked ticket guardrails).
2. **Attempt 1 — Single Hypothesis Execution:**
   - Implement **one** focused hypothesis via [specialist.md](../secondnature/references/roles/specialist.md) obeying zero-comment code craft (`commentPolicy: "none"`), deleting confirmed dead code directly, and touching only scoped files while preserving unrelated uncommitted work.
   - Re-measure under **strictly equivalent conditions** as the baseline and run all protected-behavior checks.
   - Obtain independent verification via [ticket-qa.md](../secondnature/references/roles/ticket-qa.md) (and [final-review-maintainer.md](../secondnature/references/roles/final-review-maintainer.md) / [final-review-edge-cases.md](../secondnature/references/roles/final-review-edge-cases.md) for substantive architectural refactors).
3. **Keep, Revert, or Stop:**
   - **Keep** the change **only** if measured evidence demonstrates the benefit AND all protected behaviors pass independently.
   - **Revert** ONLY the worker's isolated failed change if an attempt fails, produces no measurable progress, or regresses any protected behavior. If safe recovery is uncertain, stop immediately and explain without destructive git resets.
   - **Stop immediately** on: target achieved, repeated identical failure without new evidence, zero measurable progress, a regression that cannot be cleanly avoided, or exhausting the 2-attempt budget.
   - Only run **Attempt 2** if Attempt 1 yielded concrete new diagnostic evidence supporting a distinct second hypothesis.
4. **Honest Delivery Report:**
   - Report baseline vs final numbers under equivalent conditions, protected behaviors verified, independent review status, and what changed (or was reverted).
   - If the target was not met within 2 attempts, leave the target explicitly **OPEN** — never weaken checks or lower the target to end the loop.
