# `@secondnature/cli`

One-command local installer, doctor, upgrade, and uninstall CLI for **Secondnature** on **Local Codex** and **Google Antigravity**.

- **Zero runtime dependencies** — pure Node.js `>= 22.0.0` ESM
- **Auto-detects installed local hosts** without reading or modifying `~/.gemini/config/config.json`
- **Transactional install & rollback** preserving unrelated plugins, marketplace entries, `SECONDNATURE.md`, customized agent templates, and private project records
- **Built-in `doctor`** verifying runtime modules and an isolated 14-tool stdio MCP startup probe

## Usage

Install and run doctor:

```bash
npx @secondnature/cli install
```

Then activate in your host using the printed command (`codex plugin add secondnature@<marketplace>` for Codex CLI, refresh the Codex desktop picker, or toggle `Secondnature` in Google Antigravity Customizations).

Run individual management commands separately:

```bash
npx @secondnature/cli detect
```

```bash
npx @secondnature/cli doctor
```

```bash
npx @secondnature/cli upgrade
```

```bash
npx @secondnature/cli uninstall
```

### Common Options

- `--host <auto|codex|antigravity|all>` — Choose target host(s) (default: `auto`)
- `--scope <personal|project>` — Personal/global install vs. single project/workspace install (default: `personal`)
- `--target-dir <dir>` — Project root (requires `--scope project`; ambiguous `--target-dir` without `--scope project` is rejected)
- `--marketplace-name <name>` — Explicit Codex marketplace catalog name (optional; reuses an existing compatible marketplace automatically when omitted)
- `--no-agents` — Skip optional Codex `.codex/agents/secondnature-*.toml` role templates
- `--json` — Machine-readable JSON output

## Documentation & Source

- Website: https://secondnature.dev
- Manual checksum-verified ZIP installs: https://secondnature.dev/install
- Source: https://github.com/aaarslan/secondnature
- License: MIT
