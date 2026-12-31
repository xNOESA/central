// A project's work items as a board, when it has a status file: a column
// for each status, a card for each item with the sessions on it. Central
// never writes the project's files, so moving a card starts an agent that
// makes the change in the items file; the card moves when that is merged.
import { useMemo, useState } from 'react'
import { ArrowRight, Play, X } from 'lucide-react'
import { Button, Modal, StateDot } from '../../components/ui'
import { api } from '../../lib/api'
import { plural } from '../../lib/format'
import { navigate } from '../../lib/router'
import { toast, useStore } from '../../lib/store'
import { openSession, type ProjectStatus, type StatusItem } from './shared'

/** Moves asked for and not yet in the items file, by project and item: they outlive a change of tab, not a reload. */
const asked = new Map<string, { to: string; terminal: string }>()

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** What the agent is asked, when a card is moved. */
export function movePrompt(status: ProjectStatus, item: StatusItem, to: string) {
  return [
    `Change the status of work item ${item.id} ("${item.title}") from "${item.status}" to "${to}".`,
    '',
    `The work items are in \`${status.itemsFile}\`. Find the item whose \`${status.fields.id}\` is \`${item.id}\` and set its \`${status.fields.status}\` to "${to}". Change nothing else in that file, and nothing else in the project.`,
    '',
    "Then commit it and get it to the default branch the way this project's instructions say (a branch and a pull request, if that is the rule): the status is read from the default branch, so it counts once it is merged. If the change should not be made, because the work is not in that state or a rule of the project forbids it, don't make it, and say why.",
  ].join('\n')
}

/** What the agent is asked, when one is started on a card. */
export function workPrompt(item: StatusItem) {
  return [`Work on work item ${item.id}: ${item.title}.`, item.plan ? `Its spec or plan is \`${item.plan}\`.` : '', `Work on a branch of your own whose name includes \`${slug(item.id)}\`, in a worktree if other sessions share this checkout. Follow the project's instructions.`].filter(Boolean).join('\n\n')
}

