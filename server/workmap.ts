// The work map: a project's plans with the state of each task, and (from
// the session readers) who is on what. Everything is inferred from plan
// files, git and transcripts; nothing is asked of a model or written to a
// plan.
// scripts/workmap-test.mjs checks it; scripts/workmap-print.mjs prints one.
import { existsSync, readFileSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'
import {
  type Changed,
  type Checkout,
  type Evidence,
  type Trailer,
  aheadOf,
  changedIn,
  checkouts,
  commitsSince,
  lastCommits,
  defaultBranch,
  looksDone,
  madeBy,
  partlyThere,
  taskEvidence,
  trailers,
} from './workmap-git.ts'
import { type Candidate, type Link, type UnplannedGroup, groupUnplanned, matchSession } from './workmap-match.ts'
import { type PlanCopy, type PlanTask, findPlans } from './workmap-plans.ts'
import { sessionFacts } from './workmap-sessions.ts'
import { type RoadDoc, type Roads, readRoadmaps } from './workmap-roadmap.ts'
import { mentionsIn } from './workmap-plans.ts'
import { type Trace, key, readTrace } from './workmap-trace.ts'
import { type ProjectStatus, type StatusItem, advanceItems, partsMetrics, readStatus } from './workmap-status.ts'

/**
 * done: every step is ticked. looks_done: git shows its work. in_progress:
 * a live session is on it and its work is not all there. partly: git shows
 * some of it and nobody is on it.
 */
export type TaskState = 'done' | 'in_progress' | 'looks_done' | 'partly' | 'untouched'

export interface MapTask extends PlanTask {
  state: TaskState
  evidence: Evidence[]
  /** Ids of the sessions on this task. */
  sessions: string[]
}

export interface MapPlan {
  file: string
  slug: string
  title: string
  /** A live or recent session is on it. */
  /** A spec: its tasks are its acceptance criteria. */
  criteria?: boolean
  ref?: string
  status?: string
  active: boolean
  tasks: MapTask[]
  /** Ids of the sessions on this plan whose task is not known. */
  sessions: string[]
  /** The checkouts that hold a copy. */
  where: string[]
}

/** A session as the map sees it; its state, account and the rest come from the session list, by id. */
export interface WorkSession {
  id: string
  /** Running now; false for one that ended in the last day. */
  live: boolean
  /** The checkout it works in; empty when that folder is gone. */
  checkout: string
  branch: string
  /** The plan and task it is on; null when it follows no plan. */
  link: Link | null
  pinned: boolean
  lastChange: { rel: string; at: string | null } | null
  lastPrompt: string
  claims: { pattern: string; note: string }[]
  /** Its newest commits on its branch: what it last finished. */
  commits: { hash: string; subject: string; at: string }[]
  subagents: { description: string; detail: string }[]
}

/** What the map needs to know of a session; the server's Session has all of it. */
export interface SessionIn {
  id: string
  running: boolean
  cwd: string
  projectRoot: string
  startedAt: string | null
  updatedAt: string | null
  transcriptPath: string
  background: { type: string; description: string; detail: string }[]
  lastPrompt?: { text: string } | null
}

export type Pin = { plan: string | null; task: string | null }

export interface MapOptions {
  planFile?: string
  /** The folders, relative to a checkout, whose .md files are plans or specs. */
  planFolders?: string[]
  sessions?: SessionIn[]
  pins?: Record<string, Pin>
  /** Claims by session id, from cs. */
  claims?: Record<string, { pattern: string; note: string }[]>
  /** The last thing a person asked a session, for those whose record doesn't carry it. */
  lastPrompt?: (transcriptPath: string) => string
  now?: number
}

/** A task of a week's brief. */
export interface RoadTask {
  id: string
  title: string
  state: TaskState
  evidence: Evidence[]
  sessions: string[]
}

/** A week (or sprint, or milestone) of a roadmap. */
export interface RoadRow {
  label: string
  /** The week numbers the label covers. */
  numbers: number[]
  work: string
  doneWhen: string
  state: TaskState
  /** The week the work has reached. */
  current: boolean
  brief: string | null
  tasks: RoadTask[]
  /** The specs it names, with how many of their criteria are done or look done. */
  specs: { ref: string; file: string; title: string; status?: string; settled: number; total: number }[]
  /** Sessions on one of its specs and on none of its tasks. */
  sessions: string[]
}

/** A phase: one plan document's weeks. */
export interface MapRoad {
  file: string
  title: string
  unit: string
  rows: RoadRow[]
}

export interface WorkMap {
  root: string
  /** The project's own status, when it has a status file. */
  status: ProjectStatus | null
  /** The phases and their weeks, when the project's plan documents lay them out. */
  roadmaps: MapRoad[]
  plans: MapPlan[]
  sessions: WorkSession[]
  /** The sessions that follow no plan, by ticket or branch. */
  unplanned: UnplannedGroup[]
  /** The project has plans and its CLAUDE.md doesn't yet ask for the commit line that names a task. */
  nudge: boolean
  /** A transcript is still being read; ask again shortly. */
  pending: boolean
  computedAt: number
}

const RECENT_MS = 24 * 3600 * 1000

/** Why a pin can't be set on this map, or null when it can. */
export function checkPin(map: WorkMap, sessionId: unknown, pin: { plan?: unknown; task?: unknown }): string | null {
  if (typeof sessionId !== 'string' || !map.sessions.some((s) => s.id === sessionId)) return 'That session is not working in this project.'
  if (pin.plan === null) return pin.task === null || pin.task === undefined ? null : 'A task needs its plan.'
  const plan = typeof pin.plan === 'string' ? map.plans.find((p) => p.file === pin.plan) : undefined
  if (!plan) return 'That plan was not found.'
  if (pin.task === null || pin.task === undefined) return null
  return typeof pin.task === 'string' && plan.tasks.some((t) => t.id === pin.task) ? null : 'That task is not in the plan.'
}

/** The line Central offers to add to a project's CLAUDE.md, and how to tell it is there. */
export const NUDGE_LINE = 'When you work from a plan in docs/superpowers/plans, end each commit message with `Plan: <file> Task <n>`.'
export const NUDGE_MARK = 'Plan: <file> Task'

export interface Repo {
  cos: Checkout[]
  base: string
  all: Trailer[]
  refs: string[]
  plans: Map<string, PlanCopy[]>
  /** The ids of the plans that are specs. */
  known: Set<string>
  /** What names the specs' criteria; null when no plan is a spec with an id. */
  trace: Trace | null
}

/**
 * What the repository itself says: its checkouts, plans and the commits that
 * name tasks. What names the specs' criteria is read apart (traceRepo): it
 * searches whole branches, so it is asked only of the branches that matter.
 */
export async function readRepo(root: string, planFile?: string, folders?: string[]): Promise<Repo> {
  const cos = await checkouts(root)
  const [base, all] = cos.length ? await Promise.all([defaultBranch(root), trailers(root)]) : ['', []]
  const refs = [...new Set([base, ...cos.map((c) => c.branch || c.head)].filter(Boolean))]
  // A folder that is not a repository can still hold a plan.
  const plans = findPlans(cos.length ? cos.map((c) => c.path) : [root], planFile, folders)
  const known = new Set([...plans.values()].flatMap((copies) => copies.map((c) => c.doc.ref || '')).filter(Boolean))
  return { cos, base, all, refs, plans, known, trace: null }
}

/** Reads what names the specs' criteria: on the default branch, and on these branches (those sessions work on). */
export async function traceRepo(root: string, repo: Repo, branches: string[] = []) {
  if (repo.cos.length && repo.known.size) repo.trace = await readTrace(root, [...new Set([repo.base, ...branches].filter(Boolean))], repo.known)
}

const short = (hash: string) => hash.slice(0, 7)
const names = (files: string[]) => (files.length > 3 ? `${files.slice(0, 3).map((f) => basename(f)).join(', ')} and ${files.length - 3} more` : files.map((f) => basename(f)).join(', '))

async function mapTask(root: string, repo: Repo, file: string, task: PlanTask, earlier: PlanTask[]): Promise<MapTask> {
  const e = await taskEvidence(root, repo.refs, task, file, repo.all, madeBy(task, earlier))
  const evidence: Evidence[] = []
  if (e.trailer) evidence.push({ kind: 'trailer', text: `Commit ${short(e.trailer.hash)} names this task: ${e.trailer.subject}` })
  const parts: string[] = []
  if (e.exists.length) parts.push(`On ${e.on}: ${names(e.exists)}`)
  if (e.gone.length) parts.push(`Made, and since moved or removed: ${names(e.gone)}`)
  if (e.missing.length && parts.length) parts.push(`Never made: ${names(e.missing)}`)
  if (parts.length) evidence.push({ kind: 'exists', text: parts.join('. ') })
  if (e.commits[0] && e.commits[0].hash !== e.trailer?.hash) evidence.push({ kind: 'commit', text: `Last commit to them, ${short(e.commits[0].hash)}: ${e.commits[0].subject}` })
  const ticked = task.steps.total > 0 && task.steps.checked === task.steps.total
  return { ...task, state: ticked ? 'done' : looksDone(e) ? 'looks_done' : partlyThere(e) ? 'partly' : 'untouched', evidence, sessions: [] }
}

/**
 * A criterion's state. Looks done: a test on the default branch names it.
 * Partly: a test on another branch does, or code does, or a commit does.
 * That a test was written is all this knows; not that it passes.
 */
function mapCriterion(repo: Repo, ref: string | undefined, task: PlanTask): MapTask {
  const evidence: Evidence[] = []
  let state: TaskState = 'untouched'
  if (ref && repo.trace) {
    const k = key(ref, task.id)
    const main = repo.trace.on.get(repo.base)?.get(k)
    if (main?.tests.length) {
      state = 'looks_done'
      evidence.push({ kind: 'exists', text: `A test on ${repo.base} names it: ${names(main.tests)}` })
    } else {
      for (const [branch, hits] of repo.trace.on) {
        const c = hits.get(k)
        if (branch === repo.base || !c?.tests.length) continue
        evidence.push({ kind: 'exists', text: `A test on ${branch} names it: ${names(c.tests)}` })
        break
      }
      if (main?.code.length) evidence.push({ kind: 'exists', text: `Code on ${repo.base} names it: ${names(main.code)}` })
    }
    const commit = repo.trace.said.find((s) => s.ref === ref && s.n === task.id)
    if (commit) evidence.push({ kind: 'commit', text: `Commit ${short(commit.hash)} names it: ${commit.subject}` })
    if (state === 'untouched' && evidence.length) state = 'partly'
  }
  const ticked = task.steps.total > 0 && task.steps.checked === task.steps.total
  return { ...task, state: ticked ? 'done' : state, evidence, sessions: [] }
}

/** A plan's tasks with their states, read from the newest copy of the plan. */
export async function mapPlans(root: string, repo: Repo): Promise<MapPlan[]> {
  const out = await Promise.all(
    [...repo.plans].map(async ([file, copies]): Promise<MapPlan> => {
      const doc = copies[0].doc
      return {
        file,
        slug: doc.slug,
        title: doc.title,
        criteria: doc.criteria,
        ref: doc.ref,
        status: doc.status,
        active: false,
        tasks: doc.criteria ? doc.tasks.map((t) => mapCriterion(repo, doc.ref, t)) : await Promise.all(doc.tasks.map((t, i) => mapTask(root, repo, file, t, doc.tasks.slice(0, i)))),
        sessions: [],
        where: copies.map((c) => c.worktree),
      }
    }),
  )
  // Newest first, as their file names (dated) and then their copies say.
  const newest = (p: MapPlan) => repo.plans.get(p.file)![0].mtime
  return out.sort((a, b) => newest(b) - newest(a))
}

const MIN_CALLS = 3

const inside = (dir: string, p: string) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep)

