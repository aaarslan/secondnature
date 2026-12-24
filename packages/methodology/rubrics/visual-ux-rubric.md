# Visual UX/UI Inspection Rubric

This document is the single authoritative craft standard for Secondnature UI design, implementation, preview creation, and running-app Visual QA. Every UI deliverable must pass all **7 measurable dimensions**, the **Shipped Product Test**, and the **7-Point AI Slop Audit** on the **actual running build** at `deliveryManifest.revisionId`. Static code inspection, CSS reading, or reviewing a prototype alone never satisfies Visual QA.

## Inspection Rules

- **Running app only:** Launch the built application or open the real local server/bundle in a live graphical surface (such as an integrated host browser, system browser, or native app window).
- **Exact revision:** Inspect the exact integrated revision recorded in `deliveryManifest.revisionId`. Any UI fix requires re-integration into a new `revisionId`, fresh visual inspection, and rerunning affected functional checks.
- **No fabricated passes (`UNVERIFIED_VISUAL`):** If no graphical surface is available in the current environment, never mark rubric dimensions `true`. Record `surface: "UNVERIFIED_VISUAL"`, mark unverified booleans `false`, and disclose the gap explicitly so `sn_verify_delivery(action="evaluate")` keeps visual acceptance open.

## The Shipped Product Test

> *"Placed side-by-side next to a top-tier shipped native or web tool (such as Linear, Things 3, Raycast, Bear, or Raindrop), does this look genuinely crafted and desirable to open every day — or like an engineering test harness or AI template?"*

Use the audience, platform, existing design system and approved direction to judge craft. A music festival guide, an accounting tool and a native settings pane need distinct visual choices. Give a concrete reason for each failure tied to a screen, interaction, platform convention or approved requirement. Fail an unfinished or interchangeable template even when its controls work.

## 7-Dimension Pass Checklist

Each dimension maps 1-to-1 to the `rubric` object recorded via `sn_record_visual_qa`.

| # | Dimension | `sn_record_visual_qa` Key | Pass Criteria |
| --- | --- | --- | --- |
| 1 | Preview Fidelity | `previewFidelity` | Compare the running UI against the approved preview's layout, navigation, visual tone and principal journeys, including documented refinements. When a standalone preview was explicitly waived through workflow or configuration, inspect the approved change against the existing interface and the exact proposal's acceptance criteria. Record that basis. A missing required preview, dropped behavior, unstyled fallback or stub fails. |
| 2 | Visual Hierarchy & Layout | `visualHierarchyLayout` | Pass the Shipped Product Test and AI Slop Audit. Put primary tasks and views where users expect them. Use intentional proportions, spacing, typography and grouping. Give current, selected, disabled and focused elements distinct treatments. Keep counts readable, controls aligned and layout stable across themes and content sizes. No overlap, clipping or unintended horizontal overflow (`scrollWidth > clientWidth`). Consolidate fixes in the original styles. |
| 3 | Typography & Contrast | `typographyContrast` | Choose coherent typography for the approved design and platform. Pair display and body styles only with clear purpose. Preserve readable body text (at least 14px desktop, 14–16px or larger mobile, prose line height 1.45–1.6) and support text scaling. Check zero-flash theme initialization. Default dark mode to crisp neutral dark surfaces (charcoal, slate, or obsidian) with disciplined accents rather than washing the entire page canvas in a murky tinted hue (such as dark green or brown) unless the user explicitly requested a tinted theme. Across supported themes require WCAG 2.2 AA contrast of at least 4.5:1 for normal text including tinted status/count pills and badges, and 3:1 for large text (18pt regular or 14pt bold). Require 3:1 for essential non-text indicators, meaningful icons, visible focus rings and input boundaries used as the sole cue. Decorative separators and outlines need no contrast threshold. |
| 4 | Realistic Content & Edge Lengths | `realisticContentEdgeLengths` | Exercised live with authentic domain records (zero Lorem ipsum, stub copy, or debug telemetry). Meaningful item substance (concise primary summaries/metadata instead of duplicating raw identifiers/URLs while omitting useful context). Zero demo-only visual polish bias (newly entered user records and sample records look equally polished via generalizable iconography and formatting). Survives very long names/values, 0 / 1 / 20+ items, empty optional fields, and mixed content lengths without layout breakage. |
| 5 | Complete UI States | `completeUiStates` | Live verification of populated state with mathematical cross-view coherence across KPIs, navigation badges, and status tags (including boundary dates/thresholds); view-scoped filters; clean understated on-canvas empty state with consistent button hierarchy (primary CTA, optional secondary 1-click "Load sample data" where helpful without polluting real storage, tertiary action); non-jarring loading/pending state preventing duplicate submissions; inline form validation errors near the offending field or above the submit row plus actionable failure recovery; concise human success confirmations positioned so they never obscure primary content. |
| 6 | Responsive & Keyboard Access | `responsiveKeyboardAccess` | Inspect desktop (at least 1280px), tablet (768–834px) and mobile (375–390px), or minimum, default and wide native window sizes. Reflow all essential metrics and actions. Operate every journey by keyboard alone with visible focus (at least 3:1). Exercise forward and reverse tab order, activation, arrow navigation and dismissal appropriate to the platform. Inspect closed and open menus in every supported theme for readable options and edge placement. Require accessible labels, relevant announcements, reduced motion support and usable touch controls. |
| 7 | Responsiveness & Platform Fit | `responsivenessPlatformFit` | Passes the Shipped Product Test and AI Slop Audit; immediate feedback on every interactive control (zero dead clicks or main-thread freezes); natural domain ergonomics (layout/view toggles, sort/filter, saved views/pinning, `⌘K` / `/` shortcuts with subtle inline hints where fitting); cohesive platform-native styling; and zero uncaught console, runtime, broken asset, or missing `/favicon.ico` 404 errors. |

