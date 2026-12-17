// Sessions and accounts, through claude-sessions (`cs`).
//
// Two loops: a cheap one every 2s reads cs's raw session files for live
// state; a slower one runs `cs status --json` for what cs computes (model
// costs, plan progress, account meters). Every action goes through `cs`
// itself so its guards (locks, allowed accounts, organization checks) hold.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Express } from 'express'
import { cleanEnv, CS_BIN, CS_HOME, HOME } from './config.ts'
import { checkCs, csCheck } from './cs.ts'
import { type GitHubAuth, gitHubAuth, onGitHubChange } from './github-auth.ts'
import { hub } from './hub.ts'
import { type LastPrompt, lastPrompt } from './last-prompt.ts'
import { settings } from './settings.ts'
import { earlyExit, killTerminal, lastLine, linkSession, spawnTerminal, terminalForPid } from './terminals.ts'
import { isAlive, readJSON, run } from './util.ts'

export type SessionState = 'starting' | 'working' | 'background' | 'idle' | 'needs_you' | 'ended' | 'unmanaged' | 'unknown'

/** Work a session left running when its turn ended (cs 0.4.0+). */
export interface BackgroundTask {
  type: string // shell, subagent, monitor, workflow, …
  description: string
  detail: string // the command, agent type or workflow name
}

/** Which tool a session runs and an account signs in to (cs 0.5.0+). */
export type Agent = 'claude' | 'codex'

export interface Session {
  id: string
  agent: Agent
  name: string
  project: string
  projectRoot: string
  cwd: string
  state: SessionState
  stateLabel: string
  profile: string
  account: string
  org: string
  model: string
  managed: boolean
  running: boolean
  wrapperPid: number
  startedAt: string | null
  updatedAt: string | null
  contextPct: number | null
  costUSD: number | null
  tasks: { done: number; total: number; current: string; known: boolean }
  background: BackgroundTask[] // only meaningful while state is 'background'
  models: string
  fiveHour: string
  week: string
  fiveHourLevel: number
  weekLevel: number
  plan: string
  notAllowed: boolean
  transcriptPath: string
  /** The last message a person sent; read only for sessions in a Central terminal. */
  lastPrompt: LastPrompt | null
  terminalId?: string
}

export interface Account {
  name: string
  kind: Agent
  label: string
  email: string
  org: string
  plan: string
  seen: string
  fiveHour: string
  week: string
  resets: string
  level: number
  active: number
  note: string
  bars: { label: string; pct: number; level: number; detail: string }[]
  byModel: { label: string; text: string }[]
  signedIn: boolean | null
  configDir: string
  addedAt: string | null
}

export interface Status {
  sessions: Session[]
  accounts: Account[]
  csFound: boolean
  csVersion: string
  csMin: string // the oldest cs Central works with
  csProblem: string | null // cs missing, unreadable or too old; shown on every view
  github: GitHubAuth // whether GitHub accepts the saved gh sign-in
  computedAt: number | null
  usageAt: number | null
  refreshing: boolean
  error: string | null
}

const SESSIONS_DIR = join(CS_HOME, 'state', 'sessions')
const RECENT_MS = 24 * 3600 * 1000

let csRows = new Map<string, any>()
let csAccounts: any[] = []
let signedIn = new Map<string, boolean>()
let computedAt: number | null = null
let usageAt: number | null = null
let refreshing = false
let lastError: string | null = null
let current: Status | null = null
let lastStates = new Map<string, SessionState>()

function normState(s: string | undefined): SessionState {
  switch ((s || '').toLowerCase().replace(/\s+/g, '_')) {
    case 'starting':
      return 'starting'
    case 'working':
      return 'working'
    case 'background':
      return 'background'
    case 'idle':
      return 'idle'
    case 'needs_you':
      return 'needs_you'
    case 'ended':
      return 'ended'
    case 'unmanaged':
      return 'unmanaged'
  }
  // cs status prints "background: 2 agents, 1 shell".
  if ((s || '').toLowerCase().startsWith('background')) return 'background'
  return 'unknown'
}

