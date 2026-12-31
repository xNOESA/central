// A project's Overview: its active plans with the sessions on each task,
// the sessions that follow no plan, and the plans nobody is on. The links
// are inferred by the server (server/workmap.ts); a guess is shown as a
// guess, with its reasons, and can be corrected with a pin.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, MoreHorizontal, Pin, Plus } from 'lucide-react'
import { Button, Field, Meter, Modal, Spinner, StateDot } from '../../components/ui'
import { api, q } from '../../lib/api'
import { ago, plural } from '../../lib/format'
import { toast, useStore } from '../../lib/store'
import type { Session, SessionState } from '../../lib/types'
import '../../styles/workmap.css'
import { Notes, Overlaps } from './Coord'
import { InlineMd, openSession, type Evidence, type MapPlan, type MapRoad, type ProjectStatus, type RoadRow, type StatusDecision, type StatusItem, type TaskState, type WorkMap, type WorkSession } from './shared'

const ORDER: Record<SessionState, number> = { needs_you: 0, working: 1, background: 2, starting: 3, idle: 4, unknown: 5, unmanaged: 6, ended: 7 }

/** A project's work map, kept fresh while the page is visible. missing: the server has no such route (not restarted since an update). */
export function useWorkMap(root: string) {
  const [map, setMap] = useState<WorkMap | null>(null)
  const [missing, setMissing] = useState(false)
  // Reload when a session here starts, stops or changes state, not on every status push.
  const signature = useStore((s) => (s.status?.sessions || []).map((x) => `${x.id}:${x.running ? x.state : 'ended'}`).join(','))
  const alive = useRef(true)
  const load = useCallback(async () => {
    try {
      const m = await api.get<WorkMap>(`/api/projects/workmap${q({ root })}`)
      if (alive.current) setMap(m)
      return m
    } catch (e: any) {
      if (alive.current && /not found/i.test(e.message || '')) setMissing(true)
      return null
    }
  }, [root])
  useEffect(() => {
    alive.current = true
    setMap(null)
    setMissing(false)
    return () => {
      alive.current = false
    }
  }, [root])
  useEffect(() => {
    load()
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 15_000)
    return () => clearInterval(t)
  }, [load, signature])
  // Transcripts are read in the background the first time: ask again shortly.
  useEffect(() => {
    if (!map?.pending) return
    const t = setTimeout(load, 1600)
    return () => clearTimeout(t)
  }, [map, load])
  return { map, missing, setMap }
}

export const MARK_TITLE: Record<TaskState, string> = {
  done: 'Done: every step is ticked',
  in_progress: 'In progress',
  looks_done: 'Looks done',
  partly: 'Partly there',
  untouched: 'Not started',
}

/** Reasons, shown on hover or keyboard focus. */
function Why({ evidence, children, label }: { evidence: Evidence[]; children: React.ReactNode; label: string }) {
  if (!evidence.length) return <span className="wm-why plain">{children}</span>
  return (
    <span className="wm-why" tabIndex={0} aria-label={`${label}. ${evidence.map((e) => e.text).join('. ')}`}>
      {children}
      <span className="wm-pop" role="tooltip">
        <span className="wm-pop-title">{label}</span>
        {evidence.map((e, i) => (
          <span key={i} className="wm-pop-line">
            {e.text}
          </span>
        ))}
      </span>
    </span>
  )
}

function Mark({ task }: { task: { state: TaskState; evidence: Evidence[] } }) {
  return (
    <Why evidence={task.state === 'in_progress' ? [] : task.evidence} label={MARK_TITLE[task.state]}>
      <span className={`wm-mark ${task.state}`} title={task.evidence.length ? undefined : MARK_TITLE[task.state]} aria-label={MARK_TITLE[task.state]}>
        {(task.state === 'done' || task.state === 'looks_done') && <Check size={10} strokeWidth={3.5} />}
      </span>
    </Why>
  )
}

interface RowProps {
  ws: WorkSession
  s: Session | undefined
  root: string
  onPin: (ws: WorkSession) => void
}

