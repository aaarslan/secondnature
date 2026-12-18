---
name: secondnature-design
description: Standalone Secondnature architecture and isolated high-fidelity preview service — compares independent plans and produces a visibly labeled, zero-comment interactive UI preview or non-visual demo before any production code is written.
---

# Secondnature Design & Preview Service

Use this skill when the user specifically asks to design a feature, compare architectural approaches, or produce an interactive UI preview / non-visual prototype without immediately starting production implementation.

## Operating Rules

- Preserve verbatim user intent and keep the main conversation concise and plain-language.
- **Zero production edits:** Never modify production source files, dependencies, or real user data during a design-only assignment.
- **High-bar, compact isolated interactive previews:** Text tables or prose descriptions cannot satisfy UI design review. Build UI previews directly from [preview-shell.html](../secondnature/references/templates/preview-shell.html) (or MCP resource `secondnature://references/preview-shell`) — which provides the pixel-nature Secondnature browser-tab favicon, persistent simulation labeling, Desktop/Tablet/Mobile viewport switching, Light/Dark theme toggling, and `#preview-stage` state slots — and meet every standard in [visual-ux-rubric.md](../secondnature/references/rubrics/visual-ux-rubric.md) (or `secondnature://references/visual-ux-rubric`), including the Shipped Product Test, all 7 rubric dimensions, the 7-Point AI Slop Audit, Product Ergonomics & Human Forgiveness, and **zero code comments**.
- **Preview Scope & Size Budget:** Keep every interactive preview fast and compact — build a crisp, clickable, visually faithful prototype (`~300–600` lines of clean HTML/CSS/JS inside `#preview-stage` demonstrating primary layout, key interactions, empty/loading/error states, and theme toggle). **NEVER** write a 2,000+ line production-sized reimplementation inside the isolated preview.
- **Context & permission discipline:** Use fresh independent `secondnature-<role>` agents without parent history. If named agents are unavailable, resolve `../secondnature/references/roles/<role>.md` from this skill. Give each fresh generic worker the absolute path to read and follow. Preserve isolation or stop. Never read child role files into the root thread. If the host denies any `sn_*` MCP call due to approval policy, stop retrying immediately, do not probe plugin cache files, explain how to enable approval for the whole Secondnature server, disclose unavailable Secondnature recording, proposal-lock, digest/hygiene, and receipt guarantees, and end by asking whether to stop and enable permissions or explicitly continue with a plain local design draft without Secondnature state.

## Workflow

1. **Initialize or Attach (`sn_project_init` / `sn_project_status`):**
   - Call `sn_project_init` with `workspacePath`, verbatim `originalRequest`, `assignmentType: "design"`, and `hasUi` (`true` for UI products, `false` for non-UI products), obtaining exact `recordPaths` (`brief`, `decisions`, `plan`, `tasks`, `receipt`, `previewsDir`) and effective `config.requireIndependentPlans` / `config.requireVisualPreview`. Detected credentials are rejected before persistence by default (`sensitiveInputHandling: "reject"`; explicit `"redact"` masks detected secrets).
2. **Targeted Discovery & Clarification (`sn_record_research`, `sn_update_brief`):**
   - Run a concise read-only check with [researcher.md](../secondnature/references/roles/researcher.md) if conventions, workspace layout, or platform constraints are unknown; record via `sn_record_research`.
   - Ask only consequential user-facing design trade-offs (Recommended + alternatives + consequences + custom); record via `sn_update_brief` (`mode: "clarify"`).
3. **Independent Architecture Comparison (`sn_plan_submit`, `sn_plan_finalize`):**
   - When `requireIndependentPlans` is `true`, run blind [planner-a.md](../secondnature/references/roles/planner-a.md) (`slot: "A"`) and [planner-b.md](../secondnature/references/roles/planner-b.md) (`slot: "B"`) against the same frozen `briefHash` with distinct `workerId`s — dispatching up to active `maxConcurrentWorkers` independent workers per wave (in parallel when `maxConcurrentWorkers >= 2`, or sequentially when capped at `1`; metadata-only replies) — then evaluate with independent [plan-critic.md](../secondnature/references/roles/plan-critic.md) via `sn_plan_finalize`.
   - When `requireIndependentPlans` is `false`, record the single architecture directly via `sn_plan_finalize(action="record_review", decision="single_plan")`.
4. **Isolated Interactive Preview or Non-Visual Demo (`preview-designer`):**
   - Dispatch [preview-designer.md](../secondnature/references/roles/preview-designer.md). For required or explicitly requested UI previews, use `interactive_ui`, honor the compact prototype budget and apply [visual-ux-rubric.md](../secondnature/references/rubrics/visual-ux-rubric.md). Otherwise, for non-UI products or a waived UI preview (`requireVisualPreview: false`), use `nonvisual_demo` with representative inputs, exact outputs, failure and recovery.
   - Store preview assets strictly inside `recordPaths.previewsDir` (under `maxPreviewMb`), visibly labeled as simulated preview data, with zero comments in HTML/CSS/JS.
5. **Optional Proposal Packaging (`sn_ticket_upsert`, `sn_proposal_create`):**
   - If the user wants a ready-to-approve build roadmap alongside the preview, derive dependency-ordered tickets via `sn_ticket_upsert` and call `sn_proposal_create` to compute `proposalHash`.
   - Stop after presenting the architecture trade-offs, scope, exclusions, risks and preview. If the user later requests a build, transition to the build workflow and recheck the proposal against the active run. Design feedback never authorizes implementation. Get explicit approval of the exact current build proposal in a later turn and bind the answer via `sn_proposal_approve`.