/** What a session left running, e.g. "2 agents, 1 shell" (as cs says it). */
export function backgroundSummary(tasks: BackgroundTask[]) {
  const count = new Map<string, number>()
  for (const t of tasks) {
    const kind = t.type === 'subagent' ? 'agent' : t.type || 'task'
    count.set(kind, (count.get(kind) || 0) + 1)
  }
  return [...count].map(([k, n]) => `${n} ${n === 1 ? k : k + 's'}`).join(', ')
}

function backgroundOf(raw: any): BackgroundTask[] {
  if (!Array.isArray(raw)) return []
  return raw.map((t) => ({ type: String(t?.Type || ''), description: String(t?.Description || ''), detail: String(t?.Detail || '') }))
}

const STATE_LABEL: Record<SessionState, string> = {
  starting: 'Starting',
  working: 'Working',
  background: 'Background',
  idle: 'Idle',
  needs_you: 'Needs you',
  ended: 'Ended',
  unmanaged: 'Outside cs',
  unknown: 'Running',
}

function readRaw(): Map<string, any> {
  const out = new Map<string, any>()
  let files: string[] = []
  try {
    files = readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'))
  } catch {
    return out
  }
  for (const f of files) {
    const s = readJSON<any>(join(SESSIONS_DIR, f), null)
    if (s?.ID) out.set(s.ID, s)
  }
  return out
}

function build(): Status {
  const raw = readRaw()
  const now = Date.now()
  const ids = new Set<string>([...csRows.keys()])
  for (const [id, s] of raw) {
    const updated = Date.parse(s.UpdatedAt || '') || 0
    if (now - updated < RECENT_MS || isAlive(s.WrapperPID)) ids.add(id)
  }
  const sessions: Session[] = []
  for (const id of ids) {
    const s = raw.get(id) || {}
    const r = csRows.get(id) || {}
    let state = normState(s.State || r.State)
    if (r.State && normState(r.State) === 'unmanaged' && !s.State) state = 'unmanaged'
    const pidAlive = isAlive(s.WrapperPID)
    let running = state === 'ended' ? false : s.WrapperPID ? pidAlive : Boolean(r.Running)
    if (!running && state !== 'ended' && state !== 'unmanaged' && s.WrapperPID) state = 'ended'
    const root = s.ProjectRoot || s.Cwd || ''
    const background = state === 'background' ? backgroundOf(s.Background) : []
    const what = backgroundSummary(background)
    const terminalId = running && s.WrapperPID ? terminalForPid(s.WrapperPID) : undefined
    sessions.push({
      id,
      agent: s.Agent === 'codex' || r.Agent === 'codex' ? 'codex' : 'claude',
      name: s.Name || r.Session || id.slice(0, 8),
      project: r.Project || (root ? basename(root) : '—'),
      projectRoot: root,
      cwd: s.Cwd || root,
      state,
      stateLabel: state === 'background' && what ? `Background · ${what}` : STATE_LABEL[state] || r.State || '',
      profile: s.Profile || r.Profile || '',
      account: s.Identity?.Email || r.Account || '',
      org: s.Identity?.OrgName || '',
      model: s.Model || '',
      managed: Boolean(s.Managed),
      running,
      wrapperPid: s.WrapperPID || 0,
      startedAt: s.StartedAt || null,
      updatedAt: s.UpdatedAt || null,
      contextPct: typeof s.ContextPct === 'number' ? s.ContextPct : null,
      costUSD: typeof s.CostUSD === 'number' ? s.CostUSD : null,
      tasks: {
        done: s.Tasks?.Done ?? 0,
        total: s.Tasks?.Total ?? 0,
        current: s.Tasks?.Current ?? '',
        known: Boolean(s.Tasks?.Known),
      },
      background,
      models: r.Models && r.Models !== '—' ? r.Models : '',
      fiveHour: r.FiveHour || '—',
      week: r.Week || '—',
      fiveHourLevel: r.FiveHourLevel || 0,
      weekLevel: r.WeekLevel || 0,
      plan: r.Plan && r.Plan !== '—' ? r.Plan : '',
      notAllowed: Boolean(r.NotAllowed),
      transcriptPath: s.TranscriptPath || '',
      lastPrompt: terminalId ? lastPrompt(s.TranscriptPath || '') : null,
      terminalId,
    })
  }
  for (const s of sessions) if (s.terminalId) linkSession(s.terminalId, s.id, s.name)
  const order: Record<SessionState, number> = { needs_you: 0, working: 1, background: 2, starting: 3, idle: 4, unknown: 5, unmanaged: 6, ended: 7 }
  sessions.sort(
    (a, b) =>
      Number(b.running) - Number(a.running) ||
      order[a.state] - order[b.state] ||
      (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0),
  )

  const registry = readJSON<Record<string, any>>(join(CS_HOME, 'accounts.json'), {})
  const names = new Set<string>(['default', ...Object.keys(registry), ...csAccounts.map((a) => a.Name)])
  const accounts: Account[] = [...names].map((name) => {
    const a = csAccounts.find((x) => x.Name === name) || {}
    const label: string = a.Label || ''
    return {
      name,
      kind: (a.Kind || registry[name]?.Kind) === 'codex' ? 'codex' : 'claude',
      label,
      email: label.includes('@') ? label.split(' ')[0] : '',
      org: a.Org || '',
      plan: a.Plan || '',
      seen: a.Seen || '',
      fiveHour: a.FiveHour || '—',
      week: a.Week || '—',
      resets: a.Resets || '',
      level: a.Level || 0,
      active: sessions.filter((s) => s.running && s.profile === name).length,
      note: a.Note || '',
      bars: (a.Bars || []).map((b: any) => ({ label: b.Label, pct: b.Pct, level: b.Level, detail: b.Detail })),
      byModel: (a.ByModel || []).map((m: any) => ({ label: m.Label, text: m.Text })),
      signedIn: signedIn.has(name) ? signedIn.get(name)! : null,
      configDir: name === 'default' ? join(HOME, '.claude') : registry[name]?.ConfigDir || join(CS_HOME, 'accounts', name),
      addedAt: registry[name]?.AddedAt || null,
    }
  })

  const cs = csCheck()
  return {
    sessions,
    accounts,
    csFound: cs.found,
    csVersion: cs.version,
    csMin: cs.min,
    csProblem: cs.problem,
    github: gitHubAuth(),
    computedAt,
    usageAt,
    refreshing,
    error: lastError,
  }
}

