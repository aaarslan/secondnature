---
name: secondnature-design
description: Standalone Secondnature architecture and isolated high-fidelity preview service — compares independent plans and produces a visibly labeled, zero-comment interactive UI preview or non-visual demo before any production code is written.
---

# Secondnature Design & Preview Service

Use this skill when the user specifically asks to design a feature, compare architectural approaches, or produce an interactive UI preview / non-visual prototype without immediately starting production implementation.

## Operating Rules

- Preserve verbatim user intent and keep the main conversation concise and plain-language.
- **Zero production edits:** Never modify production source files, dependencies, or real user data during a design-only assignment.
- **Restrained, modern interactive previews:** Text tables or descriptions cannot satisfy UI design review, and both sterile "ascetic dark-box engineering utility" looks and generic AI-slop clichés (mismatched serif headings on app chrome, botanical-green/cream/leaf themes, heavy 2px wireframe outlines, raw unstyled native OS `<select>` controls with edge-hugging chevrons or unstyled default menus) are disallowed. Insert the product's own bespoke UI into `#preview-stage` inside the thin neutral [preview-shell.html](../secondnature/references/templates/preview-shell.html) wrapper using crisp neutral light-first surfaces (`#ffffff` / `#f8fafc`, plus clean neutral dark unless dark-only is requested), one coherent modern sans-serif font family, restrained semantic accents, borderless softly-tinted pills, whisper-subtle hairlines, cohesively styled select/dropdown/form controls with balanced right-side chevron inset (`>= 10-12px`) and styled open menus, realistic domain data with real card substance (1–2 line descriptions + short clean domain), domain-complete ergonomics, clean understated on-canvas empty states (consistent button hierarchy including 1-click "Load sample data" for personal library/productivity apps without faking persistence), all UI states (populated, empty, loading, error/recovery), viewports, themes, accurate WCAG 2.2 AA contrast, visible simulation labeling, and **zero code comments**.
- **Mandatory Secondnature favicon on every interactive preview:** Include the exact Secondnature inline SVG data-URI favicon `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,...">` from [preview-shell.html](../secondnature/references/templates/preview-shell.html) in `<head>` of **every** generated interactive preview HTML — even when authoring standalone HTML without copying `preview-shell.html` verbatim — so the browser tab always shows the Secondnature mark instead of a generic globe:
  ```html
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2264%22%20height%3D%2264%22%20viewBox%3D%220%200%2064%2064%22%20fill%3D%22none%22%3E%3Crect%20width%3D%2264%22%20height%3D%2264%22%20rx%3D%2215%22%20fill%3D%22%230D2417%22%2F%3E%3Crect%20x%3D%220.75%22%20y%3D%220.75%22%20width%3D%2262.5%22%20height%3D%2262.5%22%20rx%3D%2214.25%22%20stroke%3D%22%231F5135%22%20stroke-width%3D%221.5%22%2F%3E%3Cg%20shape-rendering%3D%22crispEdges%22%3E%3Cpath%20d%3D%22M16%2028h4v2h-4ZM44%2028h4v2h-4ZM14%2030h4v2h-4ZM46%2030h4v2h-4ZM12%2032h4v2h-4ZM48%2032h4v2h-4ZM10%2034h4v2h-4ZM50%2034h4v2h-4ZM12%2036h4v2h-4ZM48%2036h4v2h-4ZM14%2038h4v2h-4ZM46%2038h4v2h-4ZM16%2040h4v2h-4ZM44%2040h4v2h-4Z%22%20fill%3D%22%23FFFFFF%22%2F%3E%3Cpath%20d%3D%22M36%2012h6v2h-6ZM34%2014h6v2h-6ZM22%2016h6v2h-6ZM32%2016h6v2h-6ZM20%2018h6v2h-6ZM32%2018h4v2h-4ZM20%2020h2v2h-2ZM32%2020h2v2h-2Z%22%20fill%3D%22%23A3E635%22%2F%3E%3Cpath%20d%3D%22M40%2014h2v2h-2ZM38%2016h2v2h-2ZM26%2018h2v2h-2ZM36%2018h2v2h-2ZM22%2020h4v2h-4ZM34%2020h2v2h-2ZM22%2022h2v2h-2ZM32%2022h2v2h-2ZM30%2026h4v2h-4ZM30%2028h2v16h-2Z%22%20fill%3D%22%234ADE80%22%2F%3E%3Cpath%20d%3D%22M40%2016h2v2h-2ZM38%2018h4v2h-4ZM26%2020h2v2h-2ZM36%2020h4v2h-4ZM24%2022h4v2h-4ZM34%2022h4v2h-4ZM24%2024h6v2h-6ZM32%2024h4v2h-4ZM28%2026h2v2h-2ZM34%2026h2v2h-2ZM32%2028h2v16h-2ZM26%2044h12v2h-12ZM24%2046h2v2h-2ZM38%2046h2v2h-2Z%22%20fill%3D%22%2322C55E%22%2F%3E%3Cpath%20d%3D%22M26%2046h12v2h-12ZM22%2048h20v2h-20ZM20%2050h24v2h-24Z%22%20fill%3D%22%2315803D%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E">
  ```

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
