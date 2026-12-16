# Visual UX/UI Inspection Rubric

Every Secondnature UI deliverable must pass all **7 measurable dimensions** on the **actual running build** at `deliveryManifest.revisionId`. Static code inspection, CSS reading, or reviewing a prototype alone never satisfies Visual QA.

## Inspection Rules

- **Running app only:** Launch the built application or open the real local server/bundle in a live graphical surface (such as the Codex desktop browser, system browser, or native app window).
- **Exact revision:** Inspect the exact integrated revision recorded in `deliveryManifest.revisionId`. Any UI fix requires re-integration into a new `revisionId`, fresh visual inspection, and rerunning affected functional checks.
- **No fabricated passes (`UNVERIFIED_VISUAL`):** If no graphical surface is available in the current environment, never mark rubric dimensions `true`. Record `surface: "UNVERIFIED_VISUAL"`, mark unverified booleans `false`, and disclose the gap explicitly so `sn_verify_delivery(action="evaluate")` keeps visual acceptance open.

## 7-Dimension Pass Checklist

Each dimension below maps 1-to-1 to the `visualQa.rubric` object recorded via `sn_verify_delivery(action="record_visual_qa")`.

| # | Dimension | `sn_verify_delivery` Key | Concrete Pass Standard |
| --- | --- | --- | --- |
| 1 | Preview Fidelity | `previewFidelity` | Running UI matches the approved interactive preview's layout, navigation structure, visual tone, and core journeys (or reflects explicitly approved refinements). |
| 2 | Visual Hierarchy & Layout | `visualHierarchyLayout` | Passes the **Shipped Product Test** and **AI Slop Audit** (explicitly fails sterile dark-box engineering utilities and AI design clichés); crisp neutral light-first surfaces (`#ffffff` / `#f8fafc`, plus clean neutral dark when dark theme is supported unless dark-only is requested), logical top-level navigation IA, restrained semantic color accents, compact borderless softly-tinted tag/status pills, whisper-subtle hairline card/panel borders with light elevation, subtle tinted active states (no clunky 2px colored box outlines), non-wrapping badges, crisp alignment, clean in-place CSS consolidation on fixes (no duplicate patch-tail override blocks), and zero overlap, clipping, or unintended horizontal scrollbars. |
| 3 | Typography & Contrast | `typographyContrast` | One coherent modern sans-serif font family across app chrome (serifs reserved strictly for dedicated long-form reading/writing apps), readable scale and line height, zero-flash dark mode (no FOUC via `<meta name="color-scheme" content="light dark">` + CSS `light-dark()` or synchronous pre-paint `<script>` in `<head>`), and accurate WCAG 2.2 AA contrast (`>= 4.5:1` for normal text including pill text; `>= 3.0:1` strictly where SC 1.4.11 requires it: large text, meaningful icons/glyphs, `:focus-visible` focus rings, and text/search input boundaries when the border is the sole boundary) across supported light and dark themes — without over-enforcing `>= 3:1` borders on decorative cards, panel dividers, tag pills, badges, secondary outlines, or active toggle borders. |
| 4 | Realistic Content & Edge Lengths | `realisticContentEdgeLengths` | Exercised with realistic domain data (zero Lorem ipsum, placeholder slop, or debug telemetry in user-facing copy), zero demo-only visual polish bias (real user entries and sample entries look equally polished via generalizable iconography/formatting — never hardcoded brand logos matching ONLY exact sample strings), plus real card substance (concise 1–2 line descriptions/summaries and clean short domain rather than repeating raw URLs twice), long titles/names, dense multi-item lists, empty fields, and small/large content extremes without layout breakage. |
| 5 | Complete UI States | `completeUiStates` | Live verification of populated state, mathematically coherent KPI counts/sidebar badges/status tags on the same screen (including boundary dates like conversion-day/due-today), view-scoped filters (no nonsensical filters on filtered tabs or `"Try another filter"` when no filters are active), clean understated empty state directly on the canvas (no oversized giant floating empty box, no dangling bare text link next to styled buttons — consistent button hierarchy for primary CTA, secondary 1-click **"Load sample data"** for personal library/productivity apps without faking persistence, and tertiary action), loading/pending feedback, invalid input/error state with inline errors near the offending field or above the submit row (never hidden *below* `Cancel` / `Save` buttons) and working recovery, and crisp human-readable success confirmations that never obscure primary cards. |
| 6 | Responsive & Keyboard Access | `responsiveKeyboardAccess` | Verified across target responsive breakpoints or native window sizes (never silently hiding KPI cards or core summary metrics on mobile — wrap or stack cleanly instead); full keyboard operability (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, arrow navigation where appropriate), logical tab order, visible `:focus-visible` rings, semantic labels/controls, and `prefers-reduced-motion` support. |
| 7 | Responsiveness & Platform Fit | `responsivenessPlatformFit` | Passes the **Shipped Product Test** and **AI Slop Audit** side-by-side against top-tier consumer/pro apps (Linear, Things 3, Raindrop, Raycast, Bear); immediate visual feedback (zero dead clicks/freezes), domain-complete everyday ergonomics where natural, cohesive platform-native styling, concise functional copy hygiene, and zero uncaught console, runtime, or missing `/favicon.ico` 404 errors. |

