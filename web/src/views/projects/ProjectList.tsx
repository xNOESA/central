import { useCallback, useEffect, useMemo, useState } from 'react'
import { EyeOff, FolderPlus, Pin, PinOff, RefreshCw, Search } from 'lucide-react'
import { FolderBrowser } from '../../components/FolderBrowser'
import { Button, Empty, Meter, Modal, Spinner, StateDot } from '../../components/ui'
import { api } from '../../lib/api'
import { ago, plural, shortPath } from '../../lib/format'
import { navigate } from '../../lib/router'
import { toast, useStore } from '../../lib/store'
import type { Session } from '../../lib/types'
import { GitLine, projectHref, sessionsForRoot, type ProjectSummary } from './shared'

let lastList: ProjectSummary[] | null = null

export function useProjects() {
  const [list, setList] = useState<ProjectSummary[] | null>(lastList)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async (refresh = false) => {
    setBusy(true)
    try {
      const l = await api.get<ProjectSummary[]>('/api/projects' + (refresh ? '?refresh=1' : ''))
      lastList = l
      setList(l)
      setError('')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => {
    load()
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 30_000)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])
  return { list, setList, error, busy, load }
}

function stateOf(s: Session) {
  if (s.state === 'needs_you' || s.state === 'background') return s.state
  return s.state === 'working' || s.state === 'starting' ? 'working' : 'idle'
}

function SessionDots({ p, live }: { p: ProjectSummary; live: Session[] }) {
  const running = live.filter((s) => s.running)
  if (!running.length && !p.sessions.running) return <span className="muted xs">No sessions</span>
  if (!running.length) {
    return (
      <span className="pj-dots small">
        <StateDot state={p.sessions.needsYou ? 'needs_you' : 'working'} />
        <span className="muted">{p.sessions.running} running</span>
      </span>
    )
  }
  const needs = running.filter((s) => s.state === 'needs_you').length
  return (
    <span className="pj-dots small" title={running.map((s) => `${s.name}: ${s.stateLabel}`).join('\n')}>
      <span className="pj-dot-row">
        {running.slice(0, 5).map((s) => (
          <StateDot key={s.id} state={stateOf(s)} title={`${s.name}: ${s.stateLabel}`} />
        ))}
      </span>
      <span className={needs ? 'pj-needs' : 'muted'}>{needs ? `${needs} needs you` : `${running.length} running`}</span>
    </span>
  )
}