function notify(s: Session) {
  const desktop = !!settings().desktopNotifications
  hub.broadcast({ t: 'notify', kind: 'needs_you', sessionId: s.id, title: s.name, body: `${s.project} is waiting for you`, desktop })
  if (!desktop) return
  // Central.app posts its own notification (with its name and icon, opening the
  // session on click). osascript's would be attributed to Script Editor, so it's
  // only the fallback for when the app isn't open.
  if (hub.appConnected) return
  const esc = (x: string) => x.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  execFile(
    '/usr/bin/osascript',
    ['-e', `display notification "${esc(s.project)} is waiting for you" with title "${esc(s.name)}" subtitle "Central" sound name "Tink"`],
    { env: cleanEnv() },
    () => {},
  )
}

function tick() {
  const next = build()
  for (const s of next.sessions) {
    const prev = lastStates.get(s.id)
    if (s.state === 'needs_you' && prev && prev !== 'needs_you') notify(s)
    lastStates.set(s.id, s.state)
  }
  const changed = JSON.stringify(next) !== JSON.stringify(current)
  current = next
  if (changed) hub.broadcast({ t: 'status', status: current })
}

async function computeFromCs(withUsage: boolean) {
  if (!existsSync(CS_BIN)) {
    lastError = null // csProblem says so, on every view
    return
  }
  if (withUsage) {
    refreshing = true
    tick()
  }
  const args = ['status', '--json']
  if (!withUsage) args.push('--no-refresh')
  const r = await run(CS_BIN, args, { timeout: withUsage ? 120_000 : 30_000, cwd: HOME })
  if (withUsage) refreshing = false
  if (r.code !== 0) {
    lastError = (r.stderr || r.stdout).trim().replace(/^cs: /, '') || 'cs status failed'
    tick()
    return
  }
  try {
    const d = JSON.parse(r.stdout)
    csRows = new Map((d.Sessions || []).map((s: any) => [s.ID, s]))
    csAccounts = d.Accounts || []
    computedAt = Date.now()
    if (withUsage) usageAt = Date.now()
    lastError = null
  } catch {
    lastError = 'cs status returned something unexpected'
  }
  tick()
}

