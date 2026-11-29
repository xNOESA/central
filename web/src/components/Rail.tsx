import { BookOpen, FolderKanban, Moon, Orbit, Plug, Settings, SquareTerminal, Sun, Sunrise, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { api } from '../lib/api'
import { navigate, useRoute } from '../lib/router'
import { applyTheme, getState, setState, useStore } from '../lib/store'
import { StateDot } from './ui'
import { RailUsage } from './Usage'

export const NAV: { view: string; label: string; icon: ReactNode; key: string }[] = [
  { view: 'today', label: 'Today', icon: <Sunrise size={17} />, key: '1' },
  { view: 'sessions', label: 'Sessions', icon: <Orbit size={17} />, key: '2' },
  { view: 'terminals', label: 'Terminals', icon: <SquareTerminal size={17} />, key: '3' },
  { view: 'projects', label: 'Projects', icon: <FolderKanban size={17} />, key: '4' },
  { view: 'context', label: 'Context', icon: <BookOpen size={17} />, key: '5' },
  { view: 'mcp', label: 'MCP servers', icon: <Plug size={17} />, key: '6' },
  { view: 'accounts', label: 'Accounts', icon: <Users size={17} />, key: '7' },
]

export function toggleTheme() {
  const next = getState().theme === 'dark' ? 'light' : 'dark'
  try {
    localStorage.setItem('central.theme', next)
  } catch {}
  applyTheme(next)
  api.put('/api/settings', { theme: next }).catch(() => {})
}

export function Rail() {
  const route = useRoute()
  const sessions = useStore((s) => s.status?.sessions) || []
  const terms = useStore((s) => s.terms)
  const theme = useStore((s) => s.theme)
  const connected = useStore((s) => s.connected)
  const live = sessions.filter((s) => s.running)
  const needs = live.filter((s) => s.state === 'needs_you').length
  const working = live.filter((s) => s.state === 'working').length
  const background = live.filter((s) => s.state === 'background').length

  const counts: Record<string, ReactNode> = {
    sessions: needs ? <span className="count alert">{needs} waiting</span> : live.length ? <span className="count">{live.length}</span> : null,
    terminals: terms.filter((t) => !t.exited).length ? <span className="count">{terms.filter((t) => !t.exited).length}</span> : null,
  }

  return (
    <nav className="rail" aria-label="Main">
      <div className="brand">
        <span className="brand-mark" aria-hidden />
        <span>Central</span>
      </div>
      <div className="nav">
        {NAV.map((n) => (
          <a
            key={n.view}
            href={`#/${n.view}`}
            className="nav-item"
            aria-current={route.view === n.view ? 'page' : undefined}
            title={`${n.label} (⌘${n.key})`}
          >
            {n.icon}
            <span>{n.label}</span>
            {counts[n.view]}
          </a>
        ))}
      </div>

      <div className="rail-section">{live.length ? ([working && `${working} working now`, background && `${background} in the background`].filter(Boolean).join(', ') || 'Running') : 'No agents running'}</div>
      <div className="rail-sessions">
        {live.map((s) => (
          <button
            key={s.id}
            className="rail-session"
            onClick={() => navigate(s.terminalId ? `/terminals/${s.terminalId}` : `/sessions/${s.id}`)}
            title={`${s.name}: ${s.stateLabel}`}
          >
            <StateDot state={s.state} />
            <span style={{ minWidth: 0 }}>
              <span className="name">{s.name}</span>
              <span className="meta">
                {s.project} · {s.profile}
              </span>
            </span>
          </button>
        ))}
      </div>

      <RailUsage />

      <div className="rail-foot">
        <a href="#/settings" className="btn quiet icon" title="Settings" aria-current={route.view === 'settings' ? 'page' : undefined}>
          <Settings size={16} />
        </a>
        <button className="btn quiet icon" onClick={toggleTheme} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <span className="spacer" />
        <button className="btn quiet sm" onClick={() => setState({ paletteOpen: true })} title="Command palette">
          <kbd>⌘</kbd>
          <kbd>K</kbd>
        </button>
        <span
          className="dot"
          style={{ background: connected ? 'var(--accent)' : 'var(--rose-fill)', marginRight: 6 }}
          title={connected ? 'Connected' : 'Reconnecting…'}
        />
      </div>
    </nav>
  )
}