## Detailed Verification Checks

### 1. Preview Fidelity (`previewFidelity`)
- Compare key screens side by side against the approved preview referenced in `plan.md`.
- Confirm primary navigation, screen structure, tone, and principal user journeys match approved expectations.
- Fail if core elements from the approved preview were silently dropped, downgraded to raw unstyled controls, or replaced with stubbed placeholders.

### 2. Visual Hierarchy & Layout (`visualHierarchyLayout`)
- **Outlaw both sterile utilities and AI design clichés:** Explicitly **FAIL** sterile "ascetic dark-box engineering utility" looks (flat murky charcoal backgrounds, bare single-column text rows, sparse metadata, lifeless empty voids) AND generic AI-slop aesthetics (botanical forest-green + warm cream + Georgia serif + leaf logo tropes, neon-gradient cards, or heavy wireframe borders).
- **Pass the Shipped Product Test:** *"Placed side-by-side next to a top-tier shipped Mac/web app (Linear, Things 3, Raindrop, Raycast, Bear), does this look genuinely crafted and desirable to open every day — or like an engineering test harness or AI template?"*
- **Crisp neutral surfaces & restrained craft:** Unless dark-only is explicitly requested, default to crisp neutral light surfaces (`#ffffff` / `#f8fafc`) with clear surface elevation (plus clean neutral dark surfaces when a light/dark toggle honoring `prefers-color-scheme` is supported). Use restrained semantic color accents only where they clarify meaning.
- **Logical top-level navigation IA:** Group top-level smart views logically together at the top of navigation (for example `All`, `Favorites`, `Unfiled`) — never bury primary views like `Favorites` under `Tags` or secondary lists.
- **Border restraint & subtle active states:** Guide chrome toward quiet precision:
  - Compact, **borderless softly-tinted tag/status pills** (with `>= 4.5:1` readable text inside)
  - Whisper-subtle hairline card and panel borders (`~1px rgba(0,0,0,0.08)` light / `rgba(255,255,255,0.10)` dark) with light elevation
  - Clean subtle tinted active states — never clunky 2px colored box outlines around active nav items, view toggles, or favorite stars
  - Non-wrapping badges/counts (`white-space: nowrap` / `tabular-nums` where appropriate)
  - Cohesively styled select/dropdown triggers, search inputs, date/form controls, and popovers matching app surface/border/radius/theme tokens with balanced right-side chevron inset (`>= 10-12px` from the border and clear spacing from the label) and styled open menus (never raw unstyled native OS `<select>` controls or edge-hugging chevrons)
- Check vertical and horizontal alignment across cards, tables, forms, toolbars, sidebars, and modals: verify zero broken flex spacing inside buttons, zero awkward sidebar truncation beside wasted margin, zero clipped labels, zero overlapping elements, zero broken sticky headers, and zero unintended horizontal overflow (`scrollWidth > clientWidth`).
- **Clean CSS consolidation on fixes:** Whenever layout or visual bugs are fixed during QA or reopens, verify the original CSS rules were updated in place rather than appending duplicate override blocks (`body`, `aside`, `.stack`, `@container` patch tails) at the bottom of the stylesheet.

