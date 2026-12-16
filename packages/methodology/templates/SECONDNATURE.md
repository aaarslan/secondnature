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

- Studio-grade visual craft rivaling shipped consumer and pro tools (Linear, Things 3, Raindrop, Raycast, Bear) — strictly disallow sterile dark-box engineering utility looks
- Default to a crisp, airy light-first theme with clear surface elevation and tasteful semantic color accents (or a clean light/dark toggle honoring prefers-color-scheme, light-first) unless dark-only is explicitly requested
- Strict WCAG 2.2 AA contrast (4.5:1 normal text, 3:1 large text, input borders, buttons, icons, and focus rings) with non-wrapping badges across supported themes
- Inspect running deliverables against the Shipped Product Test with realistic domain content, edge lengths, responsive breakpoints, keyboard navigation, domain-complete ergonomics, inviting empty states (with an explicit 1-click "Load sample data" option for personal library/productivity apps without faking persistence), and complete loading, error, and recovery states

## Configurable Values Reference

- Supported code comment modes — `none` (default, keeps only mandatory legal/compiler directives), `minimal`, or `allowed`
- Supported test schedule modes — `end of initial implementation phase` (default) or `continuous`
- Supported workflow toggles — replace `always require` with `skip` only when intentionally opting out for a specialized workspace
- Hard safety ceilings enforced by `secondnature-core` — concurrent workers `1-10`, delegation depth `1-4`, correction attempts `1-5` per issue, project reopens `1-15`, disk growth `32-2048 MB`, preview size `1-100 MB`, lease TTL `60-7200 s`
