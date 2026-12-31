// Which plan and task a session is on, from what is known about it. Pure:
// facts in, a link with its reasons out. The strongest evidence decides;
// weaker evidence that agrees is kept as further reasons.
// scripts/workmap-match-test.mjs checks it.
import { basename } from 'node:path'
import type { Evidence, Trailer } from './workmap-git.ts'
import { type PlanDoc, type PlanTask, fileMatches, idsIn, mentionsIn, taskFiles } from './workmap-plans.ts'

/** exact: a person or a commit said so. confident: the session named the plan. likely: a guess from names and files. */
export type Confidence = 'exact' | 'confident' | 'likely'

export interface Link {
  /** The plan's file, relative to its checkout. */
  plan: string
  task: string | null
  confidence: Confidence
  taskConfidence: Confidence | null
  evidence: Evidence[]
}

export interface MatchInput {
  branch: string
  /** Plan files named in the session's tool calls; the one named last first. */
  named: { file: string; count: number; lastAt: string }[]
  /** Files the session changed, relative to the repository; newest first. */
  changed: { rel: string; at: string | null }[]
  /** Commits on the session's branch, not yet on the default branch, that name a task; newest first. */
  trailers: Trailer[]
  pin?: { plan: string | null; task: string | null }
  /** What the session has said it is on (its claims' notes); newest first. */
  notes?: string[]
  /** Commits on the session's branch that name a spec's criterion; newest first. */
  said?: { ref: string; n: string; subject: string }[]
  /** False when the branch is that of a checkout the session shares and has not edited in: it may be another's. */
  ownBranch?: boolean
}

/** A plan, with the ids of its tasks that are done or look done: their files changing again is upkeep, not the plan's work. */
export type Candidate = PlanDoc & { settled?: string[] }

const STOP = new Set(['main', 'master', 'dev', 'develop', 'fix', 'fixes', 'feature', 'feat', 'wip', 'test', 'tests', 'chore', 'docs'])

function words(s: string) {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !/^\d+$/.test(w) && !STOP.has(w))
}

/** Whether a branch is named after a plan: every word of the branch that says something is a word of the plan's name. */
export function slugMatches(branch: string, slug: string): boolean {
  const b = words(branch)
  if (!b.length) return false
  const s = new Set(words(slug))
  return b.every((w) => s.has(w))
}

