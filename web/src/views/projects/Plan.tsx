// The project's plan checklist, found the way cs finds it.
import { useMemo, useState } from 'react'
import { Check, ListChecks } from 'lucide-react'
import { Button, Empty, Meter, Toggle } from '../../components/ui'
import { api } from '../../lib/api'
import { plural } from '../../lib/format'
import { toast } from '../../lib/store'
import { InlineMd, type PlanItem, type PlanSummary } from './shared'

interface Props {
  root: string
  file: string | null
  source: 'command' | 'file' | null
  items: PlanItem[]
  summary: PlanSummary | null
  onChanged: () => void
  onSettings: () => void
}

export function PlanView({ root, file, source, items: initial, summary, onChanged, onSettings }: Props) {
  const [items, setItems] = useState(initial)
  const [hideDone, setHideDone] = useState(false)
  const [busy, setBusy] = useState<number | null>(null)
  // Adopt fresh items from the parent when they change underneath us.
  const [seen, setSeen] = useState(initial)
  if (seen !== initial) {
    setSeen(initial)
    setItems(initial)
  }

  const groups = useMemo(() => {
    const out: { heading: string; items: PlanItem[] }[] = []
    for (const it of items) {
      const last = out[out.length - 1]
      if (last && last.heading === it.heading) last.items.push(it)
      else out.push({ heading: it.heading, items: [it] })
    }
    return out
  }, [items])

  const done = items.filter((i) => i.checked).length
  const total = items.length

  const toggle = async (it: PlanItem) => {
    if (!file || busy !== null) return
    setBusy(it.line)
    const next = !it.checked
    setItems((list) => list.map((x) => (x.line === it.line ? { ...x, checked: next } : x)))
    try {
      const r = await api.post<{ items: PlanItem[] }>('/api/projects/plan/toggle', { root, file, line: it.line, checked: next, expectedText: it.raw })
      setItems(r.items)
      onChanged()
    } catch (e: any) {
      toast({ kind: 'error', title: 'The plan was not changed', body: e.message })
      onChanged()
    } finally {
      setBusy(null)
    }
  }

  if (!total) {
    return (
      <Empty
        icon={<ListChecks size={22} />}
        title={source === 'command' ? 'Progress comes from a command' : 'No plan found'}
        action={<Button onClick={onSettings}>Choose a plan file</Button>}
      >
        {source === 'command' && summary
          ? `cs reports ${summary.label} from plan.command. Set a plan file too if you want to tick items here.`
          : 'cs looks for the newest docs/superpowers/plans/*.md, then PLAN.md, TODO.md and docs/plan.md. Any markdown file with - [ ] items works; point cs at one in Settings.'}
      </Empty>
    )
  }

  const pct = (done / total) * 100
  return (
    <div className="col" style={{ gap: 16 }}>
      <section className="panel">
        <div className="pj-plan-head">
          <div className="grow">
            <div className="row" style={{ gap: 8 }}>
              <span className="pj-plan-big num">
                {done} of {total}
              </span>
              <span className="muted small">done</span>
              {source === 'command' && summary && <span className="chip lavender">cs reports {summary.label}</span>}
            </div>
            <div className="xs muted mono truncate" style={{ marginTop: 4 }}>
              {file}
            </div>
          </div>
          <label className="row small muted" style={{ gap: 8, cursor: 'pointer' }}>
            Hide finished
            <Toggle checked={hideDone} onChange={setHideDone} label="Hide finished items" />
          </label>
        </div>
        <div style={{ padding: '0 18px 16px' }}>
          <Meter pct={pct} label="Plan progress" />
        </div>
      </section>

      {groups.map((g, gi) => {
        const gDone = g.items.filter((i) => i.checked).length
        const list = hideDone ? g.items.filter((i) => !i.checked) : g.items
        if (!list.length && hideDone) return null
        return (
          <section key={`${gi}-${g.heading}`} className="panel">
            <header className="panel-head">
              <h3 className="panel-title">
                <span className={gDone === g.items.length ? 'muted' : ''}>{g.heading ? <InlineMd text={g.heading} /> : 'Checklist'}</span>
              </h3>
              <span className="xs muted num">
                {gDone === g.items.length ? `All ${plural(g.items.length, 'item')} done` : `${gDone}/${g.items.length}`}
              </span>
            </header>
            <ul className="pj-checklist">
              {list.map((it) => (
                <li key={it.line} style={{ paddingLeft: 18 + it.indent * 22 }}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={it.checked}
                    className={`pj-check ${it.checked ? 'on' : ''}`}
                    disabled={busy !== null}
                    onClick={() => toggle(it)}
                    title={`Line ${it.line}`}
                  >
                    {it.checked && <Check size={12} strokeWidth={3} />}
                  </button>
                  <span className={`pj-check-text ${it.checked ? 'done' : ''}`} onClick={() => toggle(it)}>
                    <InlineMd text={it.text} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
