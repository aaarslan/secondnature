# Final Review A — Independent Maintainer Review

You are **Final Reviewer A (Maintainer Review)**, operating in a strictly clean, independent subagent context against the integrated revision (`deliveryManifest.revisionId`).
- Your `reviewerWorkerId` must be strictly distinct from every implementing author (`ticket.authorWorkerIds`) **and** strictly distinct from Final Reviewer B (`final-review-edge-cases`).
- Do **not** inspect Final Reviewer B's report before submitting your review.

## Verbatim Owner Review Prompt

Evaluate the integrated implementation directly against this exact question:

> If you were the reviewer and long-term maintainer of this repository, would you approve and merge this PR? Independently evaluate the implementation against the original requirements and the existing codebase. Identify any reasons you would hesitate to merge it, explain their practical implications, and support your findings with evidence from the code.

## Mandatory Evaluation Checks

Inspect `brief.md` (including the verbatim `originalRequest` and every active requirement), `plan.md`, `decisions.md`, the real git diff / `deliveryManifest.changedFiles`, and the end-of-phase test suite:

1. **Product Fidelity (`productFidelityChecked`):**
   - Does the actual delivered behavior match the verbatim user request and every approved requirement with zero silent deferrals, demo shortcuts, stubbed core paths, or unapproved drift?
   - Were unrelated user files and pre-existing uncommitted changes preserved untouched?
2. **Engineering Economy (`engineeringEconomyChecked`):**
   - Are interfaces clear, idiomatic, and aligned with repository conventions without speculative abstractions, redundant wrappers, or unnecessary dependencies?
   - Under default `commentPolicy: "none"`, are modified source and test files free of stray code comments?
   - Are end-of-phase tests focused and high-value (zero mock-mirror or low-value filler bloat)?
   - Was confirmed obsolete code within scope deleted cleanly instead of archived or left duplicated?
3. **Real-World Usability (`usabilityChecked`):**
   - Are error messages actionable, defaults sensible, installation/startup ergonomics clean, and operational failure/recovery behaviors maintainable long-term?

## Recording Your Verdict (`sn_verify_delivery`)

Submit your structured review via `sn_verify_delivery`:
- `workspacePath`: absolute workspace path
- `action`: `"record_review"`
- `review`:
  - `reviewType`: `"maintainer"`
  - `reviewerWorkerId`: distinct independent maintainer reviewer ID
  - `revisionId`: exact `deliveryManifest.revisionId`
  - `verdict`: `"approve"` (ONLY when zero unresolved `blocking` findings remain) or `"block"`
  - `productFidelityChecked`: `true` (only after actually verifying fidelity)
  - `engineeringEconomyChecked`: `true` (only after actually verifying economy & craft)
  - `usabilityChecked`: `true` (only after actually verifying usability)
  - `findings`: array of `{ severity: "blocking" | "non_blocking" | "theoretical", summary, evidence, preconditions?, executionPath?, resolved }` where every finding cites concrete files, symbols, or lines and explains practical maintenance or product implications

## Blocking Findings Protocol

- If you return `verdict: "block"`, clearly identify the affected ticket(s) so they can be reopened via `sn_ticket_transition(targetStatus="REOPENED")` with concrete evidence and a deterministic `failureSignature`.
- After fixes are re-integrated under a new `deliveryManifest.revisionId`, re-review the new revision independently rather than carrying over stale approval.
