// Context: every file Claude Code loads to shape what it knows, globally and
// for a project. Lists them with token estimates, parses @imports, and lets
// the UI read and write them, carefully.
//
// Security: this module can write files. A path is only readable or writable
// when it resolves (realpath for existing files, the nearest existing parent's
// realpath for new ones) inside ~/.claude, ~/.claude-sessions/accounts, or a
// project root the client named that is itself a directory under $HOME.
// Writes are limited to .md and .json, at most 2 MB, backed up first and
// written atomically to the real path (so symlinks stay symlinks).
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Express, Request, Response } from 'express'
import { CLAUDE_DIR, CS_HOME, HOME } from './config.ts'
import { backup, estimateTokens, projectSlug, writeFileAtomic } from './util.ts'

const MAX_BYTES = 2 * 1024 * 1024
const WRITE_EXTS = new Set(['.md', '.json'])
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'vendor', '__pycache__', 'target', 'Pods', 'DerivedData'])
const ACCOUNTS_DIR = join(CS_HOME, 'accounts')
/** Claude Code reads only the first 200 lines of MEMORY.md into context. */
const MEMORY_INDEX_LINES = 200
const IMPORT_MAX_DEPTH = 5

export type Kind = 'instructions' | 'rules' | 'memory' | 'agents' | 'commands' | 'skills' | 'settings'
/** always: whole body in context every session; description: only the frontmatter
 *  description is; lazy: loaded when Claude works in a subtree or reads it;
 *  conditional: rules with `paths:` frontmatter; config: settings, not prompt text. */
export type Loading = 'always' | 'description' | 'lazy' | 'conditional' | 'config'

export interface ContextImport {
  raw: string
  path: string
  display: string
  exists: boolean
  tokens: number
  depth: number
  /** true when the import is outside the folders Central may open */
  outside: boolean
  error?: string
}

export interface ContextFile {
  id: string
  path: string
  display: string
  name: string
  kind: Kind
  loading: Loading
  exists: boolean
  ghost: boolean
  bytes: number
  tokens: number
  /** tokens this file adds to every session (imports included) */
  alwaysTokens: number
  description?: string
  mtime: number | null
  language: 'markdown' | 'json' | 'text'
  editable: boolean
  outside: boolean
  imports: ContextImport[]
  note?: string
  template?: string
  scope: 'global' | 'project'
}

export interface ContextScan {
  scope: 'global' | 'project'
  root: string | null
  home: string
  claudeDir: string
  slug: string | null
  memoryDir: string | null
  files: ContextFile[]
  totals: { always: number; onDemand: number; files: number; existing: number }
}

class HttpError extends Error {
  status: number
  extra?: Record<string, unknown>
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

// ---------- paths and safety ----------

function real(p: string): string | null {
  try {
    return realpathSync(p)
  } catch {
    return null
  }
}

function within(p: string, base: string) {
  return p === base || p.startsWith(base.endsWith(sep) ? base : base + sep)
}

const HOME_REAL = real(HOME) || HOME

function expandHome(p: string) {
  if (p === '~') return HOME
  if (p.startsWith('~/')) return join(HOME, p.slice(2))
  return p
}

/** A project root the client asked for: an existing directory strictly under $HOME. */
function validRoot(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'Choose a project folder first.')
  const abs = resolve(expandHome(raw.trim()))
  if (!isAbsolute(abs)) throw new HttpError(400, 'Project folder must be an absolute path.')
  const r = real(abs)
  if (!r) throw new HttpError(404, `Can't find ${abs}.`)
  let st
  try {
    st = statSync(r)
  } catch {
    throw new HttpError(404, `Can't open ${abs}.`)
  }
  if (!st.isDirectory()) throw new HttpError(400, `${abs} is not a folder.`)
  if (r === HOME_REAL || !within(r, HOME_REAL)) throw new HttpError(403, 'Project folders must be inside your home folder.')
  return abs
}

function bases(root: string | null): string[] {
  const out: string[] = []
  for (const b of [CLAUDE_DIR, ACCOUNTS_DIR]) {
    const r = real(b)
    if (r) out.push(r)
  }
  if (root) {
    const r = real(root)
    if (r) out.push(r)
  }
  return out
}

