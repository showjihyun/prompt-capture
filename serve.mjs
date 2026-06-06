#!/usr/bin/env node
// serve.mjs — persistent capture proxy. Run it, then launch your interactive
// `claude` session in another terminal pointed at it: EVERY outgoing Anthropic
// API request is appended, verbatim, to a JSONL log and a readable Markdown log
// in the workspace. Stays up until Ctrl+C.
//
// Terminal 1:  node ~/.claude/skills/capture-prompt/serve.mjs
// Terminal 2:  $env:ANTHROPIC_BASE_URL="http://127.0.0.1:8788"; claude
//
// Output (default <cwd>/api-capture/):
//   requests.jsonl  — one line per request: {ts, seq, url, request:{system,messages,tools,…}}
//   requests.md     — one appended section per request, rendered for reading
//
// NOTE: cannot capture an already-running session — start this BEFORE `claude`.

import http from 'node:http'
import https from 'node:https'
import { mkdirSync, createWriteStream } from 'node:fs'
import { writeFile, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL_DIR = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const valOf = (n, d) => {
  const i = argv.indexOf(n)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d
}
const FULL = argv.includes('--full')
const NO_RESPONSE = argv.includes('--no-response') // capture model responses by default
const PORT = Number(valOf('--port', process.env.CAPTURE_PORT || 8788))
// Forward to whatever endpoint this machine really uses (default, gateway, or a
// custom base URL) so the skill is portable. Override with CAPTURE_UPSTREAM.
function resolveUpstream(raw, trusted = false) {
  let v = raw
  // auto-detected base URLs that point at a proxy get rewritten to avoid loops;
  // an explicit CAPTURE_UPSTREAM (trusted) is honored as-is (e.g. for testing).
  if (!v || (!trusted && /127\.0\.0\.1|localhost/.test(v))) v = 'https://api.anthropic.com'
  let u
  try {
    u = new URL(v.includes('://') ? v : `https://${v}`)
  } catch {
    u = new URL('https://api.anthropic.com')
  }
  const isHttps = u.protocol !== 'http:'
  return { isHttps, hostname: u.hostname, port: u.port ? Number(u.port) : isHttps ? 443 : 80, label: u.host }
}
const UPSTREAM = process.env.CAPTURE_UPSTREAM
  ? resolveUpstream(process.env.CAPTURE_UPSTREAM, true)
  : resolveUpstream(process.env.ANTHROPIC_BASE_URL)
if (process.env.CLAUDE_CODE_USE_BEDROCK || process.env.CLAUDE_CODE_USE_VERTEX) {
  process.stderr.write(
    'WARNING: Bedrock/Vertex mode detected — those SDKs ignore ANTHROPIC_BASE_URL, so this proxy will NOT intercept.\n',
  )
}
const HOST_HEADER =
  UPSTREAM.port && ![80, 443].includes(UPSTREAM.port)
    ? `${UPSTREAM.hostname}:${UPSTREAM.port}`
    : UPSTREAM.hostname
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length', 'accept-encoding']
function forwardHeaders(reqHeaders) {
  const h = { ...reqHeaders, host: HOST_HEADER }
  for (const k of HOP_BY_HOP) delete h[k]
  return h
}
const OUT_DIR = valOf('--out', join(process.cwd(), 'api-capture'))
mkdirSync(OUT_DIR, { recursive: true })
// captures hold full prompt/CLAUDE.md/file contents — never commit them (async, fire-and-forget)
writeFile(join(OUT_DIR, '.gitignore'), '*\n').catch(() => {})
const JSONL = join(OUT_DIR, 'requests.jsonl')
const MD = join(OUT_DIR, 'requests.md')
const RESPONSES = join(OUT_DIR, 'responses.jsonl')
// Append-mode write streams: write() is non-blocking (buffers + flushes via the
// libuv threadpool, never blocks the event loop) and ordered, so JSONL lines and
// MD sections never tear under concurrent requests.
const jsonlStream = createWriteStream(JSONL, { flags: 'a' })
const mdStream = createWriteStream(MD, { flags: 'a' })
const respStream = NO_RESPONSE ? null : createWriteStream(RESPONSES, { flags: 'a' })
jsonlStream.on('error', e => process.stderr.write(`jsonl write error: ${e.message}\n`))
mdStream.on('error', e => process.stderr.write(`md write error: ${e.message}\n`))
respStream?.on('error', e => process.stderr.write(`responses write error: ${e.message}\n`))

// Runtime marker so the launcher knows where THIS proxy logs (avoids silently
// reusing a proxy bound to a different directory). Plain text = absolute OUT_DIR.
const MARKER = join(SKILL_DIR, `.run-${PORT}.dir`)
writeFile(MARKER, OUT_DIR).catch(() => {})
const clearMarker = () => rm(MARKER, { force: true }).catch(() => {})

let seq = 0
let turn = 0

// ---- compact Markdown section per request ----
function mdSection(req, meta) {
  const lim = 4000
  const mt = s => {
    s = String(s ?? '')
    return FULL || s.length <= lim ? s : s.slice(0, lim) + `\n… [+${s.length - lim} chars]`
  }
  const fence = (s, lang = '') => {
    const body = mt(s)
    // backtick-safe: use a fence longer than any backtick run in the content
    const longest = (body.match(/`+/g) || []).reduce((m, x) => Math.max(m, x.length), 0)
    const bar = '`'.repeat(Math.max(3, longest + 1))
    return bar + lang + '\n' + body + '\n' + bar
  }
  const o = []
  if (meta.kind === 'main') {
    o.push(
      `\n\n`,
      `# ═══════════════ TURN ${meta.turn} ═══════════════`,
      `_#${meta.seq} · ${meta.ts} · \`${meta.url}\` · ${meta.model} · ${meta.nTools} tools_`,
    )
  } else {
    // auxiliary calls (title generation, quota, count_tokens): collapse them
    o.push(
      `\n\n`,
      `<details>`,
      `<summary>↳ aux #${meta.seq} · ${meta.ts} · ${meta.model} · ${meta.nTools} tools · ${meta.nMsg} msg</summary>\n`,
    )
  }
  const params = Object.entries(req)
    .filter(([k]) => !['system', 'messages', 'tools'].includes(k))
    .map(([k, v]) => `\`${k}=${typeof v === 'object' ? JSON.stringify(v) : v}\``)
  if (params.length) o.push(params.join(' '))

  o.push('\n### system')
  const sys = req.system
  if (typeof sys === 'string') o.push(fence(sys))
  else if (Array.isArray(sys))
    sys.forEach((b, i) => {
      const scope = b.cache_control ? `cache:${b.cache_control.type}` : 'no-cache'
      o.push(`**block ${i}** · \`${scope}\` · ${(b.text || '').length} chars`, fence(b.text ?? JSON.stringify(b)))
    })

  o.push('\n### messages')
  ;(req.messages || []).forEach((m, i) => {
    const t = typeof m.content === 'string' ? m.content
      : Array.isArray(m.content) ? (m.content.find(b => b.type === 'text')?.text || '') : ''
    let tag = ''
    if (t.includes("As you answer the user's questions, you can use the following context")) tag = ' — _injected context (prependUserContext)_'
    else if (t.trimStart().startsWith('<system-reminder>')) tag = ' — _system-reminder_'
    o.push(`**[${i}] ${m.role}**${tag}`)
    if (typeof m.content === 'string') o.push(fence(m.content))
    else if (Array.isArray(m.content))
      m.content.forEach(b => {
        if (b.type === 'text') o.push(fence(b.text))
        else if (b.type === 'tool_use') o.push(`tool_use \`${b.name}\``, fence(JSON.stringify(b.input, null, 2), 'json'))
        else if (b.type === 'tool_result') {
          const c = typeof b.content === 'string' ? b.content
            : Array.isArray(b.content) ? b.content.map(x => x.text ?? `[${x.type}]`).join('\n') : JSON.stringify(b.content)
          o.push(`tool_result _(for=${b.tool_use_id})_`, fence(c))
        } else o.push(`${b.type}`, fence(JSON.stringify(b)))
      })
  })

  o.push('\n### tools')
  o.push((req.tools || []).map(t => `\`${t.name || '(server)'}\``).join(' ') || '_(none)_')
  if (meta.kind !== 'main') o.push('\n</details>')
  return o.join('\n')
}

// A turn's MAIN request carries the full tool array + sizeable system prompt;
// title-generation / quota / count_tokens calls are tiny with few/no tools.
function classify(req) {
  const nTools = (req.tools || []).length
  const sysChars = Array.isArray(req.system)
    ? req.system.reduce((a, b) => a + (b.text || '').length, 0)
    : (req.system || '').length
  return nTools >= 3 || sysChars >= 2000 ? 'main' : 'aux'
}

// Graceful shutdown: flush all append streams + remove the runtime marker.
function shutdown(code) {
  const streams = [jsonlStream, mdStream, respStream].filter(Boolean)
  let pending = streams.length
  const done = () => { if (--pending <= 0) clearMarker().finally(() => process.exit(code)) }
  streams.forEach(s => s.end(done))
  setTimeout(() => process.exit(code), 2000) // safety net
}

const server = http.createServer((req, res) => {
  // Local control endpoint: lets `claude-cap stop` flush cleanly (no data loss).
  if (req.url === '/__capture_control/stop') {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('stopping')
    process.stdout.write('\nStop requested — flushing logs…\n')
    shutdown(0)
    return
  }
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    let entry = null // {seq, ts} when this request was logged → key for its response
    if (body.length && (req.url || '').includes('/v1/messages')) {
      const ts = new Date().toISOString()
      const n = ++seq
      entry = { seq: n, ts }
      try {
        const parsed = JSON.parse(body.toString('utf8'))
        // count_tokens carries the full tool array + system but is NOT a turn —
        // never let it bump the turn counter or render as a TURN section.
        const kind = (req.url || '').includes('count_tokens') ? 'aux' : classify(parsed)
        if (kind === 'main') turn += 1
        const meta = {
          ts,
          seq: n,
          url: req.url,
          kind,
          turn,
          model: parsed.model,
          nTools: (parsed.tools || []).length,
          nMsg: (parsed.messages || []).length,
        }
        jsonlStream.write(JSON.stringify({ ...meta, request: parsed }) + '\n')
        mdStream.write(mdSection(parsed, meta))
        process.stdout.write(
          `  ${kind === 'main' ? `TURN ${turn}` : '  ↳ aux'} [#${n}] ${parsed.model} — ` +
            `system=${Array.isArray(parsed.system) ? parsed.system.length : 1}blk ` +
            `messages=${meta.nMsg} tools=${meta.nTools}\n`,
        )
      } catch {
        jsonlStream.write(JSON.stringify({ ts, seq: n, url: req.url, raw: body.toString('utf8') }) + '\n')
        process.stdout.write(`  [#${n}] ${ts} ${req.url} — non-JSON (${body.length} bytes)\n`)
      }
    }
    const headers = forwardHeaders(req.headers)
    const mod = UPSTREAM.isHttps ? https : http
    const up = mod.request({ hostname: UPSTREAM.hostname, port: UPSTREAM.port, path: req.url, method: req.method, headers }, upRes => {
      res.writeHead(upRes.statusCode || 502, upRes.headers)
      // Tap the response (model output) while piping it back, then append it.
      const respChunks = respStream && entry ? [] : null
      if (respChunks) upRes.on('data', c => respChunks.push(c))
      upRes.on('end', () => {
        if (respChunks)
          respStream.write(JSON.stringify({ seq: entry.seq, ts: entry.ts, status: upRes.statusCode, sse: Buffer.concat(respChunks).toString('utf8') }) + '\n')
      })
      upRes.pipe(res)
    })
    up.on('error', err => {
      if (!res.headersSent) res.writeHead(502)
      res.end(`proxy upstream error: ${err.message}`)
    })
    if (body.length) up.write(body)
    up.end()
  })
})

server.on('error', err => {
  if (err.code === 'EADDRINUSE')
    process.stderr.write(`Port ${PORT} is already in use (another proxy running?). Use --port <n>.\n`)
  else process.stderr.write(`Proxy server error: ${err.message}\n`)
  process.exit(1)
})
// Flush the append streams + remove the marker before exiting on Ctrl+C.
process.on('SIGINT', () => {
  process.stdout.write('\nStopping — flushing logs…\n')
  shutdown(0)
})
server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(
    `Persistent capture proxy on http://127.0.0.1:${PORT} → ${UPSTREAM.label}\n` +
      `Appending → ${JSONL}\n` +
      `         → ${MD}\n` +
      (respStream ? `         → ${RESPONSES}  (model responses; --no-response to skip)\n` : '') +
      `\nIn a SECOND terminal, start your session pointed here:\n` +
      `  PowerShell:  $env:ANTHROPIC_BASE_URL="http://127.0.0.1:${PORT}"; claude\n` +
      `  bash:        ANTHROPIC_BASE_URL=http://127.0.0.1:${PORT} claude\n\n` +
      `Every request from that session is appended below. Ctrl+C to stop.\n`,
  )
})
