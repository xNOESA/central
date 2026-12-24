// Projects: every repository you work in, with git state, plan progress
// (found the way `cs` finds it), a Central-owned board, and cs's
// per-project settings.
//
// Discovery is the union of cs's project settings, the roots of known
// sessions, pinned projects, and git repositories one or two levels under
// the workspace folders. Git is read in parallel, cached for ~20s, and the
// list never waits long for a slow repository: it answers with whatever is
// cached and finishes refreshing in the background.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Express, Request, Response } from 'express'
import { CS_BIN, CS_HOME, DATA_DIR, GH_BIN, GIT_BIN, HOME, which } from './config.ts'
import { getStatus } from './sessions.ts'
import type { Session } from './sessions.ts'
import { settings, updateSettings } from './settings.ts'
import { backup, hash, readJSON, run, writeFileAtomic, writeJSON } from './util.ts'

// ---------- types ----------

export interface GitSummary {
  branch: string
  dirty: number
  ahead: number
  behind: number
  remote: string
  lastCommit: { subject: string; at: string } | null
}

export interface PlanSummary {
  done: number
  total: number
  label: string
  file: string | null
}

export interface BoardCounts {
  backlog: number
  next: number
  doing: number
  done: number
}

export interface ProjectSummary {
  root: string
  name: string
  pinned: boolean
  git: GitSummary | null
  plan: PlanSummary | null
  board: BoardCounts
  sessions: { running: number; total: number; needsYou: number }
  lastActivity: string | null
}

export interface PlanItem {
  line: number
  text: string
  raw: string
  checked: boolean
  heading: string
  indent: number
}

export type Column = 'backlog' | 'next' | 'doing' | 'done'
const COLUMNS: Column[] = ['backlog', 'next', 'doing', 'done']

export interface Card {
  id: string
  title: string
  notes: string
  column: Column
  order: number
  createdAt: string
  updatedAt: string
  sessionId?: string
}

export interface Board {
  root: string
  cards: Card[]
  updatedAt: string | null
}

interface CsProjectSettings {
  PlanFile?: string
  PlanCommand?: string
  DefaultAccount?: string
  AllowedAccounts?: string[]
  Launch?: string
}

// ---------- small helpers ----------

const PINS_FILE = join(DATA_DIR, 'projects.json')
const BOARDS_DIR = join(DATA_DIR, 'boards')
const CS_PROJECTS_FILE = join(CS_HOME, 'projects.json')

const GIT_TTL = 20_000
const LIST_WAIT = 1500
const PR_TTL = 120_000
const PLAN_CMD_TTL = 60_000

function isDir(p: string) {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms))
}

function within(child: string, parent: string) {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
}

function maxIso(...ts: (string | null | undefined)[]): string | null {
  let best = 0
  for (const t of ts) {
    const n = t ? Date.parse(t) : NaN
    if (isFinite(n) && n > best) best = n
  }
  return best ? new Date(best).toISOString() : null
}

/** A handful of git processes at a time, so a cold list doesn't fork 60 at once. */
let gitActive = 0
const gitQueue: (() => void)[] = []
async function git(cwd: string, args: string[], timeout = 5000) {
  if (gitActive >= 10) await new Promise<void>((r) => gitQueue.push(r))
  gitActive++
  try {
    return await run(GIT_BIN, ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], { cwd, timeout, env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } })
  } finally {
    gitActive--
    gitQueue.shift()?.()
  }
}

/**
 * Stale-while-revalidate cache: get() returns the cached value (possibly
 * stale) and kicks off one refresh when it is older than ttl.
 */