function AddProject({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [busy, setBusy] = useState(false)
  const add = async (root: string) => {
    setBusy(true)
    try {
      await api.post('/api/projects/pin', { root, pinned: true })
      toast({ kind: 'success', title: 'Project added', body: shortPath(root) })
      onAdded()
      onClose()
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not add it', body: e.message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Add a project" sub="Choose a folder. It is pinned to the top of your list." onClose={onClose} wide>
      {busy ? (
        <div className="empty">
          <Spinner />
        </div>
      ) : (
        <FolderBrowser start="~/src" onPick={add} onCancel={onClose} />
      )}
    </Modal>
  )
}

function Hidden({ onChange }: { onChange: () => void }) {
  const [items, setItems] = useState<{ root: string; name: string; exists: boolean }[] | null>(null)
  const [open, setOpen] = useState(false)
  const load = () => api.get<{ root: string; name: string; exists: boolean }[]>('/api/projects/hidden').then(setItems).catch(() => {})
  useEffect(() => {
    load()
  }, [])
  if (!items?.length) return null
  const unhide = async (root: string) => {
    try {
      await api.post('/api/projects/hide', { root, hidden: false })
      await load()
      onChange()
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not show it', body: e.message })
    }
  }
  return (
    <div className="pj-hidden">
      <button type="button" className="pj-link" onClick={() => setOpen(!open)}>
        {open ? 'Hide the hidden projects' : `${plural(items.length, 'hidden project')}`}
      </button>
      {open && (
        <div className="panel" style={{ marginTop: 10 }}>
          <div className="list">
            {items.map((h) => (
              <div key={h.root} className="list-item" style={{ cursor: 'default' }}>
                <div className="grow">
                  <div className="truncate">{h.name}</div>
                  <div className="xs muted truncate">{shortPath(h.root)}{h.exists ? '' : ' · folder is gone'}</div>
                </div>
                <Button size="sm" onClick={() => unhide(h.root)}>
                  Show again
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function ProjectList() {
  const { list, setList, error, busy, load } = useProjects()
  const sessions = useStore((s) => s.status?.sessions)
  const [filter, setFilter] = useState('')
  const [adding, setAdding] = useState(false)
  const [hiddenV, setHiddenV] = useState(0)

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase()
    if (!list) return []
    if (!f) return list
    return list.filter((p) => p.name.toLowerCase().includes(f) || p.root.toLowerCase().includes(f) || p.git?.branch.toLowerCase().includes(f))
  }, [list, filter])

  const pinned = shown.filter((p) => p.pinned)
  const rest = shown.filter((p) => !p.pinned)
  const runningCount = (list || []).filter((p) => sessionsForRoot(sessions, p.root).some((s) => s.running) || p.sessions.running > 0).length

  const togglePin = async (p: ProjectSummary) => {
    setList((l) => (l ? l.map((x) => (x.root === p.root ? { ...x, pinned: !p.pinned } : x)) : l))
    try {
      await api.post('/api/projects/pin', { root: p.root, pinned: !p.pinned })
      load()
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not change the pin', body: e.message })
      load()
    }
  }

  const hide = async (p: ProjectSummary) => {
    setList((l) => (l ? l.filter((x) => x.root !== p.root) : l))
    try {
      await api.post('/api/projects/hide', { root: p.root, hidden: true })
      setHiddenV((v) => v + 1)
      toast({
        title: `${p.name} is hidden`,
        action: {
          label: 'Undo',
          run: () =>
            api.post('/api/projects/hide', { root: p.root, hidden: false }).then(() => {
              setHiddenV((v) => v + 1)
              load()
            }),
        },
      })
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not hide it', body: e.message })
      load()
    }
  }

  const row = (p: ProjectSummary) => {
    const live = sessionsForRoot(sessions, p.root)
    const pct = p.plan && p.plan.total ? (p.plan.done / p.plan.total) * 100 : null
    return (
      <div
        key={p.root}
        className="list-item pj-row"
        role="link"
        tabIndex={0}
        onClick={() => navigate(projectHref(p.root))}
        onKeyDown={(e) => e.key === 'Enter' && navigate(projectHref(p.root))}
      >
        <div className="pj-name">
          <div className="pj-title truncate">{p.name}</div>
          <div className="xs muted truncate">{shortPath(p.root)}</div>
        </div>
        <div className="pj-col-git small">
          <GitLine git={p.git} compact />
        </div>
        <div className="pj-col-plan">
          {p.plan ? (
            <div className="pj-plan" title={p.plan.file ? `${p.plan.label} in ${p.plan.file}` : p.plan.label}>
              <Meter pct={pct} label="Plan progress" />
              <span className="xs muted num">{p.plan.label}</span>
            </div>
          ) : (
            <span className="xs muted">No plan</span>
          )}
        </div>
        <div className="pj-col-sessions">
          <SessionDots p={p} live={live} />
        </div>
        <div className="pj-col-when xs muted num">{ago(p.lastActivity) || '—'}</div>
        <div className="pj-actions" onClick={(e) => e.stopPropagation()}>
          <Button
            size="sm"
            variant="quiet"
            iconOnly
            className={p.pinned ? 'pj-pinned' : ''}
            icon={p.pinned ? <PinOff size={14} /> : <Pin size={14} />}
            title={p.pinned ? 'Unpin' : 'Pin to the top'}
            aria-label={p.pinned ? 'Unpin' : 'Pin to the top'}
            onClick={() => togglePin(p)}
          />
          <Button size="sm" variant="quiet" iconOnly icon={<EyeOff size={14} />} title="Hide from this list" aria-label="Hide" onClick={() => hide(p)} />
        </div>
      </div>
    )
  }

  return (
    <div className="view pj-view">
      <div className="view-head">
        <div>
          <h1 className="view-title">Projects</h1>
          <p className="view-sub">
            {list ? `${plural(list.length, 'project')}${runningCount ? ` · ${runningCount} with sessions running` : ''}` : 'Looking for your repositories…'}
          </p>
        </div>
        <div className="row">
          <label className="pj-search">
            <Search size={14} />
            <input className="input" placeholder="Filter projects" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter projects" />
          </label>
          <Button variant="quiet" iconOnly icon={<RefreshCw size={15} className={busy ? 'spin' : ''} />} title="Refresh" aria-label="Refresh" onClick={() => load(true)} />
          <Button icon={<FolderPlus size={15} />} onClick={() => setAdding(true)}>
            Add project
          </Button>
        </div>
      </div>

      {error && !list && (
        <Empty title="Projects could not be loaded" action={<Button onClick={() => load()}>Try again</Button>}>
          {error}
        </Empty>
      )}
      {!list && !error && (
        <div className="empty">
          <Spinner />
        </div>
      )}

      {list && list.length === 0 && (
        <Empty
          icon={<FolderPlus size={22} />}
          title="No projects yet"
          action={
            <Button variant="primary" icon={<FolderPlus size={15} />} onClick={() => setAdding(true)}>
              Add a project
            </Button>
          }
        >
          Central lists git repositories in your workspace folders, projects with cs settings, and anywhere you have run a session. Add a folder to get started, or change the workspace folders in Settings.
        </Empty>
      )}

      {list && list.length > 0 && shown.length === 0 && (
        <Empty title="Nothing matches" action={<Button onClick={() => setFilter('')}>Clear the filter</Button>}>
          No project name, path or branch contains “{filter}”.
        </Empty>
      )}

      {shown.length > 0 && (
        <section className="panel pj-list">
          <div className="pj-head xs muted">
            <span>Project</span>
            <span>Git</span>
            <span>Plan</span>
            <span>Sessions</span>
            <span>Active</span>
            <span />
          </div>
          {pinned.length > 0 && (
            <>
              <div className="pj-group xs">Pinned</div>
              <div className="list">{pinned.map(row)}</div>
            </>
          )}
          {rest.length > 0 && (
            <>
              {pinned.length > 0 && <div className="pj-group xs">Everything else</div>}
              <div className="list">{rest.map(row)}</div>
            </>
          )}
        </section>
      )}

      {list && <Hidden key={hiddenV} onChange={() => load()} />}
      {adding && <AddProject onClose={() => setAdding(false)} onAdded={() => load()} />}
    </div>
  )
}
