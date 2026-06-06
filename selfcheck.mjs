#!/usr/bin/env node
// selfcheck.mjs — offline integration test for the capture pipeline.
// Spins up a mock "upstream", runs serve.mjs against it, sends a synthetic
// request, and asserts the request/response/markdown outputs. No real API call,
// no cost. Exit 0 = pass, 1 = fail.
//
//   node ~/.claude/skills/capture-prompt/selfcheck.mjs

import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL = dirname(fileURLToPath(import.meta.url))
const checks = []
const ok = (name, cond, detail = '') => { checks.push({ name, cond: !!cond, detail }); process.stdout.write(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}\n`) }

const freePort = () =>
  new Promise(res => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const post = (port, path, body) =>
  new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json' } }, x => {
      const c = []; x.on('data', d => c.push(d)); x.on('end', () => res({ status: x.statusCode, body: Buffer.concat(c).toString() }))
    })
    r.on('error', rej); if (body) r.write(body); r.end()
  })

const main = async () => {
  const out = mkdtempSync(join(tmpdir(), 'capture-selfcheck-'))
  const SSE = 'event: message_start\ndata: {"type":"message_start"}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
  // 1) mock upstream
  const mock = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(SSE) })
  const mockPort = await freePort()
  await new Promise(r => mock.listen(mockPort, '127.0.0.1', r))
  const proxyPort = await freePort()

  // 2) run serve.mjs against the mock
  const serve = spawn(process.execPath, [join(SKILL, 'serve.mjs'), '--port', String(proxyPort), '--out', out], {
    env: { ...process.env, CAPTURE_UPSTREAM: `http://127.0.0.1:${mockPort}` },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  await sleep(1000)

  // 3) synthetic main request — includes a ``` fence in content to test fence safety
  const reqBody = JSON.stringify({
    model: 'claude-test',
    system: [{ type: 'text', text: 'You are a test agent.', cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: 'here is code: ```js\nconst x=1\n``` end' }],
    tools: [{ name: 'Read' }, { name: 'Bash' }, { name: 'Grep' }],
  })
  const r1 = await post(proxyPort, '/v1/messages?beta=true', reqBody)

  // 4) graceful stop via control endpoint
  await sleep(300)
  const stop = await post(proxyPort, '/__capture_control/stop', '')
  await sleep(600)

  // 5) assertions
  const jsonlPath = join(out, 'requests.jsonl')
  const mdPath = join(out, 'requests.md')
  const respPath = join(out, 'responses.jsonl')
  const giPath = join(out, '.gitignore')

  ok('forward returns upstream 200', r1.status === 200)
  ok('upstream SSE piped back to client', r1.body.includes('message_stop'))
  ok('control-stop endpoint responds', stop.status === 200, stop.body)
  ok('.gitignore auto-written', existsSync(giPath) && readFileSync(giPath, 'utf8').trim() === '*')

  let entry = null
  if (existsSync(jsonlPath)) {
    const lines = readFileSync(jsonlPath, 'utf8').split('\n').filter(Boolean)
    ok('requests.jsonl has 1 line', lines.length === 1, `got ${lines.length}`)
    try { entry = JSON.parse(lines[0]) } catch {}
    ok('jsonl line is valid JSON', !!entry)
    ok('classified as main turn 1', entry && entry.kind === 'main' && entry.turn === 1, entry ? `kind=${entry.kind} turn=${entry.turn}` : '')
    ok('request body captured (system/tools)', entry && Array.isArray(entry.request.system) && entry.request.tools.length === 3)
  } else ok('requests.jsonl exists', false)

  if (existsSync(mdPath)) {
    const md = readFileSync(mdPath, 'utf8')
    ok('markdown has TURN header', /TURN 1/.test(md))
    ok('markdown fence is backtick-safe', md.includes('````'), 'expected a >=4 backtick fence around ``` content')
    ok('markdown preserved the fenced content', md.includes('const x=1'))
  } else ok('requests.md exists', false)

  if (existsSync(respPath)) {
    const rl = readFileSync(respPath, 'utf8').split('\n').filter(Boolean)
    let r = null; try { r = JSON.parse(rl[0]) } catch {}
    ok('responses.jsonl has the response', rl.length === 1 && r && r.sse.includes('message_stop'), r ? `seq=${r.seq} status=${r.status}` : '')
    ok('response keyed to request seq', r && entry && r.seq === entry.seq)
  } else ok('responses.jsonl exists', false)

  ok('marker removed after stop', !existsSync(join(SKILL, `.run-${proxyPort}.dir`)))

  // cleanup
  try { serve.kill() } catch {}
  mock.close()
  rmSync(out, { recursive: true, force: true })

  const failed = checks.filter(c => !c.cond).length
  process.stdout.write(`\n${failed ? failed + ' FAILED' : 'ALL ' + checks.length + ' PASSED'}\n`)
  process.exit(failed ? 1 : 0)
}

main().catch(e => { process.stderr.write(`selfcheck error: ${e.stack || e}\n`); process.exit(1) })