async function readSignedIn() {
  if (!existsSync(CS_BIN)) return
  const r = await run(CS_BIN, ['account', 'list'], { timeout: 20_000, cwd: HOME })
  if (r.code !== 0) return
  const m = new Map<string, boolean>()
  for (const line of r.stdout.split('\n')) {
    const name = line.trim().split(/\s+/)[0]
    if (!name) continue
    m.set(name, !/signed out\s*$/.test(line))
  }
  signedIn = m
}

let slowBusy = false
async function slow(withUsage = false) {
  if (slowBusy) return
  slowBusy = true
  try {
    await computeFromCs(withUsage)
  } finally {
    slowBusy = false
  }
}

export function getStatus(): Status {
  if (!current) current = build()
  return current
}

export function findSession(id: string) {
  return getStatus().sessions.find((s) => s.id === id)
}

function splitArgs(s: string) {
  return (s || '').trim().split(/\s+/).filter(Boolean)
}

/** Whether a registered account is a Codex login. */
function isCodexAccount(name: string | undefined) {
  return !!name && getStatus().accounts.some((a) => a.name === name && a.kind === 'codex')
}

/**
 * The extra flags for a launch. The default flags in Settings are Claude's, so
 * a Codex session only gets flags passed for it.
 */
function launchFlags(given: string | undefined, codex: boolean) {
  return splitArgs(given ?? (codex ? '' : settings().defaultClaudeArgs))
}

export function startSession(o: { cwd: string; account?: string; agent?: string; name?: string; prompt?: string; claudeArgs?: string; title?: string }) {
  const argv = [CS_BIN, 'new']
  // The default account in Settings is a Claude one; asking for Codex without
  // naming an account lets cs pick among the Codex accounts.
  const account = o.account || (o.agent === 'codex' ? '' : settings().defaultAccount)
  const codex = o.agent === 'codex' || isCodexAccount(account)
  if (codex) argv.push('--codex')
  if (account) argv.push('-a', account)
  // cs reads the value after -n/--prompt verbatim, but keep a leading dash from looking like a flag.
  if (o.name) argv.push('-n', o.name.replace(/^-+/, '').trim() || 'session')
  if (o.prompt) argv.push('--prompt', o.prompt.startsWith('-') ? ' ' + o.prompt : o.prompt)
  const extra = launchFlags(o.claudeArgs, codex)
  if (extra.length) argv.push('--', ...extra)
  const t = spawnTerminal({ title: o.title || o.name || 'New session', cwd: o.cwd, kind: 'session', argv })
  setTimeout(tick, 1500)
  return t
}

const SESSION_ID = /^[0-9a-fA-F][0-9a-fA-F-]{7,63}$/
const ACCOUNT = /^[a-z0-9][a-z0-9_-]{0,30}$/