function swr<T>(ttl: number) {
  const map = new Map<string, { at: number; value?: T; has: boolean; pending: Promise<T> | null }>()
  return {
    peek(key: string) {
      const e = map.get(key)
      return e?.has ? e.value : undefined
    },
    /** Ensure fresh (starting a refresh if stale); returns the in-flight promise or the cached value. */
    load(key: string, fn: () => Promise<T>, force = false): Promise<T> {
      let e = map.get(key)
      if (!e) {
        e = { at: 0, has: false, pending: null }
        map.set(key, e)
      }
      const entry = e
      if (!force && entry.has && Date.now() - entry.at < ttl) return Promise.resolve(entry.value as T)
      if (entry.pending) return entry.pending
      entry.pending = fn()
        .then((v) => {
          entry.value = v
          entry.has = true
          entry.at = Date.now()
          return v
        })
        .finally(() => {
          entry.pending = null
        })
      return entry.pending
    },
    drop(key: string) {
      map.delete(key)
    },
  }
}

// ---------- discovery ----------

function csProjects(): Record<string, CsProjectSettings> {
  return readJSON<Record<string, CsProjectSettings>>(CS_PROJECTS_FILE, {})
}

function pins(): string[] {
  const p = readJSON<{ pinned?: string[] }>(PINS_FILE, {})
  return Array.isArray(p.pinned) ? p.pinned.filter((x) => typeof x === 'string') : []
}

function savePins(list: string[]) {
  writeJSON(PINS_FILE, { pinned: [...new Set(list)] })
}

const rootCache = new Map<string, { root: string; at: number }>()

/** The project a directory belongs to, as cs computes it: the main repository of a git checkout, or the directory itself. */
async function normalize(p: string): Promise<string | null> {
  if (!p || !isAbsolute(p)) return null
  p = resolve(p)
  if (!isDir(p)) return null
  try {
    if (lstatSync(join(p, '.git')).isDirectory()) return p
  } catch {}
  const c = rootCache.get(p)
  if (c && Date.now() - c.at < 10 * 60_000) return c.root
  let root = p
  const r = await git(p, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 3000)
  if (r.code === 0) {
    const common = r.stdout.trim()
    if (isAbsolute(common) && basename(common) === '.git') root = dirname(common)
    else {
      const t = await git(p, ['rev-parse', '--show-toplevel'], 3000)
      const top = t.stdout.trim()
      if (t.code === 0 && isAbsolute(top)) root = top
    }
  }
  rootCache.set(p, { root, at: Date.now() })
  return root
}

const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'Library', 'Applications'])

function scanWorkspace(dir: string): string[] {
  const out: string[] = []
  const hasGit = (p: string) => existsSync(join(p, '.git'))
  const children = (p: string) => {
    try {
      return readdirSync(p, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name))
        .map((d) => join(p, d.name))
    } catch {
      return []
    }
  }
  for (const c of children(dir)) {
    if (hasGit(c)) out.push(c)
    else for (const g of children(c)) if (hasGit(g)) out.push(g)
  }
  return out
}

let scanCache: { at: number; key: string; roots: string[] } | null = null
function workspaceRepos(): string[] {
  const roots = settings().workspaceRoots || []
  const key = roots.join('\n')
  if (scanCache && scanCache.key === key && Date.now() - scanCache.at < 60_000) return scanCache.roots
  const found: string[] = []
  for (const r of roots) {
    const dir = r.startsWith('~') ? join(HOME, r.slice(1)) : r
    if (isDir(dir)) found.push(...scanWorkspace(dir))
  }
  scanCache = { at: Date.now(), key, roots: found }
  return found
}

/** Session root → normalized project root, cached by the normalize cache. */
async function sessionRoots(sessions: Session[]) {
  const map = new Map<string, string>()
  await Promise.all(
    [...new Set(sessions.map((s) => s.projectRoot).filter(Boolean))].map(async (r) => {
      const n = await normalize(r)
      if (n) map.set(r, n)
    }),
  )
  return map
}

async function discover(): Promise<{ roots: string[]; sessionMap: Map<string, string>; sessions: Session[] }> {
  const hidden = new Set(settings().hiddenProjects || [])
  const sessions = getStatus().sessions
  const sessionMap = await sessionRoots(sessions)
  const candidates = new Set<string>([...Object.keys(csProjects()), ...pins(), ...workspaceRepos()])
  const out = new Set<string>(sessionMap.values())
  await Promise.all(
    [...candidates].map(async (c) => {
      const n = await normalize(c)
      if (n) out.add(n)
    }),
  )
  for (const h of hidden) out.delete(h)
  // Never list the home folder itself or the filesystem root as a project.
  out.delete(HOME)
  out.delete('/')
  return { roots: [...out], sessionMap, sessions }
}