function AgentRow({ ws, s, root, onPin }: RowProps) {
  const name = s?.name || ws.id.slice(0, 8)
  const state = s && ws.live ? s.state : 'ended'
  const link = ws.link
  const guess = link ? (link.task ? link.taskConfidence : link.confidence) === 'likely' : false
  const where = ws.checkout && ws.checkout !== root ? ws.checkout.split('/').pop() : ''
  const meta = [ws.live ? s?.stateLabel : 'Ended', s?.profile || s?.account, s && !ws.live ? ago(s.updatedAt) : ''].filter(Boolean).join(' · ')
  const open = () => s && openSession(s)
  return (
    <div className={`wm-agent ${ws.live ? '' : 'wm-ended'}`} data-session={ws.id}>
      <div className="wm-agent-main" role="button" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open()}>
        <StateDot state={state} title={ws.live ? s?.stateLabel : 'Ended'} />
        <div className="grow">
          <div className="wm-agent-name">
            <span className="truncate">{name}</span>
            {link && ws.pinned && (
              <span className="wm-tag" title="Pinned here by you">
                <Pin size={10} /> pinned
              </span>
            )}
            {link && !ws.pinned && (
              <Why evidence={link.evidence} label={guess ? 'A guess, from' : 'Why it is here'}>
                <span className={`wm-tag ${guess ? 'guess' : ''}`}>{guess ? 'likely' : 'why'}</span>
              </Why>
            )}
            {!link && ws.pinned && (
              <span className="wm-tag" title="Pinned by you as not on a plan">
                <Pin size={10} /> pinned
              </span>
            )}
          </div>
          <div className="xs muted wm-agent-meta">
            <span className="truncate">{meta}</span>
            {ws.branch && (
              <span className="chip co-branch" title={where ? `In the worktree ${where}` : 'In the main checkout'}>
                {ws.branch}
              </span>
            )}
            {ws.lastChange && (
              <span className="truncate" title={ws.lastChange.rel}>
                <span className="mono">{ws.lastChange.rel.split('/').pop()}</span>
                {ws.lastChange.at ? ` · ${ago(ws.lastChange.at)}` : ' · not committed'}
              </span>
            )}
          </div>
          {ws.lastPrompt && (
            <div className="xs wm-prompt truncate" title={ws.lastPrompt}>
              {ws.lastPrompt.replace(/\s+/g, ' ')}
            </div>
          )}
          {ws.commits?.[0] && (
            <div className="xs muted truncate wm-commit" title={ws.commits.map((c) => `${c.subject} (${ago(c.at)})`).join('\n')}>
              Last commit: {ws.commits[0].subject} · {ago(ws.commits[0].at)}
            </div>
          )}
        </div>
        {s && ws.live && s.contextPct !== null && (
          <div className="pj-ctx" title={`${Math.round(s.contextPct)}% of context used`}>
            <Meter pct={s.contextPct} level={s.contextPct > 85 ? 2 : s.contextPct > 65 ? 1 : 0} label="Context used" />
          </div>
        )}
        {s && (
          <Button
            size="sm"
            variant={ws.live ? 'default' : 'quiet'}
            onClick={(e) => {
              e.stopPropagation()
              open()
            }}
          >
            {ws.live ? 'Open' : 'Resume'}
          </Button>
        )}
        <Button
          size="sm"
          variant="quiet"
          iconOnly
          icon={<MoreHorizontal size={14} />}
          aria-label={`Say what ${name} is working on`}
          title="Say what it is working on"
          onClick={(e) => {
            e.stopPropagation()
            onPin(ws)
          }}
        />
      </div>
      {(ws.claims.length > 0 || ws.subagents.length > 0) && (
        <div className="wm-agent-more">
          {ws.subagents.map((a, i) => (
            <div key={i} className="wm-sub xs">
              <span className="dot working" />
              <span className="truncate">{a.description || a.detail || 'An agent'}</span>
              {a.detail && a.description && <span className="muted truncate">{a.detail}</span>}
            </div>
          ))}
          {ws.claims.slice(0, 2).map((c) => (
            <div key={c.pattern} className="wm-sub xs" title={c.note}>
              <span className="chip lavender">Claims</span>
              <span className="mono truncate">{c.pattern}</span>
              {c.note && <span className="muted truncate grow">{c.note}</span>}
            </div>
          ))}
          {ws.claims.length > 2 && <div className="wm-sub xs muted">and {plural(ws.claims.length - 2, 'older claim')}</div>}
        </div>
      )}
    </div>
  )
}

