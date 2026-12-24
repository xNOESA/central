// What git knows for the work map: a repository's checkouts (the main one
// and its worktrees), what each branch has changed, the commits that name a
// plan task, and whether a task's files are there. Read-only: nothing here
// fetches or takes the index lock.
// scripts/workmap-git-test.mjs checks it.
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { GIT_BIN } from './config.ts'
import { fileMatches, type PlanTask } from './workmap-plans.ts'
import { run } from './util.ts'

export interface Checkout {
  path: string
  /** Empty when HEAD is detached. */
  branch: string
  head: string
  main: boolean
}

export interface Changed {
  rel: string
  how: 'committed' | 'uncommitted'
}

/** A commit whose message says which plan task it belongs to: "Plan: <file> Task <n>". */
export interface Trailer {
  /** The plan's file name, without folders. */
  plan: string
  task: string
  hash: string
  subject: string
  at: string
}

/** One reason behind a link or a state, in words a person can read. */
export interface Evidence {
  kind: 'pin' | 'trailer' | 'named' | 'branch' | 'files' | 'exists' | 'commit'
  text: string
}

export interface TaskEvidence {
  /** Of the files the task makes: those that are there, */
  exists: string[]
  /** those that were made and have since been moved or removed, */
  gone: string[]
  /** those that never were, */
  missing: string[]
  /** and those that were there before the plan was written, which say nothing. */
  before: string[]
  commits: { hash: string; subject: string; at: string }[]
  trailer: Trailer | null
  /** The branch the files were found on; empty when on none. */
  on: string
}

const MAX_CHANGED = 2000
let active = 0
const queue: (() => void)[] = []

/** A few git processes at a time; never throws. */
export async function git(cwd: string, args: string[], timeout = 6000) {
  if (active >= 4) await new Promise<void>((r) => queue.push(r))
  active++
  try {
    return await run(GIT_BIN, ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '--no-optional-locks', ...args], {
      cwd,
      timeout,
      env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    })
  } finally {
    active--
    queue.shift()?.()
  }
}

/** The repository's checkouts that are still on disk, the main one first. */
export async function checkouts(root: string): Promise<Checkout[]> {
  const r = await git(root, ['worktree', 'list', '--porcelain'])
  if (r.code !== 0) return []
  const out: Checkout[] = []
  for (const block of r.stdout.split('\n\n')) {
    let path = ''
    let head = ''
    let branch = ''
    let bare = false
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) path = line.slice(9)
      else if (line.startsWith('HEAD ')) head = line.slice(5)
      else if (line.startsWith('branch ')) branch = line.slice(7).replace(/^refs\/heads\//, '')
      else if (line === 'bare') bare = true
    }
    if (!path || bare || !existsSync(path)) continue
    // A repository with no commits has a branch name and a HEAD of zeros.
    out.push({ path, branch, head: /^0+$/.test(head) ? '' : head, main: out.length === 0 })
  }
  return out
}

async function has(root: string, ref: string) {
  return (await git(root, ['rev-parse', '--verify', '-q', ref + '^{commit}'])).code === 0
}