/** The checkout a path is in: the deepest one, since a worktree can sit inside the main checkout. */
function checkoutOf(cos: Checkout[], p: string): Checkout | null {
  let best: Checkout | null = null
  for (const c of cos) if (inside(c.path, p) && (!best || c.path.length > best.path.length)) best = c
  return best
}

/**
 * The checkout a session's latest tool calls name. A session started in the
 * main checkout often works in a worktree through commands and scripts, so
 * its own folder says less than the paths it uses.
 */
function workingIn(cos: Checkout[], recent: string[]): Checkout | null {
  // Worktrees only: nearly every path names the main checkout, tools and notes included,
  // so naming it says nothing. Deepest first, in case one worktree sits inside another.
  const deepest = cos.filter((c) => !c.main).sort((a, b) => b.path.length - a.path.length)
  const calls = new Map<Checkout, number>()
  for (const text of recent) {
    for (const c of deepest) {
      const i = text.indexOf(c.path)
      if (i < 0) continue
      const next = text[i + c.path.length]
      if (next === undefined || next === '/' || next === '"' || next === "'" || next === ' ' || next === '\\') {
        calls.set(c, (calls.get(c) || 0) + 1)
        break
      }
    }
  }
  // The one most of its latest calls name; one call in passing (a search, a comparison) is not working there.
  let best: Checkout | null = null
  for (const [c, n] of calls) if (n >= MIN_CALLS && (!best || n > calls.get(best)!)) best = c
  return best
}

