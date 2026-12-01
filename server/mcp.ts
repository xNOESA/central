// MCP server configuration across Claude Code accounts.
//
// Scopes:
//   user    – top-level `mcpServers` in an account's .claude.json
//   local   – `projects[<root>].mcpServers` in an account's .claude.json
//   project – <root>/.mcp.json, shared by every account
//   plugin  – provided by installed or organisation-synced plugins (read-only)
//
// Claude Code rewrites .claude.json constantly while sessions run, so user and
// local writes always go through `claude mcp add-json/remove` with the
// account's CLAUDE_CONFIG_DIR. Only .mcp.json is written directly.
//
// For safe testing, CENTRAL_MCP_TEST_HOME=<dir> swaps every account location:
// <dir>/accounts.json lists the accounts and <dir>/default is the config dir
// used for the `default` account.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { Express, Request, Response } from 'express'
import { CLAUDE_BIN, CLAUDE_DIR, CLAUDE_JSON, CS_HOME, DATA_DIR, HOME } from './config.ts'
import { backup, readJSON, run, writeFileAtomic } from './util.ts'

const TEST_HOME = process.env.CENTRAL_MCP_TEST_HOME ? resolve(process.env.CENTRAL_MCP_TEST_HOME) : null

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/
const HEALTH_TIMEOUT = 60_000
const CLI_TIMEOUT = 30_000

type Scope = 'user' | 'local' | 'project' | 'plugin'
type WritableScope = 'user' | 'local' | 'project'

export interface ServerDef {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  [k: string]: unknown
}

interface Account {
  name: string
  isDefault: boolean
  /** CLAUDE_CONFIG_DIR to launch with; null for the real default (unset). */
  configDir: string | null
  configFile: string
  claudeDir: string
}

export interface Entry {
  scope: Scope
  name: string
  def: ServerDef
  transport: string
  target: string
  account?: string
  root?: string
  plugin?: { id: string; name: string; source: 'installed' | 'synced'; enabled: boolean }
  file: string
}

type HealthStatus = 'connected' | 'failed' | 'pending' | 'auth' | 'disabled' | 'unconfigured' | 'unknown'

interface HealthResult {
  key: string
  account: string
  root: string | null
  at: number
  ok: boolean
  error?: string
  servers: Record<string, { status: HealthStatus; text: string; target: string }>
  raw: string
}

// ---------------------------------------------------------------- accounts

function listAccounts(): Account[] {
  const out: Account[] = []
  if (TEST_HOME) {
    const dir = join(TEST_HOME, 'default')
    out.push({ name: 'default', isDefault: true, configDir: dir, configFile: join(dir, '.claude.json'), claudeDir: dir })
  } else {
    out.push({ name: 'default', isDefault: true, configDir: null, configFile: CLAUDE_JSON, claudeDir: CLAUDE_DIR })
  }
  const file = TEST_HOME ? join(TEST_HOME, 'accounts.json') : join(CS_HOME, 'accounts.json')
  const raw = readJSON<Record<string, { Name?: string; ConfigDir?: string; Kind?: string }>>(file, {})
  for (const [key, a] of Object.entries(raw || {})) {
    const name = a?.Name || key
    const dir = a?.ConfigDir
    // Codex accounts have no Claude Code config, so no MCP servers to manage here.
    if (!dir || name === 'default' || !NAME_RE.test(name) || a?.Kind === 'codex') continue
    out.push({ name, isDefault: false, configDir: dir, configFile: join(dir, '.claude.json'), claudeDir: dir })
  }
  return out
}

function findAccount(name: unknown): Account {
  const a = listAccounts().find((x) => x.name === name)
  if (!a) throw new HttpError(400, `Unknown account: ${String(name)}`)
  return a
}

function accountEnv(a: Account): Record<string, string | undefined> {
  return { CLAUDE_CONFIG_DIR: a.configDir ?? undefined }
}

