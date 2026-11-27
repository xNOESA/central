import { useCallback, useEffect, useState } from 'react'
import {
  ChevronLeft,
  CodeXml,
  ExternalLink,
  FileStack,
  FolderOpen,
  GitPullRequest,
  Pin,
  PinOff,
  Plus,
  Plug,
  RefreshCw,
  SquareTerminal,
} from 'lucide-react'
import { Button, Empty, Meter, Spinner, StateDot, Tabs } from '../../components/ui'
import { api } from '../../lib/api'
import { ago, plural, shortPath } from '../../lib/format'
import { navigate, useRoute } from '../../lib/router'
import { setState, toast, useStore } from '../../lib/store'
import type { Session } from '../../lib/types'
import { BoardView } from './Board'
import { WorkingHere } from './Coord'
import { PlanView } from './Plan'
import { ProjectSettings } from './ProjectSettings'
import { GitLine, openSession, projectHref, remoteWebUrl, type ProjectDetail as Detail, type PullRequest } from './shared'

type Tab = 'overview' | 'board' | 'plan' | 'settings'
const enc = encodeURIComponent

function useDetail(root: string) {
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(
    async (refresh = false) => {
      setBusy(true)
      try {
        const d = await api.get<Detail>(`/api/projects/detail?root=${enc(root)}${refresh ? '&refresh=1' : ''}`)
        setData(d)
        setError('')
        if (d.prsPending) {
          api
            .get<{ items: PullRequest[]; error: string | null }>(`/api/projects/prs?root=${enc(root)}`)
            .then((prs) => setData((cur) => (cur && cur.root === root ? { ...cur, prs, prsPending: false } : cur)))
            .catch(() => {})
        }
      } catch (e: any) {
        setError(e.message)
      } finally {
        setBusy(false)
      }
    },
    [root],
  )
  useEffect(() => {
    setData(null)
    load()
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 30_000)
    return () => clearInterval(t)
  }, [load])
  return { data, error, busy, load }
}

function SessionRow({ s }: { s: Session }) {
  const tasks = s.tasks.known && s.tasks.total ? `${s.tasks.done}/${s.tasks.total} tasks` : ''
  return (
    <div className="list-item pj-sess" onClick={() => openSession(s)}>
      <StateDot state={s.running ? s.state : 'ended'} title={s.stateLabel} />
      <div className="grow">
        <div className="truncate">{s.name}</div>
        <div className="xs muted truncate">
          {[s.running ? s.stateLabel : 'Ended', s.profile || s.account, tasks || s.tasks.current, ago(s.updatedAt)].filter(Boolean).join(' · ')}
        </div>
      </div>
      {s.running && s.contextPct !== null && (
        <div className="pj-ctx" title={`${Math.round(s.contextPct)}% of context used`}>
          <Meter pct={s.contextPct} level={s.contextPct > 85 ? 2 : s.contextPct > 65 ? 1 : 0} label="Context used" />
        </div>
      )}
      <Button
        size="sm"
        variant={s.running ? 'default' : 'quiet'}
        onClick={(e) => {
          e.stopPropagation()
          openSession(s)
        }}
      >
        {s.running ? 'Open' : 'Resume'}
      </Button>
    </div>
  )
}

const STATUS_TONE: Record<string, string> = { new: 'accent', added: 'accent', deleted: 'rose', conflict: 'rose', renamed: 'lavender', copied: 'lavender', modified: 'sand' }