/** Accept a root from the client only if it is a real directory we know of, or one under HOME. */
async function checkRoot(input: unknown): Promise<string | null> {
  if (typeof input !== 'string' || !input || input.length > 4096 || !isAbsolute(input)) return null
  const p = resolve(input)
  if (!isDir(p)) return null
  if (within(p, HOME)) return p
  const { roots } = await discover()
  return roots.includes(p) || pins().includes(p) ? p : null
}

export async function rootFrom(req: Request, res: Response, from: 'query' | 'body' = 'body'): Promise<string | null> {
  const raw = from === 'query' ? req.query.root : req.body?.root
  const root = await checkRoot(raw)
  if (!root) {
    res.status(400).json({ error: 'That project folder was not found.' })
    return null
  }
  return root
}

// ---------- git ----------

const gitCache = swr<GitSummary | null>(GIT_TTL)

async function readGit(root: string): Promise<GitSummary | null> {
  if (!existsSync(join(root, '.git'))) return null
  const [st, log, remote] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'], 6000),
    git(root, ['log', '-1', '--format=%s%x1f%cI'], 4000),
    git(root, ['config', '--get', 'remote.origin.url'], 3000),
  ])
  if (st.code !== 0 && log.code !== 0) return null
  let branch = ''
  let ahead = 0
  let behind = 0
  let dirty = 0
  for (const line of st.stdout.split('\n')) {
    if (!line) continue
    if (line.startsWith('# branch.head ')) branch = line.slice(14).trim()
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line)
      if (m) {
        ahead = Number(m[1])
        behind = Number(m[2])
      }
    } else if (!line.startsWith('#')) dirty++
  }
  if (branch === '(detached)') {
    const sha = await git(root, ['rev-parse', '--short', 'HEAD'], 2000)
    branch = sha.code === 0 ? `detached at ${sha.stdout.trim()}` : 'detached'
  }
  let remoteUrl = remote.code === 0 ? remote.stdout.trim() : ''
  if (!remoteUrl) {
    const any = await git(root, ['remote'], 2000)
    const first = any.stdout.split('\n').find(Boolean)
    if (first) {
      const u = await git(root, ['config', '--get', `remote.${first}.url`], 2000)
      remoteUrl = u.stdout.trim()
    }
  }
  let lastCommit: GitSummary['lastCommit'] = null
  if (log.code === 0 && log.stdout.trim()) {
    const [subject, at] = log.stdout.trim().split('\x1f')
    lastCommit = { subject: subject || '', at: at ? new Date(at).toISOString() : '' }
  }
  return { branch, dirty, ahead, behind, remote: remoteUrl, lastCommit }
}

function loadGit(root: string, force = false) {
  return gitCache.load(root, () => readGit(root).catch(() => null), force)
}

// ---------- plan ----------

const CHECKBOX = /^(\s*)[-*]\s+\[([ xX])\]\s?(.*)$/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/

function parsePlan(text: string): PlanItem[] {
  const items: PlanItem[] = []
  let heading = ''
  let fence = false
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '')
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence
    if (!fence) {
      const h = HEADING.exec(raw)
      if (h) {
        heading = h[2]
        continue
      }
    }
    // Counted inside fences too, like cs.
    const m = CHECKBOX.exec(raw)
    if (m) {
      items.push({
        line: i + 1,
        raw,
        text: m[3].trim(),
        checked: m[2] !== ' ',
        heading,
        indent: Math.floor(m[1].replace(/\t/g, '  ').length / 2),
      })
    }
  }
  return items
}

