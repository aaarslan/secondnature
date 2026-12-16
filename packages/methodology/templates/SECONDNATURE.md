# SECONDNATURE.md

Optional human-readable specification sheet for customizing Secondnature on this repository or workstation.

## Discovery & Precedence

`secondnature-core` loads the first existing configuration file from:
1. `<workspace>/SECONDNATURE.md`
2. `<workspace>/.secondnature.md`
3. `~/.config/secondnature/SECONDNATURE.md`

Effective precedence from highest to lowest:
1. Host and OS sandboxing, file/command permissions, and account billing/usage settings
2. Explicit user request and approved requirements recorded in `brief.md`
3. Hard structural safety ceilings enforced deterministically by `secondnature-core`
4. Preferences specified in this `SECONDNATURE.md` file
5. Built-in Secondnature defaults

A specification sheet tailors craft style, stack preferences, and bounded limits within hard safety ceilings. It can never grant missing host permissions, bypass proposal approval, weaken approved requirements, or mark an unperformed verification check complete.

## Code Craft

- Comments in generated code: none
- Testing timing: end of initial implementation phase
- Prefer native platform tooling, existing repository conventions, and minimal dependencies
- Delete confirmed obsolete code within scope directly rather than archiving duplicate copies

## Workflow & Autonomy

- Independent plans: always require
- Interactive visual preview: always require
- Make routine reversible technical choices autonomously and record them in decisions.md
- Ask the user only about consequential product, scope, permission, or risk trade-offs

## Structural Limits

- Max concurrent workers: 3
- Max delegation depth: 2
- Max correction attempts: 2
- Max project reopens: 6
- Max disk growth MB: 512
- Max preview MB: 25
- Lease TTL seconds: 1800

## Stack Preferences

- Match the repository's existing language, runtime, package manager, and build tooling
- Avoid native C++ addons or heavy external services unless explicitly required by the brief

## Visual Quality Bar

- Restrained, modern product craft rivaling shipped consumer and pro tools (Linear, Things 3, Raindrop, Raycast, Bear) — strictly disallow both sterile dark-box engineering utility looks and AI-slop clichés (mismatched serif headings on app chrome, botanical-green/cream/leaf themes, heavy 2px wireframe outlines, debug-telemetry toasts, redundant raw URLs)
- Default to crisp neutral light-first surfaces (#ffffff / #f8fafc, plus clean neutral dark when dark mode is supported unless dark-only is explicitly requested), one coherent modern sans-serif font family, logical top-level navigation IA, compact borderless softly-tinted tag/status pills, whisper-subtle hairline card/panel borders with light elevation, and clean subtle tinted active states
- Accurate WCAG 2.2 AA contrast (4.5:1 normal text including pill text; 3.0:1 strictly for large text, meaningful icons/glyphs, focus rings, and text/search input boundaries when the border is the sole boundary — never forcing 3:1 borders on cards, panel dividers, tag pills, badges, secondary outlines, or active toggle borders) with non-wrapping badges across supported themes
- Style all select/dropdown triggers, search inputs, date/form controls, and popovers cohesively with app surface/border/radius/theme tokens, balanced right-side chevron inset (>= 10-12px from border and clear spacing from the label), and styled open menus — reject raw unstyled native OS <select> controls, edge-hugging browser chevrons, and unstyled default dropdown menus (prefer CSS customizable selects via appearance base-select and ::picker(select) with an appearance none inset SVG chevron padding-right >= 2.25rem fallback, or an accessible custom listbox/popover menu with full keyboard navigation, viewport-edge placement, and click-outside dismissal), verified in both closed and open states across Light and Dark themes
- Inspect running deliverables against the Shipped Product Test and AI Slop Audit with real card substance (1-2 line descriptions + short clean domain), edge lengths, responsive breakpoints, keyboard navigation, domain-complete ergonomics, clean understated on-canvas empty states (consistent button hierarchy for primary CTA, secondary 1-click "Load sample data" option for personal library/productivity apps without faking persistence, and tertiary action), concise human copy, zero /favicon.ico 404s, and complete loading, error, and recovery states
- Require zero-flash dark mode (<meta name="color-scheme" content="light dark"> plus CSS light-dark() or a tiny synchronous pre-paint <script> in <head>), in-place CSS consolidation on fixes (no duplicate patch-tail override blocks), zero demo-only artwork/logo bias between sample and user-entered items, cross-view KPI/badge/status/filter coherence (inline validation near offending fields or above submit buttons, visible stacked KPIs on mobile), and reversible human-forgiving defaults with lossless plus plain spreadsheet CSV portability

## Configurable Values Reference

- Supported code comment modes — `none` (default, keeps only mandatory legal/compiler directives), `minimal`, or `allowed`
- Supported test schedule modes — `end of initial implementation phase` (default) or `continuous`
- Supported workflow toggles — replace `always require` with `skip` only when intentionally opting out for a specialized workspace
- Hard safety ceilings enforced by `secondnature-core` — concurrent workers `1-10`, delegation depth `1-4`, correction attempts `1-5` per issue, project reopens `1-15`, disk growth `32-2048 MB`, preview size `1-100 MB`, lease TTL `60-7200 s`