function PinDialog({ ws, name, map, onClose, onSaved }: { ws: WorkSession; name: string; map: WorkMap; onClose: () => void; onSaved: (m: WorkMap) => void }) {
  const [plan, setPlan] = useState(ws.link?.plan || '')
  const [task, setTask] = useState(ws.link?.task || '')
  const [busy, setBusy] = useState(false)
  const chosen = map.plans.find((p) => p.file === plan)
  const tasks = chosen?.tasks || []
  const unit = unitOf(chosen)
  const run = async (fn: () => Promise<WorkMap>) => {
    setBusy(true)
    try {
      onSaved(await fn())
      onClose()
    } catch (e: any) {
      toast({ kind: 'error', title: 'That was not saved', body: e.message })
    } finally {
      setBusy(false)
    }
  }
  const save = () => run(() => api.put<WorkMap>('/api/projects/workmap/pin', { root: map.root, sessionId: ws.id, plan: plan || null, task: plan && task ? task : null }))
  const unpin = () => run(() => api.del<WorkMap>(`/api/projects/workmap/pin${q({ root: map.root, sessionId: ws.id })}`))
  return (
    <Modal
      title={`What is ${name} working on?`}
      sub="Central guesses this from the session's branch, the files it changes and the plan files it reads. What you say here is kept instead."
      onClose={onClose}
      footer={
        <>
          {ws.pinned && (
            <Button variant="quiet" onClick={unpin} disabled={busy}>
              Stop pinning
            </Button>
          )}
          <span className="spacer" />
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} busy={busy}>
            Pin
          </Button>
        </>
      }
    >
      <Field label="Plan">
        <select
          className="input"
          value={plan}
          onChange={(e) => {
            setPlan(e.target.value)
            setTask('')
          }}
          aria-label="Plan"
        >
          <option value="">Not on a plan</option>
          {map.plans.map((p) => (
            <option key={p.file} value={p.file}>
              {p.title}
            </option>
          ))}
        </select>
      </Field>
      {plan && (
        <Field label={unit}>
          <select className="input" value={task} onChange={(e) => setTask(e.target.value)} aria-label="Task">
            <option value="">Not known</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {unit} {t.id}: {t.title}
              </option>
            ))}
          </select>
        </Field>
      )}
    </Modal>
  )
}

function Tasks({ plan, rows }: { plan: MapPlan; rows: (ids: string[]) => React.ReactNode }) {
  return (
    <div className="wm-tasks">
      {plan.sessions.length > 0 && (
        <div className="wm-task">
          <div className="wm-task-head">
            <span className="wm-mark none" />
            <span className="muted">{plan.criteria ? 'On this spec; which criterion is not known' : 'On this plan; which task is not known'}</span>
          </div>
          {rows(plan.sessions)}
        </div>
      )}
      {plan.tasks.map((t) => (
        <div key={t.id + t.line} className={`wm-task ${t.state}`} data-task={t.id}>
          <div className="wm-task-head">
            <Mark task={t} />
            <span className="wm-task-id num">{/^L\d+$/.test(t.id) ? 'Task' : `${unitOf(plan)} ${t.id}`}</span>
            <span className="wm-task-title truncate" title={t.title}>
              <InlineMd text={t.title} />
            </span>
            {t.state === 'looks_done' && <span className="xs muted wm-state">looks done</span>}
            {t.state === 'partly' && <span className="xs muted wm-state">partly there</span>}
          </div>
          {t.sessions.length > 0 && rows(t.sessions)}
        </div>
      ))}
    </div>
  )
}