// ---------------------------------------------------------------- helpers

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function send(res: Response, fn: () => Promise<unknown> | unknown) {
  Promise.resolve()
    .then(fn)
    .then((v) => res.json(v))
    .catch((e: any) => res.status(e instanceof HttpError ? e.status : 500).json({ error: String(e?.message || e) }))
}

function isObj(v: unknown): v is Record<string, any> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function validName(name: unknown): string {
  if (typeof name !== 'string' || !NAME_RE.test(name))
    throw new HttpError(400, `Invalid server name "${String(name)}": use letters, numbers, dot, dash or underscore (up to 64).`)
  return name
}

function validRoot(root: unknown): string {
  if (typeof root !== 'string' || !root || !isAbsolute(root)) throw new HttpError(400, 'Project folder must be an absolute path.')
  let st
  try {
    st = statSync(root)
  } catch {
    throw new HttpError(400, `Folder not found: ${root}`)
  }
  if (!st.isDirectory()) throw new HttpError(400, `Not a folder: ${root}`)
  return resolve(root)
}

function isDir(p: string) {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function strMap(v: unknown, what: string): Record<string, string> | undefined {
  if (v === undefined || v === null) return undefined
  if (!isObj(v)) throw new Error(`${what} must be an object of strings`)
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v)) {
    if (!k) continue
    if (val === null || val === undefined) continue
    if (typeof val === 'object') throw new Error(`${what} "${k}" must be a string`)
    out[k] = String(val)
  }
  return Object.keys(out).length ? out : undefined
}

/** Turn whatever was pasted or submitted into a clean Claude Code definition. */
export function normalizeDef(raw: unknown): ServerDef {
  if (!isObj(raw)) throw new Error('Definition must be an object')
  let type = String(raw.type ?? raw.transport ?? '').toLowerCase().trim()
  if (['streamable-http', 'streamablehttp', 'streamable_http', 'http-stream'].includes(type)) type = 'http'
  if (type === 'websocket') type = 'ws'
  const url = raw.url ?? raw.serverUrl
  if (!type) {
    if (raw.command) type = 'stdio'
    else if (typeof url === 'string') type = /\/sse\/?$/.test(url) ? 'sse' : 'http'
  }
  if (type === 'stdio') {
    const command = typeof raw.command === 'string' ? raw.command.trim() : ''
    if (!command) throw new Error('A stdio server needs a command')
    let args: string[] = []
    if (Array.isArray(raw.args)) args = raw.args.map((a: unknown) => String(a))
    else if (raw.args !== undefined && raw.args !== null) throw new Error('args must be a list')
    const def: ServerDef = {}
    if (raw.type === 'stdio') def.type = 'stdio'
    def.command = command
    def.args = args
    const env = strMap(raw.env, 'env')
    if (env) def.env = env
    return def
  }
  if (type === 'http' || type === 'sse' || type === 'ws') {
    if (typeof url !== 'string' || !url.trim()) throw new Error(`A ${type} server needs a URL`)
    let u: URL
    try {
      u = new URL(url.trim())
    } catch {
      throw new Error(`Not a valid URL: ${url}`)
    }
    const okProto = type === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:']
    if (!okProto.includes(u.protocol)) throw new Error(`URL must start with ${okProto.map((p) => p + '//').join(' or ')}`)
    const def: ServerDef = { type, url: url.trim() }
    const headers = strMap(raw.headers, 'headers')
    if (headers) def.headers = headers
    if (typeof raw.headersHelper === 'string') def.headersHelper = raw.headersHelper
    if (isObj(raw.oauth)) def.oauth = raw.oauth
    return def
  }
  throw new Error(type ? `Unsupported transport "${type}"` : 'Needs a command (stdio) or a url (http/sse)')
}

function describe(def: ServerDef): { transport: string; target: string } {
  const t = String(def.type || (def.command ? 'stdio' : def.url ? 'http' : 'stdio')).toLowerCase()
  if (t === 'stdio') return { transport: 'stdio', target: [def.command, ...(def.args || [])].filter((x) => x !== undefined).join(' ') }
  return { transport: t, target: String(def.url || '') }
}