function Overview({ d, liveSessions, onNewSession }: { d: Detail; liveSessions: Session[]; onNewSession: () => void }) {
  const [allFiles, setAllFiles] = useState(false)
  const sessions = liveSessions.length ? liveSessions : d.sessionList
  const files = allFiles ? d.changes : d.changes.slice(0, 10)
  const web = remoteWebUrl(d.git?.remote || '')
  return (
    <div className="pj-overview">
      <div className="col" style={{ gap: 16, minWidth: 0 }}>
        <section className="panel">
          <header className="panel-head">
            <h3 className="panel-title">
              Sessions <span className="sub">{sessions.length ? plural(sessions.filter((s) => s.running).length, 'running', 'running') : ''}</span>
            </h3>
            <Button size="sm" variant="quiet" icon={<Plus size={14} />} onClick={onNewSession}>
              New session
            </Button>
          </header>
          {sessions.length ? (
            <div className="list">
              {sessions.map((s) => (
                <SessionRow key={s.id} s={s} />
              ))}
            </div>
          ) : (
            <div className="pj-quiet-empty">
              No recent sessions here.{' '}
              <button type="button" className="pj-link" onClick={onNewSession}>
                Start one
              </button>
            </div>
          )}
        </section>

        <section className="panel">
          <header className="panel-head">
            <h3 className="panel-title">Recent commits</h3>
            {web && (
              <a className="small" href={`${web}/commits`} target="_blank" rel="noreferrer">
                On GitHub <ExternalLink size={12} style={{ verticalAlign: '-1px' }} />
              </a>
            )}
          </header>
          {d.commits.length ? (
            <div className="list">
              {d.commits.map((c) => (
                <div key={c.hash} className="list-item pj-commit" title={c.hash}>
                  <div className="grow">
                    <div className="truncate">{c.subject}</div>
                    <div className="xs muted truncate">
                      {c.author} · {ago(c.at)}
                    </div>
                  </div>
                  {web ? (
                    <a className="xs mono muted" href={`${web}/commit/${c.hash}`} target="_blank" rel="noreferrer">
                      {c.short}
                    </a>
                  ) : (
                    <span className="xs mono muted">{c.short}</span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="pj-quiet-empty">{d.git ? 'No commits yet.' : 'This folder is not a git repository.'}</div>
          )}
        </section>
      </div>

      <div className="col" style={{ gap: 16, minWidth: 0 }}>
        <WorkingHere root={d.root} />

        <section className="panel">
          <header className="panel-head">
            <h3 className="panel-title">
              Changed files <span className="sub">{d.changes.length || ''}</span>
            </h3>
          </header>
          {d.changes.length ? (
            <div className="pj-files">
              {files.map((f) => (
                <div key={f.status + f.path} className="pj-file" title={`${f.label}: ${f.path}`}>
                  <span className={`chip ${STATUS_TONE[f.label] || ''}`}>{f.label}</span>
                  <span className="mono xs truncate">{f.path}</span>
                </div>
              ))}
              {d.changes.length > 10 && (
                <button type="button" className="pj-link xs" onClick={() => setAllFiles(!allFiles)} style={{ padding: '8px 18px 12px' }}>
                  {allFiles ? 'Show fewer' : `Show all ${d.changes.length}`}
                </button>
              )}
            </div>
          ) : (
            <div className="pj-quiet-empty">{d.git ? 'Working tree is clean.' : 'Not tracked by git.'}</div>
          )}
        </section>

        {d.github && (
          <section className="panel">
            <header className="panel-head">
              <h3 className="panel-title">Pull requests</h3>
              {web && (
                <a className="small" href={`${web}/pulls`} target="_blank" rel="noreferrer">
                  All <ExternalLink size={12} style={{ verticalAlign: '-1px' }} />
                </a>
              )}
            </header>
            {!d.ghAvailable ? (
              <div className="pj-quiet-empty">Install the GitHub CLI (gh) to see pull requests here.</div>
            ) : d.prsPending || !d.prs ? (
              <div className="pj-quiet-empty">
                <Spinner size={14} /> Asking GitHub…
              </div>
            ) : d.prs.error ? (
              <div className="pj-quiet-empty">{d.prs.error}</div>
            ) : d.prs.items.length ? (
              <div className="list">
                {d.prs.items.map((p) => (
                  <a key={p.number} className="list-item pj-pr" href={p.url} target="_blank" rel="noreferrer">
                    <GitPullRequest size={14} className={p.isDraft ? 'muted' : 'pj-pr-icon'} />
                    <div className="grow">
                      <div className="truncate">{p.title}</div>
                      <div className="xs muted truncate">
                        #{p.number} · {p.headRefName} · {ago(p.updatedAt)}
                      </div>
                    </div>
                    {p.isDraft && <span className="chip">Draft</span>}
                  </a>
                ))}
              </div>
            ) : (
              <div className="pj-quiet-empty">No open pull requests.</div>
            )}
          </section>
        )}

        {d.branches.length > 1 && (
          <section className="panel">
            <header className="panel-head">
              <h3 className="panel-title">
                Branches <span className="sub">{d.branches.length}</span>
              </h3>
            </header>
            <div className="pj-files">
              {d.branches.slice(0, 8).map((b) => (
                <div key={b.name} className="pj-file">
                  <span className={`mono xs truncate grow ${b.current ? '' : 'muted'}`}>{b.name}</span>
                  {b.current && <span className="chip accent">Current</span>}
                  {b.track && <span className="xs muted">{b.track}</span>}
                  <span className="xs muted num">{ago(b.at)}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

export function ProjectDetail({ root }: { root: string }) {
  const route = useRoute()
  const tab = (route.query.get('tab') as Tab) || 'overview'
  const setTab = (t: Tab) => navigate(projectHref(root) + (t === 'overview' ? '' : `?tab=${t}`))
  const { data: d, error, busy, load } = useDetail(root)
  const allSessions = useStore((s) => s.status?.sessions)
  const live = (allSessions || []).filter((s) => s.projectRoot === root)

  const newSession = () => setState({ newSession: { cwd: root } })
  const terminal = async () => {
    try {
      const t = await api.post<{ id: string }>('/api/terminals', { cwd: root, title: d?.name || root.split('/').pop() })
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not open a terminal', body: e.message })
    }
  }
  const open = async (app: string) => {
    try {
      await api.post('/api/projects/open', { root, app })
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not open it', body: e.message })
    }
  }
  const pin = async () => {
    if (!d) return
    try {
      await api.post('/api/projects/pin', { root, pinned: !d.pinned })
      load()
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not change the pin', body: e.message })
    }
  }

  const name = d?.name || root.split('/').pop() || root
  const web = remoteWebUrl(d?.git?.remote || '')
  const boardOpen = d ? d.board.backlog + d.board.next + d.board.doing : 0
  const needs = live.filter((s) => s.running && s.state === 'needs_you').length

  return (
    <div className="view pj-view">
      <button type="button" className="pj-back" onClick={() => navigate('/projects')}>
        <ChevronLeft size={15} /> Projects
      </button>

      <div className="pj-detail-head">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 12 }}>
            <h1 className="view-title truncate">{name}</h1>
            {needs > 0 && <span className="chip rose">{needs} needs you</span>}
            {d && (
              <Button
                size="sm"
                variant="quiet"
                iconOnly
                className={d.pinned ? 'pj-pinned' : ''}
                icon={d.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                title={d.pinned ? 'Unpin' : 'Pin to the top'}
                aria-label={d.pinned ? 'Unpin' : 'Pin'}
                onClick={pin}
              />
            )}
          </div>
          <div className="pj-detail-meta small">
            <span className="mono xs muted truncate" title={root}>
              {shortPath(root)}
            </span>
            {d && <GitLine git={d.git} />}
            {web && (
              <a className="xs" href={web} target="_blank" rel="noreferrer">
                {web.replace('https://', '')}
              </a>
            )}
            {d?.lastActivity && <span className="xs muted">Active {ago(d.lastActivity)}</span>}
          </div>
        </div>
        <Button variant="quiet" iconOnly icon={<RefreshCw size={15} className={busy ? 'spin' : ''} />} title="Refresh" aria-label="Refresh" onClick={() => load(true)} />
      </div>

      <div className="pj-actions-bar">
        <Button variant="primary" icon={<Plus size={15} />} onClick={newSession}>
          New session here
        </Button>
        <Button icon={<SquareTerminal size={15} />} onClick={terminal}>
          Terminal
        </Button>
        <Button icon={<FolderOpen size={15} />} onClick={() => open('finder')}>
          Finder
        </Button>
        {d?.openWith.includes('vscode') && (
          <Button icon={<CodeXml size={15} />} onClick={() => open('vscode')}>
            VS Code
          </Button>
        )}
        {d?.openWith.includes('cursor') && (
          <Button icon={<CodeXml size={15} />} onClick={() => open('cursor')}>
            Cursor
          </Button>
        )}
        <span className="pj-actions-sep" />
        <Button variant="quiet" icon={<FileStack size={15} />} onClick={() => navigate(`/context?root=${enc(root)}`)}>
          Context
        </Button>
        <Button variant="quiet" icon={<Plug size={15} />} onClick={() => navigate(`/mcp?root=${enc(root)}`)}>
          MCP
        </Button>
      </div>

      <div style={{ margin: '22px 0 18px' }}>
        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          items={[
            { value: 'overview', label: 'Overview' },
            { value: 'board', label: <>Board{boardOpen ? <span className="pj-tab-count">{boardOpen}</span> : null}</> },
            { value: 'plan', label: <>Plan{d?.plan ? <span className="pj-tab-count">{d.plan.label}</span> : null}</> },
            { value: 'settings', label: 'Settings' },
          ]}
        />
      </div>

      {error && !d && (
        <Empty title="This project could not be loaded" action={<Button onClick={() => navigate('/projects')}>Back to projects</Button>}>
          {error}
        </Empty>
      )}
      {!d && !error && (
        <div className="empty">
          <Spinner />
        </div>
      )}

      {d && tab === 'overview' && <Overview d={d} liveSessions={live} onNewSession={newSession} />}
      {d && tab === 'board' && <BoardView root={root} onChange={() => load()} />}
      {d && tab === 'plan' && (
        <PlanView
          root={root}
          file={d.planItems.file}
          source={d.planItems.source}
          items={d.planItems.items}
          summary={d.plan}
          onChanged={() => load()}
          onSettings={() => setTab('settings')}
        />
      )}
      {d && tab === 'settings' && <ProjectSettings key={root} root={root} name={name} settings={d.csSettings} pinned={d.pinned} onSaved={() => load()} />}
    </div>
  )
}
