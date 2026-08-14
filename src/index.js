/**
 * dsh-trellis-card — All-in-one DeepSeek Harness + Trellis integration.
 *
 * Combines two capabilities in one plugin:
 *
 * A) Trellis workflow injection (from dsh-trellis): injects Trellis context so
 *    the model perceives and drives the Trellis workflow:
 *      - `agent/session-start` -> startup context (workflow breadcrumb + get_context.py)
 *      - `subagent/start`      -> task context (prd/design/implement) into sub-agent
 *      - `tools/pre-execute`   -> prefix Bash with `export TRELLIS_CONTEXT_ID=...`
 *
 * B) Trellis Card observation (from dsh-trellis-bridge): forwards dsh session
 *    activity to Trellis Card over the hook channel:
 *      - `session/event` -> map to HookEvent -> spawn `trellis-card hook --agent dsh`
 *
 * Pure injector/observer: never blocks, rewrites, or denies a decision. Only
 * activates inside a Trellis project. Everything is best-effort and
 * failure-safe — a missing .trellis/ or a throwing get_context.py never
 * disturbs dsh.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { emit } from './lib.js'

export const name = 'dsh-trellis-card'

export const inject = []

/* ── Trellis Card delivery (observe dsh activity -> Trellis Card hook) ── */

function findCardBin() {
  const env = (process.env.TRELLIS_CARD_BIN || '').trim()
  const home = process.env.HOME || process.env.USERPROFILE || ''
  const isWin = process.platform === 'win32'
  const candidates = [
    env,
    ...(isWin
      ? [
          join(process.env.LOCALAPPDATA || home, 'Programs', 'Trellis-Card', 'trellis-card.exe'),
          join(home, '.local', 'bin', 'trellis-card.exe'),
        ]
      : [
          join(home, '.local', 'bin', 'trellis-card'),
          '/usr/local/bin/trellis-card',
          '/opt/homebrew/bin/trellis-card',
        ]),
    'trellis-card',
  ].filter(Boolean)
  for (const c of candidates) {
    if (c !== 'trellis-card') {
      try {
        if (existsSync(c)) return c
      } catch {
        /* fall through */
      }
    }
  }
  return 'trellis-card'
}

let cardBin = null
function card() {
  if (cardBin === null) cardBin = findCardBin()
  return cardBin
}

/** Spawn trellis-card hook --agent dsh and pipe one JSON payload to stdin. */
function deliver(payload) {
  const bin = card()
  if (!bin) return
  const body = {
    ...payload,
    agent: 'dsh',
    timestamp: Math.floor(Date.now() / 1000),
  }
  try {
    const child = spawn(bin, ['hook', '--agent', 'dsh'], {
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
    })
    child.on('error', () => {
      /* trellis-card not installed -> silent, never disturb dsh */
    })
    child.stdin.write(JSON.stringify(body) + '\n')
    child.stdin.end()
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
    }, 2000)
    if (timer && typeof timer.unref === 'function') timer.unref()
  } catch {
    /* non-fatal */
  }
}

const seen = new Set()
const cardCache = { projectBySession: new Map(), toolNameBySession: new Map() }

/* ── Trellis project discovery ────────────────────────────────────────── */

function findTrellisRoot(start) {
  let cur = start || ''
  for (let i = 0; i < 16 && cur; i++) {
    try {
      if (existsSync(join(cur, '.trellis', 'tasks'))) return cur
    } catch {
      return ''
    }
    const parent = dirname(cur)
    if (parent === cur || parent === '') return ''
    cur = parent
  }
  return ''
}

/* ── Helpers ──────────────────────────────────────────────────────────── */