### 3. Typography & Contrast (`typographyContrast`)
- **Single coherent modern sans-serif typography:** Default to **one coherent modern sans-serif font family** across the entire app UI. Reserve serifs strictly for dedicated long-form reading or writing apps — never glue serif headings onto utility or productivity app chrome.
- **WCAG 2.2 AA normal text:** Contrast ratio `>= 4.5:1` for standard text (`< 18pt` / `< 24px` regular, or `< 14pt` / `< 18.67px` bold), including text inside softly-tinted tag/status pills and badges.
- **WCAG 2.2 SC 1.4.11 non-text & large text (strictly scoped):** Verify contrast ratio `>= 3.0:1` strictly where WCAG 2.2 SC 1.4.11 requires it: **large text (`>= 18pt` regular or `>= 14pt` bold), meaningful icons/glyphs, `:focus-visible` focus rings, and text/search input boundaries (when the border is the sole boundary)**.
- **Never over-enforce `>= 3:1` on decorative/subtle chrome:** Do **not** require `>= 3:1` contrast on card borders, panel dividers, tag pills, badges, secondary outlines, or active toggle borders. Keep card/panel borders whisper-subtle (`~1px rgba(0,0,0,0.08)` light / `rgba(255,255,255,0.10)` dark) and tag/status pills borderless with soft tints so the UI never degrades into heavy wireframes.
- **Legibility & zero-flash theme ergonomics (no FOUC):** Comfortable base body size (`>= 14px` desktop, `>= 14-16px` mobile), breathable line height (`1.45-1.6` for prose), clear weight/size hierarchy between headings, body, and metadata, and cohesive light/dark ergonomics whenever theme switching or system dark mode is supported. Require `<meta name="color-scheme" content="light dark">` plus CSS `light-dark()` or a tiny synchronous pre-paint `<script>` in `<head>` so dark mode paints with zero flash on cold load — never defer initial theme application solely into an async `<script type="module">`.

### 4. Realistic Content & Edge Lengths (`realisticContentEdgeLengths`)
- Inspect with authentic domain records, realistic dates, units, and labels — fail immediately on Lorem ipsum, `"Test 123"`, or generic stub copy.
- **Zero demo-only visual polish bias:** Create and inspect real user-entered records alongside `"Load sample data"` entries — fail if custom brand logos or artwork are hardcoded to match ONLY exact sample strings so sample data looks noticeably flashier than user-entered records. Real user entries and sample entries must look equally polished using generalizable iconography and formatting.
- **Real card substance:** Cards and list rows must show meaningful substance — concise 1–2 line descriptions/summaries plus a short clean domain or primary attribute — rather than repeating a domain and full raw URL twice while omitting a useful description.
- **Concise, functional copy hygiene:** User-facing labels, banners, and toasts must read like polished product copy (e.g., `"Loaded 9 sample bookmarks"`), never raw developer/debug telemetry (e.g., `"9 processed · 0 duplicates skipped · 0 reused"`).
- Exercise extreme lengths live:
  - Very long item titles, usernames, URLs, or file paths (clean wrapping or accessible truncation without blowing out flex/grid tracks)
  - 0 items, 1 item, and 20+ items (scrolling, sticky chrome, pagination/virtualization, density)
  - Multi-line descriptions alongside short one-word entries

### 5. Complete UI States (`completeUiStates`)
- **Populated & cross-view mathematical coherence:** Primary flows work end to end with real persisted/computed state, and all KPI counts, sidebar badges, and status tags agree mathematically on the exact same screen (including boundary dates such as conversion-day or due-today).
- **Scoped filters & truthful empty messaging:** Hide or scope view-specific filters that cannot produce meaningful results on filtered tabs (for example, never show an `Active` status filter on an `Inactive` view, and never show `"Try another filter"` when no filters are active).
- **Empty (clean, understated directly on the canvas without faking real persistence):** Render cleanly and understated directly on the canvas — never enclose it inside an oversized floating giant empty box or place a dangling bare text link beside styled buttons. Use consistent button hierarchy for the primary CTA, a secondary 1-click **"Load sample data"** button (for personal library/productivity apps so first-time users can explore immediately without silently polluting real storage), and any tertiary action. Fail lifeless single-line empty voids.
- **Loading / Pending:** Displays non-jarring progress or skeleton feedback and prevents unintended duplicate submissions.
- **Error & Recovery:** Invalid user inputs produce clear inline messages rendered near the offending field (or directly above the submit row) — never hidden *below* the `Cancel` / `Save` buttons; failed operations display actionable recovery steps and recover cleanly on retry without forcing a hard reload.
- **Success Confirmation:** Concise human copy positioned cleanly so toasts or banners never obscure primary cards or ongoing work.

