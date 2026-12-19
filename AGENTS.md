# Working on Secondnature

These instructions govern maintenance and development of the Secondnature repository. The worker roles in [PRODUCT.md](PRODUCT.md) describe the plugin workflow we ship — they do not authorize launching multi-agent swarms while maintaining this repository.

## Repository Layout & Source of Truth

- **Specs & docs:** [PRODUCT.md](PRODUCT.md) (product mandate & verbatim final-review prompts read directly by integration tests), [ARCHITECTURE.md](ARCHITECTURE.md) (approved three-layer architecture & enforcement boundaries), and [README.md](README.md) (user guide & host findings).
- **Shared core & methodology:** `packages/core` (TypeScript/Node.js `>= 22` stdio MCP engine: 18 `sn_*` tools, 5 MCP resources — 3 `secondnature://references/*` + 2 progressive SEP-1865 MCP Apps, approval/scope/preview locks, file-diff targeted carryover, default-reject credential guard, external `receipt.md`, `visualQaDir` + `browser-facts.json`, parsed test receipts, anti-reward-hacking diff audit, `worktreePath` isolation, live workspace + artifact + evidence-file digest verification, diff-only comment hygiene) and `packages/methodology` (5 skills, 15 roles, visual rubric, templates).
- **Host plugins & unified CLI:** `packages/codex-plugin` (Codex CLI & Desktop App bundle + OpenAI directory metadata/validation), `packages/antigravity-plugin` (Google Antigravity native bundle + `agy plugin validate --strict` checks), and `packages/cli` (`@secondnature/cli` zero-dependency unified installer bundling both hosts). All three share `packages/core` and `packages/methodology` and must stay aligned when core contracts or versions change.
- **Website & releases:** `site/` (`secondnature.dev` static Cloudflare Workers Assets site deployed via `cf deploy ./public` from `site/`, using strict CSP in `site/public/_headers` with no inline `style=` attributes and an exact SHA-256 inline theme script hash across every HTML page) and `scripts/release-zips.mjs` (builds and validates versioned plugin ZIPs + `SHA256SUMS.txt` in `dist-release/`).

## Product Integrity & Engineering Craft

- **Preserve the product mandate:** Never silently weaken checks, drop requirements, or substitute demo shortcuts. Propose scope or product-identity changes explicitly with trade-offs before editing.
- **Zero-comment source discipline:** Apply Secondnature’s own `strict` craft standard to this repository — leave **no comments** in source, test, script, or site files (preserve only mandatory shebangs, legal/license headers, or compiler/linter directives). Keep `strict` as the default `SECONDNATURE.md` profile alongside the optional `adaptive` and `custom` presets.
- **High-value tests:** Add focused integration and behavioral tests that can expose real failures across engine invariants, plugin packaging, and host boundaries. Avoid low-value filler tests and brittle mock-mirrors.
- **Direct cleanup:** Delete confirmed unused code or disposable task-owned artifacts directly rather than archiving dead copies. Keep shared assets (`assets/` and `site/public/assets/`) and workspace package versions in sync.

## Execution, Verification & Safety Boundaries

- **Autonomy:** Strictly honor review-only and proposal-only requests without editing files. On authorized implementation tasks, make reversible technical decisions cleanly and ask only about consequential product choices or missing authority.
- **Session scope & cost control:** Keep routine repository work in the current session. Focused local checks — including serving `site/` locally for visual inspection when UI files change — are encouraged; do not run paid/metered services, live end-to-end multi-agent host trials, comparative benchmarks, CI workflows, external messages, deploys, or publications without explicit authorization.
- **User & host state:** Preserve unrelated uncommitted work, unrelated installed plugins, user host configs (`~/.gemini/config/config.json`, sibling `marketplace.json` entries), and private project records (`~/.local/share/secondnature`).
- **Git & publishing:** Never stage, commit, push, tag, rewrite history, deploy (`cf deploy`), or publish GitHub/directory releases (`gh release`) without explicit authorization. Run a secret/local-path leak check before any commit or release.
- **Canonical checks:** Verify changes with the narrowest decisive checks first, and run the full matrix before shipping:
  - `npm run typecheck && npm run build && npm test`
  - `npm run release:zips` (when changing `packages/` or version numbers)
  - Verify live HTTP routes, CSP script hashes, and zero comments when changing `site/`

## Evidence & Communication

- Verify uncertain host, CLI, or directory-policy claims against current primary documentation. Distinguish clearly between engine-enforced invariants (`secondnature-core`), agent-reported evidence, and host/OS boundaries.
- Report concisely what changed, what was verified, and any remaining gaps or unexercised surfaces. Stop once the assigned outcome is verified.
