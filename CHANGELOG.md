# Changelog

## 1.1.1 (2026-12-26)

### Google Antigravity Marketplace Readiness & Site Polish
- Padded the staged Google Antigravity bundle `assets/logo.svg` to `160×160` (`viewBox="-8 -8 80 80"`, exact 10% transparent outer margin, `>= 128×128` Marketplace spec) while preserving the shared source icon and adding a 1:1 square `viewBox` guard in `packages/antigravity-plugin/src/validation.ts`.
- Aligned the Antigravity `plugin.json` description (`Preview the experience, approve the plan...`) with Codex, expanded the bundled Antigravity pre-install `README.md` with Support, Privacy Policy, Terms of Use, Repository links, and local-only stdio disclosures, and normalized staged `LICENSE` permissions to `0644`.
- Fixed horizontal code-block overflow across `secondnature.dev` pages and updated site release commands, archive links, and metadata to `v1.1.1` (`139/139` tests, `agy plugin validate --strict` `0` errors / `0` warnings).

## 1.1.0 (2026-12-24)

### Core Engine, Durability & Modular Architecture
- Modularized `packages/core/src` into focused modules (`comment-scanner.ts`, `delivery-evaluation.ts`, `git-workspace.ts`, `preview.ts`, `snapshot.ts`) and extracted shared plugin packaging/CLI/installer/probe utilities into `packages/plugin-shared/` (`v2` standalone CLI bundle layout) with zero circular imports and full `v1.0.0` runtime, state, and export backwards compatibility.
- Added atomic multi-ticket `sn_ticket_claim({ claims })` and `compact: true` MCP tool responses (cutting payload sizes 45–89% on 40-file builds) while keeping MCP App receipt KPI cards aligned with server state.
- Upgraded JUnit XML receipt parsing to `saxes` with stricter TAP/JSON validation, hardened durable `storage.ts` writes and lock cleanup ordering, and fixed a carried-over evidence-file drift false positive on targeted pure-visual reopens (`delivery-evaluation.ts` + cumulative `carryover.ts` tracking — exempting only validated, still-present regular workspace visual/test files while strictly rejecting symlinks, deletions, external tampering, and non-visual edits).

### Workflow Latency, Schema Ergonomics & Visual Craft
- Added exact `initialRequirements?: [{ id, text, acceptanceCriteria? }]` and `REOPENED` (`summary` + `evidence`) schema hints in `SKILL.md` (keeping staged Codex `12,761 B` and Antigravity `12,810 B` strictly under `13,000 B`), exact inline `browserFacts` schema + workspace CDP helper reuse in `visual-ux-inspector.md`, root direct single-ticket upsert alongside `preview-designer`, generous Codex `wait_agent` timeouts (`>= 120000 ms`), and proportionality / standalone runtime-probe discipline across role files.
- Neutralized `preview-shell.html` to true achromatic zinc chrome and updated `planner-a.md`, `planner-b.md`, `preview-designer.md`, and `visual-ux-rubric.md` to guide domain-tailored visual art direction (moving off generic cool-slate + indigo SaaS defaults) and verify WCAG 2.2 AA contrast (`>= 4.5:1`) upfront on text and tinted status/count pills.

### Live Cross-Host Verification Notes
- Isolated Codex paired trials (`notes`, `tasks`): `0` unexpected MCP errors across both fixtures (`notes` `14 → 12` MCP calls, `VERIFIED`; `tasks` `761 s → 558 s`, `19 → 11` MCP calls, `29 → 18` collab calls, one-pass `VERIFIED` with `7/7` CDP + `3/3` holdouts PASS and a non-indigo warm-ivory/charcoal palette; ~`200 s` of the `tasks` speedup reflected avoiding a contrast reopen alongside `-25.6 s` Visual QA savings and `0` premature `wait_agent` timeouts).
- Live Antigravity smoke trials (`notes`, `tasks`): `notes` reached `VERIFIED` (`11` MCP calls, `0` unexpected MCP errors); `tasks` passed `7/7` CDP + `3/3` holdouts with `0` unexpected MCP errors, `0` comments, and a warm-cream/obsidian + terracotta UI, while Turn 2 hit the `900 s` eval-runner turn cap at `FINAL_REVIEW` due to a compound `node` probe and oversized draft outputs (addressed in role proportionality and standalone probe guidance).