### 6. Responsive Breakpoints & Keyboard Access (`responsiveKeyboardAccess`)
- **Web breakpoints to inspect:**
  - Desktop: `>= 1280px` wide (e.g., `1440 x 900`)
  - Tablet: `~768px - 834px` wide (e.g., `834 x 1194`)
  - Mobile: `~375px - 390px` wide (e.g., `390 x 844`) — never silently hide KPI cards or core summary metrics on mobile breakpoints; wrap or stack them cleanly instead.
- **Native desktop apps:** Inspect minimum supported window size, default launch window size, and wide/full-screen resize behavior.
- **Keyboard & assistive access:**
  - Operate primary journeys end to end using keyboard alone (no unreachable buttons, no keyboard focus traps outside open modal dialogs), including dropdown/listbox/popover controls (`ArrowUp`, `ArrowDown`, `Home`, `End`, `Enter`, `Space`, `Escape`), viewport-edge placement, and click-outside dismissal.
  - Inspect **both closed AND open states** of every dropdown/select/popover control across Light and Dark themes for chevron inset spacing (`>= 10-12px`), menu surface/radius/elevation, option hover/selected contrast, and zero edge clipping.
  - Verify visible `:focus-visible` indicators on every focusable control (`>= 3.0:1` contrast).
  - Verify accessible names/labels on icon-only buttons, form inputs, and live status banners.
  - Verify animations respect `prefers-reduced-motion: reduce`.

### 7. Responsiveness & Platform Fit (`responsivenessPlatformFit`)
- **Shipped Product Test (mandatory pass gate):** *"Placed side-by-side next to a top-tier shipped Mac/web app (Linear, Things 3, Raindrop, Raycast, Bear), does this look genuinely crafted and desirable to open every day — or like an engineering test harness or AI template?"* Explicitly **FAIL** sterile utility looks and AI-slop tells even when technically functional.
- Click every visible primary and secondary interactive control; verify immediate state feedback and zero dead buttons.
- Verify smooth scrolling, responsive input typing, and zero blocked main-thread freezes during common actions.
- Inspect browser/app developer console and network logs; fail if uncaught JS exceptions, unhandled promise rejections, broken images/icons, or failed local asset requests (including missing `/favicon.ico` 404 errors) occur.
- Confirm visual conventions and domain-complete everyday ergonomics match the target platform and exceed generic single-shot output (such as card grid / list view toggle, sort/filter controls, favorites/pinning grouped cleanly in top-level navigation, `⌘K` / `/` keyboard shortcuts with subtle inline hints, scannable 1–2 line item descriptions with clean short domains, and cohesive platform-native styling without visual clutter).

## AI Slop Audit (Mandatory Fail Gate)

Visually **FAIL** any build in live screenshots or interactive inspection if **any** of the following concrete AI-slop tells appear. Mark the affected rubric dimension(s) `false` and record concrete viewport, theme, state, and element findings:

