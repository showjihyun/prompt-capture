#!/usr/bin/env node
// capture.mjs — self-contained capture of Claude Code's outgoing Anthropic API
// request, dumped verbatim to JSON + Markdown in the current workspace.
//
// How it works (no Claude Code source modification):
//   1. Starts a local HTTP proxy on 127.0.0.1:<port>.
//   2. Spawns `claude -p "<prompt>"` with ANTHROPIC_BASE_URL pointing at it, so
//      the request body (system + messages + tools) arrives here in plaintext.
//   3. Dumps every request verbatim to JSON, forwards it to the real HTTPS API
//      (headers/auth intact) so the child session completes normally.
//   4. When the child exits, renders the main request to Markdown.
//
// Output → <cwd>/api-capture/<timestamp>-<seq>-<endpoint>.json (+ .md for main)
//
// Usage:
//   node capture.mjs "your prompt here"
//   node capture.mjs "..." --out <dir> --port 8788 --full --all
//   CLAUDE_BIN=claude  (override the CLI binary; default "claude")

import http from 'node:http'
import https from 'node:https'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

// ---- args ----
const argv = process.argv.slice(2)
const flag = n => argv.includes(n)
const valOf = (n, d) => {
  const i = argv.indexOf(n)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d
}
const FULL = flag('--full')
const ALL = flag('--all')
const NO_RESPONSE = flag('--no-response') // capture model responses (.response.txt) by default
const PORT = Number(valOf('--port', process.env.CAPTURE_PORT || 8788))
// Forward to whatever endpoint THIS machine really uses, so the capture works on
// any setup (default api.anthropic.com, a corporate gateway, a custom base URL).
// Order: explicit override → the user's pre-existing ANTHROPIC_BASE_URL → default.
function resolveUpstream(raw, trusted = false) {
  let v = raw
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
    'WARNING: Bedrock/Vertex mode detected — those SDKs ignore ANTHROPIC_BASE_URL, so this proxy will NOT intercept. Capture will be empty.\n',
  )
}
const HOST_HEADER =
  UPSTREAM.port && ![80, 443].includes(UPSTREAM.port)
    ? `${UPSTREAM.hostname}:${UPSTREAM.port}`
    : UPSTREAM.hostname
// Strip hop-by-hop headers (RFC 7230 §6.1) and content-length/accept-encoding so
// Node recomputes length from the buffered body and the CLI gets identity encoding.
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length', 'accept-encoding']
function forwardHeaders(reqHeaders) {
  const h = { ...reqHeaders, host: HOST_HEADER }
  for (const k of HOP_BY_HOP) delete h[k]
  return h
}
const TIMEOUT_MS = Number(valOf('--timeout', 180)) * 1000
const OUT_DIR = valOf('--out', join(process.cwd(), 'api-capture'))
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude'
// Single-pass positional parse: skip flags and the values of value-taking flags,
// take the first remaining bareword as the prompt (robust to value collisions).
const VALUE_FLAGS = new Set(['--out', '--port', '--timeout'])
let PROMPT = ''
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    if (VALUE_FLAGS.has(argv[i])) i++
    continue
  }
  PROMPT = argv[i]
  break
}
if (!PROMPT) PROMPT = 'Reply with exactly one word: ok'

mkdirSync(OUT_DIR, { recursive: true })
// Captures hold the full system prompt, your CLAUDE.md, file contents and
// env-injected context — never let them be committed. Self-ignore the folder.
writeFile(join(OUT_DIR, '.gitignore'), '*\n').catch(() => {})
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')
let seq = 0
const captured = [] // { file, size, endpoint }
const writes = [] // in-flight async capture writes — awaited before rendering

