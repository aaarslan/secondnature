# `@secondnature/cli`

Secondnature helps you plan, preview, build, and verify software in **Codex** or **Google Antigravity**. The installer runs locally. You use your existing AI account and its usual limits. You don't need a separate Secondnature account or API key.

## Choose your app

On Windows, use PowerShell and replace `npx` with `npx.cmd` in the examples below. On macOS or Linux, use your terminal.

Run `node --version`. If the command is missing or the version is below 22, [install Node.js](https://nodejs.org/en/download), reopen your terminal, and check again.

### I use ChatGPT

Open [Codex on your computer](https://developers.openai.com/codex/quickstart/), sign in with ChatGPT, and run the following in your terminal.

```sh
npx @secondnature/cli install --host codex
```

After the checks pass, refresh the plugin picker in the desktop app and enable **Secondnature**. In Codex CLI, run the printed `codex plugin add` command with your marketplace name.

### I use Google AI

Open [Google Antigravity](https://antigravity.google/download/) and sign in with your Google account. In your terminal, run the following.

```sh
npx @secondnature/cli install --host antigravity
```

After the checks pass, open [Customizations → Installed](https://antigravity.google/docs/plugins/) and make sure **Secondnature** is enabled.

## Try your first project

A passing `doctor` report confirms that the local plugin files and bundled stdio server passed their checks. It does not verify host runtime MCP tool approval settings (in Codex, mutating Secondnature tools prompt interactively and require `--approve-for-me` or explicit user `config.toml` tool approval in non-interactive runs). After enabling the plugin in your app, open an empty project folder and start a new chat.

> Use Secondnature to build a personal task board. Let me add tasks, mark them done and keep them after I refresh. Show me a preview before you write project code.

Review the preview, request changes, or approve the plan. After the build, check the delivery receipt for test results and anything still open.

For a smaller command-line diagnostic, try this in another empty folder.

> Use Secondnature to build a tiny CLI calculator in Node.js with add and multiply commands. Pause at the preview and approval gate before writing code.

## Diagnose or manage an installation

Run one command at a time. Without `--host`, the CLI automatically selects hosts and may target **both** apps. Use `--host codex` or `--host antigravity` to limit the command to one app.

```sh
npx @secondnature/cli detect
```

```sh
npx @secondnature/cli install
```

```sh
npx @secondnature/cli doctor
```

```sh
npx @secondnature/cli upgrade
```

```sh
npx @secondnature/cli uninstall
```

If a check fails, read the reported issue and [recovery instructions](https://secondnature.dev/install#maintenance) before continuing. Recheck the same host and scope. Project commands need the project path, including for diagnosis and removal.

```sh
npx @secondnature/cli doctor --host codex --scope project --target-dir "/path/to/my project"
```

### Options

- `--host auto|codex|antigravity|all` selects the apps to manage. The default is `auto`.
- `--scope personal|project` sets the installation location. The default is `personal`.
- `--target-dir <dir>` selects a project root and requires `--scope project`.
- `--marketplace-name <name>` selects a Codex catalog. The installer reuses a compatible existing catalog by default.
- `--no-agents` skips the optional Codex role templates.
- `--json` prints a machine-readable report.

The CLI has no runtime dependencies. The bundled server runs a local startup check covering all 14 tools. Installation and removal preserve unrelated plugins, marketplace entries, Google settings, `SECONDNATURE.md`, and private project records.

[Website](https://secondnature.dev) · [Manual ZIP installation](https://secondnature.dev/install) · [Source](https://github.com/aaarslan/secondnature) · [MIT license](LICENSE)
