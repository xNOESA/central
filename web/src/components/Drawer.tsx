// A terminal drawer that can be pulled up over any view (⌘`).
import { Maximize2, Plus, X } from 'lucide-react'
import { api } from '../lib/api'
import { navigate } from '../lib/router'
import { setState, useStore } from '../lib/store'
import type { TermInfo } from '../lib/types'
import { TerminalView } from './TerminalView'
import { TermIcon } from './TermIcon'

export function Drawer() {
  const terms = useStore((s) => s.terms)
  const chosen = useStore((s) => s.drawerTerm)
  // The chosen terminal, else the newest running one, else the newest.
  const current = terms.find((t) => t.id === chosen) || [...terms].reverse().find((t) => !t.exited) || terms[terms.length - 1]

  const newShell = async () => {
    const t = await api.post<TermInfo>('/api/terminals', { title: 'Shell' })
    setState({ drawerTerm: t.id })
  }

  return (
    <div className="drawer" role="region" aria-label="Terminal drawer">
      <div className="drawer-bar">
        <div className="row" style={{ gap: 2, overflowX: 'auto', flex: 1, minWidth: 0 }}>
          {terms.map((t) => (
            <button key={t.id} className="term-tab" aria-selected={t.id === current?.id} onClick={() => setState({ drawerTerm: t.id })}>
              <TermIcon t={t} />
              <span className="truncate">{t.title}</span>
            </button>
          ))}
        </div>
        <button className="term-tab" onClick={newShell} title="New terminal">
          <Plus size={14} />
        </button>
        {current && (
          <button
            className="term-tab"
            title="Open in Terminals"
            onClick={() => {
              setState({ drawerOpen: false })
              navigate(`/terminals/${current.id}`)
            }}
          >
            <Maximize2 size={13} />
          </button>
        )}
        <button className="term-tab" title="Hide (⌘`)" onClick={() => setState({ drawerOpen: false })}>
          <X size={14} />
        </button>
      </div>
      {current ? (
        <TerminalView key={current.id} id={current.id} info={current} />
      ) : (
        <div className="empty" style={{ color: '#8fa1b0', flex: 1 }}>
          <p>No terminals yet.</p>
          <button className="btn sm" onClick={newShell}>
            <Plus size={13} /> New terminal
          </button>
        </div>
      )}
    </div>
  )
}