/** The branch work is measured against: where origin's HEAD points, else main, else master. Empty when there is none. */
export async function defaultBranch(root: string): Promise<string> {
  const r = await git(root, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'])
  const remote = r.code === 0 ? r.stdout.trim() : ''
  const name = remote.replace(/^origin\//, '')
  if (name && (await has(root, 'refs/heads/' + name))) return name
  if (remote && (await has(root, remote))) return remote
  for (const b of ['main', 'master']) if (await has(root, 'refs/heads/' + b)) return b
  return ''
}

/**
 * What a checkout has changed: its working tree, then the commits its branch
 * has that the base lacks. On the base branch itself, the working tree only.
 */
export async function changedIn(checkout: Checkout, base: string): Promise<Changed[]> {
  const out: Changed[] = []
  const seen = new Set<string>()
  const add = (rel: string, how: Changed['how']) => {
    if (!rel || seen.has(rel) || out.length >= MAX_CHANGED) return
    seen.add(rel)
    out.push({ rel, how })
  }
  const s = await git(checkout.path, ['status', '--porcelain', '-z', '--untracked-files=all'], 10_000)
  if (s.code === 0) {
    const parts = s.stdout.split('\0')
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      if (p.length < 4) continue
      add(p.slice(3), 'uncommitted')
      // A rename or copy is followed by the name it had.
      if (p[0] === 'R' || p[0] === 'C') i++
    }
  }
  if (base && checkout.head && checkout.branch !== base && base !== 'origin/' + checkout.branch) {
    const mb = await git(checkout.path, ['merge-base', 'HEAD', base])
    const from = mb.code === 0 ? mb.stdout.trim() : ''
    if (from) {
      const d = await git(checkout.path, ['diff', '--name-only', '-z', from, 'HEAD'], 10_000)
      if (d.code === 0) for (const rel of d.stdout.split('\0')) add(rel, 'committed')
    }
  }
  return out
}

/** The commits a checkout's branch has that the base lacks (at most 500). */
export async function aheadOf(checkout: Checkout, base: string): Promise<Set<string>> {
  if (!base || !checkout.head || checkout.branch === base) return new Set()
  const r = await git(checkout.path, ['rev-list', '-n', '500', `${base}..HEAD`])
  return new Set(r.code === 0 ? r.stdout.split('\n').filter(Boolean) : [])
}

/** The newest of these commits on a checkout, merges aside: what was last finished there. */
export async function lastCommits(checkout: Checkout, of: Set<string>, n = 3): Promise<{ hash: string; subject: string; at: string }[]> {
  if (!checkout.head || !of.size) return []
  const r = await git(checkout.path, ['log', '-n', '60', '--no-merges', '--format=%H%x1f%s%x1f%aI', 'HEAD'])
  if (r.code !== 0) return []
  return r.stdout
    .split('\n')
    .map((l) => l.split('\x1f'))
    .filter(([hash, , at]) => of.has(hash) && at)
    .slice(0, n)
    .map(([hash, subject, at]) => ({ hash, subject, at }))
}

/** The commits a checkout has made since a time (at most 500): for a session that commits straight to the default branch. */
export async function commitsSince(checkout: Checkout, iso: string): Promise<Set<string>> {
  if (!checkout.head || !iso || !isFinite(Date.parse(iso))) return new Set()
  const r = await git(checkout.path, ['rev-list', '-n', '500', `--since=${iso}`, 'HEAD'])
  return new Set(r.code === 0 ? r.stdout.split('\n').filter(Boolean) : [])
}

const TRAILER = /^Plan:\s*(\S+)\s+Task\s+([A-Za-z0-9]+)/gm

/** The trailers in one commit message. */
export function trailersIn(message: string): { plan: string; task: string }[] {
  return [...message.matchAll(TRAILER)].map((m) => ({ plan: basename(m[1]), task: m[2] }))
}

/** Every commit, on any branch, that names a plan task; newest first. */
export async function trailers(root: string): Promise<Trailer[]> {
  const r = await git(root, ['log', '--all', '-n', '1000', '-E', '--grep=^Plan: ', '--format=%H%x1f%s%x1f%aI%x1f%B%x1e'], 10_000)
  if (r.code !== 0) return []
  const out: Trailer[] = []
  for (const rec of r.stdout.split('\x1e')) {
    const [hash, subject, at, body] = rec.replace(/^\n+/, '').split('\x1f')
    if (!hash || body === undefined) continue
    for (const t of trailersIn(body)) out.push({ ...t, hash, subject, at })
  }
  return out
}

// The files of a commit and when each path in its history was first added,
// by the commit's hash. A handful of branches at a time are asked about, so
// a small cache is enough.
interface Tree {
  set: Set<string>
  byName: Map<string, string[]>
  list: string[]
}
interface History {
  /** Every path ever added, with the time (in seconds) it first was. */
  added: Map<string, number>
  byName: Map<string, string[]>
  list: string[]
}
const trees = new Map<string, Promise<Tree>>()
const histories = new Map<string, Promise<History>>()

function index(list: string[]) {
  const byName = new Map<string, string[]>()
  for (const p of list) {
    const n = basename(p)
    const l = byName.get(n)
    if (l) l.push(p)
    else byName.set(n, [p])
  }
  return byName
}

function keep<T>(cache: Map<string, T>, key: string, make: () => T): T {
  let v = cache.get(key)
  if (v === undefined) {
    v = make()
    cache.set(key, v)
    if (cache.size > 24) cache.delete(cache.keys().next().value!)
  }
  return v
}

export async function commitOf(root: string, ref: string) {
  const r = await git(root, ['rev-parse', '--verify', '-q', ref + '^{commit}'])
  return r.code === 0 ? r.stdout.trim() : ''
}

function tree(root: string, sha: string) {
  return keep(trees, sha, () =>
    git(root, ['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', sha], 15_000).then((l) => {
      const list = l.code === 0 ? l.stdout.split('\n').filter(Boolean) : []
      return { list, set: new Set(list), byName: index(list) }
    }),
  )
}

function history(root: string, sha: string) {
  return keep(histories, sha, () =>
    // A rename counts as adding the new path, so a file keeps the day it got its name.
    git(root, ['-c', 'core.quotePath=false', 'log', '--diff-filter=A', '--no-renames', '--name-only', '--format=%x1e%at', sha], 30_000).then((l) => {
      const added = new Map<string, number>()
      if (l.code === 0) {
        // Newest first, so the last time written for a path is the first time it was added.
        for (const rec of l.stdout.split('\x1e')) {
          const lines = rec.split('\n')
          const at = Number(lines[0])
          if (!at) continue
          for (let i = 1; i < lines.length; i++) if (lines[i]) added.set(lines[i], at)
        }
      }
      const list = [...added.keys()]
      return { added, list, byName: index(list) }
    }),
  )
}

/** The paths among these that a plan's way of naming a file picks out. */
function pick(listed: string, from: { list: string[]; byName: Map<string, string[]>; has(p: string): boolean }): string[] {
  if (from.has(listed)) return [listed]
  if (listed.includes('*') || listed.endsWith('/')) return from.list.filter((rel) => fileMatches(listed, rel))
  // The end of a path, or a name alone.
  const named = from.byName.get(basename(listed)) || []
  const files = listed.includes('/') ? named.filter((rel) => rel.endsWith('/' + listed)) : named
  // A folder named without its closing slash.
  return files.length ? files : from.list.filter((rel) => rel.startsWith(listed + '/') || rel.includes('/' + listed + '/'))
}

/** The day a plan was written, from its file name ("2026-01-31-name.md"), in seconds; 0 when it has none. */
export function planDay(planFile: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})-/.exec(basename(planFile))
  const t = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN
  return isFinite(t) ? Math.floor(t / 1000) : 0
}

