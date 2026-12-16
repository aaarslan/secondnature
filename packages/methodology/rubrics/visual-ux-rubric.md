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
| 2 | Visual Hierarchy & Layout | `visualHierarchyLayout` | Passes the **Shipped Product Test** (explicitly fails sterile dark-box engineering utility looks); crisp light-first surface elevation (unless dark-only requested), clear focal hierarchy, generous spacing rhythm, tasteful semantic color accents, non-wrapping badges, crisp alignment, and zero overlap, clipping, or unintended horizontal scrollbars. |
| 3 | Typography & Contrast | `typographyContrast` | Readable font scale and line height; strict WCAG 2.2 AA contrast (`>= 4.5:1` for normal text, `>= 3:1` for large text, input borders, buttons, icons, tags/badges, and `:focus-visible` rings) across all supported light and dark themes. |
| 4 | Realistic Content & Edge Lengths | `realisticContentEdgeLengths` | Exercised with realistic domain data (zero Lorem ipsum or placeholder slop) plus long titles/names, dense multi-item lists, empty fields, and small/large content extremes without layout breakage. |
| 5 | Complete UI States | `completeUiStates` | Live verification of populated state, inviting empty state (welcoming message, clear primary CTA, plus explicit 1-click **"Load sample data"** button for personal library/productivity apps without faking persistence), loading/pending feedback, invalid input/error state with working recovery, and clear success confirmation. |
| 6 | Responsive & Keyboard Access | `responsiveKeyboardAccess` | Verified across target responsive breakpoints or native window sizes; full keyboard operability (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, arrow navigation where appropriate), logical tab order, visible `:focus-visible` rings, semantic labels/controls, and `prefers-reduced-motion` support. |
| 7 | Responsiveness & Platform Fit | `responsivenessPlatformFit` | Passes the **Shipped Product Test** side-by-side against top-tier consumer/pro apps (Linear, Things 3, Raindrop, Raycast, Bear); immediate visual feedback (zero dead clicks/freezes), domain-complete everyday ergonomics where natural, cohesive platform-native styling, and zero uncaught console or runtime UI errors. |

## Detailed Verification Checks

### 1. Preview Fidelity (`previewFidelity`)
- Compare key screens side by side against the approved preview referenced in `plan.md`.
- Confirm primary navigation, screen structure, tone, and principal user journeys match approved expectations.
- Fail if core elements from the approved preview were silently dropped, downgraded to raw unstyled controls, or replaced with stubbed placeholders.

### 2. Visual Hierarchy & Layout (`visualHierarchyLayout`)
- **Outlaw the "ascetic dark-box engineering utility" look:** Explicitly **FAIL** sterile or austere utility aesthetics — flat murky charcoal backgrounds, bare single-column text rows, sparse metadata, lifeless empty voids, or wireframe chrome that happens when agents over-index on defensive checklists instead of product craft.
- **Pass the Shipped Product Test:** *"Placed side-by-side next to a top-tier shipped Mac/web app (Linear, Things 3, Raindrop, Raycast, Bear), does this look genuinely crafted and desirable to open every day — or like an engineering test harness?"*
- **Light-first studio warmth & surface depth:** Unless the user specifically requested dark-only, default to a **crisp, airy light theme** with genuine visual warmth and clear surface elevation (cards, panels, subtle borders, soft elevation) or a clean light/dark toggle honoring `prefers-color-scheme` (light-first).
- **Color & density without clutter:** Confirm tasteful semantic color accents (e.g., color-coded categories, folders, tags, and status badges), generous spacing rhythm, clear visual density, crisp iconography, and compact badges/counts that never awkwardly wrap digits (`white-space: nowrap` / `tabular-nums` where appropriate).
- Check vertical and horizontal alignment across cards, tables, forms, toolbars, and modals, plus zero clipped labels, overlapping elements, collapsed containers, broken sticky headers, or unintended horizontal overflow (`scrollWidth > clientWidth`).

