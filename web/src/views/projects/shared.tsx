// Shapes and small pieces shared by the project views.
import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, GitBranch } from 'lucide-react'
import { api } from '../../lib/api'
import { navigate } from '../../lib/router'
import { getState, toast } from '../../lib/store'
import type { Session } from '../../lib/types'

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

export type Column = 'backlog' | 'next' | 'doing' | 'done'
export const COLUMNS: { id: Column; label: string; empty: string }[] = [
  { id: 'backlog', label: 'Backlog', empty: 'Ideas and someday work.' },
  { id: 'next', label: 'Next', empty: 'What you will pick up soon.' },
  { id: 'doing', label: 'Doing', empty: 'Work in progress lands here.' },
  { id: 'done', label: 'Done', empty: 'Finished cards rest here.' },
]

export interface ProjectSummary {
  root: string
  name: string
  pinned: boolean
  git: GitSummary | null
  plan: PlanSummary | null
  board: Record<Column, number>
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

export interface PullRequest {
  number: number
  title: string
  state: string
  isDraft: boolean
  url: string
  headRefName: string
  updatedAt: string
}

export interface CsSettings {
  planFile: string
  planCommand: string
  defaultAccount: string
  allowedAccounts: string[]
  launch: string
}

export interface ProjectDetail extends ProjectSummary {
  hidden: boolean
  commits: { hash: string; short: string; subject: string; author: string; at: string }[]
  changes: { path: string; status: string; label: string }[]
  branches: { name: string; at: string; upstream: string; track: string; current: boolean }[]
  csSettings: CsSettings
  planItems: { file: string | null; source: 'command' | 'file' | null; items: PlanItem[] }
  sessionList: Session[]
  github: boolean
  ghAvailable: boolean
  prs: { items: PullRequest[]; error: string | null } | null
  prsPending: boolean
  openWith: string[]
}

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

// ---------- the work map (server/workmap.ts) ----------

export type TaskState = 'done' | 'in_progress' | 'looks_done' | 'partly' | 'untouched'
export type Confidence = 'exact' | 'confident' | 'likely'
export interface Evidence {
  kind: 'pin' | 'trailer' | 'named' | 'branch' | 'files' | 'exists' | 'commit'
  text: string
}
export interface MapTask {
  id: string
  title: string
  line: number
  state: TaskState
  evidence: Evidence[]
  sessions: string[]
}
export interface MapPlan {
  file: string
  slug: string
  title: string
  /** A spec: its tasks are its acceptance criteria. */
  criteria?: boolean
  ref?: string
  status?: string
  active: boolean
  tasks: MapTask[]
  sessions: string[]
  where: string[]
}
export interface WorkLink {
  plan: string
  task: string | null
  confidence: Confidence
  taskConfidence: Confidence | null
  evidence: Evidence[]
}
export interface WorkSession {
  id: string
  live: boolean
  checkout: string
  branch: string
  link: WorkLink | null
  pinned: boolean
  lastChange: { rel: string; at: string | null } | null
  lastPrompt: string
  claims: { pattern: string; note: string }[]
  /** Its newest commits on its branch; absent from a server not yet restarted. */
  commits?: { hash: string; subject: string; at: string }[]
  subagents: { description: string; detail: string }[]
}
export interface UnplannedGroup {
  key: string
  kind: 'ticket' | 'branch' | 'none'
  title: string
  label: string
  sessions: string[]
}
export interface RoadTask {
  id: string
  title: string
  state: TaskState
  evidence: Evidence[]
  sessions: string[]
}
export interface RoadRow {
  label: string
  /** Absent from a server not yet restarted. */
  numbers?: number[]
  work: string
  doneWhen: string
  state: TaskState
  current: boolean
  brief: string | null
  tasks: RoadTask[]
  specs: { ref: string; file: string; title: string; status?: string; settled: number; total: number }[]
  sessions: string[]
}
/** A phase: one plan document's weeks. */
export interface MapRoad {
  file: string
  title: string
  unit: string
  rows: RoadRow[]
}
export interface StatusItem {
  id: string
  title: string
  group: string
  status: string
  fraction: number
  column: string
  weight: number
  when: string
  ref: string
  plan: string | null
  parts: { settled: number; total: number } | null
  sessions: string[]
  decisions: string[]
  /** The status its own text says, when its criteria have moved it on. */
  moved?: string | null
}
export interface StatusDecision {
  id: string
  title: string
  status: string
  priority: string
  neededBy: string
  week?: number | null
  detail: string
  kind: string
  items: string[]
}
export interface StatusMetric {
  title: string
  kind: 'weight' | 'count' | 'time' | 'parts'
  percent: number
  done: number
  total: number
  unit: string
}
/** The project's own status, from its .central/status.json. */
export interface ProjectStatus {
  file: string
  title: string
  itemsFile: string
  fields: { id: string; status: string }
  columns: string[]
  metrics: StatusMetric[]
  groups: { name: string; percent: number; items: StatusItem[] }[]
  decisions: StatusDecision[]
  advance?: { to: string; worth: number } | null
  timeline?: { start: string; days: number; milestones: { title: string; date: string }[] } | null
  problems: string[]
}
export interface WorkMap {
  status?: ProjectStatus | null
  roadmaps?: MapRoad[]
  root: string
  plans: MapPlan[]
  sessions: WorkSession[]
  unplanned: UnplannedGroup[]
  nudge: boolean
  pending: boolean
  computedAt: number
}

export const projectHref = (root: string) => `/projects/${encodeURIComponent(root)}`

/** Live sessions whose project is this root. */
export function sessionsForRoot(sessions: Session[] | undefined, root: string) {
  return (sessions || []).filter((s) => s.projectRoot === root)
}

/** Go to a session: its terminal here, its page if it runs elsewhere, or resume it. */
export async function openSession(s: Session) {
  if (s.running && s.terminalId) return navigate(`/terminals/${s.terminalId}`)
  if (s.running) return navigate(`/sessions/${s.id}`)
  try {
    const t = await api.post<{ id: string }>(`/api/sessions/${s.id}/resume`, {})
    navigate(`/terminals/${t.id}`)
  } catch (e: any) {
    toast({ kind: 'error', title: 'Could not resume', body: e.message })
  }
}

/** Display a GitHub web URL for a remote, if it is one. */
export function remoteWebUrl(remote: string) {
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(remote || '')
  return m ? `https://github.com/${m[1]}` : ''
}

export function GitLine({ git, compact }: { git: GitSummary | null; compact?: boolean }) {
  if (!git) return <span className="muted small">Not a git repository</span>
  return (
    <span className="pj-git">
      <span className="pj-branch truncate" title={git.branch}>
        <GitBranch size={13} />
        <span className="truncate">{git.branch || 'no branch'}</span>
      </span>
      {git.dirty > 0 && (
        <span className="pj-dirty" title={`${git.dirty} uncommitted ${git.dirty === 1 ? 'change' : 'changes'}`}>
          <span className="pj-dirty-dot" />
          {compact ? git.dirty : `${git.dirty} changed`}
        </span>
      )}
      {git.ahead > 0 && (
        <span className="pj-ab num" title={`${git.ahead} ${git.ahead === 1 ? 'commit' : 'commits'} to push`}>
          <ArrowUp size={12} />
          {git.ahead}
        </span>
      )}
      {git.behind > 0 && (
        <span className="pj-ab num" title={`${git.behind} ${git.behind === 1 ? 'commit' : 'commits'} to pull`}>
          <ArrowDown size={12} />
          {git.behind}
        </span>
      )}
    </span>
  )
}

/** A very small inline markdown renderer for plan items: `code`, **bold**, *em*. */
export function InlineMd({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    const t = m[0]
    if (t.startsWith('`')) parts.push(<code key={i++}>{t.slice(1, -1)}</code>)
    else if (t.startsWith('**')) parts.push(<strong key={i++}><InlineMd text={t.slice(2, -2)} /></strong>)
    else if (t.startsWith('[')) parts.push(<span key={i++}>{t.slice(1, t.indexOf(']'))}</span>)
    else parts.push(<em key={i++}><InlineMd text={t.slice(1, -1)} /></em>)
    last = m.index + t.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

/**
 * After starting an agent from a card, find its session once cs reports it
 * (by the terminal it runs in) and remember it on the card. Runs outside any
 * component because the view navigates away to the terminal.
 */
export function linkCardToSession(root: string, cardId: string, terminalId: string) {
  let tries = 0
  const tick = async () => {
    tries++
    const s = getState().status?.sessions.find((x) => x.terminalId === terminalId)
    if (!s) {
      if (tries < 20) setTimeout(tick, 2500)
      return
    }
    try {
      const b = await api.get<Board>(`/api/projects/board?root=${encodeURIComponent(root)}`)
      const cards = b.cards.map((c) => (c.id === cardId ? { ...c, sessionId: s.id } : c))
      await api.put('/api/projects/board', { root, cards })
    } catch {}
  }
  setTimeout(tick, 2500)
}
