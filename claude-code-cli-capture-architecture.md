# capture-prompt — Architecture & Operation

How the `capture-prompt` skill captures the **exact Anthropic API request** that
the Claude Code CLI sends, with **zero changes to Claude Code itself**.

---

## 1. Core idea

Claude Code reads the env var **`ANTHROPIC_BASE_URL`** to decide where to send API
requests (`src/services/api/client.ts`, `filesApi.ts`). If we point it at a local
**plaintext HTTP** proxy, the request body — the fully assembled `system`,
`messages`, and `tools` — arrives at the proxy **before TLS**, fully readable. The
proxy dumps it verbatim, then forwards it over real HTTPS to the actual endpoint
with all headers (auth) intact, so the CLI session completes normally.

```
   ┌─────────────┐   plain HTTP (readable)   ┌──────────┐   HTTPS (auth intact)   ┌────────────────┐
   │ claude CLI  │ ───────────────────────▶ │  proxy   │ ──────────────────────▶ │ api.anthropic… │
   │ (-p or TUI) │  ANTHROPIC_BASE_URL=     │ (node)   │   forwardHeaders()      │  or gateway     │
   └─────────────┘   http://127.0.0.1:8788  └────┬─────┘ ◀────────────────────── └────────────────┘
                                                  │  dump body verbatim
                                                  ▼
                                       <cwd>/api-capture/*.json | requests.jsonl + .md
```

No Claude Code source is read or modified. The only dependencies are **`node`** and
the **`claude`** CLI on PATH.

---

## 2. Components

```
~/.claude/skills/capture-prompt/
├── SKILL.md                              # skill definition (/capture-prompt), usage, jq recipes
├── capture.mjs                           # ONE-SHOT: proxy + spawn `claude -p` + JSON/MD
├── serve.mjs                             # CONTINUOUS: persistent proxy, appends requests.jsonl + .md
├── view.mjs                              # VIEWER: render a capture or requests.jsonl → console/Markdown
├── claude-code-cli-capture.md            # install guide
└── claude-code-cli-capture-architecture.md  # this document
```

| File | Role | Output |
|------|------|--------|
| `capture.mjs` | Fire one fresh `claude -p` request and capture it | `<ts>-<seq>-_v1_messages.json` + `.md` |
| `serve.mjs` | Long-running proxy; log every request of an interactive session | `requests.jsonl` (lossless) + `requests.md` (readable) |
| `view.mjs` | Re-render/inspect captures without a new API call | `.md` / `.view.md`, console index |

---

## 3. Mode A — one-shot (`capture.mjs`)

```
1. resolveUpstream()        → decide real endpoint (pre-existing ANTHROPIC_BASE_URL │ CAPTURE_UPSTREAM │ api.anthropic.com)
2. mkdir api-capture/ + write .gitignore '*'   (captures are sensitive → never commit)
3. http.createServer on 127.0.0.1:PORT
4. spawn `claude -p`  (prompt via STDIN, env ANTHROPIC_BASE_URL=proxy)
        ├─ win32 : shell string  "claude" -p     (resolves .cmd/.exe)
        └─ posix : shell:false   claude ['-p']    (no DEP0190, no injection)
5. per request: buffer body → write <ts>-<seq>-<endpoint>.json → forward to upstream → pipe response back
6. on child exit: pick LARGEST /v1/messages capture → render Markdown  (--all = render every capture)
7. exit; print JSON + MD paths
```

A single `claude -p` turn typically produces **2 requests**: a small auxiliary call
(title/quota, few tools) and the **main** request (~200 KB, 49 tools). `capture.mjs`
renders the largest as the main turn.

---

## 4. Mode B — continuous (`serve.mjs`)

A persistent proxy. You start it, then launch your **own interactive `claude`** in a
second terminal pointed at it. Every request is **appended**:

```
per request on /v1/messages:
   parse body
   kind = url.includes('count_tokens') ? 'aux' : classify(body)   # tools≥3 OR system≥2000 chars
   if kind=='main': turn += 1
   append → requests.jsonl   {ts, seq, url, kind, turn, model, nTools, nMsg, request:{…}}   (one line, lossless)
   append → requests.md      main → "# ═══ TURN N ═══"  |  aux → collapsed <details>…</details>
   forward → upstream, pipe response back
```

- **`requests.jsonl`** = the source of truth: one JSON object per line, full request
  body plus metadata. Queryable with `jq`, replayable, no truncation.
