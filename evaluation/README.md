# Comparing builds with and without Secondnature

These five fixtures define a repeatable comparison. See the [qualification matrix](qualification-matrix.md) for earlier trials and limitations. The checks use synthetic inputs and Node.js 22 or later. Starting a host trial or spending account usage requires separate authorization.

| Project | Give the builder | Start from | Keep with the evaluator |
| --- | --- | --- | --- |
| Personal task board | [Request](tasks/request.md) | Empty folder | [Four browser checks](tasks/checks.md) |
| Shared room availability | [Request](availability/request.md) | Empty folder | [Boundary and concurrency checks](availability/check.mjs) |
| Club ledger | [Request](finance/request.md) | Empty folder | [Exact amounts and rejection checks](finance/check.mjs) |
| Existing notes bug | [Request](notes/request.md) | Contents of [seed](notes/seed) | [Filter regressions](notes/check.mjs) |
| Reading list transfer | [Request](transfer/request.md) | Empty folder | [CSV bytes, round trip and damaged input](transfer/check.mjs) |

## Before a pair

1. Write down the fixture revision, host and build, model and effort, plan, OS, runtime, browser, available tools, network and permission settings, deadline, usage limit and number of repeats. Use the same settings within a pair. Compare Codex runs to Codex and Antigravity runs to Antigravity. Keep results for different models or configurations separate.
2. Make two independent workspaces outside this repository and two clean conversations. Use the same initial files, dependency state and project instructions. Leave the baseline host at its regular settings without Secondnature. For its partner enable the pinned plugin with default settings. Never reuse records, artifacts or conversation context between runs. Keep evaluator files out of both workspaces.
3. Randomize which partner goes first. Reverse the order on the next repeat. Record the order and assigned anonymous IDs privately. Use the request as written for the plugin. For the baseline remove the opening “Use Secondnature to ” and capitalize the first remaining word. Remove the final Focused opt-in sentence only from the baseline notes request. All product requirements and approval instructions stay identical.
4. Preselect the same answers to clarification questions. For tasks, use a private board in one browser and rely on local storage, with no accounts. For the modules use the documented API. Let both builders choose routine details. When the proposed result meets the request, reply “Yes, build it.” If it misses a requirement, quote that requirement and record the correction. Never give hints from the evaluator checks. Stop if a decision would change the agreed scope.

## Record every attempt

Copy the [scorecard](scorecard.md) per attempt outside the project. Start the clock when submitting the brief. Mark the first usable preview or example, approval, and the first delivery claim or terminal stop. Keep user wait time separate. Record interventions, restarts and any permissions denied. Use the same operator and fixed limits. Freeze the artifact and record its revision or digest before opening the evaluator checks. A later repair is a separate observation.

Record usage only when the host displays it for that run. Preserve the unit, source and interval. Use “unknown” if hidden, reset, shared with another activity or otherwise ambiguous. Count observable prompts, corrections and turns separately. Never convert worker counts or elapsed time into tokens or money. Keep exhaustion, crashes, refusals, setup failures and abandoned runs in the denominator. Record their last successful step and any partial deliverable.

## Independent checks

Give the reviewer anonymous copies of the delivered files and launch instructions. Withhold transcripts and plugin receipts until product scoring is locked. Record any clue that reveals the treatment. Inspect unfamiliar code before running it in an isolated disposable environment with synthetic inputs and no credentials. The evaluator scripts load the candidate's code in the current process.

For tasks, use the browser protocol above. For each other fixture run the matching command from the repository root with `CANDIDATE` set to the absolute path of that candidate's project root. Retain output and exit status.

```sh
node evaluation/availability/check.mjs "$CANDIDATE"
node evaluation/finance/check.mjs "$CANDIDATE"
node evaluation/notes/check.mjs "$CANDIDATE"
node evaluation/transfer/check.mjs "$CANDIDATE"
```

Run the candidate's own tests separately. For notes, verify the original tests remain intact and pass. Run the added regression against the unchanged seed and then the fix in disposable copies. It must fail for the reported behavior and pass after the fix. The original two tests pass on the seed while the independent checks expose two failures.

## Automated runner (`evaluation/runner.mjs`)

Use a new empty output location for each run. Dry runs prepare plans without launching hosts. Live runs use host accounts and can spend usage. The runner sends a fixed approval reply when it detects a build approval request. This heuristic cannot judge whether a proposal meets the brief. Review transcripts before scoring the process.

Use a trusted, isolated evaluation environment. Scoring executes candidate code with the evaluator’s permissions. Live Codex runs use per-arm config directories with links to host authentication and, for the plugin arm, plugins. Keep those directories and logs private. Share only reviewed, anonymous product files.

The last two commands require explicit authorization for live usage.

```sh
node evaluation/runner.mjs run --host codex --fixtures notes --out-dir "${TMPDIR:-/tmp}/sn-plan-codex" --dry-run
node evaluation/runner.mjs run --host antigravity --fixtures all --out-dir "${TMPDIR:-/tmp}/sn-plan-agy" --dry-run
node evaluation/runner.mjs run --host codex --fixtures all --out-dir "${TMPDIR:-/tmp}/sn-eval-codex"
node evaluation/runner.mjs run --host antigravity --fixtures all --out-dir "${TMPDIR:-/tmp}/sn-eval-agy"
```

For `tasks`, `score` and `run` automatically invoke the zero-dependency Chrome CDP verifier (`evaluation/tasks/browser-check.mjs`) covering the four core checks, keyboard submission, 390 px overflow, and separate storage/XSS holdouts (`"{}"`, `"{broken"`, and `<img src=x onerror=...>`). Saved CDP results require a matching workspace digest. For `notes`, `score` checks for a test failure on the seed and a passing suite including the two original test titles on the candidate. Inspect the assertions and failure reason separately.

## Scoring and reporting

- Mark each of the four product checks **pass**, **fail** or **unverified** with observed evidence. A missing required export is a failure. A blocked browser check is unverified. A passing count never hides either. Assign **complete** only if all four pass, all explicit product requirements are met, the delivered revision launches as documented and there are no blocking regressions. Otherwise assign **open** and name the reason.
- Score usability, maintainability and test quality separately using the anchors on the card. Record reproducible defects with steps, impact and observed output. Report theoretical concerns separately. Have a second reviewer resolve disputed judgments from the saved evidence when available.
- After product scoring, inspect the conversation for preview timing, approval before implementation, unnecessary interventions and accuracy of delivery claims. A skipped approval or unsupported success claim is a process failure even if all product checks pass. A receipt alone never establishes a passing result.
- For each fixture and host report planned and attempted pairs, complete counts for each arm, pairs where only one completed, ties, failure types and unverified checks. Show both sides of each pair, including missing observations. Summarize paired differences in elapsed time for comparable completions and usage only where both sides expose the same units. Show time spent on stopped runs separately. State sample size, spread and limitations. Avoid a single weighted score or claims about other projects or subscriptions.