function readItems(path: string): PlanItem[] | null {
  try {
    return parsePlan(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function mtimeOf(p: string) {
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}

/** The plan file cs would read for this root, with its items. */
function findPlanFile(root: string, s: CsProjectSettings): { file: string; abs: string; items: PlanItem[] } | null {
  const rel = (abs: string) => (within(abs, root) ? relative(root, abs) : abs)
  if (s.PlanFile) {
    const abs = isAbsolute(s.PlanFile) ? s.PlanFile : join(root, s.PlanFile)
    const items = readItems(abs)
    return items ? { file: rel(abs), abs, items } : null
  }
  const dir = join(root, 'docs', 'superpowers', 'plans')
  try {
    const md = readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => join(dir, f))
      .sort((a, b) => mtimeOf(b) - mtimeOf(a))
    if (md.length) {
      const items = readItems(md[0])
      if (items && items.length) return { file: rel(md[0]), abs: md[0], items }
    }
  } catch {}
  for (const n of ['PLAN.md', 'TODO.md', join('docs', 'plan.md')]) {
    const abs = join(root, n)
    const items = readItems(abs)
    if (items && items.length) return { file: n, abs, items }
  }
  return null
}

const planCmdCache = swr<{ done: number; total: number; label: string } | null>(PLAN_CMD_TTL)

async function runPlanCommand(root: string, command: string) {
  const r = await run('/bin/sh', ['-c', command], { cwd: root, timeout: 5000 })
  if (r.code !== 0) return null
  const f = (r.stdout.split('\n')[0] || '').trim().split(/\s+/)
  if (f.length < 2) return null
  const done = Number(f[0])
  const total = Number(f[1])
  if (!Number.isInteger(done) || !Number.isInteger(total) || done < 0 || total <= 0 || done > total) return null
  let label = `${done}/${total}`
  if (f.length > 2) label = f.slice(2).join(' ') + ' ' + label
  return { done, total, label }
}

function loadPlanCommand(root: string, command: string) {
  return planCmdCache.load(`${root}\n${command}`, () => runPlanCommand(root, command).catch(() => null))
}

/** Plan summary as cs reports it: the command wins when set, else the file. */
async function planSummary(root: string, s: CsProjectSettings, wait: boolean): Promise<PlanSummary | null> {
  const found = findPlanFile(root, s)
  if (s.PlanCommand) {
    const key = `${root}\n${s.PlanCommand}`
    const p = loadPlanCommand(root, s.PlanCommand)
    const v = wait ? await p : planCmdCache.peek(key)
    return v ? { ...v, file: found?.file ?? null } : null
  }
  if (!found) return null
  const done = found.items.filter((i) => i.checked).length
  const total = found.items.length
  if (!total) return null
  return { done, total, label: `${done}/${total}`, file: found.file }
}

// ---------- board ----------

function boardPath(root: string) {
  return join(BOARDS_DIR, `${hash(root)}.json`)
}

function readBoard(root: string): Board {
  const b = readJSON<Partial<Board>>(boardPath(root), {})
  return { root, cards: Array.isArray(b.cards) ? b.cards : [], updatedAt: b.updatedAt || null }
}

function boardCounts(b: Board): BoardCounts {
  const c: BoardCounts = { backlog: 0, next: 0, doing: 0, done: 0 }
  for (const card of b.cards) if (card.column in c) c[card.column]++
  return c
}

let idSeq = 0
function newId() {
  return `c${Date.now().toString(36)}${(idSeq++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`
}

function validateCards(input: unknown, prev: Board): Card[] | string {
  if (!Array.isArray(input)) return 'Cards must be a list.'
  if (input.length > 2000) return 'That board has too many cards.'
  const before = new Map(prev.cards.map((c) => [c.id, c]))
  const now = new Date().toISOString()
  const seen = new Set<string>()
  const out: Card[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return 'Each card must be an object.'
    const c = raw as Record<string, unknown>
    const title = typeof c.title === 'string' ? c.title.trim() : ''
    if (!title) return 'Every card needs a title.'
    if (title.length > 500) return 'Card titles are limited to 500 characters.'
    const notes = typeof c.notes === 'string' ? c.notes : ''
    if (notes.length > 20000) return 'Card notes are limited to 20,000 characters.'
    const column = COLUMNS.includes(c.column as Column) ? (c.column as Column) : 'backlog'
    let id = typeof c.id === 'string' && /^[\w-]{1,64}$/.test(c.id) ? c.id : newId()
    if (seen.has(id)) id = newId()
    seen.add(id)
    const old = before.get(id)
    const card: Card = {
      id,
      title,
      notes,
      column,
      order: typeof c.order === 'number' && isFinite(c.order) ? c.order : out.length,
      createdAt: old?.createdAt || (typeof c.createdAt === 'string' ? c.createdAt : now),
      updatedAt: old && old.title === title && old.notes === notes && old.column === column && old.order === c.order ? old.updatedAt : now,
    }
    const sid = typeof c.sessionId === 'string' && c.sessionId.length <= 128 ? c.sessionId : undefined
    if (sid) card.sessionId = sid
    out.push(card)
  }
  // Normalize order within each column.
  for (const col of COLUMNS) {
    out
      .filter((c) => c.column === col)
      .sort((a, b) => a.order - b.order)
      .forEach((c, i) => (c.order = i))
  }
  return out
}

// ---------- summaries ----------

function sessionCounts(list: Session[]) {
  return {
    running: list.filter((s) => s.running).length,
    total: list.length,
    needsYou: list.filter((s) => s.running && s.state === 'needs_you').length,
  }
}

function sessionsFor(root: string, sessions: Session[], sessionMap: Map<string, string>) {
  return sessions.filter((s) => s.projectRoot && (sessionMap.get(s.projectRoot) || s.projectRoot) === root)
}

/** The sessions of a project: those in its main checkout and in its worktrees. */
export async function projectSessions(root: string): Promise<Session[]> {
  const sessions = getStatus().sessions
  return sessionsFor(root, sessions, await sessionRoots(sessions))
}

/** The plan file cs is told to read for a project, when it is told. */
export function projectPlanFile(root: string): string | undefined {
  return csProjects()[root]?.PlanFile || undefined
}

function summarize(root: string, git: GitSummary | null, plan: PlanSummary | null, sess: Session[], pinned: boolean): ProjectSummary {
  const board = readBoard(root)
  const latestSession = maxIso(...sess.map((s) => s.updatedAt))
  return {
    root,
    name: basename(root),
    pinned,
    git,
    plan,
    board: boardCounts(board),
    sessions: sessionCounts(sess),
    lastActivity: maxIso(git?.lastCommit?.at, latestSession, board.updatedAt),
  }
}

async function listProjects(force = false): Promise<ProjectSummary[]> {
  const { roots, sessionMap, sessions } = await discover()
  const cs = csProjects()
  const pinned = new Set(pins())
  // Start every refresh, then wait a short while; slow repos answer from cache.
  const loads = roots.map((r) => loadGit(r, force))
  const planLoads = roots.map((r) => planSummary(r, cs[r] || {}, true))
  await Promise.race([Promise.allSettled([...loads, ...planLoads]), sleep(LIST_WAIT)])
  const out: ProjectSummary[] = []
  for (const root of roots) {
    const git = gitCache.peek(root) ?? null
    const plan = await planSummary(root, cs[root] || {}, false)
    out.push(summarize(root, git, plan, sessionsFor(root, sessions, sessionMap), pinned.has(root)))
  }
  out.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (Date.parse(b.lastActivity || '') || 0) - (Date.parse(a.lastActivity || '') || 0) ||
      a.name.localeCompare(b.name),
  )
  return out
}

// ---------- detail ----------

interface PullRequest {
  number: number
  title: string
  state: string
  isDraft: boolean
  url: string
  headRefName: string
  updatedAt: string
}

const prCache = swr<{ items: PullRequest[]; error: string | null }>(PR_TTL)

function isGitHub(remote: string) {
  return /github\.com[:/]/i.test(remote)
}

async function readPRs(root: string): Promise<{ items: PullRequest[]; error: string | null }> {
  if (!GH_BIN) return { items: [], error: 'The GitHub CLI (gh) is not installed.' }
  const r = await run(GH_BIN, ['pr', 'list', '--json', 'number,title,state,isDraft,url,headRefName,updatedAt', '--limit', '10'], {
    cwd: root,
    timeout: 15_000,
    env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
  })
  if (r.code !== 0) return { items: [], error: (r.stderr || 'gh could not list pull requests.').trim().split('\n')[0] }
  try {
    const items = JSON.parse(r.stdout)
    return { items: Array.isArray(items) ? items : [], error: null }
  } catch {
    return { items: [], error: 'gh returned something unexpected.' }
  }
}

function loadPRs(root: string, force = false) {
  return prCache.load(root, () => readPRs(root).catch((e) => ({ items: [], error: String(e?.message || e) })), force)
}

async function readCommits(root: string) {
  const r = await git(root, ['log', '-15', '--format=%H%x1f%h%x1f%s%x1f%an%x1f%cI%x1e'], 5000)
  if (r.code !== 0) return []
  return r.stdout
    .split('\x1e')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [hash, short, subject, author, at] = s.split('\x1f')
      return { hash, short, subject, author, at: at ? new Date(at).toISOString() : '' }
    })
}

