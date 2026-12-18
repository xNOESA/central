// Terminals are PTYs owned by the server, so they survive page reloads and
// closing the window. Each is mirrored in a headless terminal of the PTY's
// size; a client that attaches gets a snapshot of that mirror.
//
// The snapshot replaced replaying the raw output. Raw output only means what
// it meant at the size it was drawn for: parsed again in a view that was new
// (80x24) or had another size, a program's cursor moves landed on other rows
// and the screen came back garbled.
import { execFile } from 'node:child_process'
import { appendFile, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Express } from 'express'
import * as pty from 'node-pty'
import { cleanEnv, CS_BIN, DATA_DIR, HOME } from './config.ts'
import { type Client, hub } from './hub.ts'
import { atRest, createMirror, type Mirror, snapshot } from './mirror.ts'

/** How much of the latest output is kept as text, to say why a command failed. */
const TAIL = 4000
/** A snapshot waits for a pause this long in the output, so it falls between frames. */
const PAUSE_MS = 30
/** ...but not longer than this in all: a terminal that never pauses still gets a view. */
const PATIENCE_MS = 1000
/** A view is compared with the mirror only when nothing has changed for this long. */
const SETTLED_MS = 1000
/** A view found to differ is sent a new snapshot at most this often. */
const RESYNC_MS = 10_000
/** Where differences between a view and the mirror are written down. */
const DRIFT_LOG = join(DATA_DIR, 'terminal-drift.log')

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
  mirror: Mirror
  /** The end of the output, as it was written. */
  tail: string
  subs: Set<Client>
  /** Clients waiting for their snapshot, each with the number of its latest request. */
  waiting: Map<Client, number>
  lastData: number
  lastResize: number
  lastResync: number
}

const terms = new Map<string, Term>()
let seq = 0

function shell() {
  return process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
}

function publicInfo(t: Term): TermInfo {
  const { proc: _p, mirror: _m, tail: _t, subs: _u, waiting: _w, lastData: _d, lastResize: _r, lastResync: _y, ...info } = t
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
  /** Called once when the process ends. */
  onExit?: (code: number) => void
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
  const mirror = createMirror(cols, rows)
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
    mirror,
    tail: '',
    subs: new Set(),
    waiting: new Map(),
    lastData: 0,
    lastResize: 0,
    lastResync: 0,
  }
  proc.onData((d) => {
    mirror.term.write(d)
    t.lastData = Date.now()
    t.tail = (t.tail + d).slice(-TAIL)
    const msg = JSON.stringify({ t: 'term.out', id, d })
    for (const c of t.subs) if (c.readyState === 1) c.send(msg)
  })
  proc.onExit(({ exitCode }) => {
    t.exited = { code: exitCode, at: Date.now() }
    hub.broadcast({ t: 'term.exit', id, code: exitCode })
    announce()
    o.onExit?.(exitCode)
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
  t.mirror.term.dispose()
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
      if (t.exited) return resolve({ code: t.exited.code, output: t.tail.slice(-2000) })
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

let asks = 0

/**
 * Sends a client a snapshot and, from that point on, the terminal's output.
 * The snapshot is taken between frames: in a pause of the output, with no
 * escape sequence or synchronized update half read. One taken mid-frame left
 * the view a step out of line with a program that only redraws what changed.
 */
function attach(c: Client, t: Term) {
  const ask = ++asks
  const since = Date.now()
  t.waiting.set(c, ask)
  // Runs once the mirror has taken in everything the PTY has written so far;
  // its snapshot and the output sent from then on add up to the whole stream.
  const attempt = () => {
    if (t.waiting.get(c) !== ask) return // detached, or asked again since
    if (terms.get(t.id) !== t || c.readyState !== 1) return void t.waiting.delete(c)
    const now = Date.now()
    const between = now - t.lastData >= PAUSE_MS && atRest(t.mirror)
    if (!between && !t.exited && now - since < PATIENCE_MS) return void setTimeout(() => t.mirror.term.write('', attempt), 10)
    t.waiting.delete(c)
    t.subs.add(c)
    hub.send(c, { t: 'term.replay', id: t.id, d: snapshot(t.mirror), cols: t.mirror.term.cols, rows: t.mirror.term.rows, exited: t.exited ?? null })
  }
  t.mirror.term.write('', attempt)
}

/** Notes a view that differs from the mirror, for whoever looks into why. */
function logDrift(entry: object) {
  try {
    if (statSync(DRIFT_LOG).size > 2_000_000) return
  } catch {}
  appendFile(DRIFT_LOG, JSON.stringify(entry) + '\n', { mode: 0o600 }, () => {})
}

/**
 * A view reports what it shows once its terminal has gone quiet. If that is
 * not what the mirror holds, the view has gone wrong somewhere: it is sent a
 * new snapshot, and the difference is written to the drift log.
 */
function check(c: Client, t: Term, m: any) {
  if (!Array.isArray(m.lines) || m.lines.length > 400 || t.exited || !t.subs.has(c)) return
  t.mirror.term.write('', () => {
    const now = Date.now()
    // Still moving, here or on its way to the view: the view will report again.
    if (now - t.lastData < SETTLED_MS || now - t.lastResize < SETTLED_MS || t.waiting.has(c)) return
    const term = t.mirror.term
    const buf = term.buffer.active
    const rows: { row: number; view: string; mirror: string }[] = []
    let why = ''
    if (m.cols !== term.cols || m.rows !== term.rows) {
      // Two views of different sizes can't both match; leave them be.
      if (t.subs.size > 1) return
      why = 'size'
    } else {
      for (let y = 0; y < term.rows; y++) {
        const mine = buf.getLine(buf.baseY + y)?.translateToString(true) ?? ''
        const theirs = String(m.lines[y] ?? '')
        if (mine !== theirs) rows.push({ row: y, view: theirs.slice(0, 240), mirror: mine.slice(0, 240) })
      }
      if (!rows.length) return
      why = 'text'
    }
    const resync = now - t.lastResync >= RESYNC_MS
    logDrift({
      at: new Date(now).toISOString(),
      terminal: t.id,
      command: t.command.slice(0, 80),
      why,
      view: `${m.cols}x${m.rows}`,
      mirror: `${term.cols}x${term.rows}`,
      rowsWrong: rows.length,
      rows: rows.slice(0, 6),
      resync,
    })
    if (!resync) return
    t.lastResync = now
    attach(c, t)
  })
}

export function register(app: Express) {
  hub.on('term.attach', (c, m) => {
    const t = terms.get(m.id)
    if (!t) return hub.send(c, { t: 'term.gone', id: m.id })
    attach(c, t)
  })
  hub.on('term.detach', (c, m) => {
    const t = terms.get(m.id)
    t?.subs.delete(c)
    t?.waiting.delete(c)
  })
  hub.on('term.check', (c, m) => {
    const t = terms.get(m.id)
    if (t) check(c, t, m)
  })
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
      t.lastResize = Date.now()
      // In its turn, after the output written at the old size.
      t.mirror.term.write('', () => t.mirror.term.resize(cols, rows))
    }
  })
  hub.onClose((c) => {
    for (const t of terms.values()) {
      t.subs.delete(c)
      t.waiting.delete(c)
    }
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