function readConfig(a: Account): Record<string, any> {
  return readJSON<Record<string, any>>(a.configFile, {}) || {}
}

function canonicalRoot(root: string) {
  try {
    return realpathSync(root)
  } catch {
    return root
  }
}

/** The key Claude Code uses for a folder: its git root (real path), else the folder. */
async function projectKey(root: string): Promise<string> {
  const r = await run('git', ['rev-parse', '--show-toplevel'], { cwd: root, timeout: 5000 })
  const top = r.code === 0 ? r.stdout.trim() : ''
  return canonicalRoot(top || root)
}

function localServers(cfg: Record<string, any>, key: string): Record<string, ServerDef> {
  const p = cfg.projects?.[key]
  return isObj(p?.mcpServers) ? p.mcpServers : {}
}

function readMcpJson(root: string): { servers: Record<string, ServerDef>; raw: Record<string, any> | null; error?: string } {
  const file = join(root, '.mcp.json')
  if (!existsSync(file)) return { servers: {}, raw: null }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return { servers: isObj(raw?.mcpServers) ? raw.mcpServers : {}, raw: isObj(raw) ? raw : {} }
  } catch (e: any) {
    return { servers: {}, raw: null, error: `Can't parse ${file}: ${e.message}` }
  }
}

// One queue per config file, so concurrent CLI writes never race each other.
const queues = new Map<string, Promise<unknown>>()
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) || Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  queues.set(
    key,
    next.catch(() => {}),
  )
  return next
}

// ---------------------------------------------------------------- plugins

function readServerFile(file: string): Record<string, ServerDef> {
  const j = readJSON<any>(file, null)
  if (!isObj(j)) return {}
  const m = isObj(j.mcpServers) ? j.mcpServers : j
  const out: Record<string, ServerDef> = {}
  for (const [k, v] of Object.entries(m)) if (isObj(v) && (v.command || v.url)) out[k] = v as ServerDef
  return out
}

function pluginServers(dir: string): { name: string; servers: Record<string, ServerDef> } {
  const manifest = readJSON<any>(join(dir, '.claude-plugin', 'plugin.json'), null) || readJSON<any>(join(dir, 'plugin.json'), null)
  const name = (isObj(manifest) && typeof manifest.name === 'string' && manifest.name) || basename(dir).replace(/~g\d+$/, '')
  let servers: Record<string, ServerDef> = {}
  const ref = isObj(manifest) ? manifest.mcpServers : undefined
  const refs = typeof ref === 'string' ? [ref] : Array.isArray(ref) ? ref.filter((x) => typeof x === 'string') : []
  if (isObj(ref)) servers = { ...readServerFileFromObj(ref) }
  for (const r of refs) Object.assign(servers, readServerFile(resolve(dir, r)))
  if (!Object.keys(servers).length && existsSync(join(dir, '.mcp.json'))) servers = readServerFile(join(dir, '.mcp.json'))
  return { name, servers }
}

function readServerFileFromObj(o: Record<string, any>): Record<string, ServerDef> {
  const out: Record<string, ServerDef> = {}
  for (const [k, v] of Object.entries(o)) if (isObj(v) && (v.command || v.url)) out[k] = v as ServerDef
  return out
}

