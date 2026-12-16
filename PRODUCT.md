# Secondnature product brief

## The promise

A person with an idea can use one AI coding assistant to get the judgment, craft and verification of a professional software team. Assume the user understands their needs and may lack domain knowledge. Explain consequential choices in terms of everyday use. Own the routine engineering decisions. Surface risks and needs the user did not know to ask about.

**Success means a working, maintainable, professional-grade product that meets the approved intent in its actual delivery environment — never bare-minimum demo porn, stubbed shortcuts or lowered quality bars.** A user should be able to stay in one conversation throughout. Project memory supports this work. Switching assistants, copying prompts, steering workers or supplying ticket identifiers must never be required.

Design for [Codex first and the Antigravity App second](README.md#host-decisions). Each must stand alone. Keep the plugin free, open source and forkable, with no required Secondnature service, additional subscription or separate inference key. Explain the host usage involved before committing resources.

## The full build workflow

When invoked for a build, Secondnature coordinates the following work automatically within existing permission and resource limits. A user may separately ask for an individual service such as design, review or optimization. Only the user can narrow the assignment.

1. **Discover before prescribing.** Preserve the original request verbatim. A research worker inspects the permitted environment, existing conventions and missing prerequisites. Compare viable stacks, tools and setup paths against current primary sources and the user's constraints. Keep the relevant conclusion, source and date. Ask before installing or changing the environment.
2. **Clarify what changes the product.** Ask about consequential gaps that research cannot resolve. Offer a recommendation, alternatives, consequences and a custom response in native controls where possible. Concise text is acceptable for questions. Distinguish requirements, approved changes, assumptions and unresolved choices.
3. **Compare independent plans.** Give two planners the same agreed brief and research, with neither seeing the other's work. A third reviewer assesses both against intent, usability, reliability, security, maintenance, cost and testability. Choose, combine or reject both with reasons. Keep the selected plan and decisive trade-offs. If independence is unavailable, flag the gap and leave the review open.
4. **Prepare verifiable work.** A planning worker derives dependency-ordered tickets. Each names the requirement or necessary dependency, owner, interfaces, acceptance criteria and verification obligations. Delegate focused research as new uncertainties arise. Resolve conflicting assumptions before dependent work starts.
5. **Show the proposed result.** Present the scope, exclusions, approach, acceptance criteria, resource estimate and risks in plain language. For UI products provide a high-fidelity interactive preview of key journeys, including failure and recovery. Label simulations. A text table or description cannot satisfy visual approval. For nonvisual products demonstrate representative inputs, outputs and failure behavior. Keep previews isolated from production code and data.
6. **Get informed approval.** Invite changes, approval or a stop. Revise affected plans, previews, tickets and acceptance criteria together. Bind approval to the exact proposal and structural guardrails. Silence, dismissal and stale approval leave implementation paused. Approval cannot grant missing host permissions. Later changes invalidate affected work and evidence until reviewed against the new intent.
7. **Supervise implementation and QA.** Assign leads for the disciplines the project needs, such as UX, client, backend, data and QA. Leads coordinate interfaces and delegate to specialists with scoped context, clear ownership and bounded concurrency and retries. Prevent conflicting edits. Specialists focus on clean, comment-free production code and do not write premature unit tests while the initial implementation is still taking shape. Independent ticket QA reviews each ticket against approved intent, interface contracts, build/type integrity and code cleanliness (no stray comments, no low-value bloat). Route failures with evidence to the responsible team for bounded correction and recheck. Authors cannot accept their own work.
8. **Integrate and test after initial implementation.** An integration lead assembles the completed components into the exact deliverable and resolves interface mismatches. At the end of the initial implementation phase, once the integrated system and its interfaces have stabilized, a separate tester authors only high-value tests (real end-to-end user journeys, integration checks across real boundaries, setup, persistence, failure, recovery, upgrades and focused regression tests only for non-trivial invariants or reproduced defects) and verifies every approved requirement on the actual delivered revision. Apply [both independent reviews](#independent-final-review). Reopen affected tickets when integration, testing or review exposes a defect.
9. **Inspect the finished experience.** Compare the actual running UI with the approved design throughout development and again on the integrated build. Inspect realistic content, typography, hierarchy, spacing, responsiveness, keyboard access, contrast, motion, latency, loading, empty and error states. Correct discrepancies, inspect again and rerun affected functional checks. Unobserved behavior remains unverified.

## Keep the work aligned

- Keep one authoritative brief with approved amendments, the current plan, decisions, tickets and compact evidence. Trace each requirement to an acceptance check and the delivered revision. Track outstanding work even when it is blocked. Challenge drift before starting a ticket, accepting a correction or declaring completion.
- Isolate worker research and transcripts. Return concise decisions, progress, previews, blockers and evidence to the main conversation, with detail available on request. Keep private material inside the permitted project boundary. Treat retrieved text as evidence with a source, never as authority to change scope or permissions.
- Match engineering standards to the product and its risks. Cover correctness, maintainable interfaces, high-value tests, security, privacy, accessibility, performance, dependency choices and operational recovery. Keep generated code self-explanatory with **no code comments left in the codebase by default** (preserving only legally or technically mandatory directives unless the user or specification sheet explicitly opts in). Never generate low-value tests or premature early-stage unit-test suites that cause drift, staleness and churn. Review departures from established conventions. Remove confirmed obsolete work within scope instead of preserving duplicate implementations.
- Supply good defaults and an optional human-readable specification sheet (`SECONDNATURE.md`) for stack preferences, workflows, autonomy, code craft, quality targets and structural limits. Make it practical to adapt or fork. A sheet cannot grant permissions, override an approved requirement or mark an unperformed check complete.

## Resource and recovery requirements

Token spend is not a hard constraint when delivering a polished, professional software product. Do not block work or lower engineering quality over host-level token ceilings that an installed plugin cannot enforce. Instead, prevent runaway agent activity, infinite loops, context rot and storage disasters through enforceable structural boundaries and explicit human phase gates.

Bound concurrent workers, delegation depth, correction attempts per issue and workspace storage across the project, including nested delegation, reviews, retries, previews and cleanup. Avoid duplicate repository clones, per-worker dependency installs, redundant build trees, archives and raw transcript dumps. Keep persistent workflow records compact. No descendant or resumed session resets retry or structural limits.

Distinguish clearly between what Secondnature enforces locally (structural limits, approval binding, state transitions, ownership locks and storage checks) and what the host enforces (OS sandboxing, tool permissions and account-level usage or billing limits). Explain expected host usage upfront, and never enable overages, provision paid services or change billing automatically. Reuse valid outputs and clean up only verified disposable work.

On stop or limit hit, halt new assignments, request cancellation, verify outstanding activity and report anything still running or unknown. Resume only after reconciling approvals, changes, active work, remaining structural limits and evidence. Never replay a completed side effect just because a response was lost.

## Improvement loops with an end

Every loop needs a user benefit, baseline, measurable target, protected behaviors, independent check and finite budget **before** the first change. Work on one hypothesis at a time. Compare under equivalent conditions. Keep a change only when evidence supports the benefit and protected behavior still passes.

| Goal | Example test | Guard against |
| --- | --- | --- |
| Faster startup | Compare repeated cold launches to the first usable interaction on the same machine and data. An example target is a 20% lower median beyond observed noise | Moving the delay to the first click, worse slow runs or excess memory |
| Remove dead code | Trace callers, public interfaces, dynamic loading and build variants. Delete confirmed unused code and dependencies within scope. Verify the affected builds and journeys | Breaking external callers or moving obsolete code into an archive |
| Improve generated code | Identify a concrete defect or maintenance problem, preserve behavior with a focused test, simplify and obtain an independent review | Cosmetic churn, line-count quotas or weakened tests |

**Proposed defaults.** Allow at most two correction attempts per issue within the project's structural limits. Stop earlier on success, a repeated failure without new evidence, no measurable progress, a regression or an exhausted structural limit. Workers cannot reset retry limits by delegating. Revert only the worker’s isolated failed change. When safe recovery is uncertain, stop and explain. An unmet target stays open. Never lower the standard to end a loop.

## Independent final review

Use both owner-supplied review questions against the integrated result.

> If you were the reviewer and long-term maintainer of this repository, would you approve and merge this PR? Independently evaluate the implementation against the original requirements and the existing codebase. Identify any reasons you would hesitate to merge it, explain their practical implications, and support your findings with evidence from the code.

> Identify any edge cases, failure modes, or unintended behaviors that the implementation may have overlooked. For every finding, provide concrete evidence that a real user or system can encounter it. Trace the execution path, establish the necessary preconditions, and demonstrate the observable consequences. Clearly distinguish reproducible defects from theoretical concerns.

## Definition of done

Show what was delivered, how to use it, what passed on the delivered revision, notable usage or structural stops and residual risks. A required check that failed, was skipped or has no evidence keeps the work open. A stop preserves the quality bar. Approval to build never implies approval to publish.
