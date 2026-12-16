# Working on Secondnature

These instructions govern work on Secondnature. The worker roles in [PRODUCT.md](PRODUCT.md) describe the software we are designing. They do not authorize launching workers in this repository.

## Stay aligned

- Start with the owner’s latest request, the [product requirements](PRODUCT.md), the [approved architecture](ARCHITECTURE.md) and [host decisions](README.md#host-decisions). Design and build the complete workflow for local Codex first. Evaluate the Antigravity App on its own merits. A user must be able to stay in one host.
- Preserve the full engineering mandate. Never silently remove or defer requirements, substitute a demo or minimum viable product, or redefine success around what is easiest to prove. A sample project illustrates behavior only. Before proposing a scope change, name the affected outcome, evidence, alternatives and consequences. Only the owner can approve the change.
- Sequence implementation by dependency and risk. Keep a clear path from every requirement to its implementation and verification. Resource constraints govern the work authorized now. If they prevent completion, preserve unmet requirements and report the specific gap.
- Treat the previous Secondnature repository, installed plugins and playground as separate user property. Leave them untouched. Carry over no implementation, architecture, ticket queue or saved data by default.
- Start in design mode. A review or proposal authorizes no edits. Begin implementation only on explicit assignment. Use judgment for reversible choices within scope. Ask only about consequential unresolved decisions or missing authority.

## Control cost and scope

- Use the current session. No extra agents, provider credentials, additional model calls, live host trials, paid services, background processes, CI, external messages or publication without explicit authorization. Never use a full application build as a feasibility test.
- Use focused local checks that can expose the real failure. Keep disposable fixtures and captured outputs under 10 MiB per task, excluding the normal toolchain cache and one necessary local build. Reuse it. Avoid clones, copied dependencies, repository snapshots and retained raw logs. Stop before large downloads, installs or uncertain costs.
- Preserve uncommitted and unrelated work. No staging, commits, remote changes, pushes, releases or history rewrites without explicit authorization. Delete obsolete code directly only when removal is in scope and evidence establishes it is unused and safe to remove. Never archive it as a substitute for deletion. Clean up only known disposable task-owned files.

## Deliver evidence

- Verify uncertain technical claims against current primary sources for the exact client, account and distribution method. Separate documented features from verified plugin behavior. For any claimed guarantee, identify who enforces it, how it can fail and how to detect that failure. A prompt alone cannot enforce a permission or budget.
- Once implementation is authorized, exercise consequential behavior early and inspect the actual delivered result. Distinguish proposals, simulations, observed results and open risks. A green build or an accepted ticket cannot substitute for integrated acceptance.
- Apply our own code craft rules when building Secondnature itself: leave **no comments in source code** (preserve only legally or technically mandatory directives), write **no low-value tests**, and defer automated test authoring to the **end of each initial implementation phase** with focused high-value integration and behavioral checks.
- Follow the [improvement rules](PRODUCT.md#improvement-loops-with-an-end). Never repeat a failing approach twice without new evidence, weaken checks or silently discard a requirement.
- Keep updates concise. Report material blockers, what changed, what passed and what remains unknown. On interruption, preserve only the last useful observation and next action in the session handoff. Stop when the assigned outcome is verified.