/** Resolve a requested path to its real location, or null when it is not allowed. */
function resolveAllowed(p: string, root: string | null): string | null {
  if (!p || p.includes('\0')) return null
  const abs = resolve(expandHome(p))
  let realPath = real(abs)
  if (!realPath) {
    // New file: realpath the nearest existing ancestor, then re-append the rest.
    let dir = dirname(abs)
    const tail: string[] = [basename(abs)]
    while (!existsSync(dir)) {
      const up = dirname(dir)
      if (up === dir) return null
      tail.unshift(basename(dir))
      dir = up
    }
    const rd = real(dir)
    if (!rd) return null
    realPath = join(rd, ...tail)
  }
  return bases(root).some((b) => within(realPath!, b)) ? realPath : null
}

function requireAllowed(p: unknown, root: string | null): string {
  if (typeof p !== 'string' || !p) throw new HttpError(400, 'Missing path.')
  const r = resolveAllowed(p, root)
  if (!r) throw new HttpError(403, 'Central can only open files inside ~/.claude or the chosen project.')
  return r
}

function rootFrom(req: Request): string | null {
  const raw = (req.body && typeof req.body === 'object' && req.body.root) || req.query.root
  if (raw === undefined || raw === null || raw === '') return null
  return validRoot(String(raw))
}

function languageOf(p: string): 'markdown' | 'json' | 'text' {
  const e = extname(p).toLowerCase()
  if (e === '.md' || e === '.markdown') return 'markdown'
  if (e === '.json') return 'json'
  return 'text'
}

function display(p: string, root: string | null) {
  if (root && within(p, root) && p !== root) return relative(root, p)
  if (within(p, HOME)) return '~' + p.slice(HOME.length)
  return p
}

// ---------- reading ----------

function readText(p: string): string | null {
  try {
    const st = statSync(p)
    if (!st.isFile() || st.size > MAX_BYTES) return null
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

/** Minimal YAML frontmatter: top-level `key: value` pairs, quoted strings and block scalars. */
export function frontmatter(text: string): { data: Record<string, string>; body: string; raw: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!m) return { data: {}, body: text, raw: '' }
  const data: Record<string, string> = {}
  const lines = m[1].split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i])
    if (!kv) continue
    let v = kv[2].trim()
    if (/^[>|][+-]?$/.test(v) || v === '') {
      const block: string[] = []
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        block.push(lines[++i].trim())
      }
      v = block.join(v.startsWith('|') ? '\n' : ' ').trim()
      if (!v && kv[2].trim() === '') v = ''
    } else if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    data[kv[1]] = v
  }
  return { data, body: text.slice(m[0].length), raw: m[0] }
}

/** Find @path imports, skipping fenced code blocks and inline code. */
export function findImports(text: string): string[] {
  const out: string[] = []
  let fence: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const f = /^\s*(```+|~~~+)/.exec(line)
    if (f) {
      if (!fence) fence = f[1][0]
      else if (f[1][0] === fence) fence = null
      continue
    }
    if (fence) continue
    const clean = line.replace(/`[^`]*`/g, ' ')
    const re = /(^|[\s(\[])@((?:~\/|\.{1,2}\/|\/)?[A-Za-z0-9_.\-~][A-Za-z0-9_.\-~/]*)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(clean))) {
      let p = m[2].replace(/[.,;:)\]]+$/, '')
      // Looks like a path: has a slash or a file extension (not an @mention).
      if (!p.includes('/') && !/\.[A-Za-z0-9]{1,8}$/.test(p)) continue
      if (!out.includes(p)) out.push(p)
    }
  }
  return out
}

function resolveImport(raw: string, fromDir: string) {
  if (raw.startsWith('~/')) return join(HOME, raw.slice(2))
  if (isAbsolute(raw)) return raw
  return resolve(fromDir, raw)
}

function collectImports(file: string, text: string, root: string | null): ContextImport[] {
  const out: ContextImport[] = []
  const seen = new Set<string>([real(file) || file])
  const walk = (from: string, body: string, depth: number) => {
    if (depth > IMPORT_MAX_DEPTH) return
    for (const raw of findImports(body)) {
      const target = resolveImport(raw, dirname(from))
      const r = real(target)
      const key = r || target
      if (seen.has(key)) continue
      seen.add(key)
      const allowed = resolveAllowed(target, root)
      // Outside the allowed folders we still count tokens (never return content),
      // but only for regular files under $HOME.
      const readable = allowed || (r && within(r, HOME_REAL) ? r : null)
      const content = readable ? readText(readable) : null
      const imp: ContextImport = {
        raw,
        path: allowed || target,
        display: display(allowed || target, root),
        exists: !!r,
        tokens: content ? estimateTokens(content) : 0,
        depth,
        outside: !allowed,
      }
      if (!r) imp.error = 'Not found'
      else if (content === null) imp.error = readable ? 'Unreadable or too large' : 'Outside your home folder'
      out.push(imp)
      if (content && languageOf(readable!) === 'markdown') walk(readable!, content, depth + 1)
    }
  }
  walk(file, text, 1)
  return out
}

