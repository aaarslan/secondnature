# Secondnature

Build professional software with the AI coding assistant you already use.

Secondnature is a free, open-source plugin in design. A person brings an idea to **one conversation in one host**. Secondnature takes responsibility for research, engineering judgment, independent planning, design, implementation, integration, testing and refinement. The user makes consequential choices and approves what gets built. They never have to route work between assistants or buy a second subscription.

Start with the [product requirements](PRODUCT.md), [approved architecture](ARCHITECTURE.md) and [working agreements](AGENTS.md). This is a clean restart using a **native host workflow plus a thin TypeScript local state and gatekeeper layer (`secondnature-core`)**, distributed as a forkable open-source local package first. There is no installable build here yet.

## Host decisions

First-party documentation reviewed **15 December 2026**. Both targets have a documented path for native packaging, delegated work and visual feedback in one host. Neither has been tested with this design.

### 1. Codex first

Design the complete experience for **local Codex in the ChatGPT desktop app**. [Plugins](https://learn.chatgpt.com/docs/plugins) can supply skills and tools. [Skills can request delegation](https://learn.chatgpt.com/docs/agent-configuration/subagents), and workers can return summaries. The [desktop browser](https://learn.chatgpt.com/docs/browser) can show local web previews and collect visual feedback. For native apps, verify the actual platform UI separately.

Evaluate Codex CLI separately for the same requirements. A terminal needs a real visual review path for UI work. Do not infer local workspace access or [local approval controls](https://learn.chatgpt.com/docs/agent-approvals-security) from plugin availability in hosted ChatGPT.

**Distribution affects architecture.** OpenAI currently excludes packages with [bundled lifecycle hooks](https://developers.openai.com/plugins/build/plugins) from its public directory. [Local MCP submissions](https://developers.openai.com/plugins/deploy/desktop-only) require partner approval. Secondnature prioritizes an independently installable, forkable open-source local distribution first so safeguards are never stripped for directory eligibility; public listing will be evaluated separately later.

### 2. Google Antigravity App

Include the local App as a secondary target. [Native plugins](https://antigravity.google/docs/plugins/) can bundle specialist agents. [Subagents](https://antigravity.google/docs/subagents/) can start with fresh context. Google documents [guided questions](https://antigravity.google/docs/commands/grill-me/), [reviewable plans](https://antigravity.google/docs/implementation-plan/), [interactive HTML previews](https://antigravity.google/docs/commands/generative-ui/) and [browser testing](https://antigravity.google/docs/browser/). Verify that a plugin can coordinate these features under the user's permissions and account. The CLI lacks the App's interactive widgets.

Use [Gemini models within Antigravity](https://antigravity.google/docs/models/) where available. Google is [replacing Gemini CLI](https://geminicli.com/) and [directs consumer accounts to Antigravity](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals). The Gemini Apps documentation covers [custom Gems](https://support.google.com/gemini/answer/15146780?hl=en) and [remote code execution](https://support.google.com/gemini/answer/18789153?hl=en). It does not establish a native plugin path for running our specialist workers against a local repository. Keep Gemini Apps and Gemini CLI off the target list.

### Host boundaries and verification gates

Secondnature draws a clean line between host responsibilities and plugin responsibilities:

- **Host-owned:** OS file and command sandboxing, tool approval prompts, subagent execution and account-level usage or spending limits ([OpenAI allowances](https://learn.chatgpt.com/docs/pricing), [Google quotas and overages](https://antigravity.google/docs/plans/)). Plugins cannot hard-cap host token consumption directly, and token spend is not treated as a hard blocker to delivering polished software.
- **Secondnature-owned:** Preserving verbatim user intent and preventing drift, compact durable project state, revision-bound approvals, structural limits (concurrency, delegation depth, max correction attempts, workspace storage bloat), independent planning/QA/review discipline and evidence tied to the delivered revision.

Before claiming host support, test the actual installed distribution package to verify clean subagent delegation, planner and reviewer independence, revision-bound approval before implementation, interactive visual previews and running-app inspection, structural stop behavior and clean resume without repeating completed actions.

## Current status

Product requirements, host boundaries and the [lean architecture](ARCHITECTURE.md) are aligned and approved. Ready to start building (`secondnature-core` and the local Codex host verification spike).

[MIT license](LICENSE)
