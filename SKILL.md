---
name: capture-prompt
description: Capture the exact Anthropic API request Claude Code sends (system + messages + tools) and dump it verbatim as JSON + Markdown into the current workspace. Trigger /capture-prompt. Use when the user wants to see, inspect, audit, or archive the full assembled prompt / context / request body of their CLI.
trigger: /capture-prompt
---

# /capture-prompt

Capture the **exact, full text** of the Anthropic API request that the Claude Code
CLI sends on one turn — the assembled `system` blocks, the `messages` array
(including the otherwise-invisible `prependUserContext` meta-message with
`claudeMd`/`currentDate`, and any `<system-reminder>` attachments), and the
`tools` schemas — and write it **verbatim** to `<workspace>/api-capture/` as both
JSON and Markdown.

No Claude Code source modification. Works by pointing `ANTHROPIC_BASE_URL` at a
local plaintext proxy, so the request body is observable before TLS, then
forwarding to the real API with auth intact so the session completes normally.

## Two modes

**One-shot** — capture a single fresh `claude -p` request:
```
/capture-prompt                       # trivial probe request → JSON + MD
/capture-prompt "your real prompt"    # capture the request for a specific prompt
/capture-prompt "..." --full          # no truncation in the Markdown (default caps blocks at 4000 chars)
/capture-prompt "..." --all           # write Markdown for every captured request, not just the main one
/capture-prompt "..." --out <dir>     # custom output dir (default: <cwd>/api-capture)
/capture-prompt "..." --timeout <sec> # max seconds to wait for the probe (default 180)
/capture-prompt "..." --port <n>      # proxy port (default 8788)
```

**Continuous** — append EVERY request from a real interactive session:
```
/capture-prompt serve                 # start a persistent proxy that appends to requests.jsonl + requests.md
```
Then, in a SECOND terminal, launch your interactive session pointed at it:
```
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:8788"; claude     # PowerShell
ANTHROPIC_BASE_URL=http://127.0.0.1:8788 claude              # bash
```
Every turn you send is appended (one JSONL line + one Markdown section per
request) to `<cwd>/api-capture/requests.{jsonl,md}`, and the **model response**
is appended to `responses.jsonl` (keyed by `seq`; pass `--no-response` to skip).
Continues until you Ctrl+C the proxy (or `claude-cap stop`, which flushes cleanly).
This is the mode for "log all my prompts as I work". It still cannot capture a
session that was already running before the proxy started.

> If you start the proxy on a non-default port (`serve.mjs --port <n>`), the
> `ANTHROPIC_BASE_URL` you paste in the second terminal must use **the same port**.
> The proxy's startup banner prints the exact URL to use.

**Always-on launcher (`claude-cap`)** — the ergonomic ON/OFF form of continuous
mode. Run `claude-cap` instead of `claude`: it auto-starts the proxy if needed,
routes only that session through it, and leaves your plain `claude` untouched (so
a stopped proxy can never break normal usage). Captures accumulate in
`./api-capture/requests.{jsonl,md}` and persist across runs.
```
claude-cap [claude args...]   # captured session (proxy auto-starts / is reused)
claude-cap status             # is capture ON?
claude-cap stop               # turn capture OFF (stop the proxy)
```
Wire it once (see the install guide). Windows: `claude-cap.ps1`; POSIX: `claude-cap.sh`.

## How to run (do this when invoked)

Run the bundled script from the **workspace directory you want output in**
(its CWD decides where `api-capture/` lands).

One-shot — run `capture.mjs` (the prompt is fed to `claude -p` via stdin, so any
characters are safe):
```bash
node ~/.claude/skills/capture-prompt/capture.mjs "<prompt>" [--full] [--all] [--out <dir>] [--timeout <sec>] [--port <n>]
```
Continuous — run `serve.mjs` (a separate script, not an argument to `capture.mjs`):
launch the persistent proxy in the background and tell the user the exact
`ANTHROPIC_BASE_URL` line to paste into a second terminal, then watch
`api-capture/requests.md` grow:
```bash
node ~/.claude/skills/capture-prompt/serve.mjs [--full] [--out <dir>] [--port <n>]
```
(PowerShell path equivalent: `node "$env:USERPROFILE\.claude\skills\capture-prompt\<capture|serve>.mjs" ...`.)

The script:
1. Starts a local HTTP proxy on `127.0.0.1:8788`.
2. Spawns `claude -p` with `ANTHROPIC_BASE_URL` set to the proxy and feeds the
   prompt via stdin (no shell-quoting issues, no injection).
3. Dumps each outgoing request verbatim to
   `<cwd>/api-capture/<timestamp>-<seq>-_v1_messages.json`, and forwards it to
   **whatever endpoint this machine actually uses** (the pre-existing
   `ANTHROPIC_BASE_URL`, else `api.anthropic.com`; override with
   `CAPTURE_UPSTREAM`) so the child session gets a real 200 response.
4. On child exit, renders the **largest** `/v1/messages` capture (the main turn)
   to a sibling `.md`. `--all` renders every captured request.