const settled = (p: MapPlan) => p.tasks.filter((t) => t.state === 'done' || t.state === 'looks_done').length
const fileName = (p: { file: string }) => p.file.split('/').pop() || p.file
/** What a plan's parts are called: a spec's are its acceptance criteria. */
const unitOf = (p?: MapPlan) => (p?.criteria ? 'Criterion' : 'Task')

function PlanPanel({ plan, rows }: { plan: MapPlan; rows: (ids: string[]) => React.ReactNode }) {
  return (
    <section className="panel wm-plan" data-plan={fileName(plan)}>
      <header className="panel-head">
        <h3 className="panel-title wm-plan-title">
          <span className="truncate">{plan.title}</span>
        </h3>
        <span className="xs muted num wm-nowrap">
          {settled(plan)} of {plan.criteria ? `${plan.tasks.length} criteria` : plural(plan.tasks.length, 'task')} done or looking done
        </span>
      </header>
      <div className="xs muted mono truncate wm-plan-file" title={plan.where.length > 1 ? `In ${plan.where.length} checkouts` : plan.file}>
        {fileName(plan)}
        {plan.status ? ` · ${plan.status}` : ''}
      </div>
      <Tasks plan={plan} rows={rows} />
    </section>
  )
}

const busy = (r: RoadRow) => r.current || r.sessions.length > 0 || r.tasks.some((t) => t.sessions.length > 0)

/** A phase: its weeks, each with its brief's tasks, the specs it builds and the sessions on them. */
function Roadmap({ road, rows }: { road: MapRoad; rows: (ids: string[]) => React.ReactNode }) {
  const [open, setOpen] = useState(() => road.rows.some(busy))
  const [shown, setShown] = useState<Set<string>>(() => new Set(road.rows.filter(busy).map((r) => r.label)))
  const toggle = (label: string) =>
    setShown((s) => {
      const next = new Set(s)
      if (!next.delete(label)) next.add(label)
      return next
    })
  const unit = road.unit.toLowerCase()
  return (
    <section className="panel wm-road" data-road={fileName(road)}>
      <button type="button" className="wm-others-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className={open ? 'wm-open' : ''} />
        <span className="panel-title truncate">{road.title}</span>
        <span className="spacer" />
        <span className="xs muted num wm-nowrap">
          {road.rows.filter((r) => r.state === 'done' || r.state === 'looks_done').length} of {plural(road.rows.length, unit)} done or looking done
        </span>
      </button>
      {open &&
        road.rows.map((r) => {
          const on = shown.has(r.label)
          return (
            <div key={r.label} className={`wm-week ${r.state} ${r.current ? 'current' : ''}`} data-week={r.label}>
              <button type="button" className="wm-week-head" aria-expanded={on} onClick={() => toggle(r.label)}>
                <ChevronRight size={13} className={on ? 'wm-open' : ''} />
                <span className={`wm-mark ${r.state}`} title={MARK_TITLE[r.state]} aria-label={MARK_TITLE[r.state]}>
                  {(r.state === 'done' || r.state === 'looks_done') && <Check size={10} strokeWidth={3.5} />}
                </span>
                <span className="wm-task-id num">
                  {road.unit} {r.label}
                </span>
                <span className="wm-task-title truncate" title={r.work.replace(/[`*]/g, '')}>
                  <InlineMd text={r.work} />
                </span>
                {r.current && <span className="chip accent">now</span>}
              </button>
              {on && (
                <div className="wm-week-body">
                  {r.doneWhen && (
                    <div className="xs wm-donewhen">
                      <span className="muted">Done when </span>
                      <InlineMd text={r.doneWhen} />
                    </div>
                  )}
                  {r.specs.length > 0 && (
                    <div className="wm-specs">
                      {r.specs.map((s) => (
                        <span key={s.ref} className="chip" title={`${s.title}${s.status ? ` · ${s.status}` : ''}: ${s.settled} of ${s.total} criteria done or looking done`}>
                          {s.ref}{' '}
                          <span className="num muted">
                            {s.settled}/{s.total}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                  {r.sessions.length > 0 && <div className="wm-task">{rows(r.sessions)}</div>}
                  {r.tasks.map((t) => (
                    <div key={t.id} className={`wm-task ${t.state}`} data-task={t.id}>
                      <div className="wm-task-head">
                        <Mark task={t} />
                        <span className="wm-task-id num">Task {t.id}</span>
                        <span className="wm-task-title truncate" title={t.title.replace(/[`*]/g, '')}>
                          <InlineMd text={t.title} />
                        </span>
                      </div>
                      {t.sessions.length > 0 && rows(t.sessions)}
                    </div>
                  ))}
                  {!r.tasks.length && !r.specs.length && !r.sessions.length && !r.doneWhen && <div className="xs muted wm-donewhen">Nothing more is written for it.</div>}
                </div>
              )}
            </div>
          )
        })}
    </section>
  )
}

