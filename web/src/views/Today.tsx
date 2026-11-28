import { useEffect, useMemo, useRef, useState } from 'react'
import { GitBranch, Play, Plus, SquareTerminal } from 'lucide-react'
import '../styles/today.css'
import { openShell } from '../components/Palette'
import { Button, Empty, Meter, Panel, StateDot } from '../components/ui'
import { levelOf } from '../components/NewSession'
import { api } from '../lib/api'
import { ago, pct, plural } from '../lib/format'
import { enc, navigate } from '../lib/router'
import { setState, toast, useStore } from '../lib/store'
import type { Account, Session, TermInfo, Workflow } from '../lib/types'
import { useCoord } from './projects/Coord'
import { projectHref } from './projects/shared'

interface ProjectSummary {
  root: string
  name: string
  pinned: boolean
  git: { branch: string; dirty: number; ahead: number; behind: number } | null
  plan: { done: number; total: number; label: string } | null
  sessions: { running: number; total: number; needsYou: number }
  lastActivity: string | null
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const word = (n: number) => WORDS[n] ?? String(n)

function phase(h: number) {
  if (h >= 5 && h < 8) return 'dawn'
  if (h >= 8 && h < 17) return 'day'
  if (h >= 17 && h < 21) return 'dusk'
  return 'night'
}

function greeting(h: number) {
  if (h < 5) return 'Still up'
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

function headline(sessions: Session[]) {
  const live = sessions.filter((s) => s.running)
  const needs = live.filter((s) => s.state === 'needs_you').length
  const working = live.filter((s) => s.state === 'working' || s.state === 'starting').length
  const parts: string[] = []
  if (working) parts.push(`${word(working)} ${working === 1 ? 'agent is' : 'agents are'} working.`)
  if (needs) parts.push(`${working ? word(needs) : word(needs)} ${needs === 1 ? 'is' : 'are'} waiting for you.`)
  if (!working && !needs) {
    if (live.length) return `${word(live.length)} ${live.length === 1 ? 'session is' : 'sessions are'} open, and all is quiet.`
    return 'Nothing is running. A calm place to start.'
  }
  if (working && !needs) parts.push('Nothing needs you.')
  return parts.join(' ')
}

function useClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])
  return now
}

export function openSession(s: Session) {
  navigate(s.terminalId ? `/terminals/${s.terminalId}` : `/sessions/${s.id}`)
}

function SessionRow({ s }: { s: Session }) {
  return (
    <div className="srow" onClick={() => openSession(s)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && openSession(s)}>
      <StateDot state={s.state} title={s.stateLabel} />
      <div style={{ minWidth: 0 }}>
        <div className="title">
          <span className="truncate">{s.name}</span>
          <span className="muted xs" style={{ fontWeight: 500 }}>
            {s.stateLabel}
          </span>
        </div>
        <div className="sub">
          <span>{s.project}</span>
          <span>{s.profile}</span>
          {s.model && <span>{s.model}</span>}
          {s.updatedAt && <span>{ago(s.updatedAt)}</span>}
        </div>
        {s.tasks.known && s.tasks.total > 0 && (
          <div className="task truncate">
            {s.tasks.done}/{s.tasks.total} {s.tasks.current && `· ${s.tasks.current}`}
          </div>
        )}
      </div>
      <div style={{ width: 92 }} title="Context used">
        {s.contextPct !== null && (
          <>
            <div className="xs muted num" style={{ textAlign: 'right', marginBottom: 4 }}>
              {Math.round(s.contextPct)}% context
            </div>
            <Meter pct={s.contextPct} level={s.contextPct >= 85 ? 2 : s.contextPct >= 70 ? 1 : 0} tone="lavender" />
          </>
        )}
      </div>
    </div>
  )
}

/** Accounts that are the same login (e.g. `default` and `work`) are shown once. */
function groupAccounts(accounts: Account[]) {
  const groups = new Map<string, { names: string[]; a: Account }>()
  for (const a of accounts) {
    const key = a.email ? `${a.email}|${a.org}` : a.name
    const g = groups.get(key)
    if (g) {
      g.names.push(a.name)
      g.a = { ...g.a, active: g.a.active + a.active }
    } else groups.set(key, { names: [a.name], a })
  }
  return [...groups.values()]
}