interface Placed {
  s: SessionIn
  live: boolean
  co: Checkout | null
  branch: string
  /** The checkout is still on the branch the session worked on, so its git state is the session's. */
  current: boolean
  /** It has edited files in its checkout: the branch there is its own, even when others share the checkout. */
  editedHere: boolean
  facts: ReturnType<typeof sessionFacts>
}

async function linkSession(p: Placed, alone: boolean, own: boolean, repo: Repo, plans: MapPlan[], opts: MapOptions, now: number): Promise<WorkSession> {
  const { s, co, facts } = p
  // What it changed: its own edits first (they have times), then what git shows
  // for its checkout, when no other session shares that checkout.
  const changed: { rel: string; at: string | null }[] = []
  let loose: string | null = null // a file git shows changed and not yet committed
  const seen = new Set<string>()
  for (const e of facts.edits) {
    const home = checkoutOf(repo.cos, e.path)
    if (!home) continue
    const rel = relative(home.path, e.path)
    if (!seen.has(rel)) changed.push({ rel, at: e.at || null })
    seen.add(rel)
  }
  let mine: Trailer[] = []
  let said: Trace['said'] = []
  let done: WorkSession['commits'] = []
  if (co && p.current && alone) {
    const onBase = !!repo.base && (co.branch === repo.base || 'origin/' + co.branch === repo.base)
    const [git, commits]: [Changed[], Set<string>] = await Promise.all([changedIn(co, repo.base), onBase ? commitsSince(co, s.startedAt || '') : aheadOf(co, repo.base)])
    for (const c of git) if (!seen.has(c.rel)) changed.push({ rel: c.rel, at: null })
    loose = git.find((c) => c.how === 'uncommitted')?.rel ?? null
    mine = repo.all.filter((t) => commits.has(t.hash))
    said = (repo.trace?.said || []).filter((t) => commits.has(t.hash))
    done = await lastCommits(co, commits)
  }
  // Each plan as the session sees it: the copy in its own checkout, when it has one.
  const candidates: Candidate[] = plans.map((mp) => {
    const copies = repo.plans.get(mp.file)!
    const doc = (co && copies.find((c) => c.worktree === co.path)?.doc) || copies[0].doc
    return { ...doc, settled: mp.tasks.filter((t) => t.state === 'done' || t.state === 'looks_done').map((t) => t.id) }
  })
  const pin = opts.pins?.[s.id]
  const notes = (opts.claims?.[s.id] || []).map((c) => c.note).filter(Boolean)
  const link = matchSession({ branch: p.branch, named: facts.plans, changed, trailers: mine, pin, notes, said, ownBranch: own }, candidates)
  return {
    id: s.id,
    live: p.live,
    checkout: co?.path || '',
    branch: p.branch,
    link,
    pinned: !!pin && (pin.plan === null || link?.evidence[0]?.kind === 'pin'),
    // Its newest edit, unless that was days ago; else a file git shows changed and not committed.
    lastChange: changed[0]?.at && now - Date.parse(changed[0].at) < RECENT_MS ? changed[0] : loose ? { rel: loose, at: null } : null,
    lastPrompt: (s.lastPrompt?.text || opts.lastPrompt?.(s.transcriptPath) || '').slice(0, 600),
    claims: opts.claims?.[s.id] || [],
    commits: done,
    subagents: s.background.filter((b) => b.type === 'subagent').map((b) => ({ description: b.description, detail: b.detail })),
  }
}

