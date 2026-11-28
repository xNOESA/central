// Terminals are PTYs owned by the server, so they survive page reloads and
// closing the window. Each keeps a bounded scrollback that is replayed to
// any client that attaches.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Express } from 'express'
import * as pty from 'node-pty'
import { cleanEnv, CS_BIN, HOME } from './config.ts'
import { type Client, hub } from './hub.ts'

const MAX_BUFFER = 2_000_000

export type TermKind = 'shell' | 'session' | 'command'

export interface TermInfo {
  id: string
  title: string
  cwd: string
  kind: TermKind
  pid: number
  createdAt: number
  sessionId?: string
  /** What launched it, shown as a subtitle. */
  command: string
  exited?: { code: number; at: number }
  cols: number
  rows: number
}

interface Term extends TermInfo {
  proc: pty.IPty
  chunks: string[]
  size: number
  subs: Set<Client>
}

const terms = new Map<string, Term>()
let seq = 0

function shell() {
  return process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
}

function publicInfo(t: Term): TermInfo {
  const { proc: _p, chunks: _c, size: _s, subs: _u, ...info } = t
  return info
}

export function listTerminals(): TermInfo[] {
  return [...terms.values()].map(publicInfo)
}

export function terminalForPid(pid: number) {
  for (const t of terms.values()) if (t.pid === pid && !t.exited) return t.id
  return undefined
}

/** Remember which cs session a terminal hosts, so it can be resumed after it ends. */
export function linkSession(termId: string, sessionId: string, name: string) {
  const t = terms.get(termId)
  if (t && t.sessionId !== sessionId) {
    t.sessionId = sessionId
    if (t.title === 'New session' && name) t.title = name
    announce()
  }
}

function announce() {
  hub.broadcast({ t: 'term.list', terms: listTerminals() })
}

export interface SpawnOpts {
  title: string
  cwd?: string
  kind: TermKind
  /** argv to exec inside a login shell; omitted = an interactive shell. */
  argv?: string[]
  /** a shell command line, run with `$SHELL -lc`. */
  commandLine?: string
  sessionId?: string
  cols?: number
  rows?: number
}

