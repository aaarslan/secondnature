# Secondnature Qualification Matrix (v1.0.0-rc.1 Pre-release Candidate)

Status as of `v1.0.0-rc.1` pre-release candidate (ahead of `v1.0.0` GA). Live signed-in host runs require separate authorization before spending account usage.

| Capability | Verification Method | Codex CLI | Codex Desktop | Google Antigravity App | Evidence / Notes |
| --- | --- | --- | --- | --- | --- |
| MCP `2025-11-25` (and `2024-11-05` compat) handshake | Automated stdio probes + `stage4-ga-freeze.integration.test.ts` | Local probe PASS | Local probe PASS | Local probe PASS | Live signed-in host check pending authorization |
| 18-tool surface (`2/7/9` annotations, all `inputSchema < 4,096 B`) | Live `tools/list` check + `stage4-ga-freeze.integration.test.ts` | Local probe PASS | Local probe PASS | Local probe PASS | `maxSchema = 2,574 B` |
| SEP-1865 MCP Apps (`proposal-review`, `delivery-receipt`) | Built HTML + mock `postMessage` browser QA + `resources/list` | Progressive text fallback (host UI unsupported) | Pending live Desktop check | Pending live App check | Both `ui://` HTML assets built (`< 512 KB`, zero external origins) |
| `Workspace="branch"` parallel specialist isolation | Real `git worktree add` test in `stage3.integration.test.ts` + Antigravity bundle checks | N/A | N/A | Engine & bundle PASS; live App check pending | Clears `lastWorktreePath`/`lastBranchName` on `INTEGRATED` |
| Browser QA host-surface honesty | `stage2.integration.test.ts` (`browser-facts.json`, `unverified_sandboxed_cli`) | Pending live CLI check | Pending live Desktop check | Pending live App check | Sandboxed/headless forces `passed = false` |
| Anti-reward-hacking diff audit & parsed test receipts | `stage2.integration.test.ts` (TAP/JUnit/Vitest JSON + diff audit) | Engine PASS | Engine PASS | Engine PASS | Waivers recorded as `DEC-xx` |
| Historical `v0.1.4` & `v0.2.0` state migration + frozen errors | `stage4-ga-freeze.integration.test.ts` | Engine PASS | Engine PASS | Engine PASS | `schemaVersion: 1`, `strictCriterionCoverage` default `false` |
| Blind paired value trial (`evaluation/runner.mjs`) | Automated harness tests (`npm run test:eval`) | Pending authorized live run | Pending authorized live run | Pending authorized live run | 5 fixtures wired: `tasks`, `availability`, `finance`, `notes`, `transfer` |

## Authorization Needed for Live Qualification Runs

To execute live paired trials against signed-in Codex CLI, Codex Desktop, and Google Antigravity App accounts, authorize account usage and follow [evaluation/README.md](README.md) with `node evaluation/runner.mjs prepare` and `node evaluation/runner.mjs score`.
