# Visual UX/UI Inspection Rubric

This document is the single authoritative craft standard for Secondnature UI design, implementation, preview creation, and running-app Visual QA. Every UI deliverable must pass all **7 measurable dimensions**, the **Shipped Product Test**, and the **7-Point AI Slop Audit** on the **actual running build** at `deliveryManifest.revisionId`. Static code inspection, CSS reading, or reviewing a prototype alone never satisfies Visual QA.

## Inspection Rules

- **Running app only:** Launch the built application or open the real local server/bundle in a live graphical surface (such as an integrated host browser, system browser, or native app window).
- **Exact revision:** Inspect the exact integrated revision recorded in `deliveryManifest.revisionId`. Any UI fix requires re-integration into a new `revisionId`, fresh visual inspection, and rerunning affected functional checks.
- **No fabricated passes (`UNVERIFIED_VISUAL`):** If no graphical surface is available in the current environment, never mark rubric dimensions `true`. Record `surface: "UNVERIFIED_VISUAL"`, mark unverified booleans `false`, and disclose the gap explicitly so `sn_verify_delivery(action="evaluate")` keeps visual acceptance open.

## The Shipped Product Test

> *"Placed side-by-side next to a top-tier shipped native or web tool (such as Linear, Things 3, Raycast, Bear, or Raindrop), does this look genuinely crafted and desirable to open every day — or like an engineering test harness or AI template?"*

Explicitly **FAIL** both sterile "ascetic dark-box engineering utility" looks (flat murky charcoal backgrounds, bare single-column rows, sparse metadata, lifeless empty voids) and generic AI-slop aesthetics, even when technically functional.

## 7-Dimension Pass Checklist

Each dimension maps 1-to-1 to the `visualQa.rubric` object recorded via `sn_verify_delivery(action="record_visual_qa")`.

| # | Dimension | `sn_verify_delivery` Key | Pass Criteria |
| --- | --- | --- | --- |
| 1 | Preview Fidelity | `previewFidelity` | Running UI matches the approved interactive preview's layout, navigation structure, visual tone, and principal journeys (or documented approved refinements). Fail if approved elements were dropped, downgraded to unstyled defaults, or replaced with stubs. |
| 2 | Visual Hierarchy & Layout | `visualHierarchyLayout` | Passes the Shipped Product Test and AI Slop Audit. Crisp neutral light-first surfaces (`#ffffff` / `#f8fafc`, plus clean neutral dark when theme switching is supported unless dark-only is requested); logical top-level navigation IA (group primary views and smart filters together at the top rather than burying them inside secondary lists or tag taxonomies); restrained semantic accents; compact borderless softly-tinted status/tag pills; whisper-subtle hairline card/panel borders (`~1px rgba(0,0,0,0.08)` light / `rgba(255,255,255,0.10)` dark) with light elevation; subtle tinted active states; non-wrapping badges (`white-space: nowrap` / `tabular-nums`); cohesively styled form/select/popover controls; clean in-place CSS consolidation on fixes; zero overlap, clipping, or unintended horizontal overflow (`scrollWidth > clientWidth`). |
| 3 | Typography & Contrast | `typographyContrast` | One coherent modern sans-serif font family across app chrome (reserve serifs strictly for dedicated long-form reading or writing apps). Comfortable body size (`>= 14px` desktop, `>= 14-16px` mobile) and line height (`1.45-1.6` for prose). Zero-flash light/dark mode (no FOUC). Accurate WCAG 2.2 AA contrast across supported themes: `>= 4.5:1` for normal text (including text inside softly-tinted pills/badges); `>= 3.0:1` strictly where WCAG 2.2 SC 1.4.11 requires it (large text `>= 18pt` regular / `>= 14pt` bold, meaningful icons/glyphs, `:focus-visible` focus rings, and text/search input boundaries when the border is the sole boundary). Never force `>= 3:1` borders on decorative cards, panel dividers, pills, badges, secondary outlines, or active toggle borders. |
| 4 | Realistic Content & Edge Lengths | `realisticContentEdgeLengths` | Exercised live with authentic domain records (zero Lorem ipsum, stub copy, or debug telemetry). Meaningful item substance (concise primary summaries/metadata instead of duplicating raw identifiers/URLs while omitting useful context). Zero demo-only visual polish bias (newly entered user records and sample records look equally polished via generalizable iconography and formatting). Survives very long names/values, 0 / 1 / 20+ items, empty optional fields, and mixed content lengths without layout breakage. |
| 5 | Complete UI States | `completeUiStates` | Live verification of populated state with mathematical cross-view coherence across KPIs, navigation badges, and status tags (including boundary dates/thresholds); view-scoped filters; clean understated on-canvas empty state with consistent button hierarchy (primary CTA, optional secondary 1-click "Load sample data" where helpful without polluting real storage, tertiary action); non-jarring loading/pending state preventing duplicate submissions; inline form validation errors near the offending field or above the submit row plus actionable failure recovery; concise human success confirmations positioned so they never obscure primary content. |
| 6 | Responsive & Keyboard Access | `responsiveKeyboardAccess` | Verified across Desktop (`>= 1280px`, e.g. `1440x900`), Tablet (`~768-834px`, e.g. `834x1194`), and Mobile (`~375-390px`, e.g. `390x844`) — or min/default/wide native window sizes — never silently hiding KPI cards or core summary metrics on mobile (wrap or stack them cleanly). Full end-to-end keyboard operability (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, and arrow keys for dropdowns/listboxes/popovers with viewport-edge placement and click-outside dismissal), visible `:focus-visible` rings (`>= 3.0:1`), accessible names on icon buttons/inputs/live regions, `prefers-reduced-motion` support, and inspection of **both closed AND open states** of every dropdown/menu in Light and Dark themes. |
| 7 | Responsiveness & Platform Fit | `responsivenessPlatformFit` | Passes the Shipped Product Test and AI Slop Audit; immediate feedback on every interactive control (zero dead clicks or main-thread freezes); natural domain ergonomics (layout/view toggles, sort/filter, saved views/pinning, `⌘K` / `/` shortcuts with subtle inline hints where fitting); cohesive platform-native styling; and zero uncaught console, runtime, broken asset, or missing `/favicon.ico` 404 errors. |