const num = (n: number) => String(Math.round(n * 10) / 10)

function Bar({ percent }: { percent: number }) {
  return (
    <span className="wm-bar" role="img" aria-label={`${percent} percent`}>
      <span style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </span>
  )
}

export function DecisionRow({ d }: { d: StatusDecision }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="wm-decision" data-decision={d.id}>
      <button type="button" className="wm-decision-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={12} className={open ? 'wm-open' : ''} />
        <span className="wm-task-id num">{d.id}</span>
        <span className="wm-task-title truncate" title={d.title}>
          {d.title}
        </span>
        {d.kind && <span className="xs muted wm-nowrap">{d.kind}</span>}
        {d.priority && <span className={`chip ${/^(high|urgent|critical)$/i.test(d.priority) ? 'accent' : ''}`}>{d.priority}</span>}
      </button>
      {open && (
        <div className="xs wm-decision-body">
          {d.neededBy && (
            <p>
              <span className="muted">Needed </span>
              {d.neededBy}
            </p>
          )}
          {d.detail && <p>{d.detail}</p>}
          {d.items.length > 0 && <p className="muted">Holds up {d.items.join(', ')}</p>}
          {!d.neededBy && !d.detail && !d.items.length && <p className="muted">Nothing more is written for it.</p>}
        </div>
      )}
    </div>
  )
}

