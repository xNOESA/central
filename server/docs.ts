// Markdown files to read next to a terminal: plans, handoffs and notes Claude
// writes. Read-only. Any .md under your home folder can be opened; images they
// reference are served so the page shows them.
import { execFile } from 'node:child_process'
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Express, Request, Response } from 'express'
import { CLAUDE_DIR, cleanEnv, HOME } from './config.ts'
import { run } from './util.ts'

const DOC_EXTS = new Set(['.md', '.markdown', '.mdx'])
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}
const MAX_DOC = 2 * 1024 * 1024
const MAX_IMAGE = 10 * 1024 * 1024
const RECENT = 40

// Plain fields: Node runs this file by stripping types, which can't do parameter properties.
class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const within = (p: string, base: string) => p === base || p.startsWith(base.endsWith('/') ? base : base + '/')
const homeReal = (() => {
  try {
    return realpathSync(HOME)
  } catch {
    return HOME
  }
})()

/** Display form: ~/… */
const tilde = (p: string) => (within(p, homeReal) ? '~' + p.slice(homeReal.length) : p)

/**
 * A path as a terminal or a document names it (absolute, ~/…, file://…, or
 * relative to base) resolved to a real file under the home folder, or an error.
 */
function resolveUnderHome(raw: unknown, base: unknown, exts: Set<string> | Record<string, string>): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) throw new HttpError(400, 'Missing path.')
  let p = raw.trim()
  if (p.startsWith('file://')) {
    try {
      p = fileURLToPath(p)
    } catch {
      throw new HttpError(400, 'That is not a file link.')
    }
  }
  p = p.replace(/^~(?=\/|$)/, HOME)
  if (!isAbsolute(p)) {
    const b = typeof base === 'string' && isAbsolute(base) ? base : HOME
    p = resolve(b, p)
  }
  const ext = extname(p).toLowerCase()
  const ok = exts instanceof Set ? exts.has(ext) : ext in exts
  if (!ok) throw new HttpError(415, 'Central opens Markdown files (.md) here.')
  // Refuse paths outside the home folder before looking, so nothing outside it can be probed.
  if (!within(p, HOME) && !within(p, homeReal)) throw new HttpError(403, 'Only files in your home folder can be opened.')
  let r: string
  try {
    r = realpathSync(p)
  } catch {
    throw new HttpError(404, `${tilde(p)} doesn't exist (any more).`)
  }
  if (!within(r, homeReal)) throw new HttpError(403, 'Only files in your home folder can be opened.')
  // The real file must be the same kind as the name asked for (no .md symlink to a key).
  const rext = extname(r).toLowerCase()
  if (exts instanceof Set ? !exts.has(rext) : !(rext in exts)) throw new HttpError(415, 'That link points at something that is not Markdown.')
  return r
}

function handle(fn: (req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res)
      if (out !== undefined && !res.headersSent) res.json(out)
    } catch (e: any) {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message })
      else res.status(500).json({ error: String(e?.message || e) })
    }
  }
}

export interface DocEntry {
  path: string
  rel: string // relative to the project, or ~/…
  mtime: number
  size: number
}

function entry(path: string, root: string | null): DocEntry | null {
  try {
    if (!within(realpathSync(path), homeReal)) return null // a link out of the home folder wouldn't open
    const st = statSync(path)
    if (!st.isFile()) return null
    return { path, rel: root && within(path, root) ? relative(root, path) : tilde(path), mtime: st.mtimeMs, size: st.size }
  } catch {
    return null
  }
}

/** Markdown files in a folder tree without git: shallow, skipping the usual heavy folders. */
function walk(root: string, max = 3000): string[] {
  const out: string[] = []
  let seen = 0
  const go = (dir: string, depth: number) => {
    if (depth > 4 || seen > max) return
    let list
    try {
      list = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of list) {
      if (++seen > max) return
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'build' || e.name === 'vendor') continue
      const p = join(dir, e.name)
      if (e.isDirectory()) go(p, depth + 1)
      else if (DOC_EXTS.has(extname(e.name).toLowerCase())) out.push(p)
    }
  }
  go(root, 0)
  return out
}