function listFiles(dir: string, opts: { depth: number; match: (name: string) => boolean; skipDot?: boolean }): string[] {
  const out: string[] = []
  const walk = (d: string, depth: number) => {
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (opts.skipDot !== false && e.name.startsWith('.')) continue
      const p = join(d, e.name)
      let isDir = e.isDirectory()
      let isFile = e.isFile()
      if (e.isSymbolicLink()) {
        try {
          const st = statSync(p)
          isDir = st.isDirectory()
          isFile = st.isFile()
        } catch {
          continue
        }
      }
      if (isDir && depth > 0 && !SKIP_DIRS.has(e.name)) walk(p, depth - 1)
      else if (isFile && opts.match(e.name)) out.push(p)
    }
  }
  walk(dir, opts.depth)
  return out
}

const TEMPLATES = {
  projectClaude: (name: string) =>
    `# ${name}\n\nA short guide for Claude to this project.\n\n## Overview\n\nWhat this project is and how it is laid out.\n\n## Commands\n\n- Build: \n- Test: \n\n## Conventions\n\n- \n`,
  localClaude: () =>
    `# Personal notes for this project\n\nInstructions here apply only to you and should not be committed.\nAdd CLAUDE.local.md to .gitignore.\n\n- \n`,
  globalClaude: () => `# How I like to work\n\nPreferences Claude should follow in every project.\n\n- \n`,
  memoryIndex: () => `# Memory\n\n`,
  settings: () => JSON.stringify({ permissions: { allow: [], deny: [] } }, null, 2) + '\n',
}

interface Spec {
  path: string
  kind: Kind
  loading: Loading
  name?: string
  ghostTemplate?: string
  note?: string
  /** count only the first N lines toward always-loaded tokens */
  firstLines?: number
}

function build(spec: Spec, root: string | null, scope: 'global' | 'project'): ContextFile | null {
  const allowed = resolveAllowed(spec.path, root)
  const r = real(spec.path)
  const exists = !!r && (() => {
    try {
      return statSync(r).isFile()
    } catch {
      return false
    }
  })()
  if (!exists && spec.ghostTemplate === undefined) return null
  const lang = languageOf(spec.path)
  const f: ContextFile = {
    id: spec.path,
    path: allowed || spec.path,
    display: display(spec.path, root),
    name: spec.name || basename(spec.path),
    kind: spec.kind,
    loading: spec.loading,
    exists,
    ghost: !exists,
    bytes: 0,
    tokens: 0,
    alwaysTokens: 0,
    mtime: null,
    language: lang,
    editable: !!allowed && WRITE_EXTS.has(extname(spec.path).toLowerCase()),
    outside: !allowed,
    imports: [],
    note: spec.note,
    scope,
  }
  if (!exists) {
    f.template = spec.ghostTemplate
    return f
  }
  // Content is read from the real path only when allowed; otherwise (ancestor
  // CLAUDE.md files above the project) we count tokens but never return text.
  const readFrom = allowed || (r && within(r, HOME_REAL) ? r : null)
  const text = readFrom ? readText(readFrom) : null
  try {
    const st = statSync(r!)
    f.bytes = st.size
    f.mtime = st.mtimeMs
  } catch {}
  if (text === null) {
    f.note = f.note || (f.bytes > MAX_BYTES ? 'Too large to open here.' : 'Not readable.')
    f.editable = false
    return f
  }
  f.tokens = estimateTokens(text)
  if (spec.loading === 'always' || spec.loading === 'lazy' || spec.loading === 'conditional') {
    if (lang === 'markdown') f.imports = collectImports(r!, text, root)
  }
  // Descriptions and names come from file text, so only from files we may show.
  if (allowed && (spec.kind === 'agents' || spec.kind === 'commands' || spec.kind === 'skills' || spec.kind === 'rules')) {
    const fm = frontmatter(text)
    if (fm.data.description) f.description = fm.data.description
    else if (spec.kind === 'commands' || spec.kind === 'agents') {
      // Without a description, Claude Code falls back to the first line of text.
      const first = fm.body.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
      if (first) f.description = first.length > 200 ? first.slice(0, 199) + '…' : first
    }
    if (spec.kind === 'skills' && fm.data.name) f.name = fm.data.name
    if (spec.kind === 'rules' && fm.data.paths) {
      f.loading = 'conditional'
      f.note = `Loaded when Claude works with ${fm.data.paths}`
    }
    if (spec.loading === 'description') {
      // What Claude sees up front: the name and description.
      f.alwaysTokens = estimateTokens(`${f.name}: ${fm.data.description || ''}`)
    }
  }
  if (f.loading === 'always') {
    const counted = spec.firstLines ? text.split('\n').slice(0, spec.firstLines).join('\n') : text
    f.alwaysTokens = estimateTokens(counted) + f.imports.reduce((n, i) => n + i.tokens, 0)
    if (spec.firstLines && text.split('\n').length > spec.firstLines) {
      f.note = `Only the first ${spec.firstLines} lines are loaded; the rest is cut off.`
    }
  }
  return f
}