function pluginEntries(a: Account): Entry[] {
  const out: Entry[] = []
  const seen = new Set<string>()
  const push = (e: Entry) => {
    // Claude loads one server per name; later copies of a plugin are ignored.
    if (seen.has(e.name)) return
    seen.add(e.name)
    out.push(e)
  }
  try {
    const pdir = join(a.claudeDir, 'plugins')
    const settings = readJSON<any>(join(a.claudeDir, 'settings.json'), {}) || {}
    const enabledMap: Record<string, boolean> = isObj(settings.enabledPlugins) ? settings.enabledPlugins : {}
    const installed = readJSON<any>(join(pdir, 'installed_plugins.json'), {}) || {}
    const plugins = isObj(installed.plugins) ? installed.plugins : {}
    for (const [id, installs] of Object.entries(plugins)) {
      const list = Array.isArray(installs) ? installs : [installs]
      const inst = list.find((x: any) => isObj(x) && typeof x.installPath === 'string' && (!x.scope || x.scope === 'user')) || list[0]
      if (!isObj(inst) || typeof inst.installPath !== 'string' || !isDir(inst.installPath)) continue
      const { name, servers } = pluginServers(inst.installPath)
      for (const [sname, def] of Object.entries(servers)) {
        push({
          scope: 'plugin',
          name: `plugin:${name}:${sname}`,
          def,
          ...describe(def),
          account: a.name,
          plugin: { id, name, source: 'installed', enabled: enabledMap[id] !== false },
          file: inst.installPath,
        })
      }
    }
    // Plugins synced from the account's organisation live under
    // plugins/synced/<orgUuid>_<accountUuid>/.
    const oauth = readConfig(a).oauthAccount
    if (isObj(oauth) && oauth.organizationUuid && oauth.accountUuid) {
      const sdir = join(pdir, 'synced', `${oauth.organizationUuid}_${oauth.accountUuid}`)
      const manifest = readJSON<any>(join(sdir, 'manifest.json'), null)
      const items: string[] = []
      if (isObj(manifest) && Array.isArray(manifest.plugins)) {
        for (const p of manifest.plugins) {
          if (!isObj(p) || typeof p.name !== 'string') continue
          const g = Number(p.generation) > 1 ? `~g${Number(p.generation)}` : ''
          items.push(p.name + g)
        }
      }
      for (const d of items) {
        const dir = join(sdir, d)
        if (!isDir(dir)) continue
        const { name, servers } = pluginServers(dir)
        const id = `${name}@synced`
        for (const [sname, def] of Object.entries(servers)) {
          push({
            scope: 'plugin',
            name: `plugin:${name}:${sname}`,
            def,
            ...describe(def),
            account: a.name,
            plugin: { id, name, source: 'synced', enabled: enabledMap[id] !== false },
            file: dir,
          })
        }
      }
    }
  } catch {
    // Plugin layouts change between Claude Code versions; never fail the view.
  }
  return out
}

// ---------------------------------------------------------------- listing

function knownRoots(accounts: Account[], extra: string[]): string[] {
  const roots = new Set<string>()
  for (const a of accounts) for (const k of Object.keys(readConfig(a).projects || {})) roots.add(k)
  for (const r of extra) if (typeof r === 'string' && isAbsolute(r)) roots.add(resolve(r))
  return [...roots].filter(isDir).sort((x, y) => x.localeCompare(y))
}

export function snapshot(extraRoots: string[]) {
  const accounts = listAccounts()
  const entries: Entry[] = []
  const warnings: string[] = []
  for (const a of accounts) {
    const cfg = readConfig(a)
    for (const [name, def] of Object.entries(isObj(cfg.mcpServers) ? cfg.mcpServers : {})) {
      if (!isObj(def)) continue
      entries.push({ scope: 'user', name, def: def as ServerDef, ...describe(def as ServerDef), account: a.name, file: a.configFile })
    }
    for (const [root, p] of Object.entries(isObj(cfg.projects) ? cfg.projects : {})) {
      if (!isObj(p) || !isObj(p.mcpServers)) continue
      for (const [name, def] of Object.entries(p.mcpServers)) {
        if (!isObj(def)) continue
        entries.push({ scope: 'local', name, def: def as ServerDef, ...describe(def as ServerDef), account: a.name, root, file: a.configFile })
      }
    }
    entries.push(...pluginEntries(a))
  }
  const roots = knownRoots(accounts, extraRoots)
  const projects = roots.map((root) => {
    const m = readMcpJson(root)
    if (m.error) warnings.push(m.error)
    for (const [name, def] of Object.entries(m.servers)) {
      if (!isObj(def)) continue
      entries.push({ scope: 'project', name, def, ...describe(def), root, file: join(root, '.mcp.json') })
    }
    return { root, name: basename(root), hasMcpJson: m.raw !== null || !!m.error }
  })
  return {
    accounts: accounts.map((a) => ({
      name: a.name,
      isDefault: a.isDefault,
      configDir: a.configDir,
      configFile: a.configFile,
      exists: existsSync(a.configFile),
    })),
    entries,
    projects,
    health: Object.fromEntries(health),
    warnings,
    home: HOME,
    test: !!TEST_HOME,
  }
}