// ---- proxy server ----
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const n = String(++seq).padStart(3, '0')
    const endpoint = (req.url || '/').split('?')[0].replace(/[^a-zA-Z0-9]+/g, '_')
    let captureFile = null // base .json path → sibling .response.txt for the response
    if (body.length) {
      let pretty = body.toString('utf8')
      try {
        pretty = JSON.stringify(JSON.parse(pretty), null, 2)
      } catch {}
      captureFile = join(OUT_DIR, `${stamp()}-${n}-${endpoint}.json`)
      writes.push(writeFile(captureFile, pretty).catch(() => {})) // non-blocking
      captured.push({ file: captureFile, size: body.length, endpoint })
      process.stdout.write(`  [capture ${n}] ${req.method} ${req.url} (${body.length} bytes)\n`)
    }
    // forward to the real API, auth headers intact; drop hop-by-hop + recompute length
    const headers = forwardHeaders(req.headers)
    const mod = UPSTREAM.isHttps ? https : http
    const up = mod.request(
      { hostname: UPSTREAM.hostname, port: UPSTREAM.port, path: req.url, method: req.method, headers },
      upRes => {
        res.writeHead(upRes.statusCode || 502, upRes.headers)
        // Tap the model response while piping it back → sibling .response.txt
        const respChunks = !NO_RESPONSE && captureFile ? [] : null
        if (respChunks) upRes.on('data', c => respChunks.push(c))
        upRes.on('end', () => {
          if (respChunks)
            writes.push(writeFile(captureFile.replace(/\.json$/, '.response.txt'), Buffer.concat(respChunks)).catch(() => {}))
        })
        upRes.pipe(res)
      },
    )
    up.on('error', err => {
      if (!res.headersSent) res.writeHead(502)
      res.end(`proxy upstream error: ${err.message}`)
    })
    if (body.length) up.write(body)
    up.end()
  })
})