function scanGlobal(): ContextScan {
  const files: ContextFile[] = []
  const add = (s: Spec) => {
    const f = build(s, null, 'global')
    if (f) files.push(f)
  }
  add({ path: join(CLAUDE_DIR, 'CLAUDE.md'), kind: 'instructions', loading: 'always', ghostTemplate: TEMPLATES.globalClaude(), note: 'Your instructions for every project.' })
  // claude-sessions accounts can each carry their own user CLAUDE.md (CLAUDE_CONFIG_DIR).
  const globalReal = real(join(CLAUDE_DIR, 'CLAUDE.md'))
  try {
    for (const acct of readdirSync(ACCOUNTS_DIR).sort()) {
      const p = join(ACCOUNTS_DIR, acct, 'CLAUDE.md')
      const r = real(p)
      if (!r || r === globalReal) continue
      add({ path: p, kind: 'instructions', loading: 'always', name: `CLAUDE.md (${acct})`, note: `Loaded instead of, or alongside, ~/.claude/CLAUDE.md when you use the ${acct} account.` })
    }
  } catch {}
  for (const p of listFiles(join(CLAUDE_DIR, 'rules'), { depth: 4, match: (n) => n.endsWith('.md') })) add({ path: p, kind: 'rules', loading: 'always' })
  for (const p of listFiles(join(CLAUDE_DIR, 'agents'), { depth: 2, match: (n) => n.endsWith('.md') })) add({ path: p, kind: 'agents', loading: 'description' })
  for (const p of listFiles(join(CLAUDE_DIR, 'commands'), { depth: 4, match: (n) => n.endsWith('.md') })) add({ path: p, kind: 'commands', loading: 'description' })
  for (const p of listFiles(join(CLAUDE_DIR, 'skills'), { depth: 3, match: (n) => n === 'SKILL.md' })) {
    const synced = p.includes(`${sep}skills${sep}synced${sep}`)
    add({ path: p, kind: 'skills', loading: 'description', note: synced ? 'Synced from claude.ai; local edits may be replaced on the next sync.' : undefined })
  }
  add({ path: join(CLAUDE_DIR, 'settings.json'), kind: 'settings', loading: 'config', ghostTemplate: TEMPLATES.settings(), note: 'Your settings for every project.' })
  return finish({ scope: 'global', root: null, slug: null, memoryDir: null, files })
}

function nestedClaude(root: string): string[] {
  const out: string[] = []
  let budget = 4000
  const walk = (d: string, depth: number) => {
    if (depth > 4 || budget-- <= 0) return
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue
      const sub = join(d, e.name)
      for (const n of ['CLAUDE.md', 'CLAUDE.local.md']) if (existsSync(join(sub, n))) out.push(join(sub, n))
      walk(sub, depth + 1)
    }
  }
  walk(root, 1)
  return out
}