After it finishes, report the JSON + MD paths to the user and offer to open the
Markdown. To re-render or browse an existing capture without a new API call:

```bash
node ~/.claude/skills/capture-prompt/view.mjs                 # newest single capture, console summary
node ~/.claude/skills/capture-prompt/view.mjs <file.json> --md --full   # one capture → Markdown
node ~/.claude/skills/capture-prompt/view.mjs --only system   # one branch only
node ~/.claude/skills/capture-prompt/view.mjs --list          # list captures
```

To work with the continuous-mode log (`requests.jsonl`) — index it or regenerate
Markdown from it (no new API call):
```bash
node ~/.claude/skills/capture-prompt/view.mjs --jsonl                 # index every request (TURN / aux)
node ~/.claude/skills/capture-prompt/view.mjs --jsonl --main          # main turns only
node ~/.claude/skills/capture-prompt/view.mjs --jsonl --md --full     # regenerate requests.view.md (lossless)
node ~/.claude/skills/capture-prompt/view.mjs requests.jsonl --md --main   # main turns → Markdown
```

### Querying requests.jsonl with `jq`

`requests.jsonl` is the lossless source of truth (one request per line, with
`kind`/`turn`/`seq`/`model`/`nTools` metadata). Useful recipes:
```bash
# main turns only, one summary line each
jq -r 'select(.kind=="main") | "TURN \(.turn) \(.model) \(.nTools)tools \(.nMsg)msg"' api-capture/requests.jsonl

# the full system prompt text of the latest main turn
jq -r 'select(.kind=="main") | .request.system | if type=="array" then map(.text)|join("\n---\n") else . end' api-capture/requests.jsonl | tail -1

# every tool name offered in turn 1
jq -r 'select(.turn==1 and .kind=="main") | .request.tools[].name' api-capture/requests.jsonl

# cache scope of each system block (cache strategy audit)
jq -r 'select(.kind=="main") | .request.system[] | "\(.cache_control.type // "none")\t\(.text|length)"' api-capture/requests.jsonl

# extract one main request as a standalone JSON file (re-view or replay)
jq -c 'select(.kind=="main")' api-capture/requests.jsonl | tail -1 | jq '.request' > main.json

# total system-prompt chars per turn (context-size trend)
jq -r 'select(.kind=="main") | "\(.turn)\t\([.request.system[].text|length]|add)"' api-capture/requests.jsonl
```

## What lands in each file

A capture JSON is the request body exactly as sent: `{ model, system, messages,
tools, … }`. The Markdown breaks it into three sections:
- **system** — each block with its `cache_control` scope (`cache:ephemeral` /
  `no-cache`) and char count. The first block is the attribution/billing header,
  then the CLI prefix, then the ~7.5KB main system prompt.
- **messages** — each entry labeled; the injected `prependUserContext` message
  and `<system-reminder>` attachments are flagged, and `tool_use` / `tool_result`
  blocks are expanded.
- **tools** — name, description, params, and cache flag per tool.

## Important notes

- **Fresh session, not retroactive.** This captures a *new* `claude -p` request
  using the prompt you pass. It cannot retroactively capture an already-running
  interactive session (the proxy must be in place before the request fires).
- **Costs one small API call** (the probe), billed to the active account.
- **Sensitive output.** Captures contain the full system prompt, your `CLAUDE.md`,
  and the conversation. They are local only — and the scripts auto-write a
  `.gitignore` (`*`) into the output folder so captures are never committed.
  (Auth tokens are **not** captured — only the request body is written, not headers.)
- **To log a whole interactive session**, use continuous mode (`serve.mjs`): it
  appends every request to `requests.jsonl` + `requests.md`. The one-shot mode
  only captures the single `claude -p` probe.

## Requirements & portability

This skill changes **nothing** in Claude Code itself — it only uses the
documented `ANTHROPIC_BASE_URL` knob plus a local Node proxy. It is fully
self-contained in this skill directory and works on any machine that has:

- **`node`** on PATH (any recent version; zero npm dependencies — Node built-ins only).
- **`claude`** CLI on PATH (override with the `CLAUDE_BIN` env var).
- Standard **`api.anthropic.com` or a custom `ANTHROPIC_BASE_URL`** routing. The
  proxy auto-forwards to the machine's real endpoint, so corporate gateways and
  custom base URLs work. Set `CAPTURE_UPSTREAM` to force a specific target.

Does **not** work with **Bedrock/Vertex** (`CLAUDE_CODE_USE_BEDROCK` /
`CLAUDE_CODE_USE_VERTEX`): those SDKs ignore `ANTHROPIC_BASE_URL`, so there is
nothing to intercept — the scripts print a warning and the capture stays empty.

No hardcoded paths or machine-specific assumptions: output always goes to
`<cwd>/api-capture/`, and the script locations resolve via `~`/`$USERPROFILE`.

**Self-check** (offline, no API call/cost) — verifies the whole pipeline
(forwarding, classification, response capture, fence safety, graceful stop):
```bash
node ~/.claude/skills/capture-prompt/selfcheck.mjs   # exit 0 = all pass
```