1. **Mismatched typography or cliché AI theme (`visualHierarchyLayout`, `typographyContrast`):** Mismatched serif headings glued onto utility/productivity app chrome, or generic botanical forest-green + warm cream + leaf logo / neon-gradient AI design clichés.
2. **Heavy wireframe or 2px box outlines (`visualHierarchyLayout`):** Heavy wireframe borders or clunky 2px colored box outlines around tag pills, badges, cards, active nav items, view toggles, or favorite stars instead of compact borderless softly-tinted pills, whisper-subtle hairline card/panel borders, and subtle tinted active states.
3. **Developer/debug telemetry in user-facing copy (`completeUiStates`, `responsivenessPlatformFit`):** Exposing machine/debug counters in user-facing toasts or banners (e.g., `"9 processed · 0 duplicates skipped · 0 reused"`) instead of concise, functional human copy (e.g., `"Loaded 9 sample bookmarks"`).
4. **Visual, layout, IA, and asset glitches (`visualHierarchyLayout`, `completeUiStates`, `responsivenessPlatformFit`):** Broken flex spacing inside buttons (e.g., `+ Add  bookmark`), dangling bare text links beside styled pill buttons, oversized floating giant empty-state boxes, toasts obscuring primary cards, awkward sidebar truncation beside wasted margin, smart views buried illogically (such as `Favorite` under `TAGS` instead of grouped with `All`, `Favorites`, `Unfiled`), or missing `/favicon.ico` console 404 errors.
5. **Redundant card metadata (`realisticContentEdgeLengths`, `visualHierarchyLayout`):** Printing domain + full raw URL twice on a card while omitting a useful concise 1–2 line description/summary.
6. **Dark-mode surface disharmony & cramped toolbar rhythm (`visualHierarchyLayout`, `typographyContrast`):** Bright light-mode pastel tag/chip backgrounds bleeding onto dark surfaces (fail visually even when automated text contrast passes — require muted translucent dark-native tints on dark themes), or awkwardly clustered right-aligned top toolbar controls lacking balanced breathing room.
7. **Raw native `<select>`, edge-hugging chevrons, & unstyled dropdown menus (`visualHierarchyLayout`, `responsiveKeyboardAccess`, `responsivenessPlatformFit`):** Explicitly **FAIL** raw unstyled native OS `<select>` controls, edge-hugging browser chevrons jammed against the right border, and unstyled default browser dropdown menus that clash with the app's design system and theme. All select/dropdown triggers, search inputs, date/form controls, and popovers must be styled cohesively with the app's surface/border/radius/theme tokens, with balanced right-side chevron inset (`>= 10-12px` from the border and clear spacing from the label) and styled open menus — preferring modern CSS customizable selects (`appearance: base-select` on `<select>` and `::picker(select)` with styled `::picker-icon`, `option`, and `option::checkmark`, paired with a clean non-edge-hugging fallback `appearance: none` + custom inset SVG chevron + `padding-right >= 2.25rem` for unsupported browsers) OR an accessible custom listbox/popover menu (`aria-haspopup="listbox"`, `aria-expanded`, styled floating menu matching app tokens, hover/selected checkmark, viewport-edge placement, keyboard navigation `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Space`/`Escape`, and click-outside dismissal). Visual QA must inspect **both closed AND open states** of every dropdown/menu control in both Light and Dark themes (verifying chevron inset spacing, menu surface/radius/elevation, option hover/selected contrast, and zero edge clipping).
8. **Dark-mode FOUC & CSS patch tails (`visualHierarchyLayout`, `typographyContrast`, `responsivenessPlatformFit`):** Explicitly **FAIL** apps supporting dark mode or system appearance that flash light/unstyled chrome on cold load because initial theme application was deferred solely into an async `<script type="module">` instead of pairing `<meta name="color-scheme" content="light dark">` with CSS `light-dark()` or a tiny synchronous pre-paint `<script>` in `<head>`, and **FAIL** fix passes that append duplicate override blocks (`body`, `aside`, `.stack`, `@container` patch tails) at the bottom of the stylesheet instead of updating the original rules in place.
9. **Demo-only visual polish bias (`realisticContentEdgeLengths`, `responsivenessPlatformFit`):** Explicitly **FAIL** hardcoded custom brand logos or artwork that match ONLY exact sample strings (making `"Load sample data"` look noticeably flashier than real user-entered records). Real user entries and sample entries must look equally polished using generalizable iconography and formatting.
10. **Cross-view state, filter, validation & mobile metric incoherence (`visualHierarchyLayout`, `completeUiStates`, `responsiveKeyboardAccess`):** Explicitly **FAIL** builds where KPI counts, sidebar badges, and status tags disagree mathematically on the exact same screen (including boundary dates like conversion-day or due-today); where view-specific filters that cannot produce meaningful results appear on filtered tabs (such as an `Active` status filter on an `Inactive` view, or `"Try another filter"` when no filters are active); where form validation errors render *below* `Cancel` / `Save` buttons instead of inline near the offending field or above the submit row; or where KPI cards or core summary metrics are silently hidden on mobile breakpoints instead of wrapping or stacking cleanly.

## Recording Format

Submit results via `sn_verify_delivery(action="record_visual_qa")`:

```json
{
  "workspacePath": "/absolute/path/to/workspace",
  "action": "record_visual_qa",
  "visualQa": {
    "reviewerWorkerId": "visual-qa-1",
    "revisionId": "<exact deliveryManifest.revisionId>",
    "surface": "Codex desktop browser (1440x900, 834x1194, 390x844, light+dark)",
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