function AccountsPanel({ accounts }: { accounts: Account[] }) {
  const usageAt = useStore((s) => s.status?.usageAt)
  const refreshing = useStore((s) => s.status?.refreshing)
  return (
    <Panel
      title="Usage"
      sub={refreshing ? 'checking…' : usageAt ? `read ${ago(usageAt)}` : undefined}
      actions={
        <a href="#/accounts" className="small">
          Accounts
        </a>
      }
      bodyClass="rows"
    >
      {groupAccounts(accounts).map(({ names, a }) => {
        const week = a.bars.find((b) => b.label === '7d')
        const five = a.bars.find((b) => b.label === '5h')
        const extra = a.bars.filter((b) => b.label !== '5h' && b.label !== '7d')
        return (
          <div className="acct" key={names.join()}>
            <div className="acct-head">
              <b style={{ fontWeight: 650 }}>{names.join(' · ')}</b>
              <span className="muted xs truncate grow">{a.email || (a.signedIn === false ? 'signed out' : '')}</span>
              {a.active > 0 && <span className="chip accent">{a.active} running</span>}
            </div>
            <div className="acct-meter">
              <span>5 hours</span>
              <Meter pct={five?.pct ?? pct(a.fiveHour)} level={five?.level ?? levelOf(pct(a.fiveHour))} />
              <span className="v">{a.fiveHour}</span>
            </div>
            <div className="acct-meter">
              <span>Week</span>
              <Meter pct={week?.pct ?? pct(a.week)} level={week?.level ?? levelOf(pct(a.week))} />
              <span className="v">{a.week}</span>
            </div>
            {extra.map((b) => (
              <div className="acct-meter" key={b.label} title={b.detail}>
                <span>{b.label === '$$' ? 'Extra' : b.label}</span>
                <Meter pct={b.pct} level={b.level} />
                <span className="v">{Math.round(b.pct)}%</span>
              </div>
            ))}
            {week?.detail && <div className="xs muted" style={{ marginTop: 6 }}>Week {week.detail}</div>}
          </div>
        )
      })}
      {accounts.length === 0 && <div className="acct muted small">No account usage yet.</div>}
    </Panel>
  )
}

function ProjectsPanel() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  useEffect(() => {
    const load = () => api.get<ProjectSummary[]>('/api/projects').then(setProjects).catch(() => setProjects([]))
    load()
    const t = setInterval(load, 30_000)
    return () => clearInterval(t)
  }, [])
  const list = (projects || []).slice(0, 7)
  return (
    <Panel
      title="Projects"
      actions={
        <a href="#/projects" className="small">
          All projects
        </a>
      }
      bodyClass="rows"
    >
      {list.map((p) => (
        <div key={p.root} className="prow" onClick={() => navigate(`/projects/${enc(p.root)}`)}>
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 8 }}>
              <b className="truncate" style={{ fontWeight: 600 }}>
                {p.name}
              </b>
              {p.sessions?.running > 0 && <span className="chip accent">{p.sessions.running} running</span>}
              {p.sessions?.needsYou > 0 && <span className="chip rose">waiting</span>}
            </div>
            <div className="row xs muted" style={{ gap: 10, marginTop: 2 }}>
              {p.git && (
                <span className="row" style={{ gap: 4 }}>
                  <GitBranch size={11} /> {p.git.branch}
                  {p.git.dirty > 0 && <span style={{ color: 'var(--sand)' }}>· {p.git.dirty} changed</span>}
                </span>
              )}
              {p.lastActivity && <span>{ago(p.lastActivity)}</span>}
            </div>
          </div>
          <div>
            {p.plan && p.plan.total > 0 ? (
              <>
                <div className="xs muted num" style={{ textAlign: 'right', marginBottom: 4 }}>
                  {p.plan.label ? `${p.plan.label} ` : 'Plan '}
                  {p.plan.done}/{p.plan.total}
                </div>
                <Meter pct={(p.plan.done / p.plan.total) * 100} />
              </>
            ) : null}
          </div>
        </div>
      ))}
      {projects && list.length === 0 && <div className="acct muted small">No projects found yet.</div>}
    </Panel>
  )
}

function NotesPanel() {
  const [text, setText] = useState<string | null>(null)
  const [saved, setSaved] = useState<'saved' | 'saving' | ''>('')
  const timer = useRef<number>(0)
  useEffect(() => {
    api.get<{ text: string }>('/api/notes').then((r) => setText(r.text)).catch(() => setText(''))
  }, [])
  const change = (v: string) => {
    setText(v)
    setSaved('saving')
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      api
        .put('/api/notes', { text: v })
        .then(() => setSaved('saved'))
        .catch(() => setSaved(''))
    }, 700)
  }
  return (
    <Panel title="Notes" sub={saved === 'saving' ? 'saving…' : saved === 'saved' ? 'saved' : undefined}>
      <textarea
        className="notes-area"
        value={text ?? ''}
        onChange={(e) => change(e.target.value)}
        placeholder="A scratchpad for today: ideas, prompts to try, things to check on."
        aria-label="Notes"
      />
    </Panel>
  )
}