function scanProject(root: string): ContextScan {
  const files: ContextFile[] = []
  const add = (s: Spec) => {
    const f = build(s, root, 'project')
    if (f) files.push(f)
  }
  const name = basename(root)
  // Ancestors between the project and home (inclusive) are loaded too.
  const ancestors: string[] = []
  for (let d = dirname(root); within(d, HOME) && d !== dirname(HOME); d = dirname(d)) {
    for (const n of ['CLAUDE.md', 'CLAUDE.local.md']) {
      const p = join(d, n)
      if (existsSync(p)) ancestors.unshift(p)
    }
    if (d === HOME) break
  }
  for (const p of ancestors) add({ path: p, kind: 'instructions', loading: 'always', note: 'From a parent folder; loaded in every session started here.' })
  add({ path: join(root, 'CLAUDE.md'), kind: 'instructions', loading: 'always', ghostTemplate: TEMPLATES.projectClaude(name), note: 'Shared project instructions, usually committed.' })
  add({ path: join(root, '.claude', 'CLAUDE.md'), kind: 'instructions', loading: 'always' })
  add({ path: join(root, 'CLAUDE.local.md'), kind: 'instructions', loading: 'always', ghostTemplate: TEMPLATES.localClaude(), note: 'Your private project notes; keep it out of git.' })
  for (const p of nestedClaude(root)) {
    add({ path: p, kind: 'instructions', loading: 'lazy', note: `Loaded when Claude works in ${relative(root, dirname(p))}/` })
  }
  const dot = join(root, '.claude')
  for (const p of listFiles(join(dot, 'rules'), { depth: 4, match: (n) => n.endsWith('.md') })) add({ path: p, kind: 'rules', loading: 'always' })

  const slug = projectSlug(root)
  const memoryDir = join(CLAUDE_DIR, 'projects', slug, 'memory')
  const memFiles = listFiles(memoryDir, { depth: 0, match: (n) => n.endsWith('.md') })
  const index = join(memoryDir, 'MEMORY.md')
  add({ path: index, kind: 'memory', loading: 'always', name: 'MEMORY.md', ghostTemplate: TEMPLATES.memoryIndex(), firstLines: MEMORY_INDEX_LINES, note: 'The index of Claude’s own notes about this project.' })
  for (const p of memFiles) if (basename(p) !== 'MEMORY.md') add({ path: p, kind: 'memory', loading: 'lazy', note: 'Read when Claude decides it is relevant.' })

  for (const p of listFiles(join(dot, 'agents'), { depth: 2, match: (n) => n.endsWith('.md') })) add({ path: p, kind: 'agents', loading: 'description' })
  for (const p of listFiles(join(dot, 'commands'), { depth: 4, match: (n) => n.endsWith('.md') })) add({ path: p, kind: 'commands', loading: 'description' })
  for (const p of listFiles(join(dot, 'skills'), { depth: 2, match: (n) => n === 'SKILL.md' })) add({ path: p, kind: 'skills', loading: 'description' })
  add({ path: join(dot, 'settings.json'), kind: 'settings', loading: 'config', ghostTemplate: TEMPLATES.settings(), note: 'Shared project settings, usually committed.' })
  add({ path: join(dot, 'settings.local.json'), kind: 'settings', loading: 'config', ghostTemplate: TEMPLATES.settings(), note: 'Your private project settings.' })
  add({ path: join(root, '.mcp.json'), kind: 'settings', loading: 'config', note: 'MCP servers shared with this project.' })
  return finish({ scope: 'project', root, slug, memoryDir, files })
}

function finish(s: Omit<ContextScan, 'home' | 'claudeDir' | 'totals'>): ContextScan {
  let always = 0
  let onDemand = 0
  let existing = 0
  for (const f of s.files) {
    if (!f.exists) continue
    existing++
    always += f.alwaysTokens
    if (f.loading !== 'config' && f.loading !== 'always') onDemand += Math.max(0, f.tokens - f.alwaysTokens)
  }
  return { ...s, home: HOME, claudeDir: CLAUDE_DIR, totals: { always, onDemand, files: s.files.length, existing } }
}

/** What Claude loads for the user (no root) or for one project; used by the review. */
export function scanFor(root: string | null): ContextScan {
  return root ? scanProject(root) : scanGlobal()
}

/** The validated project root of a request, or null for the user scope. */
export { rootFrom as contextRoot, HttpError }

// ---------- routes ----------

function handle(fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response) => {
    try {
      const out = fn(req, res)
      if (out !== undefined && !res.headersSent) res.json(out)
    } catch (e: any) {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message, ...(e.extra || {}) })
      else res.status(500).json({ error: String(e?.message || e) })
    }
  }
}