- **`requests.md`** = human view: main turns are prominent headers, auxiliary calls
  are collapsed so the log stays readable.

> Cannot capture a session that was already running — the proxy must exist before
> the request fires. Start `serve.mjs`, *then* the second terminal.

---

## 5. What gets captured — the three branches

The captured body is the request exactly as sent. The viewer/renderers split it:

- **`system`** — array of blocks, each with its `cache_control` scope. In a real
  capture: `block 0` attribution/billing header (`no-cache`), `block 1` CLI prefix
  (`cache:ephemeral`), `block 2` the ~7.5 KB main system prompt (`cache:ephemeral`).
- **`messages`** — the renderers label the otherwise-invisible pieces:
  - the injected **`prependUserContext`** meta-message (your `claudeMd` / `currentDate`),
  - `<system-reminder>` attachments,
  - `tool_use` / `tool_result` blocks (expanded).
- **`tools`** — every tool name/description/params/cache flag (~49 tools).

This is the value of the skill: the `system`/`tools` branches and the injected
context message are **not** stored in Claude Code's transcript — they are rebuilt
per request and only visible on the wire. The proxy is what makes them observable.

---

## 6. Output formats

| File | Format | Lossless? | Use |
|------|--------|-----------|-----|
| `<ts>-<seq>-_v1_messages.json` | pretty JSON, one request | yes | one-shot source of truth |
| `<ts>-<seq>-….response.txt` | raw SSE | yes | one-shot model response (`--no-response` to skip) |
| `requests.jsonl` | JSON Lines, one request/line + metadata | yes | continuous log, `jq` analysis |
| `responses.jsonl` | JSON Lines, `{seq, ts, status, sse}` | yes | continuous model responses, joined by `seq` |
| `*.md` / `requests.md` / `requests.view.md` | Markdown | no (4000-char block cap unless `--full`) | reading, sharing |

Markdown code fences are backtick-safe (the fence grows past any ``` run in the
captured content). The proxy also serves a localhost-only control endpoint
`POST /__capture_control/stop` (used by `claude-cap stop`) for a clean,
flush-guaranteed shutdown, and writes a `.run-<port>.dir` marker so the launcher
knows where a running proxy logs. Verify the whole pipeline offline with
`node selfcheck.mjs`.

**JSONL line schema** (`serve.mjs`):
```json
{ "ts": "...", "seq": 2, "url": "/v1/messages?beta=true",
  "kind": "main", "turn": 1, "model": "claude-opus-4-8",
  "nTools": 49, "nMsg": 2, "request": { "model": "...", "system": [...], "messages": [...], "tools": [...] } }
```

---

## 7. Key design properties

- **No source modification** — uses only the documented `ANTHROPIC_BASE_URL` knob.
- **Portable** — no hardcoded paths; output is `<cwd>/api-capture/`; scripts found
  via `~`/`$USERPROFILE`. `resolveUpstream()` follows the machine's real endpoint
  (default, corporate gateway, or custom base URL); override with `CAPTURE_UPSTREAM`.
- **Safe forwarding** — `forwardHeaders()` strips hop-by-hop headers + `content-length`
  (Node recomputes from the buffered body) and `accept-encoding` (CLI gets identity).
  `Host` carries the port for non-standard upstreams.
- **No injection** — the prompt is passed to `claude -p` via **stdin**, never the
  command line, so quotes/`;`/backticks are inert.
- **Privacy** — only the request **body** is written, never headers, so auth tokens
  are not persisted. A `.gitignore` (`*`) is auto-written into the output folder.
- **Robust startup** — `EADDRINUSE` and missing-`claude` errors are reported clearly;
  the one-shot has a `--timeout` (default 180 s) with a hard kill.

## 8. Limitations

- **Not retroactive** — only sessions started *after* the proxy, pointed at it.
- **Bedrock / Vertex** (`CLAUDE_CODE_USE_BEDROCK` / `_VERTEX`) ignore
  `ANTHROPIC_BASE_URL` → nothing to intercept; scripts print a warning.
- **One turn ≠ one request** — auxiliary calls (title/quota/count_tokens) are
  logged too; `kind`/`turn` separate the main turns. `count_tokens` never bumps the
  turn counter.
- **Markdown truncates** at 4000 chars/block unless `--full`; the JSON/JSONL is the
  lossless record.
- **Cost** — one-shot makes one real (small) API call; continuous forwards your real
  traffic (negligible localhost hop).
