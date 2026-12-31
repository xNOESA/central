// A project's timeline: its phases' weeks along one axis, each coloured by
// how far it has got, with the sessions on it. When the project's status
// file gives the plan's calendar, the axis has dates, today is marked and
// the dates that matter are shown; decisions waiting sit on the week they
// are needed by. A week opens onto its tasks, specs, agents and decisions.
import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { Empty, Spinner, StateDot } from '../../components/ui'
import { plural } from '../../lib/format'
import { useStore } from '../../lib/store'
import '../../styles/workmap.css'
import { InlineMd, openSession, type MapRoad, type RoadRow, type StatusDecision, type TaskState, type WorkMap } from './shared'
import { DecisionRow, MARK_TITLE, useWorkMap } from './WorkMap'

const DAY = 86_400_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** A day as the project writes it, at its start here; days later, by the calendar, so a clock change moves nothing. */
const utc = (day: string, later = 0) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d + later).getTime()
}
const short = (t: number) => `${new Date(t).getDate()} ${MONTHS[new Date(t).getMonth()]}`
const settled = (s: TaskState) => s === 'done' || s === 'looks_done'
const numbersOf = (r: RoadRow) => (r.numbers?.length ? r.numbers : (r.label.match(/\d+/g) || []).map(Number).slice(0, 2))
const span = (r: RoadRow): [number, number] | null => {
  const n = numbersOf(r)
  return n.length ? [Math.min(...n), Math.max(...n)] : null
}
/** How far a week has got: its brief's tasks, else the criteria of the specs it names. */
const progress = (r: RoadRow) => {
  if (settled(r.state)) return 1
  if (r.tasks.length) return r.tasks.filter((t) => settled(t.state)).length / r.tasks.length
  const total = r.specs.reduce((n, s) => n + s.total, 0)
  return total ? r.specs.reduce((n, s) => n + s.settled, 0) / total : 0
}
const pct = (r: RoadRow) => Math.round(progress(r) * 100)
const sessionsOf = (r: RoadRow) => [...new Set([...r.sessions, ...r.tasks.flatMap((t) => t.sessions)])]

type Picked = { kind: 'row'; road: string; label: string } | { kind: 'decisions'; week: number | null } | null

/** Rows that overlap go on lines of their own. */
function lines(rows: RoadRow[]) {
  const ends: number[] = []
  return rows.flatMap((r) => {
    const s = span(r)
    if (!s) return []
    let line = ends.findIndex((e) => e < s[0])
    if (line < 0) line = ends.length
    ends[line] = s[1]
    return [{ r, from: s[0], to: s[1], line }]
  })
}

