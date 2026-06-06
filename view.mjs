#!/usr/bin/env node
// Viewer for capture files produced by capture.mjs / serve.mjs.
// Breaks one captured request into its three branches — system / messages /
// tools — and labels the things that are otherwise invisible: the injected
// prependUserContext meta-message, system-reminder attachments, tool_use /
// tool_result blocks, and per-block cache_control scopes. Also reads the
// serve.mjs requests.jsonl log (--jsonl) to index or regenerate Markdown.
//
// Usage:
//   node ~/.claude/skills/capture-prompt/view.mjs            # newest capture, summary
//   node ~/.claude/skills/capture-prompt/view.mjs <file>     # a specific capture (.json or .jsonl)
//   node ~/.claude/skills/capture-prompt/view.mjs --full     # no truncation
//   node ~/.claude/skills/capture-prompt/view.mjs --only system|messages|tools
//   node ~/.claude/skills/capture-prompt/view.mjs --list     # list captures
//   node ~/.claude/skills/capture-prompt/view.mjs --md [out.md]      # write Markdown (next to capture, or to a path)
//   node ~/.claude/skills/capture-prompt/view.mjs --jsonl [--main] [--md]  # index/regenerate from requests.jsonl

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const CAP_DIR = join(process.cwd(), 'api-capture')

// ---- args ----
const argv = process.argv.slice(2)
const flag = name => argv.includes(name)
const FULL = flag('--full')
const onlyIdx = argv.indexOf('--only')
const ONLY = onlyIdx >= 0 ? argv[onlyIdx + 1] : null
const mdIdx = argv.indexOf('--md')
const MD = mdIdx >= 0
// value after --md is a path only if it isn't another flag or the --only value
const mdPathArg =
  MD && argv[mdIdx + 1] && !argv[mdIdx + 1].startsWith('--') && argv[mdIdx + 1] !== ONLY
    ? argv[mdIdx + 1]
    : null
const fileArg = argv.find(
  a => !a.startsWith('--') && a !== ONLY && a !== mdPathArg,
)

// ---- tiny ANSI (skip if not a TTY) ----
const tty = process.stdout.isTTY
const c = (n, s) => (tty ? `\x1b[${n}m${s}\x1b[0m` : s)
const bold = s => c('1', s)
const dim = s => c('2', s)
const cyan = s => c('36', s)
const yellow = s => c('33', s)
const green = s => c('32', s)
const magenta = s => c('35', s)