async function readChanges(root: string) {
  const r = await git(root, ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--untracked-files=normal'], 6000)
  if (r.code !== 0) return []
  return r.stdout
    .split('\n')
    .filter((l) => l.length > 3)
    .slice(0, 400)
    .map((l) => {
      const code = l.slice(0, 2)
      let path = l.slice(3)
      const arrow = path.indexOf(' -> ')
      if (arrow >= 0 && /[RC]/.test(code)) path = path.slice(arrow + 4)
      if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
      return { path, status: code, label: statusLabel(code) }
    })
}

function statusLabel(code: string) {
  if (code === '??') return 'new'
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'conflict'
  if (code.includes('R')) return 'renamed'
  if (code.includes('A')) return 'added'
  if (code.includes('D')) return 'deleted'
  if (code.includes('C')) return 'copied'
  return 'modified'
}

async function readBranches(root: string, current: string) {
  const r = await git(
    root,
    ['for-each-ref', '--sort=-committerdate', '--count=30', '--format=%(refname:short)%1f%(committerdate:iso-strict)%1f%(upstream:short)%1f%(upstream:track)', 'refs/heads'],
    5000,
  )
  if (r.code !== 0) return []
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, at, upstream, track] = l.split('\x1f')
      return { name, at: at ? new Date(at).toISOString() : '', upstream: upstream || '', track: (track || '').replace(/^\[|\]$/g, ''), current: name === current }
    })
}