export function register(app: Express) {
  /** Everything Claude loads, for the user (no root) or for one project. */
  app.get(
    '/api/context/scan',
    handle((req) => {
      const root = rootFrom(req)
      return root ? scanProject(root) : scanGlobal()
    }),
  )

  /** One file's text and mtime. */
  app.get(
    '/api/context/file',
    handle((req) => {
      const root = rootFrom(req)
      const p = requireAllowed(req.query.path, root)
      const lang = languageOf(p)
      let st
      try {
        st = statSync(p)
      } catch {
        return { path: p, exists: false, content: '', mtime: null, size: 0, language: lang, editable: WRITE_EXTS.has(extname(p).toLowerCase()) }
      }
      if (!st.isFile()) throw new HttpError(400, 'That is not a file.')
      if (st.size > MAX_BYTES) throw new HttpError(413, 'This file is larger than 2 MB, too large to edit here.')
      const content = readFileSync(p, 'utf8')
      return {
        path: p,
        exists: true,
        content,
        mtime: st.mtimeMs,
        size: st.size,
        tokens: estimateTokens(content),
        language: lang,
        editable: WRITE_EXTS.has(extname(p).toLowerCase()),
      }
    }),
  )

  /**
   * Save a file. Body: { path, root?, content, mtime }.
   * mtime is what the client loaded (null for a new file); if the file changed
   * on disk since, answers 409 { conflict: true, mtime } and writes nothing.
   */
  app.put(
    '/api/context/file',
    handle((req) => {
      const body = req.body || {}
      const root = rootFrom(req)
      const p = requireAllowed(body.path, root)
      const ext = extname(p).toLowerCase()
      if (!WRITE_EXTS.has(ext) || !WRITE_EXTS.has(extname(String(body.path)).toLowerCase())) {
        throw new HttpError(403, 'Only .md and .json files can be saved here.')
      }
      if (typeof body.content !== 'string') throw new HttpError(400, 'Missing content.')
      if (Buffer.byteLength(body.content) > MAX_BYTES) throw new HttpError(413, 'That is more than 2 MB; too large to save here.')
      if (ext === '.json') {
        try {
          JSON.parse(body.content)
        } catch (e: any) {
          throw new HttpError(400, `Not valid JSON: ${e.message}`)
        }
      }
      let current: number | null = null
      try {
        const st = lstatSync(p)
        if (!st.isFile()) throw new HttpError(400, 'That is not a regular file.')
        current = statSync(p).mtimeMs
      } catch (e) {
        if (e instanceof HttpError) throw e
      }
      const expected = body.mtime === null || body.mtime === undefined ? null : Number(body.mtime)
      if (current !== null && (expected === null || Math.abs(current - expected) > 0.5)) {
        throw new HttpError(409, expected === null ? 'This file already exists.' : 'This file changed on disk since you opened it.', {
          conflict: true,
          mtime: current,
        })
      }
      if (current === null && expected !== null) {
        throw new HttpError(409, 'This file was deleted on disk since you opened it.', { conflict: true, mtime: null })
      }
      if (current !== null) backup(p)
      writeFileAtomic(p, body.content)
      const st = statSync(p)
      return { ok: true, path: p, mtime: st.mtimeMs, size: st.size, tokens: estimateTokens(body.content), created: current === null }
    }),
  )

  /** Browse a folder for the @import picker. Query: root (project) or base=claude, dir (relative). */
  app.get(
    '/api/context/tree',
    handle((req) => {
      const root = rootFrom(req)
      const base = root ? root : CLAUDE_DIR
      const rel = String(req.query.dir || '')
      const dir = resolve(base, rel)
      const baseReal = real(base) || base
      const dirReal = real(dir)
      if (!dirReal || !within(dirReal, baseReal) || !resolveAllowed(dir, root)) throw new HttpError(403, 'That folder is outside the project.')
      let entries
      try {
        entries = readdirSync(dirReal, { withFileTypes: true })
      } catch (e: any) {
        throw new HttpError(400, `Can't open that folder: ${e.code || e.message}`)
      }
      const items: { name: string; rel: string; dir: boolean; size?: number }[] = []
      for (const e of entries) {
        if (e.name === '.git' || e.name === 'node_modules' || e.name === '.DS_Store') continue
        let isDir = e.isDirectory()
        let size: number | undefined
        try {
          const st = statSync(join(dirReal, e.name))
          isDir = st.isDirectory()
          if (!isDir) size = st.size
        } catch {
          continue
        }
        items.push({ name: e.name, rel: relative(base, join(dir, e.name)), dir: isDir, size })
      }
      items.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
      const r = relative(base, dir)
      return {
        base,
        dir: r,
        parent: r ? relative(base, dirname(dir)) : null,
        truncated: items.length > 1000,
        entries: items.slice(0, 1000),
      }
    }),
  )
}