// ---------------------------------------------------------------- writes

interface OpResult {
  name: string
  account?: string
  root?: string
  ok: boolean
  message: string
}

function cliOut(r: { stdout: string; stderr: string }) {
  return (r.stderr || r.stdout || '').replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').filter(Boolean).slice(-3).join(' ')
}

async function cliAdd(a: Account, scope: 'user' | 'local', name: string, def: ServerDef, cwd: string) {
  const json = JSON.stringify(def)
  const opts = { env: accountEnv(a), cwd, timeout: CLI_TIMEOUT }
  // Prefer stdin so secrets never show up in the process list.
  let r = await run(CLAUDE_BIN, ['mcp', 'add-json', name, '-', '-s', scope], { ...opts, input: json })
  if (r.code !== 0 && /stdin|refused/i.test(r.stderr + r.stdout)) {
    r = await run(CLAUDE_BIN, ['mcp', 'add-json', name, json, '-s', scope], opts)
  }
  return r
}

async function cliRemove(a: Account, scope: 'user' | 'local', name: string, cwd: string) {
  return run(CLAUDE_BIN, ['mcp', 'remove', name, '-s', scope], { env: accountEnv(a), cwd, timeout: CLI_TIMEOUT })
}

function neutralCwd() {
  return DATA_DIR
}

async function addOne(a: Account, scope: 'user' | 'local', name: string, def: ServerDef, root: string | null, overwrite: boolean): Promise<OpResult> {
  return serial(a.configFile, async () => {
    const base = { name, account: a.name, ...(root ? { root } : {}) }
    const cwd = scope === 'local' ? root! : neutralCwd()
    const cfg = readConfig(a)
    const existing: ServerDef | undefined =
      scope === 'user' ? cfg.mcpServers?.[name] : localServers(cfg, await projectKey(root!))[name]
    if (existing) {
      if (!overwrite) return { ...base, ok: false, message: `Already exists in ${a.name}` }
      const rm = await cliRemove(a, scope, name, cwd)
      if (rm.code !== 0) return { ...base, ok: false, message: cliOut(rm) || 'Could not replace the existing server' }
    }
    const r = await cliAdd(a, scope, name, def, cwd)
    if (r.code !== 0) {
      let message = cliOut(r) || `claude exited with ${r.code}`
      if (existing) {
        const back = await cliAdd(a, scope, name, existing, cwd)
        message += back.code === 0 ? ' (previous definition restored)' : ' (and the previous definition could not be restored)'
      }
      return { ...base, ok: false, message }
    }
    return { ...base, ok: true, message: existing ? `Updated in ${a.name}` : `Added to ${a.name}` }
  })
}

async function removeOne(a: Account, scope: 'user' | 'local', name: string, root: string | null): Promise<OpResult> {
  return serial(a.configFile, async () => {
    const base = { name, account: a.name, ...(root ? { root } : {}) }
    const r = await cliRemove(a, scope, name, scope === 'local' ? root! : neutralCwd())
    if (r.code !== 0) return { ...base, ok: false, message: cliOut(r) || `claude exited with ${r.code}` }
    return { ...base, ok: true, message: `Removed from ${a.name}` }
  })
}

function writeProject(root: string, mutate: (servers: Record<string, ServerDef>) => void) {
  const file = join(root, '.mcp.json')
  const cur = readMcpJson(root)
  if (cur.error) throw new HttpError(409, `${cur.error}. Fix it by hand first.`)
  const raw = cur.raw || {}
  const servers: Record<string, ServerDef> = { ...(isObj(raw.mcpServers) ? raw.mcpServers : {}) }
  mutate(servers)
  backup(file)
  writeFileAtomic(file, JSON.stringify({ ...raw, mcpServers: servers }, null, 2) + '\n', 0o644)
}