export function StatusBoard({ root, status }: { root: string; status: ProjectStatus }) {
  const sessions = useStore((s) => s.status?.sessions)
  const [group, setGroup] = useState('')
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [move, setMove] = useState<{ item: StatusItem; to: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [, redraw] = useState(0)
  const items = useMemo(() => status.groups.flatMap((g) => g.items), [status])
  const shown = group ? items.filter((i) => i.group === group) : items
  const key = (id: string) => root + '\n' + id
  // A move that has landed is no longer pending.
  for (const i of items) if (asked.get(key(i.id))?.to === i.column) asked.delete(key(i.id))

  const start = async (name: string, prompt: string) => {
    const t = await api.post<{ id: string }>('/api/sessions', { cwd: root, name: name.slice(0, 80), prompt })
    return t.id
  }
  const confirmMove = async () => {
    if (!move) return
    setBusy(true)
    try {
      const id = await start(`${move.item.id} to ${move.to}`, movePrompt(status, move.item, move.to))
      asked.set(key(move.item.id), { to: move.to, terminal: id })
      toast({ kind: 'success', title: `An agent is changing ${move.item.id} to ${move.to}`, body: 'The card moves when the change reaches the default branch.' })
      setMove(null)
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not start the agent', body: e.message })
    }
    setBusy(false)
  }
  const work = async (item: StatusItem) => {
    try {
      navigate(`/terminals/${await start(`${item.id} ${item.title}`, workPrompt(item))}`)
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not start the agent', body: e.message })
    }
  }

  return (
    <>
      {status.groups.length > 1 && (
        <div className="row pj-sb-bar">
          <select className="select" value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Show the items of">
            <option value="">Every group · {items.length}</option>
            {status.groups.map((g) => (
              <option key={g.name} value={g.name}>
                {g.name || '(no group)'} · {g.items.length}
              </option>
            ))}
          </select>
          <span className="xs muted">
            Drag a card to another column to have an agent change its status in {status.itemsFile}.{status.advance ? ` A card moves to ${status.advance.to} by itself once all its criteria are done or look done.` : ''}
          </span>
        </div>
      )}
      <div className="pj-board pj-sb" style={{ gridTemplateColumns: `repeat(${status.columns.length}, minmax(210px, 1fr))` }} data-status-board>
        {status.columns.map((col) => {
          const list = shown.filter((i) => i.column === col)
          return (
            <section
              key={col}
              className={`pj-col ${over === col ? 'over' : ''}`}
              data-column={col}
              onDragOver={(e) => {
                if (!drag) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (over !== col) setOver(col)
              }}
              onDragLeave={(e) => {
                if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver((o) => (o === col ? null : o))
              }}
              onDrop={(e) => {
                e.preventDefault()
                const item = items.find((i) => i.id === (drag || e.dataTransfer.getData('text/plain')))
                setDrag(null)
                setOver(null)
                if (item && item.column !== col) setMove({ item, to: col })
              }}
            >
              <header className="pj-col-head">
                <span className="pj-col-title">{col}</span>
                <span className="xs muted num">{list.length || ''}</span>
              </header>
              <div className="pj-col-body">
                {list.map((i) => {
                  const pending = asked.get(key(i.id))
                  return (
                    <article
                      key={i.id}
                      data-card={i.id}
                      className={`pj-card ${drag === i.id ? 'dragging' : ''} ${i.fraction >= 1 ? 'done' : ''}`}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', i.id)
                        e.dataTransfer.effectAllowed = 'move'
                        setTimeout(() => setDrag(i.id), 0)
                      }}
                      onDragEnd={() => {
                        setDrag(null)
                        setOver(null)
                      }}
                    >
                      <div className="row pj-sb-top">
                        <span className="xs muted num">{i.id}</span>
                        <span className="spacer" />
                        {i.when && <span className="xs muted num">{i.when}</span>}
                      </div>
                      <div className="pj-card-title">{i.title}</div>
                      {(i.status !== col || (!group && i.group)) && <div className="pj-card-notes">{[i.status !== col ? (i.moved ? `Written as ${i.status}` : i.status) : '', !group ? i.group : ''].filter(Boolean).join(' · ')}</div>}
                      {i.sessions.map((id) => {
                        const s = sessions?.find((x) => x.id === id)
                        return s ? (
                          <button key={id} type="button" className="pj-card-session" onClick={() => openSession(s)} title={`Open ${s.name}`}>
                            <StateDot state={s.running ? s.state : 'ended'} />
                            <span className="truncate">
                              {s.name} · {s.running ? s.stateLabel : 'ended'}
                            </span>
                          </button>
                        ) : null
                      })}
                      {i.moved && !pending && (
                        <div className="row pj-sb-pending" data-moved={i.moved}>
                          <span className="xs muted" title={`Central moved this card: all ${i.parts?.total ?? ''} of its criteria are done or look done. ${status.itemsFile} still says "${i.status}".`}>
                            Moved here by its criteria
                          </span>
                          <span className="spacer" />
                          <button type="button" className="pj-link xs" style={{ whiteSpace: 'nowrap' }} onClick={() => setMove({ item: i, to: i.column })} title={`Have an agent write "${i.column}" in ${status.itemsFile}`}>
                            Record it
                          </button>
                        </div>
                      )}
                      {pending && (
                        <div className="row pj-sb-pending" data-pending={pending.to}>
                          <button type="button" className="pj-card-session" onClick={() => navigate(`/terminals/${pending.terminal}`)} title="Open the agent asked to change it">
                            <ArrowRight size={12} />
                            <span className="truncate">{pending.to}: an agent was asked</span>
                          </button>
                          <span className="spacer" />
                          <Button
                            size="sm"
                            variant="quiet"
                            iconOnly
                            icon={<X size={12} />}
                            title="Forget this"
                            aria-label="Forget this"
                            onClick={() => {
                              asked.delete(key(i.id))
                              redraw((n) => n + 1)
                            }}
                          />
                        </div>
                      )}
                      <div className="pj-card-foot">
                        {i.decisions.length > 0 && (
                          <span className="chip warn" title={`Waiting on ${i.decisions.join(', ')}`}>
                            {plural(i.decisions.length, 'decision')}
                          </span>
                        )}
                        <span className="spacer" />
                        {i.fraction < 1 && (
                          <Button size="sm" variant="quiet" className="pj-card-start" icon={<Play size={12} />} title="Start an agent on this" onClick={() => work(i)}>
                            Start
                          </Button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
      {move && (
        <Modal
          title={`Change ${move.item.id} to ${move.to}?`}
          sub={`Central does not edit the project's files. An agent will be started to make this change in ${status.itemsFile}; the card moves when it is merged.`}
          onClose={() => !busy && setMove(null)}
          footer={
            <>
              <span className="spacer" />
              <Button onClick={() => setMove(null)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="primary" icon={<Play size={14} />} busy={busy} onClick={confirmMove} data-confirm-move>
                Start the agent
              </Button>
            </>
          }
        >
          <div className="xs muted" style={{ marginBottom: 6 }}>
            What it will be asked
          </div>
          <pre className="pj-sb-prompt">{movePrompt(status, move.item, move.to)}</pre>
        </Modal>
      )}
    </>
  )
}