/** The first ticket id in a text, such as ABC-12. */
export function ticketIn(text: string): string | null {
  return /(?<![A-Za-z0-9])([A-Z][A-Z0-9]+-\d+)(?![A-Za-z0-9])/.exec(text)?.[1] ?? null
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const samePlan = (plan: PlanDoc, file: string) => basename(plan.file) === basename(file)
const lists = (t: PlanTask, rel: string) => taskFiles(t).some((f) => fileMatches(f, rel))
const open = (p: Candidate) => p.tasks.filter((t) => !p.settled?.includes(t.id))

/** For each plan, the changed files that only that plan's unfinished work lists. */
function filesByPlan(changed: MatchInput['changed'], plans: Candidate[]) {
  const mine = new Map<string, string[]>()
  const all = plans.map((p) => ({ p, files: open(p).flatMap((t) => [...taskFiles(t), ...t.area]) }))
  for (const c of changed) {
    const hits = all.filter((x) => x.files.some((f) => fileMatches(f, c.rel)))
    if (hits.length !== 1) continue
    const list = mine.get(hits[0].p.file) || []
    list.push(c.rel)
    mine.set(hits[0].p.file, list)
  }
  return mine
}

/** The task of a plan a session is on, from the files it changed and the commits that name tasks. */
function taskOf(plan: Candidate, input: MatchInput): { task: string; evidence: Evidence } | null {
  if (plan.criteria) {
    const ref = plan.ref
    if (!ref) return null
    const has = (n: string) => plan.tasks.some((t) => t.id === n)
    // What it says it is on now, then what it last committed.
    const note = (input.notes || []).find((n) => idsIn(n).includes(ref))
    const named = note ? mentionsIn(note, (x) => x === ref, ref).map((m) => m.n).filter(has) : []
    if (named.length) return { task: named[0], evidence: { kind: 'named', text: `Its claim names ${named.length > 1 ? 'criteria' : 'criterion'} ${named.join(', ')}` } }
    const last = (input.said || []).find((x) => x.ref === ref && has(x.n))
    return last ? { task: last.n, evidence: { kind: 'trailer', text: `Last committed criterion ${last.n}: ${last.subject}` } } : null
  }
  // The newest changed file that one task alone lists. An unfinished task first: a
  // finished task's file changing again is more often upkeep than a return to it.
  const t = input.trailers.find((x) => samePlan(plan, x.plan) && plan.tasks.some((k) => k.id.toLowerCase() === x.task.toLowerCase()))
  const unfinished = new Set(open(plan).map((t) => t.id))
  for (const wanted of [(t: PlanTask) => unfinished.has(t.id), () => true]) {
    for (const c of input.changed) {
      const hits = plan.tasks.filter((t) => lists(t, c.rel))
      if (hits.length !== 1 || !wanted(hits[0])) continue
      // An edit from before its last commit that names a task says less than that commit does.
      if (t && c.at && Date.parse(c.at) < Date.parse(t.at)) break
      return { task: hits[0].id, evidence: { kind: 'files', text: `Changed ${c.rel}, which only Task ${hits[0].id} lists` } }
    }
  }
  if (t) {
    const id = plan.tasks.find((k) => k.id.toLowerCase() === t.task.toLowerCase())!.id
    return { task: id, evidence: { kind: 'trailer', text: `Last committed Task ${id}: ${t.subject}` } }
  }
  return null
}

/** The plan and task a session is on, or null when nothing ties it to a plan. */
export function matchSession(input: MatchInput, plans: Candidate[]): Link | null {
  const reasons: { plan: Candidate; confidence: Confidence; evidence: Evidence }[] = []
  const pin = input.pin
  if (pin && pin.plan === null) return null
  const pinned = pin ? plans.find((p) => p.file === pin.plan || samePlan(p, pin.plan!)) : undefined
  if (pinned) reasons.push({ plan: pinned, confidence: 'exact', evidence: { kind: 'pin', text: 'Pinned here by you' } })

  for (const t of input.trailers) {
    const plan = plans.find((p) => samePlan(p, t.plan))
    if (!plan) continue
    reasons.push({ plan, confidence: 'exact', evidence: { kind: 'trailer', text: `Its branch has a commit that names Task ${t.task}: ${t.subject}` } })
    break
  }
  for (const n of input.named) {
    const plan = plans.find((p) => samePlan(p, n.file))
    if (!plan) continue
    reasons.push({ plan, confidence: 'confident', evidence: { kind: 'named', text: `Named the plan file ${n.count === 1 ? 'once' : plural(n.count, 'time')} in its tool calls` } })
    break
  }
  // A spec, by the id its commits, its branch and its claims name.
  const byRef = (ref: string) => plans.find((p) => p.ref === ref)
  if (input.ownBranch !== false) {
    for (const m of input.branch.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]*-\d+)(?![A-Za-z0-9])/g)) {
      const plan = byRef(m[1].toUpperCase())
      if (!plan) continue
      reasons.push({ plan, confidence: 'confident', evidence: { kind: 'branch', text: `Branch ${input.branch} names ${plan.ref}` } })
      break
    }
  }
  const committed = (input.said || []).find((x) => byRef(x.ref))
  if (committed) reasons.push({ plan: byRef(committed.ref)!, confidence: 'confident', evidence: { kind: 'trailer', text: `Its branch has a commit that names ${committed.ref} criterion ${committed.n}: ${committed.subject}` } })
  // A spec's file name is its id: words say nothing of it.
  const byName = plans.filter((p) => !p.criteria && slugMatches(input.branch, p.slug))
  if (byName.length === 1) reasons.push({ plan: byName[0], confidence: 'likely', evidence: { kind: 'branch', text: `Branch ${input.branch} is named like the plan` } })

  const mine = filesByPlan(input.changed, plans)
  const ranked = [...mine].sort((a, b) => b[1].length - a[1].length)
  if (ranked.length && (ranked.length === 1 || ranked[0][1].length > ranked[1][1].length)) {
    const [file, files] = ranked[0]
    if (files.length >= 2 || files.length * 3 >= input.changed.length) {
      const plan = plans.find((p) => p.file === file)!
      const shown = files.slice(0, 3).map((f) => basename(f)).join(', ')
      reasons.push({ plan, confidence: 'likely', evidence: { kind: 'files', text: `Changed ${plural(files.length, 'file')} only this plan lists: ${shown}${files.length > 3 ? '…' : ''}` } })
    }
  }
  for (const n of input.notes || []) {
    const plan = idsIn(n).map(byRef).find(Boolean)
    if (!plan) continue
    reasons.push({ plan, confidence: 'likely', evidence: { kind: 'named', text: `Its newest claim that names a spec names ${plan.ref}` } })
    break
  }
  if (!reasons.length) return null

  const first = reasons[0]
  const evidence = reasons.filter((r) => r.plan === first.plan).map((r) => r.evidence)
  const link: Link = { plan: first.plan.file, task: null, confidence: first.confidence, taskConfidence: null, evidence }
  if (pinned && pin!.task && pinned.tasks.some((t) => t.id === pin!.task)) {
    link.task = pin!.task
    link.taskConfidence = 'exact'
    return link
  }
  // A pin to the plan alone says the task is not known; don't guess past it.
  if (pinned) return link
  const task = taskOf(first.plan, input)
  if (task) {
    link.task = task.task
    link.taskConfidence = 'likely'
    link.evidence.push(task.evidence)
  }
  return link
}