function parseServers(body: any): { name: string; def?: ServerDef; error?: string }[] {
  const input = isObj(body.servers) ? body.servers : body.name ? { [body.name]: body.def } : null
  if (!input || !Object.keys(input).length) throw new HttpError(400, 'No servers given')
  return Object.entries(input).map(([name, raw]) => {
    if (!NAME_RE.test(name)) return { name, error: 'Invalid name: use letters, numbers, dot, dash or underscore (up to 64)' }
    try {
      return { name, def: normalizeDef(raw) }
    } catch (e: any) {
      return { name, error: e.message }
    }
  })
}

function scopeOf(v: unknown): WritableScope {
  if (v === 'user' || v === 'local' || v === 'project') return v
  throw new HttpError(400, 'Scope must be user, local or project')
}

function targetAccounts(body: any): Account[] {
  const names: unknown[] = Array.isArray(body.accounts) ? body.accounts : body.account ? [body.account] : []
  if (!names.length) throw new HttpError(400, 'Choose at least one account')
  return [...new Set(names)].map(findAccount)
}

async function addServers(body: any) {
  const scope = scopeOf(body.scope)
  const items = parseServers(body)
  const overwrite = body.overwrite === true
  const results: OpResult[] = []
  if (scope === 'project') {
    const root = validRoot(body.root)
    const good = items.filter((i) => i.def)
    for (const i of items) if (i.error) results.push({ name: i.name, root, ok: false, message: i.error })
    if (good.length) {
      writeProject(root, (servers) => {
        for (const i of good) {
          if (servers[i.name] && !overwrite) {
            results.push({ name: i.name, root, ok: false, message: 'Already exists in .mcp.json' })
            continue
          }
          results.push({ name: i.name, root, ok: true, message: servers[i.name] ? 'Updated in .mcp.json' : 'Added to .mcp.json' })
          servers[i.name] = i.def!
        }
      })
    }
  } else {
    const accounts = targetAccounts(body)
    const root = scope === 'local' ? validRoot(body.root) : null
    for (const a of accounts) {
      for (const i of items) {
        if (i.error) results.push({ name: i.name, account: a.name, ok: false, message: i.error })
        else results.push(await addOne(a, scope, i.name, i.def!, root, overwrite))
      }
    }
  }
  return { ok: results.every((r) => r.ok), results }
}

async function removeServer(body: any) {
  const scope = scopeOf(body.scope)
  const name = validName(body.name)
  if (scope === 'project') {
    const root = validRoot(body.root)
    let found = false
    writeProject(root, (servers) => {
      found = name in servers
      delete servers[name]
    })
    const r: OpResult = found
      ? { name, root, ok: true, message: 'Removed from .mcp.json' }
      : { name, root, ok: false, message: 'Not found in .mcp.json' }
    return { ok: r.ok, results: [r] }
  }
  const accounts = targetAccounts(body)
  const root = scope === 'local' ? validRoot(body.root) : null
  const results: OpResult[] = []
  for (const a of accounts) results.push(await removeOne(a, scope, name, root))
  return { ok: results.every((r) => r.ok), results }
}

async function copyServer(body: any) {
  const name = validName(body.name)
  const from = findAccount(body.from)
  const def = readConfig(from).mcpServers?.[name]
  if (!isObj(def)) throw new HttpError(404, `${name} is not a user server in ${from.name}`)
  const to = targetAccounts({ accounts: (Array.isArray(body.to) ? body.to : []).filter((n: unknown) => n !== from.name) })
  let clean: ServerDef
  try {
    clean = normalizeDef(def)
  } catch {
    clean = def as ServerDef
  }
  const results: OpResult[] = []
  for (const a of to) results.push(await addOne(a, 'user', name, clean, null, body.overwrite === true))
  return { ok: results.every((r) => r.ok), results }
}