export function spawnTerminal(o: SpawnOpts): TermInfo {
  const cwd = o.cwd && existsSync(o.cwd) ? o.cwd : HOME
  const sh = shell()
  let args: string[]
  let command: string
  if (o.argv) {
    // exec "$0" "$@" passes argv through the login shell without quoting.
    args = ['-l', '-c', 'exec "$0" "$@"', ...o.argv]
    command = o.argv.map((a) => (/[\s"'$]/.test(a) ? JSON.stringify(a) : a)).join(' ').replace(CS_BIN, 'cs')
  } else if (o.commandLine) {
    args = ['-l', '-c', o.commandLine]
    command = o.commandLine
  } else {
    args = ['-l']
    command = sh.split('/').pop() || 'shell'
  }
  const cols = o.cols ?? 120
  const rows = o.rows ?? 32
  const proc = pty.spawn(sh, args, { name: 'xterm-256color', cwd, cols, rows, env: cleanEnv() })
  const id = `t${++seq}-${Date.now().toString(36)}`
  const t: Term = {
    id,
    title: o.title,
    cwd,
    kind: o.kind,
    pid: proc.pid,
    createdAt: Date.now(),
    sessionId: o.sessionId,
    command,
    cols,
    rows,
    proc,
    chunks: [],
    size: 0,
    subs: new Set(),
  }
  proc.onData((d) => {
    t.chunks.push(d)
    t.size += d.length
    while (t.size > MAX_BUFFER && t.chunks.length > 1) t.size -= t.chunks.shift()!.length
    const msg = JSON.stringify({ t: 'term.out', id, d })
    for (const c of t.subs) if (c.readyState === 1) c.send(msg)
  })
  proc.onExit(({ exitCode }) => {
    t.exited = { code: exitCode, at: Date.now() }
    hub.broadcast({ t: 'term.exit', id, code: exitCode })
    announce()
  })
  terms.set(id, t)
  announce()
  return publicInfo(t)
}

export function killTerminal(id: string) {
  const t = terms.get(id)
  if (!t) return false
  if (!t.exited) {
    try {
      t.proc.kill('SIGHUP')
    } catch {}
  }
  terms.delete(id)
  announce()
  return true
}

/**
 * Waits up to ms for a terminal's process to end. Returns its exit code and
 * the last of its output when it did (a command that failed at once), or
 * null while it is still running.
 */
export function earlyExit(id: string, ms: number): Promise<{ code: number; output: string } | null> {
  return new Promise((resolve) => {
    const start = Date.now()
    const check = () => {
      const t = terms.get(id)
      if (!t) return resolve(null)
      if (t.exited) return resolve({ code: t.exited.code, output: t.chunks.join('').slice(-2000) })
      if (Date.now() - start >= ms) return resolve(null)
      setTimeout(check, 100)
    }
    check()
  })
}

/** The last meaningful line of terminal output, without colours or cs's prefix. */
export function lastLine(output: string) {
  const plain = output.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\r/g, '')
  const lines = plain.split('\n').map((l) => l.trim()).filter(Boolean)
  return (lines[lines.length - 1] || '').replace(/^cs: /, '').slice(0, 300)
}

/** Opens an http(s) link in the default browser (the Central app cannot open new windows itself). */
export function openLink(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 4096) return false
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  execFile('/usr/bin/open', [u.href], { env: cleanEnv() }, () => {})
  return true
}

export function writeTerminal(id: string, data: string) {
  const t = terms.get(id)
  if (t && !t.exited) t.proc.write(data)
}

export function killAll() {
  for (const t of terms.values()) {
    try {
      if (!t.exited) t.proc.kill('SIGHUP')
    } catch {}
  }
}

export function register(app: Express) {
  hub.on('term.attach', (c, m) => {
    const t = terms.get(m.id)
    if (!t) return hub.send(c, { t: 'term.gone', id: m.id })
    t.subs.add(c)
    hub.send(c, { t: 'term.replay', id: t.id, d: t.chunks.join(''), exited: t.exited ?? null })
  })
  hub.on('term.detach', (c, m) => terms.get(m.id)?.subs.delete(c))
  hub.on('term.in', (_c, m) => typeof m.d === 'string' && writeTerminal(m.id, m.d))
  hub.on('term.resize', (_c, m) => {
    const t = terms.get(m.id)
    const cols = Math.max(20, Math.min(500, Number(m.cols) | 0))
    const rows = Math.max(5, Math.min(300, Number(m.rows) | 0))
    if (t && !t.exited && (t.cols !== cols || t.rows !== rows)) {
      t.cols = cols
      t.rows = rows
      try {
        t.proc.resize(cols, rows)
      } catch {}
    }
  })
  hub.onClose((c) => {
    for (const t of terms.values()) t.subs.delete(c)
  })

  app.get('/api/terminals', (_req, res) => {
    res.json(listTerminals())
  })
  app.post('/api/terminals', (req, res) => {
    const b = req.body || {}
    if (b.commandLine !== undefined && typeof b.commandLine !== 'string') return res.status(400).json({ error: 'commandLine must be text' })
    const info = spawnTerminal({
      title: String(b.title || (b.commandLine ? b.commandLine.slice(0, 40) : 'Shell')),
      cwd: typeof b.cwd === 'string' ? b.cwd : undefined,
      kind: b.commandLine ? 'command' : 'shell',
      commandLine: b.commandLine || undefined,
      cols: b.cols,
      rows: b.rows,
    })
    res.json(info)
  })
  app.patch('/api/terminals/:id', (req, res) => {
    const t = terms.get(req.params.id)
    if (!t) return res.status(404).json({ error: 'No such terminal' })
    if (typeof req.body?.title === 'string' && req.body.title.trim()) t.title = req.body.title.trim().slice(0, 80)
    announce()
    res.json(publicInfo(t))
  })
  app.delete('/api/terminals/:id', (req, res) => {
    res.json({ ok: killTerminal(req.params.id) })
  })
  app.post('/api/open', (req, res) => {
    if (!openLink(req.body?.url)) return res.status(400).json({ error: 'Only http and https links can be opened.' })
    res.json({ ok: true })
  })
}
