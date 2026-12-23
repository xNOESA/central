// The work map: a project's plans with the state of each task, and (from
// the session readers) who is on what. Everything is inferred from plan
// files, git and transcripts; nothing is asked of a model or written to a
// plan.
// scripts/workmap-test.mjs checks it; scripts/workmap-print.mjs prints one.
import { basename } from 'node:path'
import { type Checkout, type Evidence, type Trailer, checkouts, defaultBranch, looksDone, madeBy, partlyThere, taskEvidence, trailers } from './workmap-git.ts'
import { type PlanCopy, type PlanTask, findPlans } from './workmap-plans.ts'

/**
 * done: every step is ticked. in_progress: a live session is on it.
 * looks_done: git shows its work. partly: git shows some of it.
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
  active: boolean
  tasks: MapTask[]
  /** Ids of the sessions on this plan whose task is not known. */
  sessions: string[]
  /** The checkouts that hold a copy. */
  where: string[]
}

export interface WorkMap {
  root: string
  plans: MapPlan[]
  /** A transcript is still being read; ask again shortly. */
  pending: boolean
  computedAt: number
}

export interface Repo {
  cos: Checkout[]
  base: string
  all: Trailer[]
  refs: string[]
  plans: Map<string, PlanCopy[]>
}

/** What the repository itself says: its checkouts, plans and the commits that name tasks. */
export async function readRepo(root: string, planFile?: string): Promise<Repo> {
  const cos = await checkouts(root)
  const [base, all] = cos.length ? await Promise.all([defaultBranch(root), trailers(root)]) : ['', []]
  const refs = [...new Set([base, ...cos.map((c) => c.branch || c.head)].filter(Boolean))]
  // A folder that is not a repository can still hold a plan.
  const plans = findPlans(cos.length ? cos.map((c) => c.path) : [root], planFile)
  return { cos, base, all, refs, plans }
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

/** A plan's tasks with their states, read from the newest copy of the plan. */
export async function mapPlans(root: string, repo: Repo): Promise<MapPlan[]> {
  const out = await Promise.all(
    [...repo.plans].map(async ([file, copies]): Promise<MapPlan> => {
      const doc = copies[0].doc
      return {
        file,
        slug: doc.slug,
        title: doc.title,
        active: false,
        tasks: await Promise.all(doc.tasks.map((t, i) => mapTask(root, repo, file, t, doc.tasks.slice(0, i)))),
        sessions: [],
        where: copies.map((c) => c.worktree),
      }
    }),
  )
  // Newest first, as their file names (dated) and then their copies say.
  const newest = (p: MapPlan) => repo.plans.get(p.file)![0].mtime
  return out.sort((a, b) => newest(b) - newest(a))
}

export async function buildWorkMap(root: string, opts: { planFile?: string } = {}): Promise<WorkMap> {
  const repo = await readRepo(root, opts.planFile)
  return { root, plans: await mapPlans(root, repo), pending: false, computedAt: Date.now() }
}
