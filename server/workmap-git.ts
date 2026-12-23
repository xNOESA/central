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

export interface TaskEvidence {
  /** Of the files the task creates or tests: those that are there, and those that are not. */
  exists: string[]
  missing: string[]
  commits: { hash: string; subject: string; at: string }[]
  trailer: Trailer | null
  /** The branch the files were found on; empty when on none. */
  on: string
}

const MAX_CHANGED = 2000
let active = 0
const queue: (() => void)[] = []

/** A few git processes at a time; never throws. */
async function git(cwd: string, args: string[], timeout = 6000) {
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

// The files of a commit, by its hash. A handful of branches at a time are
// asked about, so a small cache is enough.
const trees = new Map<string, Promise<{ list: string[]; set: Set<string> }>>()

async function tree(root: string, ref: string) {
  const r = await git(root, ['rev-parse', '--verify', '-q', ref + '^{commit}'])
  const sha = r.code === 0 ? r.stdout.trim() : ''
  if (!sha) return null
  let t = trees.get(sha)
  if (!t) {
    t = git(root, ['ls-tree', '-r', '--name-only', '-z', sha], 15_000).then((l) => {
      const list = l.code === 0 ? l.stdout.split('\0').filter(Boolean) : []
      return { list, set: new Set(list) }
    })
    trees.set(sha, t)
    if (trees.size > 24) trees.delete(trees.keys().next().value!)
  }
  return t
}

function present(listed: string, t: { list: string[]; set: Set<string> }) {
  if (t.set.has(listed)) return true
  // A whole path that isn't there; only a name alone, a folder or a pattern needs the long look.
  if (listed.includes('/') && !listed.includes('*') && !listed.endsWith('/')) return false
  return t.list.some((rel) => fileMatches(listed, rel))
}

function pathspec(listed: string) {
  if (listed.includes('*')) return `:(glob)${listed}`
  if (!listed.includes('/')) return `:(glob)**/${listed}`
  return `:(literal)${listed}`
}

/**
 * What git shows for a task: which of the files it creates and tests are
 * there (on the first of these branches that has them all, else the one that
 * has the most), the commits that touched them, and the newest commit that
 * names the task. Dates are not compared: a plan file is often written, or
 * rewritten, after the work.
 */
export async function taskEvidence(root: string, refs: string[], task: PlanTask, planFile: string, all: Trailer[]): Promise<TaskEvidence> {
  const wanted = [...task.files.create, ...task.files.test]
  const trailer = all.find((t) => t.plan === basename(planFile) && t.task.toLowerCase() === task.id.toLowerCase()) || null
  let best: { on: string; exists: string[]; missing: string[] } = { on: '', exists: [], missing: wanted }
  if (wanted.length) {
    for (const ref of refs) {
      const t = await tree(root, ref)
      if (!t) continue
      const exists = wanted.filter((f) => present(f, t))
      if (exists.length > best.exists.length) best = { on: ref, exists, missing: wanted.filter((f) => !exists.includes(f)) }
      if (exists.length === wanted.length) break
    }
  }
  let commits: TaskEvidence['commits'] = []
  if (best.on && best.exists.length) {
    const r = await git(root, ['log', '-n', '5', '--format=%H%x1f%s%x1f%aI', best.on, '--', ...best.exists.map(pathspec)], 10_000)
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
  return { exists: best.exists, missing: best.missing, commits, trailer, on: best.exists.length ? best.on : '' }
}

/**
 * Whether a task's work seems to be in: a commit names it, or it creates
 * files and every file it creates or tests is there. A task that only
 * modifies files gives git nothing to go on without that commit.
 */
export function looksDone(e: TaskEvidence, task: PlanTask): boolean {
  if (e.trailer) return true
  return task.files.create.length > 0 && e.missing.length === 0 && e.commits.length > 0
}