/** The project's own status: its percentages, then its items with the sessions on each; an item opens onto the decisions waiting on it. */
function StatusPanel({ status, rows, onPlan }: { status: ProjectStatus; rows: (ids: string[]) => React.ReactNode; onPlan: (file: string) => void }) {
  const busy = (i: StatusItem) => i.sessions.length > 0
  const firstOpen = status.groups.find((g) => g.items.some((i) => i.fraction < 1))?.name
  const [shown, setShown] = useState<Set<string>>(() => new Set(status.groups.filter((g) => g.items.some(busy) || g.name === firstOpen).map((g) => g.name)))
  const [item, setItem] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const byId = useMemo(() => new Map(status.decisions.map((d) => [d.id, d])), [status])
  const flip = (name: string) =>
    setShown((s) => {
      const next = new Set(s)
      if (!next.delete(name)) next.add(name)
      return next
    })
  const working = status.groups.reduce((n, g) => n + g.items.filter(busy).length, 0)
  return (
    <section className="panel wm-status-panel" data-status>
      <header className="panel-head">
        <h3 className="panel-title">
          {status.title} <span className="sub">{working ? `${plural(working, 'item')} being worked on` : ''}</span>
        </h3>
      </header>
      {status.problems.length > 0 && (
        <div className="xs wm-problems" role="status">
          {status.problems.map((p) => (
            <div key={p}>
              {status.file}: {p}
            </div>
          ))}
        </div>
      )}
      {status.metrics.length > 0 && (
        <div className="wm-metrics">
          {status.metrics.map((m) => (
            <div key={m.title} className="wm-metric" data-metric={m.title}>
              <div className="wm-metric-top">
                <span className="truncate">{m.title}</span>
                <span className="wm-metric-num num">{m.percent}%</span>
              </div>
              <Bar percent={m.percent} />
              <div className="xs muted num">{m.kind === 'time' ? `day ${m.done} of ${m.total}` : `${num(m.done)} of ${num(m.total)} ${m.unit}`}</div>
            </div>
          ))}
        </div>
      )}
      {status.decisions.length > 0 && (
        <div className="wm-group-block">
          <button type="button" className="wm-week-head" aria-expanded={waiting} onClick={() => setWaiting(!waiting)} data-decisions>
            <ChevronRight size={13} className={waiting ? 'wm-open' : ''} />
            <span className="wm-task-title">Waiting on a decision</span>
            <span className="xs muted num wm-nowrap">{status.decisions.length}</span>
          </button>
          {waiting && (
            <div className="wm-week-body">
              {status.decisions.map((d) => (
                <DecisionRow key={d.id} d={d} />
              ))}
            </div>
          )}
        </div>
      )}
      {status.groups.map((g) => {
        const on = shown.has(g.name)
        const agents = g.items.reduce((n, i) => n + i.sessions.length, 0)
        return (
          <div key={g.name} className="wm-group-block" data-status-group={g.name}>
            <button type="button" className="wm-week-head" aria-expanded={on} onClick={() => flip(g.name)}>
              <ChevronRight size={13} className={on ? 'wm-open' : ''} />
              <span className="wm-task-title truncate">{g.name || 'Items'}</span>
              {agents > 0 && <span className="chip accent">{plural(agents, 'session')}</span>}
              <span className="wm-group-bar">
                <Bar percent={g.percent} />
              </span>
              <span className="xs muted num wm-nowrap wm-group-pct">{g.percent}%</span>
            </button>
            {on &&
              g.items.map((i) => {
                const open = item === i.id
                const state = i.fraction >= 1 ? 'done' : i.sessions.length ? 'in_progress' : i.fraction > 0 ? 'partly' : 'untouched'
                return (
                  <div key={i.id} className={`wm-task wm-item ${state}`} data-item={i.id}>
                    <button type="button" className="wm-task-head wm-item-head" aria-expanded={open} onClick={() => setItem(open ? null : i.id)}>
                      <span className={`wm-mark ${state}`} aria-hidden>
                        {state === 'done' && <Check size={10} strokeWidth={3.5} />}
                      </span>
                      <span className="wm-task-id num wm-item-id">{i.id}</span>
                      <span className="wm-task-title truncate" title={i.title}>
                        {i.title}
                      </span>
                      {i.decisions.length > 0 && (
                        <span className="chip warn" title={`Waiting on ${i.decisions.join(', ')}`}>
                          {plural(i.decisions.length, 'decision')}
                        </span>
                      )}
                      {i.when && <span className="xs muted num wm-nowrap">{i.when}</span>}
                      {i.parts && i.parts.total > 0 && (
                        <span className="xs muted num wm-nowrap" title={`${i.parts.settled} of ${i.parts.total} of its criteria or tasks are done or look done`}>
                          {i.parts.settled}/{i.parts.total}
                        </span>
                      )}
                      <span className="xs wm-item-status truncate" title={i.moved ? `All its criteria are done or look done, so it is filed under ${i.column}. ${status.itemsFile} still says "${i.status}".` : i.status} data-moved={i.moved || undefined}>
                        {i.moved ? `${i.column} · written as ${i.status}` : i.status}
                      </span>
                    </button>
                    {i.sessions.length > 0 && rows(i.sessions)}
                    {open && (
                      <div className="wm-item-body">
                        {i.parts && i.plan && (
                          <div className="xs wm-donewhen">
                            <button type="button" className="pj-link" onClick={() => onPlan(i.plan!)}>
                              {i.plan}
                            </button>
                            <span className="muted">
                              {' '}
                              · {i.parts.settled} of {i.parts.total} done or looking done
                            </span>
                          </div>
                        )}
                        {i.decisions.map((id) => byId.get(id)).filter((d): d is StatusDecision => !!d).map((d) => (
                          <DecisionRow key={d.id} d={d} />
                        ))}
                        {!i.decisions.length && !i.sessions.length && !i.parts && <div className="xs muted wm-donewhen">Nobody is on it, and nothing waits on a decision.</div>}
                      </div>
                    )}
                  </div>
                )
              })}
          </div>
        )
      })}
    </section>
  )
}

