// ⌘K: go anywhere, start anything.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FolderGit2, Play, Plus, RefreshCw, SquareTerminal, SunMoon, PanelBottom } from 'lucide-react'
import { api } from '../lib/api'
import { enc, navigate } from '../lib/router'
import { setState, toast, useStore } from '../lib/store'
import type { TermInfo, Workflow } from '../lib/types'
import { NAV, toggleTheme } from './Rail'
import { StateDot } from './ui'

interface Item {
  id: string
  group: string
  label: string
  hint?: string
  icon: ReactNode
  run: () => void
}

interface ProjectLite {
  root: string
  name: string
}

export async function openShell(cwd?: string, title?: string) {
  try {
    const t = await api.post<TermInfo>('/api/terminals', { cwd, title: title || 'Shell' })
    navigate(`/terminals/${t.id}`)
  } catch (e: any) {
    toast({ title: 'Could not open a terminal', body: e.message, kind: 'error' })
  }
}

export function Palette() {
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const [projects, setProjects] = useState<ProjectLite[]>([])
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const sessions = useStore((s) => s.status?.sessions) || []
  const listRef = useRef<HTMLDivElement>(null)
  const close = () => setState({ paletteOpen: false })

  useEffect(() => {
    api.get<ProjectLite[]>('/api/projects').then(setProjects).catch(() => {})
    api.get<Workflow[]>('/api/workflows').then(setWorkflows).catch(() => {})
  }, [])

  const items = useMemo<Item[]>(() => {
    const all: Item[] = [
      { id: 'new-session', group: 'Start', label: 'New session…', icon: <Plus size={16} />, run: () => setState({ newSession: {} }) },
      { id: 'new-shell', group: 'Start', label: 'New terminal', icon: <SquareTerminal size={16} />, run: () => openShell() },
      ...NAV.map((n) => ({ id: 'nav-' + n.view, group: 'Go to', label: n.label, hint: `⌘${n.key}`, icon: n.icon, run: () => navigate('/' + n.view) })),
      ...sessions
        .filter((s) => s.running || s.state !== 'ended')
        .map((s) => ({
          id: 's-' + s.id,
          group: 'Sessions',
          label: s.name,
          hint: `${s.project} · ${s.stateLabel}`,
          icon: <StateDot state={s.state} />,
          run: () => navigate(s.terminalId ? `/terminals/${s.terminalId}` : `/sessions/${s.id}`),
        })),
      ...projects.map((p) => ({
        id: 'p-' + p.root,
        group: 'Projects',
        label: p.name,
        hint: p.root.replace(/^\/Users\/[^/]+/, '~'),
        icon: <FolderGit2 size={16} />,
        run: () => navigate(`/projects/${enc(p.root)}`),
      })),
      ...projects.map((p) => ({
        id: 'ps-' + p.root,
        group: 'Projects',
        label: `New session in ${p.name}`,
        icon: <Plus size={16} />,
        run: () => setState({ newSession: { cwd: p.root } }),
      })),
      ...workflows.map((w) => ({
        id: 'w-' + w.id,
        group: 'Workflows',
        label: w.name,
        hint: w.command,
        icon: <Play size={16} />,
        run: async () => {
          const t = await api.post<TermInfo>(`/api/workflows/${w.id}/run`)
          navigate(`/terminals/${t.id}`)
        },
      })),
      { id: 'theme', group: 'Preferences', label: 'Switch light and dark', icon: <SunMoon size={16} />, run: toggleTheme },
      {
        id: 'drawer',
        group: 'Preferences',
        label: 'Show or hide the terminal drawer',
        hint: '⌘`',
        icon: <PanelBottom size={16} />,
        run: () => setState((s) => ({ drawerOpen: !s.drawerOpen })),
      },
      {
        id: 'refresh',
        group: 'Preferences',
        label: 'Refresh account usage now',
        icon: <RefreshCw size={16} />,
        run: () => {
          toast({ title: 'Checking usage on every account…' })
          api.post('/api/status/refresh', { usage: true }).catch(() => {})
        },
      },
    ]
    const q = query.trim().toLowerCase()
    if (!q) return all.filter((i) => !i.id.startsWith('ps-'))
    const words = q.split(/\s+/)
    return all
      .map((i) => {
        const hay = `${i.label} ${i.hint || ''} ${i.group}`.toLowerCase()
        if (!words.every((w) => hay.includes(w))) return null
        const score = i.label.toLowerCase().startsWith(q) ? 0 : i.label.toLowerCase().includes(q) ? 1 : 2
        return { i, score }
      })
      .filter(Boolean)
      .sort((a, b) => a!.score - b!.score)
      .map((x) => x!.i)
  }, [query, sessions, projects, workflows])

  useEffect(() => setSel(0), [query])
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const choose = (i: Item | undefined) => {
    if (!i) return
    close()
    i.run()
  }

  let lastGroup = ''
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-label="Command palette">
        <input
          autoFocus
          placeholder="Search sessions, projects and actions"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel((s) => Math.min(items.length - 1, s + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel((s) => Math.max(0, s - 1))
            } else if (e.key === 'Enter') choose(items[sel])
          }}
        />
        <div className="palette-list" ref={listRef}>
          {items.length === 0 && <div className="empty small">Nothing matches “{query}”.</div>}
          {items.map((i, idx) => {
            const head = i.group !== lastGroup ? (lastGroup = i.group) : null
            return (
              <div key={i.id}>
                {head && <div className="palette-group">{head}</div>}
                <div className="palette-item" aria-selected={idx === sel} onMouseEnter={() => setSel(idx)} onClick={() => choose(i)}>
                  <span style={{ display: 'inline-flex', width: 18, justifyContent: 'center', color: 'var(--ink-3)' }}>{i.icon}</span>
                  <span className="truncate">{i.label}</span>
                  {i.hint && <span className="hint truncate" style={{ maxWidth: '45%' }}>{i.hint}</span>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