const listCaptures = () => {
  let names = []
  try {
    names = readdirSync(CAP_DIR).filter(f => f.endsWith('.json'))
  } catch {
    return []
  }
  return names
    .map(f => ({ f, t: statSync(join(CAP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .map(x => x.f)
}

if (flag('--list')) {
  const all = listCaptures()
  if (!all.length) {
    console.log(dim(`(no captures in ${CAP_DIR})`))
  } else {
    console.log(bold(`Captures in ${CAP_DIR}:`))
    all.forEach((f, i) => console.log(`  ${i === 0 ? green('●') : ' '} ${f}`))
  }
  process.exit(0)
}

// ---- resolve target file ----
let target
if (fileArg) {
  target = isAbsolute(fileArg) ? fileArg : join(process.cwd(), fileArg)
} else if (flag('--jsonl')) {
  target = join(CAP_DIR, 'requests.jsonl')
} else {
  const all = listCaptures()
  if (!all.length) {
    console.error(`No capture files in ${CAP_DIR}. Run the proxy + CLI first.`)
    process.exit(1)
  }
  target = join(CAP_DIR, all[0])
}

// ---- JSONL log mode (the requests.jsonl produced by serve.mjs) ----
if (target.endsWith('.jsonl')) {
  const lines = readFileSync(target, 'utf8').split('\n').filter(l => l.trim())
  let entries = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const MAIN_ONLY = flag('--main')
  if (MAIN_ONLY) entries = entries.filter(e => (e.kind ? e.kind === 'main' : true))
  const baseName = target.split(/[\\/]/).pop()

  if (MD) {
    const lim = FULL ? Infinity : 4000
    const mt = s => { s = String(s ?? ''); return s.length <= lim ? s : s.slice(0, lim) + `\n… [+${s.length - lim} chars, use --full]` }
    const fence = (s, l = '') => { const b = mt(s); const n = (b.match(/`+/g) || []).reduce((m, x) => Math.max(m, x.length), 0); const bar = '`'.repeat(Math.max(3, n + 1)); return bar + l + '\n' + b + '\n' + bar }
    const out = [`# Captured requests — \`${baseName}\``, `_${entries.length} request(s)${MAIN_ONLY ? ', main only' : ''}_`]
    for (const e of entries) {
      const r = e.request || e
      const kind = e.kind || ((r.tools || []).length >= 3 ? 'main' : 'aux')
      if (kind === 'main')
        out.push(`\n\n# ═══ TURN ${e.turn ?? '?'} ═══`, `_#${e.seq ?? '?'} · ${e.ts ?? ''} · ${r.model ?? ''} · ${(r.tools || []).length} tools_`)
      else
        out.push(`\n\n<details>`, `<summary>↳ aux #${e.seq ?? '?'} · ${r.model ?? ''} · ${(r.tools || []).length} tools</summary>\n`)
      out.push('\n### system')
      const sys = r.system
      if (typeof sys === 'string') out.push(fence(sys))
      else if (Array.isArray(sys)) sys.forEach((b, i) => { const sc = b.cache_control ? `cache:${b.cache_control.type}` : 'no-cache'; out.push(`**block ${i}** · \`${sc}\` · ${(b.text || '').length} chars`, fence(b.text ?? JSON.stringify(b))) })
      out.push('\n### messages')
      ;(r.messages || []).forEach((m, i) => {
        const t = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? (m.content.find(b => b.type === 'text')?.text || '') : ''
        let tag = ''
        if (t.includes("As you answer the user's questions, you can use the following context")) tag = ' — _injected context_'
        else if (t.trimStart().startsWith('<system-reminder>')) tag = ' — _system-reminder_'
        out.push(`**[${i}] ${m.role}**${tag}`)
        if (typeof m.content === 'string') out.push(fence(m.content))
        else if (Array.isArray(m.content)) m.content.forEach(b => {
          if (b.type === 'text') out.push(fence(b.text))
          else if (b.type === 'tool_use') out.push(`tool_use \`${b.name}\``, fence(JSON.stringify(b.input, null, 2), 'json'))
          else if (b.type === 'tool_result') { const c = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(x => x.text ?? `[${x.type}]`).join('\n') : JSON.stringify(b.content); out.push(`tool_result _(for=${b.tool_use_id})_`, fence(c)) }
          else out.push(`${b.type}`, fence(JSON.stringify(b)))
        })
      })
      out.push('\n### tools', (r.tools || []).map(t => `\`${t.name || '(server)'}\``).join(' ') || '_(none)_')
      if (kind !== 'main') out.push('\n</details>')
    }
    const mdPath = mdPathArg ? (isAbsolute(mdPathArg) ? mdPathArg : join(process.cwd(), mdPathArg)) : target.replace(/\.jsonl$/, '') + '.view.md'
    writeFileSync(mdPath, out.join('\n'))
    console.log(`Markdown written: ${mdPath} (${entries.length} request(s))`)
  } else {
    console.log(bold(`\n# ${baseName} — ${entries.length} request(s)${MAIN_ONLY ? ' (main only)' : ''}\n`))
    entries.forEach(e => {
      const r = e.request || e
      const kind = e.kind || ((r.tools || []).length >= 3 ? 'main' : 'aux')
      const tag = kind === 'main' ? green(`TURN ${e.turn ?? '?'}`) : dim('  aux  ')
      console.log(`  ${tag}  #${String(e.seq ?? '?').padStart(2)}  ${dim(e.ts || '')}  ${r.model || ''}  ${cyan((r.tools || []).length + ' tools')}  ${dim((r.messages || []).length + ' msg')}`)
    })
    console.log(dim(`\n  → regenerate Markdown:  node view.mjs ${baseName} --md [--main] [--full]`))
  }
  process.exit(0)
}

let req
try {
  req = JSON.parse(readFileSync(target, 'utf8'))
} catch (e) {
  console.error(`Cannot parse ${target}: ${e.message}`)
  process.exit(1)
}

// ---- Markdown export (short-circuits console rendering) ----
if (MD) {
  const mdLimit = 4000
  const mt = s => {
    s = String(s ?? '')
    return FULL || s.length <= mdLimit
      ? s
      : s.slice(0, mdLimit) + `\n… [+${s.length - mdLimit} chars, use --full]`
  }
  const fence = (s, lang = '') => { const b = mt(s); const n = (b.match(/`+/g) || []).reduce((m, x) => Math.max(m, x.length), 0); const bar = '`'.repeat(Math.max(3, n + 1)); return bar + lang + '\n' + b + '\n' + bar }
  const out = []
  const name = target.split(/[\\/]/).pop()
  out.push(`# API request capture — \`${name}\``, '')

  const params = Object.entries(req)
    .filter(([k]) => !['system', 'messages', 'tools'].includes(k))
    .map(([k, v]) => `- **${k}**: \`${typeof v === 'object' ? JSON.stringify(v) : v}\``)
  if (params.length) out.push('## Parameters', ...params, '')

  // SYSTEM
  out.push('## system', '')
  const sys = req.system
  if (typeof sys === 'string') {
    out.push(fence(sys))
  } else if (Array.isArray(sys)) {
    out.push(`_${sys.length} block(s)_`, '')
    sys.forEach((b, i) => {
      const scope = b.cache_control ? `cache:${b.cache_control.type}` : 'no-cache'
      out.push(`### block ${i} · \`${scope}\` · ${(b.text || '').length} chars`)
      out.push(fence(b.text ?? JSON.stringify(b, null, 2)), '')
    })
  } else {
    out.push('_(none)_', '')
  }

  // MESSAGES
  out.push('## messages', '')
  const msgs = req.messages || []
  out.push(`_${msgs.length} message(s)_`, '')
  const labelMd = m => {
    const text =
      typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
          ? m.content.find(b => b.type === 'text')?.text || ''
          : ''
    if (text.includes("As you answer the user's questions, you can use the following context"))
      return ' — _injected context (prependUserContext: claudeMd/currentDate/…)_'
    if (text.trimStart().startsWith('<system-reminder>')) return ' — _system-reminder attachment_'
    return ''
  }
  const blockMd = b => {
    switch (b.type) {
      case 'text':
        return ['**text:**', fence(b.text)]
      case 'tool_use':
        return [`**tool_use** \`${b.name}\` _(id=${b.id})_`, fence(JSON.stringify(b.input, null, 2), 'json')]
      case 'tool_result': {
        const content =
          typeof b.content === 'string'
            ? b.content
            : Array.isArray(b.content)
              ? b.content.map(x => x.text ?? `[${x.type}]`).join('\n')
              : JSON.stringify(b.content, null, 2)
        return [`**tool_result** _(for=${b.tool_use_id}${b.is_error ? ', is_error' : ''})_`, fence(content)]
      }
      case 'image':
        return [`**image** \`${b.source?.media_type || ''}\` (${b.source?.data?.length || 0} b64 chars)`]
      case 'document':
        return [`**document** \`${b.source?.media_type || b.source?.type || ''}\``]
      default:
        return [`**${b.type}:**`, fence(JSON.stringify(b, null, 2), 'json')]
    }
  }
  msgs.forEach((m, i) => {
    out.push(`### [${i}] ${m.role}${labelMd(m)}`)
    if (typeof m.content === 'string') out.push(fence(m.content))
    else if (Array.isArray(m.content)) m.content.forEach(b => out.push(...blockMd(b)))
    out.push('')
  })

  // TOOLS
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

  const mdPath = mdPathArg
    ? isAbsolute(mdPathArg)
      ? mdPathArg
      : join(process.cwd(), mdPathArg)
    : target.replace(/\.json$/, '') + '.md'
  writeFileSync(mdPath, out.join('\n'))
  console.log(`Markdown written: ${mdPath}`)
  process.exit(0)
}

// ---- helpers ----
const LIMIT = 900
const trunc = s => {
  s = String(s ?? '')
  if (FULL || s.length <= LIMIT) return s
  return s.slice(0, LIMIT) + dim(`\n    … [+${s.length - LIMIT} chars, use --full]`)
}
const indent = (s, pad = '    ') =>
  String(s)
    .split('\n')
    .map(l => pad + l)
    .join('\n')
const rule = label => '\n' + bold('━'.repeat(4) + ' ' + label + ' ' + '━'.repeat(40 - label.length))
const show = sec => !ONLY || ONLY === sec

// ---- header ----
console.log(bold(`\n# capture: ${target.split(/[\\/]/).pop()}`))
const params = Object.entries(req)
  .filter(([k]) => !['system', 'messages', 'tools'].includes(k))
  .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
console.log(dim('  ' + params.join('  ')))

// ---- SYSTEM ----
if (show('system')) {
  console.log(rule('SYSTEM'))
  const sys = req.system
  if (typeof sys === 'string') {
    console.log(indent(trunc(sys)))
  } else if (Array.isArray(sys)) {
    console.log(dim(`  ${sys.length} block(s)`))
    sys.forEach((b, i) => {
      const scope = b.cache_control ? yellow(`[cache:${b.cache_control.type}]`) : dim('[no-cache]')
      const len = (b.text || '').length
      console.log(`\n  ${cyan(`block ${i}`)} ${scope} ${dim(len + ' chars')}`)
      console.log(indent(trunc(b.text || JSON.stringify(b))))
    })
  } else {
    console.log(dim('  (none)'))
  }
}

// ---- MESSAGES ----
const labelMessage = m => {
  const text =
    typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content.find(b => b.type === 'text')?.text || ''
        : ''
  if (text.includes("As you answer the user's questions, you can use the following context")) {
    return magenta('[injected context · prependUserContext: claudeMd/currentDate/…]')
  }
  if (text.trimStart().startsWith('<system-reminder>')) {
    return magenta('[system-reminder attachment]')
  }
  return ''
}

const renderBlock = b => {
  switch (b.type) {
    case 'text':
      return `${dim('text:')}\n${indent(trunc(b.text), '      ')}`
    case 'tool_use':
      return `${green('tool_use')} ${bold(b.name)} ${dim('id=' + b.id)}\n${indent(
        trunc(JSON.stringify(b.input, null, 2)),
        '      ',
      )}`
    case 'tool_result': {
      const content =
        typeof b.content === 'string'
          ? b.content
          : Array.isArray(b.content)
            ? b.content.map(x => x.text ?? `[${x.type}]`).join('\n')
            : JSON.stringify(b.content)
      const err = b.is_error ? yellow(' is_error') : ''
      return `${green('tool_result')} ${dim('for=' + b.tool_use_id)}${err}\n${indent(
        trunc(content),
        '      ',
      )}`
    }
    case 'image':
      return `${cyan('image')} ${dim(b.source?.media_type || '')} ${dim(
        '(' + (b.source?.data?.length || 0) + ' b64 chars)',
      )}`
    case 'document':
      return `${cyan('document')} ${dim(b.source?.media_type || b.source?.type || '')}`
    default:
      return `${dim(b.type + ':')} ${trunc(JSON.stringify(b))}`
  }
}

if (show('messages')) {
  console.log(rule('MESSAGES'))
  const msgs = req.messages || []
  console.log(dim(`  ${msgs.length} message(s)`))
  msgs.forEach((m, i) => {
    const roleColor = m.role === 'user' ? cyan : green
    console.log(`\n  ${roleColor(`[${i}] ${m.role}`)} ${labelMessage(m)}`)
    if (typeof m.content === 'string') {
      console.log(indent(trunc(m.content), '      '))
    } else if (Array.isArray(m.content)) {
      m.content.forEach(b => console.log(indent(renderBlock(b), '    ')))
    }
  })
}

// ---- TOOLS ----
if (show('tools')) {
  console.log(rule('TOOLS'))
  const tools = req.tools || []
  console.log(dim(`  ${tools.length} tool(s)\n`))
  tools.forEach(t => {
    const props = t.input_schema?.properties ? Object.keys(t.input_schema.properties) : []
    const flags = [
      t.cache_control && yellow('cache'),
      t.type && dim('type=' + t.type),
    ]
      .filter(Boolean)
      .join(' ')
    const descFirst = (t.description || '').split('\n')[0]
    console.log(
      `  ${bold(t.name || '(server tool)')} ${flags}\n` +
        `    ${dim('desc:')} ${trunc(descFirst).slice(0, 200)}${
          (t.description || '').length > 200 && !FULL ? dim(' …') : ''
        }\n` +
        `    ${dim('params:')} ${props.join(', ') || dim('(none)')}`,
    )
  })
}

console.log('')