function csSettingsView(s: CsProjectSettings) {
  return {
    planFile: s.PlanFile || '',
    planCommand: s.PlanCommand || '',
    defaultAccount: s.DefaultAccount || '',
    allowedAccounts: Array.isArray(s.AllowedAccounts) ? s.AllowedAccounts : [],
    launch: s.Launch || '',
  }
}

function openApps() {
  const apps: string[] = ['finder']
  if (existsSync('/Applications/Visual Studio Code.app') || which('code')) apps.push('vscode')
  if (existsSync('/Applications/Cursor.app') || which('cursor')) apps.push('cursor')
  apps.push('terminal')
  return apps
}

async function detail(root: string, forceGit = false) {
  const { sessionMap, sessions } = await discover()
  const cs = csProjects()
  const s = cs[root] || {}
  const g = await loadGit(root, forceGit)
  const [plan, commits, changes, branches] = await Promise.all([
    planSummary(root, s, true),
    g ? readCommits(root) : Promise.resolve([]),
    g ? readChanges(root) : Promise.resolve([]),
    g ? readBranches(root, g.branch) : Promise.resolve([]),
  ])
  const sess = sessionsFor(root, sessions, sessionMap)
  const summary = summarize(root, g, plan, sess, pins().includes(root))

  let prs: { items: PullRequest[]; error: string | null } | null = null
  let prsPending = false
  const github = Boolean(g && isGitHub(g.remote))
  if (github && GH_BIN) {
    const p = loadPRs(root)
    prs = (await Promise.race([p, sleep(2500).then(() => null)])) || null
    prsPending = !prs
  }
  const found = findPlanFile(root, s)
  return {
    ...summary,
    hidden: (settings().hiddenProjects || []).includes(root),
    commits,
    changes,
    branches,
    csSettings: csSettingsView(s),
    planItems: {
      file: found?.file ?? null,
      source: s.PlanCommand ? 'command' : found ? 'file' : null,
      items: found?.items ?? [],
    },
    sessionList: sess,
    github,
    ghAvailable: Boolean(GH_BIN),
    prs,
    prsPending,
    openWith: openApps(),
  }
}