## 1.0.0 (2026-12-20)

- The stable release supports Codex and Google Antigravity through the unified installer and standalone ZIPs. Both hosts share 18 MCP tools, five resources and the same local verification engine.
- Local previews accept a single file’s SHA-256 and retain the canonical digest for approval. Receipts distinguish content and metadata hashes. Read-only Git checks ignore global and system configuration and skip optional index writes.
- Proposal cards and receipts use the core package version. The root agent presents proposals and requests chat confirmation when a host marks an approval message as untrusted.
- Antigravity requires explicit invocation in ordinary conversations. Both hosts include shorter workflow guidance, independent test reporting on reopens and instructions for browser evidence and cleanup.
- See the [qualification matrix](evaluation/qualification-matrix.md) for the earlier CLI and desktop trials and their limitations.

## 1.0.0-rc.1 (2026-12-19 — Pre-release Candidate)

First release candidate ahead of `v1.0.0` GA, freezing the 18-tool MCP contract, `2/7/9` safety annotations, 5 MCP resources, hardened JSON state schema (`schemaVersion: 1`), and error codes across Codex and Google Antigravity for live host evaluation.

### Reliability, Storage & Hygiene (Stage 1)
- Hardened JSON state persistence with owner-token lockfiles (no live-PID age break, tombstone reclaim, verified unlock), Windows rename retries, POSIX-only dir fsync, monotonic `stateEpoch` fencing (`STATE_EPOCH_CONFLICT`), and `schemaVersion: 1` guard (`UNSUPPORTED_SCHEMA_VERSION`).
- Added persistent `runs/index.json` accepted `runRequestId` ring buffer (64 entries) and `expectedCurrentRunId` deduplication for stale restart retries.
- Made `sn_plan_finalize` and `sn_proposal_approve` replays timestamp-free and idempotent.
- Scoped standalone review hygiene to Git `baseRef` diffs (`scanStatus`: `scanned` / `no_changes` / `diff_unavailable`).
- Replaced plaintext `dirtyFileContents` baselines with SHA-256 `dirtyFileLineHashes` while keeping read compatibility for legacy records.
- Added `criteriaCoverageLabel` (`"X/Y"` / `"N/A"`), `legacyRequirementOnlyRequirementsCount`, and opt-in `strictCriterionCoverage` (frozen default `false` in `v1.0.0`).
- Added external `visualQaDir` validation outside protected roots and `previewsDir`.
- Improved Codex `$CODEX_HOME/agents` routing, stale local marketplace detection, repo uninstall `marketplace remove` guidance, downgrade clarity, and reproducible release ZIPs (`SOURCE_DATE_EPOCH`).

### Speed, Topology, Annotations & Browser Truth (Stage 2)
- Split the MCP surface into **18 tools** (`2` read-only, `7` strictly additive `destructiveHint: false`, `9` destructive `destructiveHint: true`), all `inputSchema < 4,096 B` (`maxSchema = 2,574 B`): added `sn_project_reset`, `sn_record_tests`, `sn_record_review`, and `sn_record_visual_qa`; slimmed `sn_verify_delivery` to `record_manifest | evaluate`.
- Added compound ergonomics: `initialResearch` / `initialDecisions` on `sn_project_init`, `localEvidence` on `sn_record_research`, optional `requirements[].text` updates on `sn_update_brief`, `string | string[]` on `sn_plan_submit`, and `never "fix"` schema guidance on `assignmentType`.
- Gated separate Ticket QA on `activeTickets.length >= 2` (`optional_single_ticket` vs `required_multi_ticket`) and added Focused `combined_single` dual-lens review (`reviewType: "combined"`) alongside Full `dual_parallel`, locked into `proposalHash` and `receipt.md`.
- Added `audit.ts`: engine-parsed test receipts (`TAP`, `node_test_tap`, `JUnit XML`, `Vitest JSON`, `Jest JSON` -> `receipt_parsed`), anti-reward-hacking diff audit with recorded `DEC-xx` `auditWaivers`, and `browser-facts.json` + honest `hostSurface` enforcement (`unverified_*` forces `passed = false`).
- Added Refute-or-Promote mandate for Edge Case Discovery, Codex `onboardingSkill` (`secondnature-setup`), and role-scoped `model_reasoning_effort` (`low` / `medium`).