// ---------------------------------------------------------------- health

const health = new Map<string, HealthResult>()
const inflight = new Map<string, Promise<HealthResult>>()

const STATUS_START = /\s-\s(?=[-✓✔✘✗×⏸⚠△!?]|connected|failed|needs|pending|disabled|error|not )/i

export function parseList(out: string): HealthResult['servers'] {
  const servers: HealthResult['servers'] = {}
  for (const rawLine of out.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
    const line = rawLine.trim()
    const c = line.indexOf(': ')
    if (c <= 0) continue
    const name = line.slice(0, c)
    const rest = line.slice(c + 2)
    const m = STATUS_START.exec(rest)
    if (!m) continue
    const target = rest.slice(0, m.index).trim()
    const text = rest.slice(m.index + m[0].length).trim()
    const low = text.toLowerCase()
    let status: HealthStatus = 'unknown'
    if (/pending|approval/.test(low) || text.startsWith('⏸')) status = 'pending'
    else if (/not configured/.test(low)) status = 'unconfigured'
    else if (/auth/.test(low)) status = 'auth'
    else if (/disabled/.test(low)) status = 'disabled'
    else if (/fail|error|not connected|✘|✗|×/.test(low)) status = 'failed'
    else if (/connected/.test(low) || /^[✓✔]/.test(text)) status = 'connected'
    servers[name] = { status, text: text.replace(/^[-✓✔✘✗×⏸⚠△!?]\s*/, ''), target: target.replace(/\s*\((HTTP|SSE|stdio|WS)\)$/i, '') }
  }
  return servers
}

function checkHealth(a: Account, root: string | null): Promise<HealthResult> {
  const key = `${a.name}|${root || ''}`
  const running = inflight.get(key)
  if (running) return running
  const p = (async () => {
    const r = await run(CLAUDE_BIN, ['mcp', 'list'], { env: accountEnv(a), cwd: root || neutralCwd(), timeout: HEALTH_TIMEOUT })
    const raw = (r.stdout + (r.stderr ? '\n' + r.stderr : '')).replace(/\x1b\[[0-9;]*m/g, '')
    const servers = parseList(r.stdout)
    const result: HealthResult = {
      key,
      account: a.name,
      root,
      at: Date.now(),
      ok: r.code === 0,
      servers,
      raw: raw.slice(0, 20_000),
    }
    if (r.code !== 0) result.error = cliOut(r) || (r.code === 1 ? 'claude mcp list failed or timed out' : `claude exited with ${r.code}`)
    health.set(key, result)
    return result
  })()
  inflight.set(key, p)
  p.finally(() => inflight.delete(key))
  return p
}

// ---------------------------------------------------------------- routes

function extraRoots(req: Request): string[] {
  const v = req.query.roots
  if (typeof v !== 'string' || !v) return []
  try {
    const arr = JSON.parse(v)
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(0, 500) : []
  } catch {
    return v.split('\n').filter(Boolean)
  }
}

export function register(app: Express) {
  app.get('/api/mcp', (req, res) => send(res, () => snapshot(extraRoots(req))))

  app.post('/api/mcp/servers', (req, res) => send(res, () => addServers(req.body || {})))

  app.post('/api/mcp/remove', (req, res) => send(res, () => removeServer(req.body || {})))

  app.post('/api/mcp/copy', (req, res) => send(res, () => copyServer(req.body || {})))

  app.post('/api/mcp/validate', (req, res) =>
    send(res, () => {
      const items = parseServers(req.body || {})
      return { ok: items.every((i) => i.def), servers: items }
    }),
  )

  app.get('/api/mcp/health', (_req, res) => send(res, () => Object.fromEntries(health)))

  app.post('/api/mcp/health', (req, res) =>
    send(res, async () => {
      const body = req.body || {}
      const a = findAccount(body.account)
      const root = body.root ? validRoot(body.root) : null
      return checkHealth(a, root)
    }),
  )
}