const isSettled = (s: TaskState) => s === 'done' || s === 'looks_done'

/** All done, some done, or nothing yet. */
function rollUp(states: TaskState[]): TaskState {
  if (!states.length) return 'untouched'
  if (states.every((s) => s === 'done')) return 'done'
  if (states.every(isSettled)) return 'looks_done'
  if (states.includes('in_progress')) return 'in_progress'
  return states.some((s) => s !== 'untouched') ? 'partly' : 'untouched'
}

/**
 * The roadmap with states. A brief's task is done when its checkbox is
 * ticked, and a week when its Status cell says so. A task looks done when the branch it
 * names is merged, or when every criterion it names looks done; a session is
 * on the task whose branch it is on. A week without a brief goes by the
 * criteria of the specs it names.
 */
function mapRoads(docs: RoadDoc[], roads: Roads, repo: Repo, plans: MapPlan[], sessions: WorkSession[], own: (id: string) => boolean): MapRoad[] {
  const byRef = new Map(plans.filter((p) => p.ref).map((p) => [p.ref!, p]))
  const placed = new Set<string>()
  const out = docs.map((doc): MapRoad => ({ file: doc.file, title: doc.title, unit: doc.unit, rows: [] }))
  // Newest week first, so a session whose branch two briefs name is on the later one.
  for (let d = docs.length - 1; d >= 0; d--) {
    for (let r = docs[d].rows.length - 1; r >= 0; r--) {
      const row = docs[d].rows[r]
      const tasks = row.tasks.map((t): RoadTask => {
        const evidence: Evidence[] = []
        let state: TaskState = 'untouched'
        const merged = t.branches.filter((b) => roads.merged(b))
        // A task is about the spec its title names; another spec's criterion counts only where its id is right beside it.
        const about = t.ids.find((x) => byRef.has(x) && t.title.includes(x)) ?? t.ids.find((x) => byRef.has(x)) ?? null
        const cited = (about ? mentionsIn(t.text, (x) => byRef.has(x), about, 4) : [])
          .map((m) => ({ ...m, task: byRef.get(m.ref)!.tasks.find((k) => k.id === m.n) }))
          .filter((m) => m.task)
        if (t.ticked) {
          state = 'done'
          evidence.push({ kind: 'exists', text: 'Ticked in the brief' })
        } else if (t.branches.length && merged.length === t.branches.length) {
          state = 'looks_done'
          evidence.push({ kind: 'commit', text: `Its branch is merged into ${repo.base}: ${merged.join(', ')}` })
        } else {
          for (const b of t.branches) {
            if (merged.includes(b) || !roads.exists(b)) continue
            state = 'partly'
            evidence.push({ kind: 'branch', text: `Branch ${b} exists and is not merged` })
          }
        }
        if (cited.length) {
          const ok = cited.filter((m) => isSettled(m.task!.state))
          evidence.push({ kind: 'exists', text: `${ok.length} of the ${cited.length} criteria it names look done (${cited.slice(0, 6).map((m) => `${m.ref} ${m.n}`).join(', ')}${cited.length > 6 ? '…' : ''})` })
          if (!isSettled(state)) state = ok.length === cited.length ? 'looks_done' : ok.length || cited.some((m) => m.task!.state !== 'untouched') ? 'partly' : state
        }
        // In a checkout several sessions share, the branch is not each one's own.
        const on = sessions.filter((s) => !placed.has(s.id) && !!s.branch && own(s.id) && t.branches.includes(s.branch))
        for (const s of on) placed.add(s.id)
        if (on.some((s) => s.live) && !isSettled(state)) state = 'in_progress'
        return { id: t.id, title: t.title, state, evidence, sessions: on.map((s) => s.id) }
      })
      const specs = row.ids
        .filter((id) => byRef.has(id))
        .map((id) => {
          const p = byRef.get(id)!
          return { ref: id, file: p.file, title: p.title, status: p.status, settled: p.tasks.filter((t) => isSettled(t.state)).length, total: p.tasks.length }
        })
      const criteria = row.ids.flatMap((id) => byRef.get(id)?.tasks.map((t) => (t.state === 'in_progress' ? 'partly' : t.state)) || [])
      out[d].rows[r] = { label: row.label, numbers: row.numbers, work: row.work, doneWhen: row.doneWhen, state: row.done ? 'done' : tasks.length ? rollUp(tasks.map((t) => t.state)) : rollUp(criteria), current: false, brief: row.brief, tasks, specs, sessions: [] }
    }
  }
  // Where the work has reached: the last week with a brief, else the first not yet done.
  const all = out.flatMap((d) => d.rows)
  const current = all.findLast((r) => r.brief) || all.find((r) => !isSettled(r.state))
  if (current) current.current = true
  // A session on a spec, and on no brief's task: under the current week if it builds that spec, else the latest week before it that does.
  const upTo = current ? all.indexOf(current) : all.length - 1
  for (const s of sessions) {
    const ref = s.link && plans.find((p) => p.file === s.link!.plan)?.ref
    if (!ref || placed.has(s.id)) continue
    const names = (r: RoadRow) => r.specs.some((x) => x.ref === ref)
    const row = (current && names(current) ? current : all.slice(0, upTo + 1).findLast(names)) || all.find(names)
    if (!row) continue
    row.sessions.push(s.id)
    if (s.live && !isSettled(row.state)) row.state = 'in_progress'
  }
  return out
}