export interface UnplannedGroup {
  key: string
  kind: 'ticket' | 'branch' | 'none'
  /** The ticket id or the branch; empty for sessions with neither. */
  title: string
  /** What the work is, in the sessions' own words: a claim's note, else the last thing asked. */
  label: string
  sessions: string[]
}

/**
 * The ticket a session is on. Its branch says it best ("phase-2/abc-012-thing"
 * is ABC-012): a branch is where it works now, while notes pile up from
 * earlier work. A branch word with a small number ("phase-2") is a ticket
 * only when a note names it too. Failing that, the newest note that names one.
 */
export function ticketOf(branch: string, notes: string[]): string | null {
  const said = notes.join('\n')
  for (const m of branch.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]*-\d+)(?![A-Za-z0-9])/g)) {
    const id = m[1].toUpperCase()
    if (/-\d{3,}$/.test(id) || said.includes(id)) return id
  }
  for (const n of notes) {
    const id = ticketIn(n)
    if (id) return id
  }
  return null
}

/**
 * Sessions that follow no plan, grouped by the ticket their branch or notes
 * name, else by branch. Notes are given newest first.
 */
export function groupUnplanned(list: { id: string; branch: string; own?: boolean; notes: string[]; lastPrompt: string }[]): UnplannedGroup[] {
  const groups = new Map<string, UnplannedGroup>()
  for (const s of list) {
    // own: the branch is this session's, not one it shares a checkout with others on.
    const ticket = ticketOf(s.own === false ? '' : s.branch, s.notes)
    const kind = ticket ? 'ticket' : s.branch ? 'branch' : 'none'
    const title = ticket || s.branch
    const key = `${kind}:${title}`
    // A note about another ticket would mislabel this one.
    const note = ticket ? s.notes.find((n) => n.includes(ticket)) || '' : s.notes[0] || ''
    const label = (note || s.lastPrompt).replace(/\s+/g, ' ').trim()
    const g = groups.get(key)
    if (g) {
      g.sessions.push(s.id)
      // A note says more about shared work than one session's last message.
      if (note && !g.label) g.label = label
    } else groups.set(key, { key, kind, title, label: kind === 'none' ? '' : note ? label : '', sessions: [s.id] })
  }
  // Sessions that merely share a branch may be on different things: a note of one doesn't describe the rest.
  for (const g of groups.values()) if (g.kind === 'branch' && g.sessions.length > 1) g.label = ''
  const order = { ticket: 0, branch: 1, none: 2 }
  return [...groups.values()].sort((a, b) => order[a.kind] - order[b.kind] || b.sessions.length - a.sessions.length || a.title.localeCompare(b.title))
}
