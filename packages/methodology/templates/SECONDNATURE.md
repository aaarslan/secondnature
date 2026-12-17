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

- Engineering profile: strict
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
- Max project reopens: 3
- Max disk growth MB: 512
- Max preview MB: 25
- Lease TTL seconds: 1800

## Stack Preferences

- Match the repository's existing language, runtime, package manager, and build tooling
- Avoid native C++ addons or heavy external services unless explicitly required by the brief

## Visual Quality Bar

- Enforce all 7 dimensions, the Shipped Product Test, and the 7-Point AI Slop Audit defined in the Secondnature Visual UX/UI Rubric — disallowing both sterile dark-box utilities and AI-slop clichés
- Default to crisp neutral light-first surfaces (`#ffffff` / `#f8fafc`, plus clean neutral dark with zero-flash theme initialization unless dark-only is requested), one coherent modern sans-serif font family, logical top-level navigation IA, borderless softly-tinted pills, whisper-subtle hairline borders, and subtle tinted active states
- Meet accurate WCAG 2.2 AA contrast (`4.5:1` normal text; `3.0:1` strictly where SC 1.4.11 applies — never over-enforcing `3:1` borders on decorative cards, dividers, pills, or active toggles) across supported themes
- Style all select/dropdown/form controls and open menus cohesively with balanced chevron inset (`>= 10-12px`) and full keyboard accessibility, inspected in both closed and open states across Light and Dark themes
- Maintain in-place CSS consolidation on fixes, zero demo-only artwork bias, mathematically coherent cross-view KPIs/badges/filters/inline validation, visible stacked metrics on mobile, clean understated on-canvas empty states, concise human copy, zero `/favicon.ico` 404s, and reversible forgiving defaults with lossless plus plain-file portability where applicable

## Configurable Values Reference

- Supported engineering profiles — `strict` (default: `none` comments and `end of initial implementation phase` testing), `adaptive` (permits `allowed` comments and `continuous` testing; matching local repository conventions also depends on the coding agent), or `custom` (explicit combination via optional `Comments in generated code:` and `Testing timing:` lines below)
- Optional explicit overrides (omit when using `strict` or `adaptive` directly; when present, they override the preset above and switch the effective profile to `custom` unless they match `strict` or `adaptive` exactly):
  - `Comments in generated code: none | minimal | allowed` (`none` keeps only mandatory legal headers, shebangs, and compiler/linter directives)
  - `Testing timing: end of initial implementation phase | continuous`
- Supported workflow toggles — replace `always require` with `skip` (or `false`) only when intentionally opting out for a specialized workspace; when `Independent plans: skip` (`requireIndependentPlans: false`), record the single chosen architecture directly via `sn_plan_finalize(action="record_review", decision="single_plan")` without dispatching blind Planner A / Planner B
- Hard safety ceilings enforced by `secondnature-core` — concurrent workers `1-10`, delegation depth `1-4`, correction attempts `1-5` per issue, project reopens `1-15`, disk growth `32-2048 MB`, preview size `1-100 MB`, lease TTL `60-7200 s`