// ---- Markdown renderer (verbatim, full request) ----
function toMarkdown(req, name) {
  const mdLimit = 4000
  const mt = s => {
    s = String(s ?? '')
    return FULL || s.length <= mdLimit ? s : s.slice(0, mdLimit) + `\n… [+${s.length - mdLimit} chars; re-run with --full]`
  }
  const fence = (s, lang = '') => {
    const body = mt(s)
    const longest = (body.match(/`+/g) || []).reduce((m, x) => Math.max(m, x.length), 0)
    const bar = '`'.repeat(Math.max(3, longest + 1))
    return bar + lang + '\n' + body + '\n' + bar
  }
  const out = [`# API request capture — \`${name}\``, '']
  const params = Object.entries(req)
    .filter(([k]) => !['system', 'messages', 'tools'].includes(k))
    .map(([k, v]) => `- **${k}**: \`${typeof v === 'object' ? JSON.stringify(v) : v}\``)
  if (params.length) out.push('## Parameters', ...params, '')

  out.push('## system', '')
  const sys = req.system
  if (typeof sys === 'string') out.push(fence(sys))
  else if (Array.isArray(sys)) {
    out.push(`_${sys.length} block(s)_`, '')
    sys.forEach((b, i) => {
      const scope = b.cache_control ? `cache:${b.cache_control.type}` : 'no-cache'
      out.push(`### block ${i} · \`${scope}\` · ${(b.text || '').length} chars`, fence(b.text ?? JSON.stringify(b, null, 2)), '')
    })
  } else out.push('_(none)_', '')

  out.push('## messages', '')
  const msgs = req.messages || []
  out.push(`_${msgs.length} message(s)_`, '')
  const label = m => {
    const t = typeof m.content === 'string' ? m.content
      : Array.isArray(m.content) ? (m.content.find(b => b.type === 'text')?.text || '') : ''
    if (t.includes("As you answer the user's questions, you can use the following context"))
      return ' — _injected context (prependUserContext: claudeMd/currentDate/…)_'
    if (t.trimStart().startsWith('<system-reminder>')) return ' — _system-reminder attachment_'
    return ''
  }
  const block = b => {
    switch (b.type) {
      case 'text': return ['**text:**', fence(b.text)]
      case 'tool_use': return [`**tool_use** \`${b.name}\` _(id=${b.id})_`, fence(JSON.stringify(b.input, null, 2), 'json')]
      case 'tool_result': {
        const c = typeof b.content === 'string' ? b.content
          : Array.isArray(b.content) ? b.content.map(x => x.text ?? `[${x.type}]`).join('\n') : JSON.stringify(b.content, null, 2)
        return [`**tool_result** _(for=${b.tool_use_id}${b.is_error ? ', is_error' : ''})_`, fence(c)]
      }
      case 'image': return [`**image** \`${b.source?.media_type || ''}\` (${b.source?.data?.length || 0} b64 chars)`]
      case 'document': return [`**document** \`${b.source?.media_type || b.source?.type || ''}\``]
      default: return [`**${b.type}:**`, fence(JSON.stringify(b, null, 2), 'json')]
    }
  }
  msgs.forEach((m, i) => {
    out.push(`### [${i}] ${m.role}${label(m)}`)
    if (typeof m.content === 'string') out.push(fence(m.content))
    else if (Array.isArray(m.content)) m.content.forEach(b => out.push(...block(b)))
    out.push('')
  })

  out.push('## tools', '')
  const tools = req.tools || []
  out.push(`_${tools.length} tool(s)_`, '')
  tools.forEach(t => {
    const props = t.input_schema?.properties ? Object.keys(t.input_schema.properties) : []
    const flags = [t.cache_control && 'cache', t.type && `type=${t.type}`].filter(Boolean).join(', ')
    out.push(`### \`${t.name || '(server tool)'}\`${flags ? ` · ${flags}` : ''}`)
    if (t.description) out.push(fence(t.description))
    out.push(`**params:** ${props.map(p => `\`${p}\``).join(', ') || '(none)'}`, '')
  })
  return out.join('\n')
}

async function renderMarkdownFor(jsonFile) {
  const req = JSON.parse(await readFile(jsonFile, 'utf8'))
  const md = toMarkdown(req, jsonFile.split(/[\\/]/).pop())
  const mdFile = jsonFile.replace(/\.json$/, '') + '.md'
  await writeFile(mdFile, md)
  return mdFile
}

// ---- run ----
server.on('error', err => {
  if (err.code === 'EADDRINUSE')
    process.stderr.write(`Port ${PORT} is already in use (another proxy running?). Use --port <n>.\n`)
  else process.stderr.write(`Proxy server error: ${err.message}\n`)
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`Capture proxy on http://127.0.0.1:${PORT} → ${UPSTREAM.label}\n`)
  process.stdout.write(`Spawning: ${CLAUDE_BIN} -p  (prompt via stdin)\n`)
  // Prompt goes via stdin; the command line carries no user data, so neither
  // form can inject. Windows uses a shell string (resolves .cmd/.exe via PATHEXT);
  // POSIX uses shell:false (no DEP0190 warning, direct exec).
  const childEnv = { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}` }
  const child =
    process.platform === 'win32'
      ? spawn(`"${CLAUDE_BIN}" -p`, { shell: true, stdio: ['pipe', 'inherit', 'inherit'], env: childEnv })
      : spawn(CLAUDE_BIN, ['-p'], { stdio: ['pipe', 'inherit', 'inherit'], env: childEnv })
  child.on('error', err => {
    process.stderr.write(`Failed to launch '${CLAUDE_BIN}': ${err.message}\nIs the claude CLI on PATH? Override with CLAUDE_BIN.\n`)
    process.exit(1)
  })
  child.stdin.on('error', () => {}) // ignore EPIPE if child exits early
  child.stdin.write(PROMPT)
  child.stdin.end()

  const killTimer = setTimeout(() => {
    process.stderr.write(`\nTimeout (${TIMEOUT_MS / 1000}s) — killing child.\n`)
    child.kill('SIGKILL')
    setTimeout(() => process.exit(1), 2000)
  }, TIMEOUT_MS)

  child.on('exit', code => {
    clearTimeout(killTimer)
    server.close(async () => {
      await Promise.all(writes) // ensure async capture writes have flushed
      const reqs = captured.filter(c => c.endpoint.includes('messages')).sort((a, b) => b.size - a.size)
      if (!reqs.length) {
        process.stdout.write(`\nNo /v1/messages request captured (claude exit ${code}). JSON files: ${captured.length}\n`)
        process.exit(1)
      }
      const targets = ALL ? reqs : [reqs[0]]
      const mds = await Promise.all(targets.map(r => renderMarkdownFor(r.file)))
      process.stdout.write(`\n✓ Captured ${captured.length} request(s) → ${OUT_DIR}\n`)
      process.stdout.write(`  Main request: ${reqs[0].file.split(/[\\/]/).pop()} (${reqs[0].size} bytes)\n`)
      mds.forEach(m => process.stdout.write(`  Markdown:     ${m.split(/[\\/]/).pop()}\n`))
      process.stdout.write(`  Full paths under: ${OUT_DIR}\n`)
      process.exit(0)
    })
  })
})