### 3. Typography & Contrast (`typographyContrast`)
- **WCAG 2.2 AA normal text:** Contrast ratio `>= 4.5:1` for standard text (`< 18pt` / `< 24px` regular, or `< 14pt` / `< 18.67px` bold).
- **WCAG 2.2 AA large text & interactive UI components:** Explicitly verify contrast ratio `>= 3.0:1` for large text (`>= 18pt` regular or `>= 14pt` bold), **text/search input borders, secondary button outlines, buttons, tags/badges, active icons, disabled-vs-active affordances, and `:focus-visible` indicators** against their adjacent surfaces.
- **Legibility:** Comfortable base body size (`>= 14px` desktop, `>= 14-16px` mobile), breathable line height (`1.45-1.6` for prose), clear weight/size hierarchy between headings, body, and metadata.
- Verify thoughtful **Light** and **Dark** theme ergonomics (intentional surface elevation and readable contrast in both themes) whenever theme switching or system dark mode is supported.

### 4. Realistic Content & Edge Lengths (`realisticContentEdgeLengths`)
- Inspect with authentic domain records, realistic dates, units, and labels — fail immediately on Lorem ipsum, `"Test 123"`, or generic stub copy.
- Exercise extreme lengths live:
  - Very long item titles, usernames, URLs, or file paths (clean wrapping or accessible truncation without blowing out flex/grid tracks)
  - 0 items, 1 item, and 20+ items (scrolling, sticky chrome, pagination/virtualization, density)
  - Multi-line descriptions alongside short one-word entries

### 5. Complete UI States (`completeUiStates`)
- **Populated:** Primary flows work end to end with real persisted/computed state.
- **Empty (inviting first-run without faking real persistence):** Displays a welcoming message, clear orientation, and clear working primary CTA — AND for personal library/productivity apps, an explicit, clearly labeled 1-click **"Load sample data"** button right next to the primary CTA so first-time users can immediately experience the full richness of the product without silently polluting storage. Fail lifeless single-line empty voids.
- **Loading / Pending:** Displays non-jarring progress or skeleton feedback and prevents unintended duplicate submissions.
- **Error & Recovery:** Invalid user inputs produce clear inline messages; failed operations display actionable recovery steps and recover cleanly on retry without forcing a hard reload.
- **Success Confirmation:** Destructive or mutating actions confirm completion clearly without obscuring ongoing work.

### 6. Responsive Breakpoints & Keyboard Access (`responsiveKeyboardAccess`)
- **Web breakpoints to inspect:**
  - Desktop: `>= 1280px` wide (e.g., `1440 x 900`)
  - Tablet: `~768px - 834px` wide (e.g., `834 x 1194`)
  - Mobile: `~375px - 390px` wide (e.g., `390 x 844`)
- **Native desktop apps:** Inspect minimum supported window size, default launch window size, and wide/full-screen resize behavior.
- **Keyboard & assistive access:**
  - Operate primary journeys end to end using keyboard alone (no unreachable buttons, no keyboard focus traps outside open modal dialogs).
  - Verify visible `:focus-visible` indicators on every focusable control (`>= 3:1` contrast).
  - Verify accessible names/labels on icon-only buttons, form inputs, and live status banners.
  - Verify animations respect `prefers-reduced-motion: reduce`.

### 7. Responsiveness & Platform Fit (`responsivenessPlatformFit`)
- **Shipped Product Test (mandatory pass gate):** *"Placed side-by-side next to a top-tier shipped Mac/web app (Linear, Things 3, Raindrop, Raycast, Bear), does this look genuinely crafted and desirable to open every day — or like an engineering test harness?"* Explicitly **FAIL** sterile, austere utility aesthetics even when technically functional.
- Click every visible primary and secondary interactive control; verify immediate state feedback and zero dead buttons.
- Verify smooth scrolling, responsive input typing, and zero blocked main-thread freezes during common actions.
- Inspect browser/app developer console and network logs; fail if uncaught JS exceptions, unhandled promise rejections, broken images/icons, or failed local asset requests occur.
- Confirm visual conventions and domain-complete everyday ergonomics match the target platform and exceed generic single-shot output (such as card grid / list view toggle, sort/filter controls, favorites/pinning, `⌘K` / `/` keyboard shortcuts with subtle inline hints, rich scannable item previews/descriptions/monograms, and cohesive platform-native styling without visual clutter).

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