## 7-Point AI Slop Audit (Mandatory Fail Gate)

Visually **FAIL** any build in live screenshots or interactive inspection if **any** of these 7 patterns appear. Mark the affected dimension(s) `false` and record concrete viewport, theme, state, and element findings:

1. **Mismatched typography, generic styling or unfinished utilities (`visualHierarchyLayout`, `typographyContrast`)**. Fail a stock template unrelated to the domain — including default generic indigo/violet-on-cool-slate SaaS styling when the brief or brand did not ask for it — arbitrary type mixing, illegible display text, decoration competing with the primary task, an overly sparse plain-paper checklist when an interactive board/workspace was requested, or a sterile view with no discernible hierarchy. Evaluate actual results against the domain and approved direction. No single typeface, palette or motif guarantees or prevents a pass.
2. **Unclear hierarchy and interaction states (`visualHierarchyLayout`)**. Fail competing outlines that make every control look active, wireframe borders substituted for grouping, or selected states indistinguishable from hover. Keep focus indicators unmistakable. Test labels, accents and status marks against both surrounding and active surfaces.
3. **Broken or mismatched controls (`visualHierarchyLayout`, `responsiveKeyboardAccess`, `responsivenessPlatformFit`)**. Prefer native controls when they provide the right keyboard, touch and assistive behavior for the platform. Fail unreadable labels or options, collisions, clipped menus, lost focus or styling that conflicts with the intended surface. For custom triggers allow comfortable spacing around the chevron (typically 10–12px). Custom listboxes must expose names, roles, expansion and selection, support arrows, Home, End, Enter, Space, Escape and outside dismissal, and restore focus. Exercise opening, selection and cancellation on both desktop and mobile. Inspect the native picker directly where used. If a required state cannot be observed, record it as unverified.
4. **Theme flash, mismatched surfaces and CSS patch tails (`visualHierarchyLayout`, `typographyContrast`, `responsivenessPlatformFit`)**. Fail a cold-load flash of the wrong theme, unrequested murky hue-washed dark canvases (such as green- or brown-tinted full-page backgrounds instead of clean neutral dark surfaces), badges and menus that clash with their surroundings, or duplicate override blocks left after a fix. Resolve the supported theme before paint and update styles in place. Check system appearance and persisted preference where available.
5. **Demo-only visual polish bias, redundant metadata, & debug-telemetry copy (`realisticContentEdgeLengths`, `responsivenessPlatformFit`):** Hardcoded brand logos or artwork matching ONLY exact sample strings so `"Load sample data"` looks noticeably flashier than real user-entered records (both must look equally polished via generalizable iconography/formatting); cards printing redundant raw identifiers/URLs twice while omitting a useful concise description; or machine/debug telemetry in user-facing toasts/banners (e.g., `"9 processed · 0 duplicates skipped · 0 reused"`) instead of concise human copy (e.g., `"Loaded 9 sample items"`).
6. **Cross-view state, filter, validation, & mobile metric incoherence (`visualHierarchyLayout`, `completeUiStates`, `responsiveKeyboardAccess`):** KPI counts, navigation badges, and item status tags disagreeing mathematically on the same screen (including boundary dates or cutoff thresholds); view-specific filters that cannot produce meaningful results left visible on already-filtered views, or `"Try another filter"` shown when no filters are active; form validation errors rendered *below* `Cancel` / `Save` buttons instead of inline near the offending field or above the submit row; or KPI cards / core summary metrics silently hidden on mobile breakpoints instead of wrapping or stacking cleanly.
7. **Layout, IA, empty-state, & asset glitches (`visualHierarchyLayout`, `completeUiStates`, `responsivenessPlatformFit`):** Broken flex spacing inside buttons, dangling bare text links beside styled pill buttons, oversized floating giant empty-state boxes instead of clean understated on-canvas empty states, toasts obscuring primary content, cramped toolbar rhythm or awkward sidebar truncation beside wasted margin, primary views buried illogically inside secondary taxonomies, or missing `/favicon.ico` console 404 errors.

## Product Ergonomics & Human Forgiveness (Applicable Across UI & Non-UI Products)

Apply these everyday product-craft principles during planning, design, implementation, and review whenever relevant to the domain:
- **Reversible actions & forgiving defaults:** Prefer reversible actions (undo, resume, archive, confirmed delete) over unrequested permanent lock-ins on user-created records. Never default a form date or field to a value that immediately triggers an irreversible lock-in or terminal state upon saving.
- **Practical data portability:** When an app supports CSV or structured file import/export, support **both** lossless round-trip backups and plain human-authored files (standard readable column headers and plain values) rather than forcing proprietary synthetic metadata rows that break normal spreadsheet imports.
- **Natural everyday context:** Support practical record ergonomics natural to the domain — such as optional user notes and clear edit/change history — rather than bare status-only rigidity.

## Recording Format

Submit results via `sn_record_visual_qa`:

```json
{
  "workspacePath": "/absolute/path/to/workspace",
  "reviewerWorkerId": "visual-qa-1",
  "revisionId": "<exact deliveryManifest.revisionId>",
  "manifestToken": "<exact deliveryManifest.manifestToken>",
  "surface": "Desktop browser (1440x900, 834x1194, 390x844, light+dark)",
  "hostSurface": "host_browser_subagent",
  "applicable": true,
  "rubric": {
    "previewFidelity": true,
    "visualHierarchyLayout": true,
    "typographyContrast": true,
    "realisticContentEdgeLengths": true,
    "completeUiStates": true,
    "responsiveKeyboardAccess": true,
    "responsivenessPlatformFit": true
  },
  "findings": []
}
```