/** The files a task makes: those it creates, and the tests no earlier task of the plan lists. */
export function madeBy(task: PlanTask, earlier: PlanTask[]): string[] {
  const taken = new Set(earlier.flatMap((t) => [...t.files.create, ...t.files.test]))
  return [...task.files.create, ...task.files.test.filter((f) => !taken.has(f))]
}

/**
 * What git shows for a task: which of the files it makes are there (on the
 * first of these branches that accounts for them all, else the one that
 * accounts for the most), the commits that touched them, and the newest
 * commit that names the task.
 *
 * A file that was made and later moved or removed still counts as made. A
 * file first added before the day in the plan's name says nothing: the plan
 * found it there. Nothing finer than that day is compared, since a plan file
 * is often written, or rewritten, hours after the work.
 */
export async function taskEvidence(root: string, refs: string[], task: PlanTask, planFile: string, all: Trailer[], wanted = madeBy(task, [])): Promise<TaskEvidence> {
  const trailer = all.find((t) => t.plan === basename(planFile) && t.task.toLowerCase() === task.id.toLowerCase()) || null
  // A day and a half of slack: the name's day is local, and work can start the evening before.
  const day = planDay(planFile)
  const since = day ? day - 36 * 3600 : 0
  let best = { on: '', exists: [] as string[], gone: [] as string[], missing: wanted, before: [] as string[], paths: [] as string[] }
  if (wanted.length) {
    for (const ref of refs) {
      const sha = await commitOf(root, ref)
      if (!sha) continue
      const [t, h] = await Promise.all([tree(root, sha), history(root, sha)])
      const now = { list: t.list, byName: t.byName, has: (p: string) => t.set.has(p) }
      const ever = { list: h.list, byName: h.byName, has: (p: string) => h.added.has(p) }
      const fresh = (p: string) => (h.added.get(p) ?? Infinity) >= since
      const found = { on: ref, exists: [] as string[], gone: [] as string[], missing: [] as string[], before: [] as string[], paths: [] as string[] }
      for (const f of wanted) {
        const here = pick(f, now)
        const made = here.filter(fresh)
        const was = pick(f, ever).filter(fresh)
        if (made.length) {
          found.exists.push(f)
          found.paths.push(...made.slice(0, 4))
        } else if (was.length) found.gone.push(f)
        else if (here.length || pick(f, ever).length) found.before.push(f)
        else found.missing.push(f)
      }
      const score = (x: typeof found) => x.exists.length + x.gone.length
      if (score(found) > score(best) || (!best.on && found.before.length)) best = found
      if (!found.missing.length && score(found)) break
    }
  }
  let commits: TaskEvidence['commits'] = []
  if (best.on && best.paths.length) {
    const r = await git(root, ['log', '-n', '5', '--format=%H%x1f%s%x1f%aI', best.on, '--', ...best.paths.slice(0, 40).map((p) => `:(literal)${p}`)], 10_000)
    if (r.code === 0) {
      commits = r.stdout
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [hash, subject, at] = l.split('\x1f')
          return { hash, subject, at }
        })
    }
  }
  const made = best.exists.length + best.gone.length
  return { exists: best.exists, gone: best.gone, missing: best.missing, before: best.before, commits, trailer, on: made ? best.on : '' }
}

/**
 * Whether a task's work seems to be in: a commit names it, or it makes files
 * and every one of them was made. A task that only modifies files gives git
 * nothing to go on without that commit.
 */
export function looksDone(e: TaskEvidence): boolean {
  if (e.trailer) return true
  return e.exists.length + e.gone.length > 0 && e.missing.length === 0
}

/** Some of what the task makes was made, and some never was. */
export function partlyThere(e: TaskEvidence): boolean {
  return !e.trailer && e.exists.length + e.gone.length > 0 && e.missing.length > 0
}
