import { useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, FolderGit2, MessageSquareText, Play, Plus, RotateCcw, Search, SquareTerminal, Wrench } from 'lucide-react'
import '../styles/sessions.css'
import { SessionContext } from '../components/SessionContext'
import { SwitchDialog } from '../components/SwitchDialog'
import { Button, Empty, Field, Meter, Modal, Spinner, StateDot, Tabs, Toggle } from '../components/ui'
import { api } from '../lib/api'
import { renderMarkdown } from '../lib/markdown'
import { ago, duration, money, shortPath } from '../lib/format'
import { enc, navigate, useRoute } from '../lib/router'
import { setState, toast, useStore } from '../lib/store'
import type { Agent, HistoryItem, Message, Session, TermInfo } from '../lib/types'

function ResumeDialog({
  id,
  title,
  cwd,
  profile,
  agent = 'claude',
  onClose,
}: {
  id: string
  title: string
  cwd?: string
  profile?: string
  agent?: Agent
  onClose: () => void
}) {
  // A Codex session resumes under a Codex account, a Claude one under a Claude account.
  const accounts = (useStore((s) => s.status?.accounts) || []).filter((a) => a.kind === agent)
  const codex = agent === 'codex'
  const [account, setAccount] = useState(profile || '')
  const [compact, setCompact] = useState(false)
  const [busy, setBusy] = useState(false)
  const current = accounts.find((a) => a.name === profile)
  const target = accounts.find((a) => a.name === account)
  const crossOrg = current && target && current.org && target.org && current.org !== target.org

  const go = async () => {
    setBusy(true)
    try {
      const t = await api.post<TermInfo>(`/api/sessions/${id}/resume`, { account, compact, cwd, title })
      onClose()
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ title: 'Could not resume', body: e.message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Resume “${title}”`}
      sub="Continues the conversation in a terminal here, under any account."
      onClose={onClose}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={<Play size={14} />} busy={busy} onClick={go}>
            Resume
          </Button>
        </>
      }
    >
      <Field label="Account" hint={profile ? `Last ran on ${profile}.` : 'Leave as is to let cs choose.'}>
        <select className="select" value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">Let cs choose</option>
          {accounts.map((a) => (
            <option key={a.name} value={a.name} disabled={a.signedIn === false}>
              {a.name}
              {a.email ? ` (${a.email})` : ''} · week {a.week}
            </option>
          ))}
        </select>
      </Field>
      {!codex && crossOrg && (
        <p className="small" style={{ color: 'var(--sand)' }}>
          {account} is in another organization, so Claude can't reuse its earlier thinking there. Compacting first avoids the slowdown.
        </p>
      )}
      {!codex && (
        <label className="row small" style={{ color: 'var(--ink-2)' }}>
          <Toggle checked={compact} onChange={setCompact} label="Compact first" />
          Compact the conversation first if the organization changes
        </label>
      )}
    </Modal>
  )
}

function Conversation({ id, live }: { id: string; live: boolean }) {
  const [msgs, setMsgs] = useState<Message[] | null>(null)
  useEffect(() => {
    setMsgs(null)
    let stop = false
    const load = () =>
      api
        .get<Message[]>(`/api/history/${id}/messages`)
        .then((m) => !stop && setMsgs(m))
        .catch(() => !stop && setMsgs([]))
    load()
    const t = live ? setInterval(load, 5000) : 0
    return () => {
      stop = true
      if (t) clearInterval(t)
    }
  }, [id, live])

  if (!msgs)
    return (
      <div className="empty">
        <Spinner />
      </div>
    )
  if (msgs.length === 0) return <div className="empty small">No conversation recorded yet.</div>
  return (
    <div className="convo">
      {[...msgs].reverse().map((m, i) =>
        m.role === 'tool' ? (
          <div key={i} className="msg tool">
            <Wrench size={12} />
            <div>
              {m.text.split('\n').map((l, j) => (
                <div key={j} className="truncate">
                  {l}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div key={i} className={`msg ${m.role}`}>
            <div className="who">
              {m.role === 'user' ? 'You' : 'Claude'}
              {m.at && <span className="muted"> · {ago(m.at)}</span>}
            </div>
            {m.role === 'assistant' ? (
              <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text.slice(0, 20000)) }} />
            ) : (
              <div className="user-text">{m.text.slice(0, 4000)}</div>
            )}
          </div>
        ),
      )}
    </div>
  )
}

function Stat({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'stat wide' : 'stat'}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{children}</span>
    </div>
  )
}

function SessionDetail({ s }: { s: Session }) {
  const [switching, setSwitching] = useState(false)
  const [resuming, setResuming] = useState(false)
  return (
    <div className="detail">
      <header className="detail-head">
        <div className="row" style={{ gap: 10 }}>
          <StateDot state={s.state} />
          <span className="chip">{s.stateLabel}</span>
          {s.agent === 'codex' && <span className="chip lavender">Codex</span>}
          {s.notAllowed && <span className="chip rose">account not allowed here</span>}
        </div>
        <h2>{s.name}</h2>
        <p className="muted small mono truncate" title={s.cwd}>
          {shortPath(s.cwd)}
        </p>
        <div className="row" style={{ marginTop: 14, flexWrap: 'wrap' }}>
          {s.running && s.terminalId && (
            <Button variant="primary" icon={<SquareTerminal size={14} />} onClick={() => navigate(`/terminals/${s.terminalId}`)}>
              Open terminal
            </Button>
          )}
          {!s.running && (
            <Button variant="primary" icon={<RotateCcw size={14} />} onClick={() => setResuming(true)}>
              Resume
            </Button>
          )}
          {s.running && s.managed && s.agent !== 'codex' && (
            <Button icon={<ArrowRightLeft size={14} />} onClick={() => setSwitching(true)}>
              Move to another account
            </Button>
          )}
          <Button variant="quiet" icon={<FolderGit2 size={14} />} onClick={() => navigate(`/projects/${enc(s.projectRoot)}`)}>
            {s.project}
          </Button>
          <Button variant="quiet" icon={<Plus size={14} />} onClick={() => setState({ newSession: { cwd: s.projectRoot || s.cwd } })}>
            New session here
          </Button>
        </div>
        {s.running && !s.terminalId && (
          <p className="small muted" style={{ marginTop: 10 }}>
            This session runs in another terminal. You can still move it between accounts from here.
          </p>
        )}
      </header>

      <div className="stats">
        <Stat label="Account">
          {s.profile}
          {s.account && <span className="muted"> · {s.account}</span>}
        </Stat>
        {s.org && <Stat label="Organization">{s.org}</Stat>}
        {s.model && <Stat label="Model">{s.model}</Stat>}
        {s.startedAt && <Stat label="Running for">{s.running ? duration(s.startedAt) : `started ${ago(s.startedAt)}`}</Stat>}
        {s.updatedAt && <Stat label="Last activity">{ago(s.updatedAt)}</Stat>}
        {s.costUSD !== null && <Stat label="Cost at API prices">{money(s.costUSD)}</Stat>}
        {s.models && <Stat label="Models">{s.models}</Stat>}
        {s.plan && <Stat label="Plan">{s.plan}</Stat>}
        {s.tasks.known && s.tasks.total > 0 && (
          <Stat label="Tasks">
            {s.tasks.done}/{s.tasks.total}
            {s.tasks.current && <span className="muted"> · {s.tasks.current}</span>}
          </Stat>
        )}
        {s.contextPct !== null && (
          <Stat label="Context">
            <span className="row" style={{ gap: 10 }}>
              <span className="num">{Math.round(s.contextPct)}%</span>
              <span style={{ width: 120 }}>
                <Meter pct={s.contextPct} tone="lavender" level={s.contextPct >= 85 ? 2 : s.contextPct >= 70 ? 1 : 0} />
              </span>
            </span>
          </Stat>
        )}
        <Stat label="Limits on this account">
          5h {s.fiveHour} · week {s.week}
        </Stat>
        {s.state === 'background' && s.background.length > 0 && (
          <Stat label="Running in the background" wide>
            <ul className="bg-tasks">
              {s.background.map((t, i) => (
                <li key={i}>
                  <span className="chip">{t.type === 'subagent' ? 'agent' : t.type || 'task'}</span>
                  <span className="truncate" title={[t.description, t.detail].filter(Boolean).join('\n')}>
                    {t.description || t.detail}
                    {t.detail && t.description && <span className="muted mono xs"> · {t.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </Stat>
        )}
      </div>

      <SessionContext s={s} />

      <h3 className="section-title">
        <MessageSquareText size={15} /> Conversation <span className="muted xs" style={{ fontWeight: 500 }}>latest first</span>
      </h3>
      <Conversation id={s.id} live={s.running} />

      {switching && <SwitchDialog session={s} onClose={() => setSwitching(false)} />}
      {resuming && <ResumeDialog id={s.id} title={s.name} cwd={s.cwd} profile={s.profile} agent={s.agent} onClose={() => setResuming(false)} />}
    </div>
  )
}

function HistoryDetail({ h }: { h: HistoryItem }) {
  const [resuming, setResuming] = useState(false)
  const title = h.title || h.firstPrompt.slice(0, 60) || h.id.slice(0, 8)
  return (
    <div className="detail">
      <header className="detail-head">
        <h2>{title}</h2>
        <p className="muted small mono truncate">{shortPath(h.cwd)}</p>
        <div className="row" style={{ marginTop: 14 }}>
          <Button variant="primary" icon={<RotateCcw size={14} />} onClick={() => setResuming(true)}>
            Resume
          </Button>
          {h.cwd && (
            <Button variant="quiet" icon={<Plus size={14} />} onClick={() => setState({ newSession: { cwd: h.cwd } })}>
              New session here
            </Button>
          )}
        </div>
      </header>
      <div className="stats">
        <Stat label="Last activity">{ago(h.modifiedAt)}</Stat>
        {h.gitBranch && <Stat label="Branch">{h.gitBranch}</Stat>}
        <Stat label="Session id">
          <span className="mono xs">{h.id}</span>
        </Stat>
      </div>
      <h3 className="section-title">
        <MessageSquareText size={15} /> Conversation <span className="muted xs" style={{ fontWeight: 500 }}>latest first</span>
      </h3>
      <Conversation id={h.id} live={false} />
      {resuming && <ResumeDialog id={h.id} title={title} cwd={h.cwd} onClose={() => setResuming(false)} />}
    </div>
  )
}

export default function SessionsView() {
  const route = useRoute()
  const sessions = useStore((s) => s.status?.sessions) || []
  const [tab, setTab] = useState<'live' | 'history'>(() => (route.query.get('tab') === 'history' ? 'history' : 'live'))
  const [history, setHistory] = useState<HistoryItem[] | null>(null)
  const [filter, setFilter] = useState('')
  const selected = route.param

  useEffect(() => {
    if (tab === 'history' && !history) api.get<HistoryItem[]>('/api/history?limit=400').then(setHistory).catch(() => setHistory([]))
  }, [tab, history])

  // Selecting a session that is not in the live list switches to history.
  useEffect(() => {
    if (selected && sessions.length && !sessions.find((s) => s.id === selected) && tab === 'live') setTab('history')
  }, [selected, sessions, tab])

  const f = filter.trim().toLowerCase()
  const liveList = useMemo(
    () => sessions.filter((s) => !f || `${s.name} ${s.project} ${s.profile} ${s.account}`.toLowerCase().includes(f)),
    [sessions, f],
  )
  const histList = useMemo(
    () => (history || []).filter((h) => !f || `${h.title} ${h.firstPrompt} ${h.cwd}`.toLowerCase().includes(f)),
    [history, f],
  )

  const sel = sessions.find((s) => s.id === selected)
  const selHist = !sel ? history?.find((h) => h.id === selected) : undefined

  return (
    <div className="split-view">
      <aside className="split-list">
        <div className="split-list-head">
          <div className="row">
            <h1 className="view-title grow">Sessions</h1>
            <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => setState({ newSession: {} })}>
              New
            </Button>
          </div>
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: 'live', label: `Recent${sessions.length ? ` ${sessions.length}` : ''}` },
              { value: 'history', label: 'History' },
            ]}
          />
          <label className="search">
            <Search size={14} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" />
          </label>
        </div>
        <div className="split-list-body">
          {tab === 'live' &&
            liveList.map((s) => (
              <div key={s.id} className="list-item" aria-selected={s.id === selected} onClick={() => navigate(`/sessions/${s.id}`)}>
                <StateDot state={s.state} title={s.stateLabel} />
                <div className="grow">
                  <div className="truncate" style={{ fontWeight: 600 }}>
                    {s.name}
                  </div>
                  <div className="xs muted truncate">
                    {s.project} · {s.profile} · {s.running ? s.stateLabel.toLowerCase() : ago(s.updatedAt)}
                  </div>
                </div>
              </div>
            ))}
          {tab === 'live' && liveList.length === 0 && <div className="empty small">No sessions in the last day.</div>}
          {tab === 'history' && !history && (
            <div className="empty">
              <Spinner />
            </div>
          )}
          {tab === 'history' &&
            histList.map((h) => (
              <div key={h.id} className="list-item" aria-selected={h.id === selected} onClick={() => navigate(`/sessions/${h.id}?tab=history`)}>
                <div className="grow">
                  <div className="truncate" style={{ fontWeight: 600 }}>
                    {h.title || h.firstPrompt.slice(0, 80) || h.id.slice(0, 8)}
                  </div>
                  <div className="xs muted truncate">
                    {h.cwd.split('/').pop()} · {ago(h.modifiedAt)}
                  </div>
                </div>
              </div>
            ))}
        </div>
      </aside>
      <section className="split-main">
        {sel ? (
          <SessionDetail s={sel} />
        ) : selHist ? (
          <HistoryDetail h={selHist} />
        ) : (
          <Empty icon={<MessageSquareText size={26} />} title="Choose a session">
            See what it's doing, read the conversation, resume it, or move it to another account.
          </Empty>
        )}
      </section>
    </div>
  )
}