## 7-Point AI Slop Audit (Mandatory Fail Gate)

Visually **FAIL** any build in live screenshots or interactive inspection if **any** of these 7 patterns appear. Mark the affected dimension(s) `false` and record concrete viewport, theme, state, and element findings:

1. **Mismatched typography, cliché AI themes, or sterile utilities (`visualHierarchyLayout`, `typographyContrast`):** Sterile dark-box engineering utility aesthetics, serif headings glued onto utility/productivity chrome, or generic AI design tropes (botanical-green + warm cream + leaf-logo themes, neon-gradient cards).
2. **Heavy wireframe borders & clunky active outlines (`visualHierarchyLayout`):** Heavy wireframe borders or 2px colored box outlines around pills, badges, cards, active nav items, view toggles, or action icons instead of borderless softly-tinted pills (`>= 4.5:1` text inside), whisper-subtle hairline borders, and subtle tinted active states.
3. **Raw native `<select>`, edge-hugging chevrons, & unstyled dropdown menus (`visualHierarchyLayout`, `responsiveKeyboardAccess`, `responsivenessPlatformFit`):** Raw unstyled native OS `<select>` controls, edge-hugging browser chevrons jammed against the right border, or unstyled default OS menus clashing with app tokens/theme. Require every select/dropdown trigger, search input, date/form control, and popover to match app surface/border/radius/theme tokens with balanced right-side chevron inset (`>= 10-12px` from the border with clear label spacing) and styled open menus: prefer modern CSS customizable selects (`appearance: base-select` on `<select>` and `::picker(select)` with styled `::picker-icon`, `option`, and `option::checkmark`, paired with a clean fallback `appearance: none` + custom inset SVG chevron + `padding-right >= 2.25rem` for unsupported browsers) OR an accessible custom listbox/popover menu (`aria-haspopup="listbox"`, `aria-expanded`, styled floating menu matching app tokens, hover/selected checkmark, viewport-edge placement, `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Space`/`Escape` keyboard nav, and click-outside dismissal). Inspect **both closed AND open states** in Light and Dark themes (chevron inset, menu surface/radius/elevation, option hover/selected contrast, zero edge clipping).
4. **Dark-mode FOUC, dark-surface disharmony, & CSS patch tails (`visualHierarchyLayout`, `typographyContrast`, `responsivenessPlatformFit`):** Cold-load light flash on dark-mode/system-appearance apps because initial theme resolution was deferred solely into an async `<script type="module">` instead of pairing `<meta name="color-scheme" content="light dark">` with CSS `light-dark()` or a tiny synchronous pre-paint `<script>` in `<head>`; bright light-mode pastel chips bleeding onto dark surfaces (require muted translucent dark-native tints even if automated text contrast passes); or fix passes that append duplicate override blocks / patch tails at the bottom of stylesheets instead of updating original CSS rules in place.
5. **Demo-only visual polish bias, redundant metadata, & debug-telemetry copy (`realisticContentEdgeLengths`, `responsivenessPlatformFit`):** Hardcoded brand logos or artwork matching ONLY exact sample strings so `"Load sample data"` looks noticeably flashier than real user-entered records (both must look equally polished via generalizable iconography/formatting); cards printing redundant raw identifiers/URLs twice while omitting a useful concise description; or machine/debug telemetry in user-facing toasts/banners (e.g., `"9 processed · 0 duplicates skipped · 0 reused"`) instead of concise human copy (e.g., `"Loaded 9 sample items"`).
6. **Cross-view state, filter, validation, & mobile metric incoherence (`visualHierarchyLayout`, `completeUiStates`, `responsiveKeyboardAccess`):** KPI counts, navigation badges, and item status tags disagreeing mathematically on the same screen (including boundary dates or cutoff thresholds); view-specific filters that cannot produce meaningful results left visible on already-filtered views, or `"Try another filter"` shown when no filters are active; form validation errors rendered *below* `Cancel` / `Save` buttons instead of inline near the offending field or above the submit row; or KPI cards / core summary metrics silently hidden on mobile breakpoints instead of wrapping or stacking cleanly.
7. **Layout, IA, empty-state, & asset glitches (`visualHierarchyLayout`, `completeUiStates`, `responsivenessPlatformFit`):** Broken flex spacing inside buttons, dangling bare text links beside styled pill buttons, oversized floating giant empty-state boxes instead of clean understated on-canvas empty states, toasts obscuring primary content, cramped toolbar rhythm or awkward sidebar truncation beside wasted margin, primary views buried illogically inside secondary taxonomies, or missing `/favicon.ico` console 404 errors.

## Product Ergonomics & Human Forgiveness (Applicable Across UI & Non-UI Products)

Apply these everyday product-craft principles during planning, design, implementation, and review whenever relevant to the domain:
- **Reversible actions & forgiving defaults:** Prefer reversible actions (undo, resume, archive, confirmed delete) over unrequested permanent lock-ins on user-created records. Never default a form date or field to a value that immediately triggers an irreversible lock-in or terminal state upon saving.
- **Practical data portability:** When an app supports CSV or structured file import/export, support **both** lossless round-trip backups and plain human-authored files (standard readable column headers and plain values) rather than forcing proprietary synthetic metadata rows that break normal spreadsheet imports.
- **Natural everyday context:** Support practical record ergonomics natural to the domain — such as optional user notes and clear edit/change history — rather than bare status-only rigidity.

## Recording Format

Submit results via `sn_verify_delivery(action="record_visual_qa")`:

```json
{
  "workspacePath": "/absolute/path/to/workspace",
  "action": "record_visual_qa",
  "visualQa": {
    "reviewerWorkerId": "visual-qa-1",
    "revisionId": "<exact deliveryManifest.revisionId>",
    "surface": "Desktop browser (1440x900, 834x1194, 390x844, light+dark)",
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
}
```