export function register(app: Express) {
  // Everything that reaches cs as an argument must not look like an option.
  const checkSession = (req: any, res: any, next: any) =>
    SESSION_ID.test(String(req.params.id)) ? next() : res.status(400).json({ error: 'Not a session id.' })
  const checkAccount = (req: any, res: any, next: any) =>
    ACCOUNT.test(String(req.params.name)) ? next() : res.status(400).json({ error: 'Not an account name.' })
  app.use('/api/sessions/:id', checkSession)
  app.use('/api/accounts/:name', checkAccount)
  setInterval(tick, 2000)
  onGitHubChange(tick)
  // First a quick read of what cs already knows, then fresh usage.
  slow(false)
    .then(() => readSignedIn())
    .then(() => {
      if (settings().refreshUsage) return slow(true)
    })
  setInterval(() => slow(false), 20_000)
  setInterval(() => settings().refreshUsage && slow(true), 5 * 60_000)
  setInterval(readSignedIn, 60_000)
  // Re-checked when the binary changes, so an upgrade clears the warning.
  checkCs().then(tick)
  setInterval(() => checkCs().then(tick), 5000)

  hub.on('hello', (c) => hub.send(c, { t: 'status', status: getStatus() }))

  app.get('/api/status', (_req, res) => {
    res.json(getStatus())
  })

  app.post('/api/status/refresh', async (req, res) => {
    await slow(Boolean(req.body?.usage))
    await readSignedIn()
    tick()
    res.json(getStatus())
  })

  app.post('/api/sessions', (req, res) => {
    const b = req.body || {}
    if (!b.cwd || typeof b.cwd !== 'string' || !existsSync(b.cwd)) return res.status(400).json({ error: 'Choose a folder that exists.' })
    if (b.account && !ACCOUNT.test(String(b.account))) return res.status(400).json({ error: 'Not an account name.' })
    if (b.agent !== undefined && b.agent !== 'claude' && b.agent !== 'codex') return res.status(400).json({ error: 'Not a tool Central can start.' })
    if (b.name !== undefined && typeof b.name !== 'string') return res.status(400).json({ error: 'Name must be text.' })
    if (b.prompt !== undefined && typeof b.prompt !== 'string') return res.status(400).json({ error: 'First message must be text.' })
    res.json(startSession(b))
  })

  app.post('/api/sessions/:id/resume', async (req, res) => {
    const s = findSession(req.params.id)
    const b = req.body || {}
    if (b.account && !ACCOUNT.test(String(b.account))) return res.status(400).json({ error: 'Not an account name.' })
    const argv = [CS_BIN, 'resume', req.params.id]
    if (b.account) argv.push('-a', String(b.account))
    if (b.compact) argv.push('--compact')
    if (b.force) argv.push('--force')
    const extra = launchFlags(b.claudeArgs, s?.agent === 'codex' || isCodexAccount(b.account))
    if (extra.length) argv.push('--', ...extra)
    const t = spawnTerminal({
      title: s?.name || b.title || 'Resumed session',
      cwd: s?.cwd || b.cwd,
      kind: 'session',
      sessionId: req.params.id,
      argv,
    })
    // cs refuses some resumes at once (no such session, already open
    // elsewhere). Say why, instead of leaving a terminal that has already
    // ended and looks just like the one the user clicked in.
    const ended = await earlyExit(t.id, 1500)
    if (ended && ended.code !== 0) {
      killTerminal(t.id)
      return res.status(409).json({ error: lastLine(ended.output) || `cs resume ended with code ${ended.code}` })
    }
    setTimeout(tick, 1500)
    res.json(t)
  })

  app.post('/api/sessions/:id/switch', async (req, res) => {
    const b = req.body || {}
    if (!b.account || !ACCOUNT.test(String(b.account))) return res.status(400).json({ error: 'Choose an account.' })
    if (findSession(req.params.id)?.agent === 'codex') {
      return res.json({ ok: false, message: "A running Codex session can't change account. End it, then resume it under the other account." })
    }
    const args = ['switch', req.params.id, String(b.account)]
    if (b.mode === 'compact') args.push('--compact')
    if (b.mode === 'as-is') args.push('--yes')
    if (b.force) args.push('--force')
    const r = await run(CS_BIN, args, { timeout: 30_000, cwd: HOME })
    const text = (r.stdout + r.stderr).trim().replace(/^cs: /gm, '')
    if (r.code === 0) {
      setTimeout(tick, 1000)
      return res.json({ ok: true, message: text })
    }
    if (/different organization/i.test(text)) return res.json({ ok: false, crossOrg: true, message: text })
    res.json({ ok: false, message: text })
  })

  app.post('/api/accounts', (req, res) => {
    const name = String(req.body?.name || '').trim()
    if (!/^[a-z0-9][a-z0-9_-]{0,30}$/.test(name)) return res.status(400).json({ error: 'Use lower-case letters, numbers, - or _.' })
    const codex = req.body?.kind === 'codex'
    const argv = [CS_BIN, 'account', 'add', name]
    if (codex) argv.push('--codex')
    res.json(spawnTerminal({ title: `Sign in: ${name}${codex ? ' (Codex)' : ''}`, kind: 'command', argv }))
  })
  app.post('/api/accounts/:name/login', (req, res) => {
    res.json(spawnTerminal({ title: `Sign in: ${req.params.name}`, kind: 'command', argv: [CS_BIN, 'account', 'login', req.params.name] }))
  })
  app.delete('/api/accounts/:name', (req, res) => {
    if (req.params.name === 'default') return res.status(400).json({ error: 'The default account is ~/.claude itself and cannot be removed.' })
    res.json(spawnTerminal({ title: `Remove ${req.params.name}`, kind: 'command', argv: [CS_BIN, 'account', 'remove', req.params.name] }))
  })
}