/**
 * The status with its sessions. An item is built from the plan or spec its
 * id or ref names; a session on that plan is on the item, on the first part
 * not yet finished when several items share it. Failing that, a session is
 * on the item its own branch names.
 */
function placeOnStatus(status: ProjectStatus, plans: MapPlan[], sessions: WorkSession[], own: (id: string) => boolean) {
  const items = status.groups.flatMap((g) => g.items)
  const refOf = (p: MapPlan) => p.ref || basename(p.file).replace(/\.md$/i, '')
  const builds = (i: StatusItem, ref: string) => !!ref && (i.id === ref || i.ref === ref || i.id.startsWith(ref + '.'))
  for (const i of items) {
    const plan = plans.find((p) => builds(i, refOf(p)))
    if (!plan) continue
    i.plan = plan.file
    i.parts = { settled: plan.tasks.filter((t) => isSettled(t.state)).length, total: plan.tasks.length }
  }
  partsMetrics(status)
  advanceItems(status)
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  for (const s of sessions) {
    const plan = s.link && plans.find((p) => p.file === s.link!.plan)
    let on = plan ? items.filter((i) => builds(i, refOf(plan))) : []
    if (!on.length && s.branch && own(s.id)) {
      const b = '-' + slug(s.branch) + '-'
      const named = items.filter((i) => b.includes('-' + slug(i.id) + '-'))
      on = named.filter((i) => !named.some((j) => j !== i && slug(j.id).startsWith(slug(i.id) + '-')))
    }
    const item = on.find((i) => i.fraction < 1) || on.at(-1)
    if (item) item.sessions.push(s.id)
  }
}

