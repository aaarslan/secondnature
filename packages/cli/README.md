# `@secondnature/cli`

One-command local installer, doctor, upgrade, and uninstall CLI for **Secondnature** on **Local Codex** and **Google Antigravity**.

- **Zero runtime dependencies** — pure Node.js `>= 22.0.0` ESM
- **Auto-detects installed local hosts** without reading or modifying `~/.gemini/config/config.json`
- **Transactional install & rollback** preserving unrelated plugins, marketplace entries, `SECONDNATURE.md`, customized agent templates, and private project records
- **Built-in `doctor`** verifying runtime modules and an isolated 14-tool stdio MCP startup probe

## Usage

```bash
npx @secondnature/cli install
npx @secondnature/cli doctor
npx @secondnature/cli upgrade
npx @secondnature/cli uninstall
npx @secondnature/cli detect
```

### Common Options

- `--host <auto|codex|antigravity|all>` — Choose target host(s) (default: `auto`)
- `--scope <personal|project>` — Personal/global install vs. single project/workspace install (default: `personal`)
- `--target-dir <dir>` — Project root when using `--scope project`
- `--marketplace-name <name>` — Custom Codex marketplace catalog name (default: `secondnature`)
- `--no-agents` — Skip optional Codex `.codex/agents/secondnature-*.toml` role templates
- `--json` — Machine-readable JSON output

## Documentation & Source

- Website: https://secondnature.dev
- Manual checksum-verified ZIP installs: https://secondnature.dev/install
- Source: https://github.com/aaarslan/secondnature
- License: MIT