function WorkflowsPanel() {
  const [flows, setFlows] = useState<Workflow[]>([])
  useEffect(() => {
    api.get<Workflow[]>('/api/workflows').then(setFlows).catch(() => {})
  }, [])
  const runFlow = async (w: Workflow) => {
    try {
      const t = await api.post<TermInfo>(`/api/workflows/${w.id}/run`)
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ title: `Could not run ${w.name}`, body: e.message, kind: 'error' })
    }
  }
  return (
    <Panel
      title="Workflows"
      actions={
        <a href="#/settings" className="small">
          Edit
        </a>
      }
    >
      <div className="flow-grid">
        {flows.map((w) => (
          <Button key={w.id} size="sm" icon={<Play size={12} />} onClick={() => runFlow(w)} title={w.command}>
            {w.name}
          </Button>
        ))}
        {flows.length === 0 && <span className="muted small">Save commands you run often in Settings.</span>}
      </div>
    </Panel>
  )
}

/** Files more than one live session is changing, across every repository. */
function OverlapsPanel() {
  const { repos } = useCoord(20_000)
  const rows = (repos || []).flatMap((r) =>
    (r.Overlaps || []).map((o) => ({
      repo: r,
      o,
      names: o.Sessions.map((id) => {
        const s = r.Sessions?.find((x) => x.ID === id)
        if (!s) return id.slice(0, 8)
        return s.Machine ? `${s.Name} on ${s.Machine}` : s.Name
      }),
    })),
  )
  if (!rows.length) return null
  return (
    <Panel className="waiting" title="Overlapping work" sub={plural(rows.length, 'file')} bodyClass="rows">
      {rows.slice(0, 8).map(({ repo, o, names }) => (
        <div key={repo.Repo + o.Rel} className="list-item" onClick={() => navigate(projectHref(repo.Repo.replace(/\/\.git$/, '')))}>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="truncate mono small">{o.Rel}</div>
            <div className="xs muted truncate">
              {repo.Name} · {names.join(', ')}
              {o.Branches?.length ? ` · ${o.Branches.join(', ')}` : ''}
            </div>
          </div>
        </div>
      ))}
    </Panel>
  )
}

export default function TodayView() {
  const now = useClock()
  const status = useStore((s) => s.status)
  const sessions = status?.sessions || []
  const live = sessions.filter((s) => s.running)
  const waiting = live.filter((s) => s.state === 'needs_you')
  const others = live.filter((s) => s.state !== 'needs_you')
  const recent = useMemo(() => sessions.filter((s) => !s.running).slice(0, 4), [sessions])
  const h = now.getHours()
  const [user, setUser] = useState('')
  useEffect(() => {
    api
      .get<{ user: string }>('/api/system')
      .then((s) => setUser(s.user ? s.user[0].toUpperCase() + s.user.slice(1) : ''))
      .catch(() => {})
  }, [])

  return (
    <div className="view today">
      <section className={`horizon ${phase(h)}`}>
        <div className="stars" />
        <div className="greeting">
          <span>
            {greeting(h)}
            {user && `, ${user}`}
          </span>
          <time>
            {now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} ·{' '}
            {now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
          </time>
        </div>
        <h1 className="headline">{status ? headline(sessions) : 'Gathering your sessions…'}</h1>
        <div className="hero-actions">
          <Button variant="primary" icon={<Plus size={15} />} onClick={() => setState({ newSession: {} })}>
            New session
          </Button>
          <Button icon={<SquareTerminal size={15} />} onClick={() => openShell()}>
            New terminal
          </Button>
          <span className="muted small" style={{ marginLeft: 8 }}>
            or press <kbd>⌘</kbd> <kbd>K</kbd> to go anywhere
          </span>
        </div>
        {status?.error && (
          <div className="small" style={{ marginTop: 18, color: 'var(--rose)' }}>
            {status.error}
          </div>
        )}
      </section>

      <div className="today-grid">
        <div className="col" style={{ gap: 18 }}>
          {waiting.length > 0 && (
            <Panel className="waiting" title="Waiting for you" sub={plural(waiting.length, 'session')} bodyClass="rows">
              {waiting.map((s) => (
                <SessionRow key={s.id} s={s} />
              ))}
            </Panel>
          )}
          <OverlapsPanel />
          <Panel
            title="Running"
            sub={others.length ? plural(others.length, 'session') : undefined}
            actions={
              <a href="#/sessions" className="small">
                All sessions
              </a>
            }
            bodyClass="rows"
          >
            {others.map((s) => (
              <SessionRow key={s.id} s={s} />
            ))}
            {others.length === 0 && (
              <Empty title="No agents running" action={<Button size="sm" icon={<Plus size={13} />} onClick={() => setState({ newSession: {} })}>New session</Button>}>
                Start a session in any project. It runs here in a terminal you can come back to.
              </Empty>
            )}
          </Panel>
          {recent.length > 0 && (
            <Panel title="Recently ended" bodyClass="rows">
              {recent.map((s) => (
                <SessionRow key={s.id} s={s} />
              ))}
            </Panel>
          )}
          <ProjectsPanel />
        </div>
        <div className="col" style={{ gap: 18 }}>
          <AccountsPanel accounts={status?.accounts || []} />
          <WorkflowsPanel />
          <NotesPanel />
        </div>
      </div>
    </div>
  )
}