### MCP `2025-11-25`, SEP-1865 MCP Apps, `Workspace="branch"` & Evaluation Harness (Stage 3)
- Negotiated MCP `2025-11-25` (retaining `2024-11-05` compatibility) and added bounded `structuredContent` on `sn_proposal_create`, `sn_delivery_receipt` (including `format: "markdown"`), `sn_project_status`, and `sn_verify_delivery(evaluate)`.
- Added progressive SEP-1865 MCP Apps (`ui://secondnature/proposal-review` and `ui://secondnature/delivery-receipt`, `text/html;profile=mcp-app`, `< 512 KB`, zero external origins, light/dark host variables, `SECONDNATURE_APP_HTML_DIR` override) built with `@modelcontextprotocol/ext-apps@^1.7.5` and `esbuild@^0.28.2` as `devDependencies` only.
- Added isolated `worktreePath` / `branchName` tracking and validation (`INVALID_WORKTREE_PATH`, `UNSAFE_WORKTREE_PATH`) on `sn_ticket_claim` and `sn_ticket_transition` for Antigravity `Workspace="branch"` parallel specialist waves, scanning branch hygiene on `IN_QA`/`ACCEPTED` and clearing fields on merged `INTEGRATED`.
- Added zero-comment blind paired trial harness (`evaluation/runner.mjs`, `evaluation/runner.test.mjs`) and `evaluation/qualification-matrix.md`.

### `v1.0.0-rc.1` Pre-release Freeze (Stage 4)
- Bumped all workspace packages, methodology manifest, MCP server, MCP Apps, plugin probes, CLI, docs, and site release links to `1.0.0-rc.1` (preserving `v0.2.0` labels on genuinely recorded `v0.2.0` media captures).
- Added `packages/core/test/stage4-ga-freeze.integration.test.ts` locking version sync, 18-tool annotations, 5 resources, dual protocol handshakes, `v0.1.4` and `v0.2.0` state migrations, `UNSUPPORTED_SCHEMA_VERSION`, and frozen core error codes.

### Core Engine Runtime Speedup
- Cut a 17-call lifecycle benchmark on this repository from `4,154 ms` (`1,196` `git` forks, `106` `fsyncSync` calls) to `467.7 ms` (`74` `git` forks, `30` `fsyncSync` calls) — **8.9× faster total** and **17.1× faster** on `verifyDelivery(evaluate)` (`1,093.6 ms → 64.1 ms`).
- Replaced per-file `git cat-file` / `git ls-files` / `git diff` loops with chunked `O(1)` batched unified=0 diffs (`batchUnifiedZeroDiffs`, quoted-header parser, `ENOBUFS` and unparsed-header fallbacks) and skipped untouched baseline dirty/deleted files in `scope: "build"`.
- Combined `getGitRepoContext()` into a single `git rev-parse` call (with 4-call fallback), widened per-request caching to include `git status --porcelain=v1 -z -uall`, and wrapped all engine entrypoints plus `server.ts` in `runWithGitContextCache`.
- Eliminated duplicate `evaluateBuildSnapshot` / `evaluateStandaloneSnapshot` passes in `verifyDelivery(evaluate)` and duplicate `deliveryReceipt()` execution in `sn_delivery_receipt(format: "markdown")`, deduplicated preview and evidence-file hashing inside `evaluateBuildSnapshot`, and fast-pathed `resolveRealOrNormalized()` via `realpathSync.native`.
- Skipped rewriting unchanged derived `brief.md`/`decisions.md`/`plan.md` views and fsynced `projectDir` once per `saveProjectState()` while keeping `fsyncSync` durability on `tasks.json` and `runs/index.json`.
- Added `packages/core/test/performance.integration.test.ts` (5 regression tests).

## 0.2.0

- Criterion-level acceptance traceability in `record_tests` and `receipt.md`, repeatable 5-fixture `evaluation/` harness, non-looping host permission-denial degraded mode, `doctor` runtime-permission separation, Codex `fork_turns: "none"` isolation, inline MCP tool signatures, Focused `single_plan` and `inline://` / `chat://` previews, permanent test guidance, and 1-ticket orchestrator integration.