/** The project a terminal is in: its git top level, or the folder itself. */
async function projectOf(cwd: string): Promise<{ root: string; git: boolean }> {
  const r = await run('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 5000 })
  if (r.code === 0 && r.stdout.trim()) return { root: r.stdout.trim(), git: true }
  return { root: cwd, git: false }
}

async function recent(cwd: string) {
  let c: string
  try {
    c = realpathSync(cwd)
  } catch {
    throw new HttpError(404, 'That folder no longer exists.')
  }
  if (!within(c, homeReal)) throw new HttpError(403, 'Only folders in your home folder.')
  const { root, git } = await projectOf(c)
  let paths: string[] = []
  if (git) {
    // Tracked and untracked-but-not-ignored, so a plan Claude just wrote shows up.
    const r = await run('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', '*.md', '*.markdown', '*.mdx'], { cwd: root, timeout: 10_000 })
    if (r.code === 0)
      paths = r.stdout
        .split('\0')
        .filter(Boolean)
        .slice(0, 5000)
        .map((p) => join(root, p))
  } else if (root !== homeReal) {
    paths = walk(root)
  }
  const files = paths
    .map((p) => entry(p, root))
    .filter((e): e is DocEntry => !!e)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, RECENT)
  // Plans from plan mode live outside the project.
  const plansDir = join(CLAUDE_DIR, 'plans')
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000
  const plans = existsSync(plansDir)
    ? readdirSync(plansDir)
        .filter((n) => DOC_EXTS.has(extname(n).toLowerCase()))
        .map((n) => entry(join(plansDir, n), null))
        .filter((e): e is DocEntry => !!e && e.mtime >= weekAgo)
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 10)
    : []
  return { root, display: tilde(root), files, plans }
}

export function register(app: Express) {
  /** One Markdown file. With since=<mtime> and no change, answers { unchanged: true }. */
  app.get(
    '/api/docs/file',
    handle((req) => {
      const p = resolveUnderHome(req.query.path, req.query.base, DOC_EXTS)
      const st = statSync(p)
      if (!st.isFile()) throw new HttpError(400, 'That is not a file.')
      const since = Number(req.query.since)
      if (Number.isFinite(since) && Math.abs(st.mtimeMs - since) < 0.5) return { unchanged: true, mtime: st.mtimeMs }
      if (st.size > MAX_DOC) throw new HttpError(413, 'This file is larger than 2 MB.')
      return { path: p, name: basename(p), dir: dirname(p), display: tilde(p), content: readFileSync(p, 'utf8'), mtime: st.mtimeMs, size: st.size }
    }),
  )

  /** Recently changed Markdown files in a terminal's project, and recent plans. */
  app.get(
    '/api/docs/recent',
    handle((req) => {
      const cwd = String(req.query.cwd || '')
      if (!isAbsolute(cwd)) throw new HttpError(400, 'Missing folder.')
      return recent(cwd)
    }),
  )

  /** An image a document shows (relative to the document). */
  app.get(
    '/api/docs/asset',
    handle((req, res) => {
      const p = resolveUnderHome(req.query.path, req.query.base, IMAGE_TYPES)
      const st = statSync(p)
      if (!st.isFile() || st.size > MAX_IMAGE) throw new HttpError(413, 'Too large.')
      res.setHeader('Content-Type', IMAGE_TYPES[extname(p).toLowerCase()])
      res.setHeader('X-Content-Type-Options', 'nosniff')
      // An SVG opened on its own must not run scripts.
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      res.setHeader('Cache-Control', 'private, max-age=60')
      createReadStream(p).pipe(res)
      return undefined
    }),
  )

  /** Open the file in its default app, or show it in Finder. Body: { path, reveal? } */
  app.post(
    '/api/docs/open',
    handle((req) => {
      const p = resolveUnderHome(req.body?.path, null, DOC_EXTS)
      execFile('/usr/bin/open', req.body?.reveal ? ['-R', p] : [p], { env: cleanEnv() }, () => {})
      return { ok: true }
    }),
  )
}