// ---------- routes ----------

const SETTING_KEYS = ['plan.file', 'plan.command', 'default_account', 'allowed_accounts', 'launch']

export function register(app: Express) {
  app.get('/api/projects', async (req, res) => {
    res.json(await listProjects(req.query.refresh === '1'))
  })

  app.get('/api/projects/hidden', (_req, res) => {
    res.json((settings().hiddenProjects || []).map((root) => ({ root, name: basename(root), exists: isDir(root) })))
  })

  app.get('/api/projects/detail', async (req, res) => {
    const root = await rootFrom(req, res, 'query')
    if (!root) return
    res.json(await detail(root, req.query.refresh === '1'))
  })

  app.get('/api/projects/prs', async (req, res) => {
    const root = await rootFrom(req, res, 'query')
    if (!root) return
    const g = await loadGit(root)
    if (!g || !isGitHub(g.remote)) return res.json({ items: [], error: 'This project is not on GitHub.' })
    res.json(await loadPRs(root, req.query.refresh === '1'))
  })

  // ----- plan -----

  app.get('/api/projects/plan', async (req, res) => {
    const root = await rootFrom(req, res, 'query')
    if (!root) return
    const s = csProjects()[root] || {}
    const found = findPlanFile(root, s)
    res.json({
      summary: await planSummary(root, s, true),
      file: found?.file ?? null,
      source: s.PlanCommand ? 'command' : found ? 'file' : null,
      items: found?.items ?? [],
    })
  })

  app.post('/api/projects/plan/toggle', async (req, res) => {
    const root = await rootFrom(req, res)
    if (!root) return
    const { file, line, checked, expectedText } = req.body || {}
    if (typeof file !== 'string' || !file || !Number.isInteger(line) || line < 1 || typeof expectedText !== 'string') {
      return res.status(400).json({ error: 'Missing file, line or expected text.' })
    }
    const s = csProjects()[root] || {}
    const abs = resolve(isAbsolute(file) ? file : join(root, file))
    const configured = s.PlanFile ? resolve(isAbsolute(s.PlanFile) ? s.PlanFile : join(root, s.PlanFile)) : null
    if (!(within(abs, root) || abs === configured) || !/\.(md|markdown|txt)$/i.test(abs)) {
      return res.status(400).json({ error: 'Only markdown plan files inside the project can be changed.' })
    }
    let text: string
    try {
      text = readFileSync(abs, 'utf8')
    } catch {
      return res.status(404).json({ error: 'The plan file is gone.' })
    }
    const lines = text.split('\n')
    const current = (lines[line - 1] ?? '').replace(/\r$/, '')
    if (current !== expectedText) {
      return res.status(409).json({ error: 'The plan changed on disk. Reload it and try again.' })
    }
    const m = /^(\s*[-*]\s+\[)([ xX])(\].*)$/.exec(current)
    if (!m) return res.status(400).json({ error: 'That line is not a checklist item.' })
    const cr = lines[line - 1].endsWith('\r') ? '\r' : ''
    lines[line - 1] = m[1] + (checked ? 'x' : ' ') + m[3] + cr
    let mode = 0o644
    try {
      mode = statSync(abs).mode & 0o777
    } catch {}
    backup(abs)
    writeFileAtomic(abs, lines.join('\n'), mode)
    const items = parsePlan(lines.join('\n'))
    const done = items.filter((i) => i.checked).length
    res.json({ ok: true, items, done, total: items.length })
  })

  // ----- board -----

  app.get('/api/projects/board', async (req, res) => {
    const root = await rootFrom(req, res, 'query')
    if (!root) return
    res.json(readBoard(root))
  })

  app.put('/api/projects/board', async (req, res) => {
    const root = await rootFrom(req, res)
    if (!root) return
    const prev = readBoard(root)
    const cards = validateCards(req.body?.cards, prev)
    if (typeof cards === 'string') return res.status(400).json({ error: cards })
    const board: Board = { root, cards, updatedAt: new Date().toISOString() }
    writeJSON(boardPath(root), board)
    res.json(board)
  })

  // ----- cs settings -----

  app.post('/api/projects/settings', async (req, res) => {
    const root = await rootFrom(req, res)
    if (!root) return
    const key = String(req.body?.key || '')
    const value = req.body?.value == null ? '' : String(req.body.value)
    if (!SETTING_KEYS.includes(key)) return res.status(400).json({ error: `Unknown setting. Use one of ${SETTING_KEYS.join(', ')}.` })
    if (value.length > 4000 || /[\n\r\0]/.test(value)) return res.status(400).json({ error: 'Keep the value to a single line.' })
    const r = await run(CS_BIN, ['project', 'set', key, value.trim()], { cwd: root, timeout: 10_000 })
    if (r.code !== 0) {
      const msg = (r.stderr || r.stdout || 'cs could not save that setting.').trim().replace(/^cs: /gm, '')
      return res.status(400).json({ error: msg })
    }
    const s = csProjects()[root] || {}
    res.json({ ok: true, csSettings: csSettingsView(s), plan: await planSummary(root, s, true) })
  })

  // ----- pin / hide / open -----

  app.post('/api/projects/pin', async (req, res) => {
    const given = await rootFrom(req, res)
    if (!given) return
    const root = (await normalize(given)) || given
    const list = pins().filter((p) => p !== root && p !== given)
    if (req.body?.pinned) list.unshift(root)
    savePins(list)
    if (req.body?.pinned && (settings().hiddenProjects || []).includes(root)) {
      updateSettings({ hiddenProjects: settings().hiddenProjects.filter((p) => p !== root) })
    }
    res.json({ ok: true, root, pinned: Boolean(req.body?.pinned) })
  })

  app.post('/api/projects/hide', async (req, res) => {
    // A hidden project may have been deleted; accept any absolute path already in the list for unhiding.
    const raw = req.body?.root
    const hiddenNow = settings().hiddenProjects || []
    const hidden = Boolean(req.body?.hidden)
    let root: string | null = null
    if (!hidden && typeof raw === 'string' && hiddenNow.includes(raw)) root = raw
    else root = await rootFrom(req, res)
    if (!root) return
    const next = hiddenNow.filter((p) => p !== root)
    if (hidden) {
      next.push(root)
      savePins(pins().filter((p) => p !== root))
    }
    updateSettings({ hiddenProjects: next })
    res.json({ ok: true, hidden })
  })

  app.post('/api/projects/open', async (req, res) => {
    const root = await rootFrom(req, res)
    if (!root) return
    const appName = String(req.body?.app || 'finder')
    let args: string[]
    if (appName === 'finder') args = [root]
    else if (appName === 'vscode') args = ['-a', 'Visual Studio Code', root]
    else if (appName === 'cursor') args = ['-a', 'Cursor', root]
    else if (appName === 'terminal') args = ['-a', 'Terminal', root]
    else return res.status(400).json({ error: 'Unknown app.' })
    if (!openApps().includes(appName)) return res.status(400).json({ error: 'That app is not installed.' })
    const r = await run('/usr/bin/open', args, { timeout: 10_000 })
    if (r.code !== 0) return res.status(500).json({ error: (r.stderr || 'Could not open it.').trim() })
    res.json({ ok: true })
  })
}
