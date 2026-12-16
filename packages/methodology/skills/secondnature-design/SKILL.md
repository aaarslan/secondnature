---
name: secondnature-design
description: Standalone Secondnature architecture and isolated high-fidelity preview service — compares independent plans and produces a visibly labeled, zero-comment interactive UI preview or non-visual demo before any production code is written.
---

# Secondnature Design & Preview Service

Use this skill when the user specifically asks to design a feature, compare architectural approaches, or produce an interactive UI preview / non-visual prototype without immediately starting production implementation.

## Operating Rules

- Preserve verbatim user intent and keep the main conversation concise and plain-language.
- **Zero production edits:** Never modify production source files, dependencies, or real user data during a design-only assignment.
- **Restrained, modern interactive previews:** Text tables or descriptions cannot satisfy UI design review, and both sterile "ascetic dark-box engineering utility" looks and generic AI-slop clichés (mismatched serif headings on app chrome, botanical-green/cream/leaf themes, heavy 2px wireframe outlines) are disallowed. Insert the product's own bespoke UI into `#preview-stage` inside the thin neutral [preview-shell.html](../secondnature/references/templates/preview-shell.html) wrapper using crisp neutral light-first surfaces (`#ffffff` / `#f8fafc`, plus clean neutral dark unless dark-only is requested), one coherent modern sans-serif font family, restrained semantic accents, borderless softly-tinted pills, whisper-subtle hairlines, realistic domain data with real card substance (1–2 line descriptions + short clean domain), domain-complete ergonomics, clean understated on-canvas empty states (consistent button hierarchy including 1-click "Load sample data" for personal library/productivity apps without faking persistence), all UI states (populated, empty, loading, error/recovery), viewports, themes, accurate WCAG 2.2 AA contrast, visible simulation labeling, and **zero code comments**.

## Workflow

1. **Initialize or Attach (`sn_project_init`):**
   - Call `sn_project_init` with `workspacePath`, verbatim `originalRequest`, `assignmentType: "design"`, and `hasUi` (`true` for UI products, `false` for non-UI products).
2. **Targeted Discovery & Clarification (`sn_record_research`, `sn_update_brief`):**
   - Run a concise read-only check with [researcher.md](../secondnature/references/roles/researcher.md) if conventions or platform constraints are unknown; record via `sn_record_research`.
   - Ask only consequential user-facing design trade-offs (Recommended + alternatives + consequences + custom); record via `sn_update_brief` (`mode: "clarify"`).
3. **Independent Architecture Comparison (`sn_plan_submit`, `sn_plan_finalize`):**
   - When `requireIndependentPlans` is enabled, run blind [planner-a.md](../secondnature/references/roles/planner-a.md) (`slot: "A"`) and [planner-b.md](../secondnature/references/roles/planner-b.md) (`slot: "B"`) in parallel with distinct `workerId`s, then evaluate with independent [plan-critic.md](../secondnature/references/roles/plan-critic.md) via `sn_plan_finalize`.
4. **Isolated Interactive Preview or Non-Visual Demo (`preview-designer`):**
   - Follow [preview-designer.md](../secondnature/references/roles/preview-designer.md) and evaluate the prototype against the visual standards in [visual-ux-rubric.md](../secondnature/references/rubrics/visual-ux-rubric.md).
   - Store preview assets strictly inside the isolated private preview location (under `maxPreviewMb`), visibly labeled as simulated preview data, with zero comments in HTML/CSS/JS.
5. **Optional Proposal Packaging (`sn_ticket_upsert`, `sn_proposal_create`):**
   - If the user wants a ready-to-approve build roadmap alongside the preview, derive dependency-ordered tickets via `sn_ticket_upsert` and call `sn_proposal_create` to compute `proposalHash`.
   - Stop after presenting the architecture trade-offs, scope/exclusions, risks, and preview. Never begin production implementation unless the user explicitly approves building (`sn_proposal_approve`).
