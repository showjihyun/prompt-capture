# Installing the `capture-prompt` skill on another PC

This skill is **self-contained and portable** — 4 files, zero npm dependencies,
no changes to Claude Code itself. Installing = copying the folder into the target
machine's Claude skills directory.

## Prerequisites on the target PC

- **Claude Code CLI** installed, with `claude` on PATH.
- **Node.js** on PATH (`node --version` works; any recent version).
- Routing through `api.anthropic.com` or a custom `ANTHROPIC_BASE_URL`.
  (Does **not** work with Bedrock/Vertex — those ignore `ANTHROPIC_BASE_URL`.)

## Install

Copy this whole `capture-prompt/` folder to `~/.claude/skills/` on the target PC.

**Windows (PowerShell)** — e.g. from a USB/shared drive or after `git clone`:
```powershell
$dest = "$env:USERPROFILE\.claude\skills\capture-prompt"
New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
Copy-Item -Recurse -Force ".\capture-prompt" (Split-Path $dest)
```

**macOS / Linux (bash)**:
```bash
mkdir -p ~/.claude/skills
cp -R ./capture-prompt ~/.claude/skills/
```

That's it. The four files (`SKILL.md`, `capture.mjs`, `serve.mjs`, `view.mjs`)
must sit directly under `~/.claude/skills/capture-prompt/`.

## Verify

1. Start a Claude Code session in any project and type `/capture-prompt` — it
   should be listed/triggerable.
2. Or run the one-shot directly (no Claude session needed):
   ```bash
   node ~/.claude/skills/capture-prompt/capture.mjs "say hi"
   ```
   Expect `api-capture/…-_v1_messages.json` + `.md` in the current directory and a
   `✓ Captured …` line. (This makes one small real API call.)

## Notes

- **Output location** is always `<current working directory>/api-capture/`. The
  scripts auto-write a `.gitignore` (`*`) there so captures (full system prompt,
  your `CLAUDE.md`, conversation text) are never committed. Auth tokens are not
  captured — only the request body, not headers.
- **Custom endpoint / corporate gateway**: works automatically (the proxy follows
  the machine's existing `ANTHROPIC_BASE_URL`). Force a target with
  `CAPTURE_UPSTREAM=host[:port]`.
- **`claude` not on PATH** (or named differently): set `CLAUDE_BIN`, e.g.
  `CLAUDE_BIN=/full/path/to/claude node ~/.claude/skills/capture-prompt/capture.mjs "hi"`.
- **Port 8788 in use**: pass `--port <n>` (and use the same port in the
  `ANTHROPIC_BASE_URL` you set for continuous mode).
- **`jq` recipes** in `SKILL.md` are optional conveniences; the skill itself does
  not require `jq`.

## Optional: wire the `claude-cap` always-on launcher

`claude-cap` runs `claude` with capture turned ON for that session only (safe —
your plain `claude` is untouched). Add a shortcut once:

**Windows (PowerShell)** — add to your `$PROFILE`:
```powershell
function claude-cap { & "$env:USERPROFILE\.claude\skills\capture-prompt\claude-cap.ps1" @args }
```
(Open the profile with `notepad $PROFILE`; create it if missing. Reload with `. $PROFILE`.)

**macOS / Linux (bash/zsh)** — add to `~/.bashrc` / `~/.zshrc`:
```bash
alias claude-cap='bash ~/.claude/skills/capture-prompt/claude-cap.sh'
```

Then:
```
claude-cap            # captured interactive session
claude-cap -p "hi"    # captured one-shot
claude-cap status     # ON/OFF?
claude-cap stop       # turn capture OFF
```
Captures land in `./api-capture/requests.{jsonl,md}` of the directory you launch from.

## Optional: project-scoped install

To ship it with a specific repo instead of per-user, copy the folder to
`<repo>/.claude/skills/capture-prompt/` — Claude Code also discovers
project-level skills there.