function Agents({ ids, map }: { ids: string[]; map: WorkMap }) {
  const all = useStore((s) => s.status?.sessions)
  if (!ids.length) return null
  return (
    <div className="tl-agents">
      {ids.map((id) => {
        const s = all?.find((x) => x.id === id)
        const ws = map.sessions.find((x) => x.id === id)
        return (
          <button key={id} type="button" className="tl-agent" disabled={!s} onClick={() => s && openSession(s)} data-session={id}>
            <StateDot state={ws?.live && s ? s.state : 'ended'} title={ws?.live && s ? s.stateLabel : 'Ended'} />
            <span className="truncate">{s?.name || ws?.branch || id}</span>
            {ws?.lastPrompt && <span className="xs muted truncate tl-agent-doing">{ws.lastPrompt}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function TimelineView({ root }: { root: string }) {
  const { map, missing } = useWorkMap(root)
  const [picked, setPicked] = useState<Picked | undefined>(undefined)
  const roads = useMemo(() => (map?.roadmaps || []).map((road) => ({ road, cells: lines(road.rows) })).filter((x) => x.cells.length), [map])
  if (missing) return <Empty title="No timeline yet">Restart Central to pick up the update that adds it.</Empty>
  if (!map)
    return (
      <div className="empty">
        <Spinner />
      </div>
    )
  const tl = map.status?.timeline || null
  const decisions = map.status?.decisions || []
  const dated = decisions.filter((d) => typeof d.week === 'number')
  if (!roads.length && !tl)
    return (
      <Empty title="This project has no timeline yet">
        A timeline is drawn from plan documents with a "Week by week" table, and from the calendar the project gives in .central/status.json ("timeline": {'{'}"start": the day week 1 starts{'}'}). docs/project-status.md has the format.
      </Empty>
    )

  const unit = roads[0]?.road.unit || 'Week'
  const now = Date.now()
  const start = tl ? utc(tl.start) : 0
  const len = (tl?.days || 7) * DAY
  /** Where a moment is on the axis, in weeks from the start of week 1. */
  const pos = (t: number) => (t - start) / len
  const today = tl ? pos(now) : null
  const marks = (tl?.milestones || []).map((m) => ({ ...m, at: pos(utc(m.date) + DAY) }))
  const nums = [...roads.flatMap((x) => x.cells.flatMap((c) => [c.from, c.to])), ...dated.map((d) => d.week as number), ...marks.map((m) => Math.ceil(m.at))]
  const lo = tl ? 1 : nums.length ? Math.min(...nums) : 1
  const top = nums.length ? Math.max(...nums) : 1
  const hi = Math.min(Math.max(top, today !== null && today > 0 ? Math.min(Math.ceil(today), top + 12) : lo, lo), lo + 259)
  const count = hi - lo + 1
  const cols = { gridTemplateColumns: `repeat(${count}, minmax(26px, 1fr))` }
  const left = (at: number) => `${(Math.max(0, Math.min(count, at - (lo - 1))) / count) * 100}%`

  const current = roads.flatMap((x) => x.cells).find((c) => c.r.current)
  const reached = current ? current.from : null
  const thisWeek = today !== null && today >= 0 ? Math.floor(today) + 1 : null
  const lead = reached !== null && thisWeek !== null ? reached - thisWeek : null
  const u = unit.toLowerCase()

  // Months along the axis, by the day each week starts.
  const months: { label: string; from: number; to: number }[] = []
  if (tl)
    for (let n = lo; n <= hi; n++) {
      const d = new Date(utc(tl.start, (n - 1) * tl.days))
      const label = MONTHS[d.getMonth()] + (d.getMonth() === 0 || n === lo ? ` ${d.getFullYear()}` : '')
      const last = months[months.length - 1]
      if (last && last.label.slice(0, 3) === label.slice(0, 3)) last.to = n
      else months.push({ label, from: n, to: n })
    }
  const dates = (from: number, to: number) => (tl ? `${short(utc(tl.start, (from - 1) * tl.days))} to ${short(utc(tl.start, to * tl.days - 1))}` : '')

  const sel: Picked = picked === undefined ? (current ? { kind: 'row', road: roads.find((x) => x.cells.includes(current))!.road.file, label: current.r.label } : null) : picked
  const selRoad = sel?.kind === 'row' ? roads.find((x) => x.road.file === sel.road) : undefined
  const selCell = sel?.kind === 'row' ? selRoad?.cells.find((c) => c.r.label === sel.label) : undefined
  const due = (from: number, to: number) => dated.filter((d) => (d.week as number) >= from && (d.week as number) <= to)
  const byWeek = new Map<number, StatusDecision[]>()
  for (const d of dated) byWeek.set(d.week as number, [...(byWeek.get(d.week as number) || []), d])
  const undated = decisions.length - dated.length
  const late = (w: number) => (thisWeek !== null ? w < thisWeek : reached !== null && w < reached)
  const title = (road: MapRoad) => road.title.replace(/[`*]/g, '')

  return (
    <div className="col tl" style={{ gap: 16, minWidth: 0 }} data-timeline>
      <section className="panel tl-panel">
        <header className="tl-summary">
          {thisWeek !== null && (
            <div className="tl-fact" data-today={thisWeek}>
              <span className="xs muted">Today</span>
              <span className="tl-fact-num num">
                {unit} {thisWeek}
              </span>
              <span className="xs muted">{short(now)}</span>
            </div>
          )}
          {reached !== null && (
            <div className="tl-fact" data-reached={reached}>
              <span className="xs muted">The work has reached</span>
              <span className="tl-fact-num num">
                {unit} {current!.r.label}
              </span>
              {lead !== null && <span className={`xs ${lead < 0 ? 'tl-behind' : 'muted'}`}>{lead === 0 ? 'on the calendar' : `${plural(Math.abs(lead), u)} ${lead > 0 ? 'ahead of' : 'behind'} the calendar`}</span>}
            </div>
          )}
          {marks
            .filter((m) => utc(m.date) + DAY > now)
            .slice(0, 2)
            .map((m) => (
              <div key={m.title + m.date} className="tl-fact">
                <span className="xs muted truncate">{m.title}</span>
                <span className="tl-fact-num num">{short(utc(m.date))}</span>
                <span className="xs muted">in {plural(Math.max(0, Math.ceil((utc(m.date) + DAY - now) / DAY)), 'day')}</span>
              </div>
            ))}
          <span className="spacer" />
          <div className="tl-legend xs muted">
            {(['done', 'looks_done', 'in_progress', 'partly', 'untouched'] as TaskState[]).map((s) => (
              <span key={s}>
                <i className={`tl-swatch ${s}`} /> {{ done: 'Done', looks_done: 'Looks done', in_progress: 'An agent is on it', partly: 'Partly, filled as far as it has got', untouched: 'Not started' }[s]}
              </span>
            ))}
          </div>
        </header>

        <div className="tl-scroll">
          <div className="tl-grid" style={{ minWidth: 190 + count * 26 }}>
            {tl && (
              <div className="tl-lane tl-months">
                <div className="tl-lane-head" />
                <div className="tl-track" style={cols}>
                  {months.map((m) => (
                    <span key={m.from} className="xs muted tl-month" style={{ gridColumn: `${m.from - lo + 1} / ${m.to - lo + 2}` }}>
                      {m.label}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className="tl-lane tl-axis">
              <div className="tl-lane-head xs muted">{unit}</div>
              <div className="tl-track" style={cols}>
                {Array.from({ length: count }, (_, i) => lo + i).map((n) => (
                  <span key={n} className={`xs num tl-num ${n === thisWeek ? 'today' : ''}`} title={dates(n, n)}>
                    {n}
                  </span>
                ))}
              </div>
            </div>

            {roads.map(({ road, cells }) => {
              const depth = Math.max(...cells.map((c) => c.line)) + 1
              return (
                <div key={road.file} className="tl-lane" data-lane={road.file.split('/').pop()}>
                  <div className="tl-lane-head">
                    <span className="truncate tl-lane-title" title={title(road)}>
                      {title(road)}
                    </span>
                    <span className="xs muted num">
                      {road.rows.filter((r) => settled(r.state)).length} of {road.rows.length} done
                    </span>
                  </div>
                  <div className="tl-track" style={{ ...cols, gridTemplateRows: `repeat(${depth}, 30px)` }}>
                    {cells.map((c) => {
                      const on = sessionsOf(c.r)
                      const live = on.filter((id) => map.sessions.find((s) => s.id === id)?.live).length
                      const mine = sel?.kind === 'row' && sel.road === road.file && sel.label === c.r.label
                      return (
                        <button
                          key={c.r.label}
                          type="button"
                          className={`tl-cell ${c.r.state} ${c.r.current ? 'current' : ''} ${mine ? 'picked' : ''}`}
                          style={{ gridColumn: `${Math.max(1, c.from - lo + 1)} / ${Math.min(count, c.to - lo + 1) + 1}`, gridRow: c.line + 1, ...(settled(c.r.state) ? {} : { ['--tl-done' as string]: `${pct(c.r)}%` }) }}
                          title={`${road.unit} ${c.r.label}${tl ? ` · ${dates(c.from, c.to)}` : ''} · ${MARK_TITLE[c.r.state]}${settled(c.r.state) ? '' : ` · ${pct(c.r)}%`}${on.length ? ` · ${plural(on.length, 'agent')}` : ''}\n${c.r.work.replace(/[`*]/g, '').slice(0, 300)}`}
                          aria-pressed={mine}
                          onClick={() => setPicked(mine ? null : { kind: 'row', road: road.file, label: c.r.label })}
                          data-week={c.r.label}
                          data-state={c.r.state}
                          data-percent={pct(c.r)}
                        >
                          {settled(c.r.state) && <Check size={11} strokeWidth={3.5} />}
                          {live > 0 && <span className="tl-live num">{live}</span>}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}

            {decisions.length > 0 && (
              <div className="tl-lane" data-lane="decisions">
                <div className="tl-lane-head">
                  <span className="truncate tl-lane-title">Decisions waiting</span>
                  <button type="button" className="pj-link xs num" onClick={() => setPicked({ kind: 'decisions', week: null })}>
                    {decisions.length}
                    {undated && dated.length ? `, ${undated} with no ${u}` : ''}
                  </button>
                </div>
                <div className="tl-track" style={{ ...cols, gridTemplateRows: '30px' }}>
                  {[...byWeek].map(([w, list]) => {
                    const mine = sel?.kind === 'decisions' && sel.week === w
                    return (
                      <button
                        key={w}
                        type="button"
                        className={`tl-due num ${late(w) ? 'late' : ''} ${mine ? 'picked' : ''}`}
                        style={{ gridColumn: Math.max(1, Math.min(count, w - lo + 1)), gridRow: 1 }}
                        title={`${plural(list.length, 'decision')} needed by ${u} ${w}${late(w) ? ', which has passed' : ''}`}
                        aria-pressed={mine}
                        onClick={() => setPicked(mine ? null : { kind: 'decisions', week: w })}
                        data-due={w}
                      >
                        {list.length}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {marks.length > 0 && (
              <div className="tl-lane tl-marks" data-lane="milestones">
                <div className="tl-lane-head">
                  <span className="truncate tl-lane-title">Milestones</span>
                </div>
                <div className="tl-track tl-free" style={{ height: marks.length * 22 + 4 }}>
                  {marks.map((m, i) => (
                    <span key={m.title + m.date} className={`tl-mark ${m.at - (lo - 1) > count * 0.7 ? 'left' : ''} ${utc(m.date) + DAY <= now ? 'past' : ''}`} style={{ left: left(m.at), top: i * 22 + 3 }} title={`${m.title} · ${m.date}`} data-milestone={m.title}>
                      <i />
                      <span className="xs">
                        {m.title} <span className="muted num">{short(utc(m.date))}</span>
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {today !== null && today >= lo - 1 && today <= hi && (
              <div className="tl-overlay" aria-hidden>
                <span className="tl-today" style={{ left: left(today) }} />
              </div>
            )}
          </div>
        </div>
        {!tl && roads.length > 0 && <p className="xs muted tl-hint">For dates, today and milestones, give the plan's calendar in .central/status.json: "timeline": {'{'}"start": the day {u} 1 starts{'}'}.</p>}
      </section>

      {selCell && selRoad && (
        <section className="panel tl-detail" data-detail-week={selCell.r.label}>
          <header className="panel-head">
            <h3 className="panel-title">
              {selRoad.road.unit} {selCell.r.label} <span className="sub">{[dates(selCell.from, selCell.to), settled(selCell.r.state) || !pct(selCell.r) ? MARK_TITLE[selCell.r.state] : `${pct(selCell.r)}% of its ${selCell.r.tasks.length ? 'tasks' : 'criteria'} done or looking done`, title(selRoad.road)].filter(Boolean).join(' · ')}</span>
            </h3>
          </header>
          <div className="tl-body">
            <p className="tl-work">
              <InlineMd text={selCell.r.work} />
            </p>
            {selCell.r.doneWhen && (
              <p className="xs">
                <span className="muted">Done when </span>
                <InlineMd text={selCell.r.doneWhen} />
              </p>
            )}
            {selCell.r.specs.length > 0 && (
              <div className="wm-specs">
                {selCell.r.specs.map((s) => (
                  <span key={s.ref} className="chip" title={`${s.title}${s.status ? ` · ${s.status}` : ''}: ${s.settled} of ${s.total} criteria done or looking done`}>
                    {s.ref}{' '}
                    <span className="num muted">
                      {s.settled}/{s.total}
                    </span>
                  </span>
                ))}
              </div>
            )}
            <Agents ids={selCell.r.sessions} map={map} />
            {selCell.r.tasks.map((t) => (
              <div key={t.id} className={`wm-task ${t.state}`} data-task={t.id}>
                <div className="wm-task-head">
                  <span className={`wm-mark ${t.state}`} title={[MARK_TITLE[t.state], ...t.evidence.map((e) => e.text)].join('\n')}>
                    {settled(t.state) && <Check size={10} strokeWidth={3.5} />}
                  </span>
                  <span className="wm-task-id num">Task {t.id}</span>
                  <span className="wm-task-title truncate" title={t.title.replace(/[`*]/g, '')}>
                    <InlineMd text={t.title} />
                  </span>
                </div>
                <Agents ids={t.sessions} map={map} />
              </div>
            ))}
            {due(selCell.from, selCell.to).length > 0 && (
              <div className="tl-due-list">
                <div className="xs muted">Decisions needed by this {u}</div>
                {due(selCell.from, selCell.to).map((d) => (
                  <DecisionRow key={d.id} d={d} />
                ))}
              </div>
            )}
          </div>
        </section>
      )}
      {sel?.kind === 'decisions' && (
        <section className="panel tl-detail" data-detail-decisions>
          <header className="panel-head">
            <h3 className="panel-title">
              Decisions waiting <span className="sub">{sel.week === null ? 'all, most pressing first' : `needed by ${u} ${sel.week}${late(sel.week) ? ', which has passed' : ''}`}</span>
            </h3>
          </header>
          <div className="tl-body">
            {(sel.week === null ? decisions : byWeek.get(sel.week) || []).map((d) => (
              <DecisionRow key={d.id} d={d} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
