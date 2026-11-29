// Suggestions for the context in view: what to trim, move, remove, fix or add,
// what sessions here really start with, and a way to hand it all to Claude.
import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw, Sparkles } from 'lucide-react'
import { api, q } from '../../lib/api'
import { tokens as fmtTokens } from '../../lib/format'
import { setState } from '../../lib/store'
import { Button, Spinner } from '../../components/ui'
import { storageGet, storageSet } from './shared'

type Action = 'trim' | 'move' | 'remove' | 'fix' | 'add' | 'tip'
interface Finding {
  id: string
  level: 1 | 2 | 3
  action: Action
  title: string
  detail: string
  fileId?: string
  tokens?: number
  items?: string[]
}
interface Measured {
  sessions: number
  startMedian: number | null
  startMin: number | null
  startMax: number | null
  peakMedian: number | null
  compacted: number
  since: number | null
}
interface ReviewData {
  scope: 'global' | 'project'
  root: string | null
  alwaysTokens: number
  measured: Measured
  findings: Finding[]
  prompt: string
}

const LABEL: Record<Action, string> = { trim: 'Trim', move: 'Move', remove: 'Remove', fix: 'Fix', add: 'Add', tip: 'Tip' }
const TONE: Record<Action, string> = { trim: 'sand', move: 'lavender', remove: 'sand', fix: 'rose', add: 'accent', tip: '' }
const K_OPEN = 'central.context.review.open'
const SHOW_ITEMS = 12

function Items({ items }: { items: string[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, SHOW_ITEMS)
  return (
    <div className="rv-items">
      {shown.map((x) => (
        <span key={x} className="rv-item mono">
          {x}
        </span>
      ))}
      {items.length > SHOW_ITEMS && (
        <button className="rv-more" onClick={() => setAll(!all)}>
          {all ? 'fewer' : `+${items.length - SHOW_ITEMS} more`}
        </button>
      )}
    </div>
  )
}

export function Review({ root, cwd, onOpen }: { root: string | null; cwd: string; onOpen: (fileId: string) => void }) {
  const [data, setData] = useState<ReviewData | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(() => storageGet(K_OPEN) === '1')

  const load = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      setData(await api.get<ReviewData>('/api/context/review' + q({ root })))
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }, [root])

  useEffect(() => {
    setData(null)
    load()
  }, [load])

  const toggle = () => {
    setOpen(!open)
    storageSet(K_OPEN, open ? '0' : '1')
  }

  const m = data?.measured
  const counts = new Map<Action, number>()
  for (const f of data?.findings || []) counts.set(f.action, (counts.get(f.action) || 0) + 1)
  const where = root ? 'here' : 'across projects'

  return (
    <section className="panel rv" aria-label="Context suggestions">
      <header className="rv-head">
        <button className="rv-toggle" onClick={toggle} aria-expanded={open}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span className="rv-title">Suggestions</span>
          {busy && !data && <Spinner />}
          {data && !data.findings.length && <span className="muted small">Nothing to change</span>}
          {[...counts].map(([a, n]) => (
            <span key={a} className={`chip ${TONE[a]}`}>
              {LABEL[a]} {n}
            </span>
          ))}
        </button>
        {m && m.sessions > 0 && (
          <span
            className="rv-measured muted small"
            title={`From the usage on the first reply of each of the last ${m.sessions} sessions ${where}: ${fmtTokens(m.startMin || 0)} to ${fmtTokens(m.startMax || 0)}. Typical peak ${fmtTokens(m.peakMedian || 0)}; ${m.compacted} compacted.`}
          >
            Sessions {where} start at ~{fmtTokens(m.startMedian || 0)} tokens · {fmtTokens(data!.alwaysTokens)} from these files
          </span>
        )}
        <span className="spacer" />
        <Button variant="quiet" iconOnly icon={<RefreshCw size={14} className={busy ? 'spin' : ''} />} onClick={load} aria-label="Review again" title="Review again" />
        <Button
          size="sm"
          icon={<Sparkles size={13} />}
          disabled={!data}
          onClick={() => data && setState({ newSession: { cwd, name: 'Context review', prompt: data.prompt } })}
          title="Start a session that goes through these files with you and proposes edits (it asks before changing anything)"
        >
          Review with Claude
        </Button>
      </header>
      {error && <p className="small rv-error">{error}</p>}
      {open && data && data.findings.length > 0 && (
        <ul className="rv-list">
          {data.findings.map((f) => (
            <li key={f.id} className={`rv-row l${f.level}`}>
              <span className={`chip ${TONE[f.action]}`}>{LABEL[f.action]}</span>
              <div className="rv-body">
                <div className="rv-row-title">{f.title}</div>
                <div className="muted small">{f.detail}</div>
                {f.items && f.items.length > 0 && <Items items={f.items} />}
              </div>
              {f.fileId && (
                <Button size="sm" variant="quiet" onClick={() => onOpen(f.fileId!)}>
                  Open
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && data && !data.findings.length && (
        <p className="muted small rv-empty">
          No oversized, duplicated, broken or unused context found{m?.sessions ? ` in the last ${m.sessions} sessions` : ''}. Review with Claude for a judgment on the content itself.
        </p>
      )}
    </section>
  )
}