function OtherPlans({ plans, rows }: { plans: MapPlan[]; rows: (ids: string[]) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState<string | null>(null)
  if (!plans.length) return null
  return (
    <section className="panel wm-others">
      <button type="button" className="wm-others-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className={open ? 'wm-open' : ''} />
        <span className="panel-title">
          Other plans <span className="sub">{plans.length}</span>
        </span>
        <span className="xs muted">nobody is on these now</span>
      </button>
      {open &&
        plans.map((p) => (
          <div key={p.file} className="wm-other">
            <button type="button" className="wm-other-head" aria-expanded={shown === p.file} onClick={() => setShown(shown === p.file ? null : p.file)}>
              <ChevronRight size={13} className={shown === p.file ? 'wm-open' : ''} />
              <span className="truncate grow">{p.title}</span>
              {p.status && <span className="xs muted truncate wm-status">{p.status}</span>}
              <span className="xs muted num wm-nowrap">
                {settled(p)} of {p.tasks.length}
              </span>
            </button>
            {shown === p.file && <Tasks plan={p} rows={rows} />}
          </div>
        ))}
    </section>
  )
}

function Nudge({ map, onSaved }: { map: WorkMap; onSaved: (m: WorkMap) => void }) {
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    try {
      onSaved(await api.post<WorkMap>('/api/projects/workmap/nudge', { root: map.root }))
      toast({ kind: 'success', title: 'Added to CLAUDE.md', body: 'New sessions will name the plan task in each commit.' })
    } catch (e: any) {
      toast({ kind: 'error', title: 'CLAUDE.md was not changed', body: e.message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="wm-nudge small">
      <span className="grow">
        Which task a session is on is a guess. Ask agents to name the task in each commit (<code>Plan: &lt;file&gt; Task &lt;n&gt;</code>) and it is exact.
      </span>
      <Button size="sm" onClick={add} busy={busy}>
        Add to CLAUDE.md
      </Button>
    </div>
  )
}

function Classic({ sessions }: { sessions: Session[] }) {
  return (
    <div className="list">
      {sessions.map((s) => (
        <div key={s.id} className="list-item pj-sess" onClick={() => openSession(s)}>
          <StateDot state={s.running ? s.state : 'ended'} title={s.stateLabel} />
          <div className="grow">
            <div className="truncate">{s.name}</div>
            <div className="xs muted truncate">{[s.running ? s.stateLabel : 'Ended', s.profile || s.account, ago(s.updatedAt)].filter(Boolean).join(' · ')}</div>
          </div>
          <Button size="sm" variant={s.running ? 'default' : 'quiet'}>
            {s.running ? 'Open' : 'Resume'}
          </Button>
        </div>
      ))}
    </div>
  )
}

/** fallback: the project's sessions as the project detail lists them, for a server that has no work map yet. */
export function WorkMapView({ root, fallback, onNewSession }: { root: string; fallback: Session[]; onNewSession: () => void }) {
  const { map, missing, setMap } = useWorkMap(root)
  const all = useStore((s) => s.status?.sessions)
  const [pinning, setPinning] = useState<WorkSession | null>(null)
  const [detail, setDetail] = useState(false)
  const byId = useMemo(() => new Map((all || []).map((s) => [s.id, s])), [all])
  const wsById = useMemo(() => new Map((map?.sessions || []).map((s) => [s.id, s])), [map])

  const rows = (ids: string[]) => {
    const list = ids
      .map((id) => wsById.get(id))
      .filter((x): x is WorkSession => !!x)
      .sort((a, b) => {
        const sa = byId.get(a.id)
        const sb = byId.get(b.id)
        return ORDER[a.live && sa ? sa.state : 'ended'] - ORDER[b.live && sb ? sb.state : 'ended'] || (Date.parse(sb?.updatedAt || '') || 0) - (Date.parse(sa?.updatedAt || '') || 0)
      })
    return (
      <div className="wm-agents">
        {list.map((ws) => (
          <AgentRow key={ws.id} ws={ws} s={byId.get(ws.id)} root={root} onPin={setPinning} />
        ))}
      </div>
    )
  }

  const running = map ? map.sessions.filter((s) => s.live).length : fallback.filter((s) => s.running).length
  const head = (
    <header className="wm-head">
      <h3 className="panel-title">
        Working here <span className="sub">{running ? `${running} running` : ''}</span>
      </h3>
      {map?.pending && (
        <span className="xs muted row" style={{ gap: 6 }}>
          <Spinner size={12} /> Reading transcripts…
        </span>
      )}
      <span className="spacer" />
      <Button size="sm" variant="quiet" icon={<Plus size={14} />} onClick={onNewSession}>
        New session
      </Button>
    </header>
  )
  const nobody = (
    <div className="pj-quiet-empty">
      No recent sessions here.{' '}
      <button type="button" className="pj-link" onClick={onNewSession}>
        Start one
      </button>
    </div>
  )

  if (missing || !map) {
    return (
      <section className="panel wm-classic">
        {head}
        {!missing && !map ? (
          <div className="pj-quiet-empty">
            <Spinner size={14} /> Reading the plans…
          </div>
        ) : fallback.length ? (
          <Classic sessions={fallback} />
        ) : (
          nobody
        )}
      </section>
    )
  }

  const active = map.plans.filter((p) => p.active)
  const others = map.plans.filter((p) => !p.active)
  const status = map.status && (map.status.groups.length || map.status.problems.length) ? map.status : null
  const documents = (
    <>
      {(map.roadmaps || []).map((r) => (
        <Roadmap key={r.file} road={r} rows={rows} />
      ))}
      {active.map((p) => (
        <PlanPanel key={p.file} plan={p} rows={rows} />
      ))}
    </>
  )
  const guessed = map.sessions.some((s) => s.link && !s.pinned && (s.link.task ? s.link.taskConfidence : s.link.confidence) === 'likely')
  return (
    <div className="col wm" style={{ gap: 16, minWidth: 0 }}>
      <section className="panel wm-top">
        {head}
        <Overlaps root={root} />
        {!map.sessions.length && nobody}
        {map.nudge && active.length > 0 && guessed && <Nudge map={map} onSaved={setMap} />}
      </section>
      {status && <StatusPanel status={status} rows={rows} onPlan={() => setDetail(true)} />}
      {!status && documents}
      {map.unplanned.length > 0 && (
        <section className="panel wm-unplanned">
          <header className="panel-head">
            <h3 className="panel-title">
              Not on a plan <span className="sub">{map.unplanned.reduce((n, g) => n + g.sessions.length, 0)}</span>
            </h3>
          </header>
          {map.unplanned.map((g) => (
            <div key={g.key} className="wm-group" data-group={g.title}>
              {(g.title || g.label) && (
                <div className="wm-group-head">
                  {g.title && <span className={`chip ${g.kind === 'ticket' ? 'accent' : ''}`}>{g.title}</span>}
                  {g.label && (
                    <span className="xs muted truncate" title={g.label}>
                      {g.label}
                    </span>
                  )}
                </div>
              )}
              {rows(g.sessions)}
            </div>
          ))}
        </section>
      )}
      {status && (active.length > 0 || (map.roadmaps || []).length > 0) && (
        <>
          <button type="button" className="panel wm-others-head wm-detail-head" aria-expanded={detail} onClick={() => setDetail(!detail)} data-detail>
            <ChevronRight size={14} className={detail ? 'wm-open' : ''} />
            <span className="panel-title">Plan documents and criteria</span>
            <span className="spacer" />
            <span className="xs muted">what git shows, by week and by spec</span>
          </button>
          {detail && documents}
        </>
      )}
      <OtherPlans plans={others} rows={rows} />
      <Notes root={root} />
      {pinning && <PinDialog ws={pinning} name={byId.get(pinning.id)?.name || 'this session'} map={map} onClose={() => setPinning(null)} onSaved={setMap} />}
    </div>
  )
}
