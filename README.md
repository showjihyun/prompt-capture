# capture-prompt

A [Claude Code](https://claude.com/claude-code) **skill** that captures the
*exact, full* Anthropic API request the Claude Code CLI sends on a turn — the
assembled `system` blocks, the `messages` array (including the otherwise-invisible
`prependUserContext` meta-message with `claudeMd`/`currentDate` and any
`<system-reminder>` attachments), and the `tools` schemas — and writes it
**verbatim** to `<workspace>/api-capture/` as JSON + Markdown.

It modifies **nothing** in Claude Code. It points `ANTHROPIC_BASE_URL` at a local
plaintext proxy so the request body is observable before TLS, then forwards to the
real API with auth intact so your session completes normally. Zero npm
dependencies — Node built-ins only.

> **Auth tokens are never captured** — only the request *body* is written, never
> headers. Captures are local-only and the scripts auto-write a `.gitignore` (`*`)
> into the output folder so they can't be committed by accident.

---

## Install

The skill lives at `~/.claude/skills/capture-prompt/` (`%USERPROFILE%\.claude\skills\capture-prompt\` on Windows).

### One-liner

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/showjihyun/prompt-capture/main/install.sh | bash
```

**Windows (PowerShell)**
```powershell
irm https://raw.githubusercontent.com/showjihyun/prompt-capture/main/install.ps1 | iex
```

### Manual

```bash
git clone https://github.com/showjihyun/prompt-capture.git \
  ~/.claude/skills/capture-prompt
```

That's all the skill itself needs. Restart Claude Code (or reload skills) and
`/capture-prompt` is available.

The installers additionally wire the optional **`claude-cap`** launcher onto your
PATH (`~/.local/bin` on POSIX, `~/.claude/bin` on Windows) and print the line to
add to your shell profile if that directory isn't already on PATH.

### Requirements

- **`node`** on PATH (any recent version).
- **`claude`** CLI on PATH (override with the `CLAUDE_BIN` env var).
- Standard `api.anthropic.com` or a custom `ANTHROPIC_BASE_URL` (corporate gateways
  work — the proxy auto-forwards to the machine's real endpoint; set `CAPTURE_UPSTREAM`
  to force a target).
- **Not** supported on Bedrock/Vertex (`CLAUDE_CODE_USE_BEDROCK` / `CLAUDE_CODE_USE_VERTEX`):
  those SDKs ignore `ANTHROPIC_BASE_URL`, so there is nothing to intercept.

---

## Usage

### As a skill (inside Claude Code)

```
/capture-prompt                       # trivial probe request → JSON + MD
/capture-prompt "your real prompt"    # capture the request for a specific prompt
/capture-prompt "..." --full          # no truncation in the Markdown
/capture-prompt "..." --all           # render Markdown for every captured request
/capture-prompt serve                 # persistent proxy: append EVERY request from a live session
```

### Direct (any shell)

One-shot — capture a single fresh `claude -p` request:
```bash
node ~/.claude/skills/capture-prompt/capture.mjs "<prompt>" [--full] [--all] [--out <dir>] [--timeout <sec>] [--port <n>]
```

Continuous — log every request from a real interactive session. Start the proxy,
then in a **second** terminal point `claude` at it:
```bash
node ~/.claude/skills/capture-prompt/serve.mjs [--full] [--out <dir>] [--port <n>]
# second terminal:
ANTHROPIC_BASE_URL=http://127.0.0.1:8788 claude            # bash
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:8788"; claude    # PowerShell
```

### `claude-cap` — the ergonomic ON/OFF launcher

Run `claude-cap` instead of `claude`: it auto-starts the proxy if needed, routes
only that session through it, and leaves your plain `claude` untouched (a stopped
proxy can never break normal usage).
```bash
claude-cap [claude args...]   # captured session (proxy auto-starts / is reused)
claude-cap status             # is capture ON?
claude-cap stop               # turn capture OFF (flush + stop the proxy)
```
Captures accumulate in `./api-capture/requests.{jsonl,md}` and persist across runs.

### Re-view / query without a new API call

```bash
node ~/.claude/skills/capture-prompt/view.mjs            # newest capture, console summary
node ~/.claude/skills/capture-prompt/view.mjs --jsonl --md --full   # regenerate Markdown from the live log
```

`requests.jsonl` is the lossless source of truth (one request per line). Example
`jq` recipes are in [`SKILL.md`](SKILL.md).

### Self-check (offline, no API call/cost)

```bash
node ~/.claude/skills/capture-prompt/selfcheck.mjs   # exit 0 = all pass
```

---

## What lands in each file

A capture JSON is the request body exactly as sent: `{ model, system, messages, tools, … }`.
The Markdown breaks it into three sections:

- **system** — each block with its `cache_control` scope and char count (attribution
  header → CLI prefix → main system prompt).
- **messages** — each entry labeled; the injected `prependUserContext` message and
  `<system-reminder>` attachments are flagged; `tool_use`/`tool_result` expanded.
- **tools** — name, description, params, and cache flag per tool.

---

## Files

| File | Purpose |
|------|---------|
| `SKILL.md` | The skill definition (full reference). |
| `capture.mjs` | One-shot capture of a single `claude -p` request. |
| `serve.mjs` | Persistent proxy for continuous session logging. |
| `view.mjs` | Re-render / index existing captures (no API call). |
| `selfcheck.mjs` | Offline pipeline verification. |
| `claude-cap.sh` / `claude-cap.ps1` | ON/OFF launcher (POSIX / Windows). |
| `install.sh` / `install.ps1` | Installers. |
| `claude-code-cli-capture*.md` | Architecture / background notes. |

## Uninstall

```bash
rm -rf ~/.claude/skills/capture-prompt ~/.local/bin/claude-cap   # POSIX
```
```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\.claude\skills\capture-prompt", "$env:USERPROFILE\.claude\bin\claude-cap.*"   # Windows
```

## License

[MIT](LICENSE)