/**
 * A project's work map. Sessions are those running, or last heard from in
 * the past day; without any, the map is the plans alone.
 */
export async function buildWorkMap(root: string, opts: MapOptions = {}): Promise<WorkMap> {
  const repo = await readRepo(root, opts.planFile, opts.planFolders)
  const now = opts.now ?? Date.now()
  const recent = (opts.sessions || []).filter((s) => s.running || now - (Date.parse(s.updatedAt || '') || 0) < RECENT_MS)

  let pending = false
  const placed: Placed[] = recent.map((s) => {
    const facts = sessionFacts(s.transcriptPath)
    if (facts.pending) pending = true
    const cwd = [facts.cwd, s.cwd, s.projectRoot].find((d) => d && existsSync(d)) || ''
    // Where its shell is, when that is a worktree; from the main checkout, the worktree its calls name.
    const here = cwd ? checkoutOf(repo.cos, cwd) : null
    const co = here && !here.main ? here : workingIn(repo.cos, facts.recent) || here
    // A session that has ended may have left its checkout on another branch since.
    const current = !!co && (s.running || !facts.branch || facts.branch === co.branch)
    const editedHere = !!co && facts.edits.some((e) => now - (Date.parse(e.at) || 0) < RECENT_MS && checkoutOf(repo.cos, e.path) === co)
    return { s, live: s.running, co, current, editedHere, facts, branch: s.running && co ? co.branch : facts.branch || co?.branch || '' }
  })
  await traceRepo(root, repo, placed.map((p) => p.co?.branch || p.co?.head || ''))
  const plans = await mapPlans(root, repo)
  const sharing = new Map<string, number>()
  for (const p of placed) if (p.co && p.live) sharing.set(p.co.path, (sharing.get(p.co.path) || 0) + 1)
  const tenants = new Map<string, number>()
  for (const p of placed) if (p.co) tenants.set(p.co.path, (tenants.get(p.co.path) || 0) + 1)
  const own = new Map(placed.map((p) => [p.s.id, !p.co || (tenants.get(p.co.path) || 0) <= 1 || p.editedHere]))
  const sessions = await Promise.all(placed.map((p) => linkSession(p, !p.co || (sharing.get(p.co.path) || 0) <= 1, own.get(p.s.id) !== false, repo, plans, opts, now)))

  for (const ws of sessions) {
    const plan = ws.link && plans.find((p) => p.file === ws.link!.plan)
    if (!plan) continue
    plan.active = true
    const task = ws.link!.task ? plan.tasks.find((t) => t.id === ws.link!.task) : undefined
    if (!task) {
      plan.sessions.push(ws.id)
      continue
    }
    task.sessions.push(ws.id)
    // A task whose work git already shows stays as it is: the session was last seen there, no more.
    if (ws.live && (task.state === 'untouched' || task.state === 'partly')) task.state = 'in_progress'
  }
  // In a checkout several sessions share, the branch is whatever one of them left it on:
  // it names the work of those that have edited files there, and nobody else's.
  const unplanned = groupUnplanned(
    sessions
      .filter((ws) => !ws.link)
      .map((ws) => ({
        id: ws.id,
        branch: ws.branch,
        own: own.get(ws.id),
        notes: ws.claims.map((c) => c.note).filter(Boolean),
        lastPrompt: ws.lastPrompt,
      })),
  )

  let nudge = false
  // The commit line names a plan's task; a spec's criteria are named in words already.
  if (plans.some((p) => !p.criteria)) {
    try {
      nudge = !readFileSync(join(root, 'CLAUDE.md'), 'utf8').includes(NUDGE_MARK)
    } catch {
      nudge = true
    }
  }
  const roads = repo.cos.length ? await readRoadmaps(root, repo.base) : null
  const roadmaps = roads ? mapRoads(roads.docs, roads, repo, plans, sessions, (id) => own.get(id) !== false) : []
  const status = repo.cos.length ? await readStatus(root, repo.base, now) : null
  if (status) placeOnStatus(status, plans, sessions, (id) => own.get(id) !== false)
  return { root, status, roadmaps, plans, sessions, unplanned, nudge, pending, computedAt: now }
}