function readSafe(path) {
  try {
    return readFileSync(path, 'utf-8')
  } catch {
    return ''
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function mtimeOf(p) {
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}

/** Newest task dir whose task.json is not completed/archived. */
function activeTaskDir(tasksDir) {
  if (!existsSync(tasksDir)) return ''
  let best = ''
  let bestMtime = 0
  for (const entry of readdirSync(tasksDir)) {
    const dir = join(tasksDir, entry)
    if (!isDir(dir)) continue
    const task = safeJson(readSafe(join(dir, 'task.json')))
    const status = task?.status || ''
    if (status === 'completed' || status === 'done' || status === 'archived') continue
    const mtime = mtimeOf(join(dir, 'task.json'))
    if (mtime > bestMtime) {
      bestMtime = mtime
      best = dir
    }
  }
  return best
}

/* ── Context builders ─────────────────────────────────────────────────── */

const WF_RE = /\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n([\s\S]*?)\n\s*\[\/workflow-state:\1\]/g

function workflowBreadcrumb(root) {
  const wf = readSafe(join(root, '.trellis', 'workflow.md'))
  if (!wf) return ''
  const templates = {}
  for (const m of wf.matchAll(WF_RE)) {
    const s = m[1] || ''
    const b = (m[2] || '').trim()
    if (s && b) templates[s] = b
  }
  let header = 'Status: no_task'
  let lookup = 'no_task'
  const dir = activeTaskDir(join(root, '.trellis', 'tasks'))
  if (dir) {
    const d = safeJson(readSafe(join(dir, 'task.json')))
    const status = d?.status || ''
    const id = d?.id || dir.split(/[\\/]/).pop() || ''
    if (status) {
      header = `Task: ${id} (${status})`
      lookup = status
    }
  }
  const body = templates[lookup] || 'Refer to workflow.md for current step.'
  return `<workflow-state>\n${header}\n${body}\n</workflow-state>`
}

function runContextScript(root, args = []) {
  const script = join(root, '.trellis', 'scripts', 'get_context.py')
  if (!existsSync(script)) return ''
  try {
    const py = process.platform === 'win32' ? 'python' : 'python3'
    const result = spawnSync(py, [script, ...args], {
      cwd: root,
      encoding: 'utf-8',
      timeout: 1500,
      windowsHide: true,
    })
    return result.status === 0 ? (result.stdout || '').trim() : ''
  } catch {
    return ''
  }
}

function buildStartupContext(root) {
  const breadcrumb = workflowBreadcrumb(root)
  const overview = runContextScript(root, [])
  const parts = [
    '<session-context>\nThis project uses Trellis for task management. Keep this in mind; engage the Trellis workflow only when the request involves planning, implementing, or reviewing project work.\n</session-context>',
    '<first-reply-notice>\nOn your first visible reply in this session, give a brief acknowledgment. Do not start a Trellis workflow or read project files for a simple greeting or question.\n</first-reply-notice>',
  ]
  if (breadcrumb) parts.push(breadcrumb)
  if (overview) parts.push(`<session-overview>\n${overview}\n</session-overview>`)
  return parts.join('\n\n')
}

/* ── Context budget & JSONL curation (mirror Pi's ContextBudget/materialize) ── */

const DEFAULT_MAX_TOTAL = 32 * 1024 // 32KB total injected task context
const DEFAULT_MAX_FILE = 8 * 1024 // 8KB per curated spec/research file

class ContextBudget {
  constructor(maxTotalBytes) {
    this.maxTotalBytes = maxTotalBytes
    this.used = 0
  }
  hasRoom(size) {
    if (this.maxTotalBytes <= 0) return true
    return this.used + size <= this.maxTotalBytes
  }
  add(size) {
    this.used += size
  }
}

/** Read lines from a JSONL manifest ({file, type, reason}). */
function readJsonlEntries(basePath, jsonlName) {
  const text = readSafe(join(basePath, jsonlName))
  if (!text) return []
  const entries = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    try {
      const item = JSON.parse(t)
      const filePath =
        (typeof item.file === 'string' && item.file) ||
        (typeof item.path === 'string' && item.path) ||
        ''
      if (!filePath) continue
      entries.push({
        file: filePath,
        type: typeof item.type === 'string' ? item.type : 'file',
        reason: (typeof item.reason === 'string' && item.reason) || '-',
      })
    } catch { /* skip malformed line */ }
  }
  return entries
}

/** Inline a file into the context, honoring binary/truncation/budget. */
function materializeFile(root, filePath, reason, budget) {
  const full = join(root, filePath)
  let data
  try {
    if (!statSync(full).isFile()) return ''
    data = readFileSync(full)
  } catch {
    return ''
  }
  const size = data.length
  // Binary sniff: NUL byte or non-UTF8.
  if (data.includes(0)) {
    const notice = `[Trellis: not inlined (binary file) — ${filePath} (${size} bytes): ${reason}]`
    budget.add(Buffer.byteLength(notice, 'utf-8'))
    return notice
  }
  let content = data.toString('utf-8')
  if (content.length > DEFAULT_MAX_FILE) {
    content = content.slice(0, DEFAULT_MAX_FILE) + `\n[Trellis: truncated at ${DEFAULT_MAX_FILE} bytes — read ${filePath} for the full content]`
  }
  const block = `=== ${filePath} (${reason}) ===\n${content}`
  const blockBytes = Buffer.byteLength(block, 'utf-8')
  if (!budget.hasRoom(blockBytes)) {
    const notice = `[Trellis: not inlined (total context limit reached) — ${filePath} (${size} bytes): ${reason}]`
    budget.add(Buffer.byteLength(notice, 'utf-8'))
    return notice
  }
  budget.add(blockBytes)
  return block
}

/** Task context: task dir + prd/design/implement + JSONL-curated spec/research. */
function buildTaskContext(root) {
  const dir = activeTaskDir(join(root, '.trellis', 'tasks'))
  if (!dir) return 'No active Trellis task found. Read .trellis/ before proceeding.'
  const task = safeJson(readSafe(join(dir, 'task.json')))
  const budget = new ContextBudget(DEFAULT_MAX_TOTAL)
  const parts = [
    '## Trellis Task Context',
    `Task directory: ${dir}`,
    `Status: ${task?.status || 'unknown'}`,
    `Title: ${task?.title || ''}`,
    '',
  ]

  // 1. prd.md -> design.md -> implement.md (budgeted).
  for (const [name, label] of [['prd.md', 'Requirements'], ['design.md', 'Technical Design'], ['implement.md', 'Execution Plan']]) {
    const content = readSafe(join(dir, name))
    if (!content) {
      parts.push(`(missing) ${name}`)
      continue
    }
    let body = content
    if (body.length > DEFAULT_MAX_FILE) {
      body = body.slice(0, DEFAULT_MAX_FILE) + `\n[Trellis: truncated at ${DEFAULT_MAX_FILE} bytes — read ${dir}/${name} for the full content]`
    }
    const block = `### ${label} (${name})\n${body}`
    const blockBytes = Buffer.byteLength(block, 'utf-8')
    if (!budget.hasRoom(blockBytes)) break
    budget.add(blockBytes)
    parts.push(block)
  }

  // 2. JSONL-curated spec/research files (implement.jsonl / check.jsonl).
  const curated = []
  for (const jsonlName of ['implement.jsonl', 'check.jsonl']) {
    for (const entry of readJsonlEntries(dir, jsonlName)) {
      if (entry.type === 'directory') continue
      const block = materializeFile(root, entry.file, entry.reason, budget)
      if (block) curated.push(block)
    }
  }
  if (curated.length) parts.push(`\n### Curated Spec / Research Context\n${curated.join('\n\n')}`)
  return parts.join('\n')
}

/* ── Plugin entry ─────────────────────────────────────────────────────── */

export function apply(ctx) {
  // 1. Session start: inject startup context (workflow breadcrumb + overview).
  ctx.on('agent/session-start', ({ agent }) => {
    try {
      const root = findTrellisRoot(agent?.session?.header?.cwd || '')
      if (!root) return
      const text = buildStartupContext(root)
      if (!text) return
      agent.inject({
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'plugin', plugin: 'dsh-trellis-card' },
      })
    } catch {
      /* never break dsh */
    }
  })

  // (No pre-step injection: repeated task-context messages on every step made
  //  dsh's message state machine mis-parse — "received more than one start
  //  Match". Session start injects the full task context once; task changes
  //  surface on the next session/continue.)

  // 3. Sub-agent start: inject task context (prd/design/implement) into child.
  ctx.on('subagent/start', (info) => {
    try {
      const child = ctx.get('agents')?.get(info.id)
      if (child === undefined) return
      const root = findTrellisRoot(child?.session?.header?.cwd || '')
      if (!root) return
      const text = buildTaskContext(root)
      if (!text) return
      child.inject({
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'plugin', plugin: 'dsh-trellis-card' },
      })
    } catch {
      /* never break dsh */
    }
  })

  // 4. Pre-execute: prefix Bash with TRELLIS_CONTEXT_ID so child processes
  //    inherit the current Trellis project context.
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (exec?.name === 'bash' && exec?.arguments && typeof exec.arguments === 'object') {
        const root = findTrellisRoot(exec?.agent?.session?.header?.cwd || '')
        if (root && typeof exec.arguments.command === 'string') {
          const cmd = exec.arguments.command
          if (!cmd.includes('TRELLIS_CONTEXT_ID')) {
            exec.arguments.command = `export TRELLIS_CONTEXT_ID=${shellQuote(root)}; ${cmd}`
          }
        }
      }
    } catch {
      /* never break dsh */
    }
    return next()
  })

  // 5. Observe dsh session/event and forward to Trellis Card (bridge mode).
  const deliverHook = (payload) => deliver(payload)
  ctx.effect(() => {
    const dispose = ctx.root.on('session/event', (session, event) => {
      try {
        emit(session, event, deliverHook, seen, cardCache)
      } catch {
        /* observer must never break dsh */
      }
    })
    return dispose
  }, 'dsh-trellis-card.listeners')
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`
}
