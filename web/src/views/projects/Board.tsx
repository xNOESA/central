// A small kanban per project, owned by Central. Drag cards between columns
// (native HTML5 drag and drop); every change is saved right away.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, Plus, Trash2 } from 'lucide-react'
import { Button, Confirm, Field, Modal, Spinner, StateDot } from '../../components/ui'
import { api } from '../../lib/api'
import { ago } from '../../lib/format'
import { navigate } from '../../lib/router'
import { toast, useStore } from '../../lib/store'
import { COLUMNS, linkCardToSession, openSession, type Board, type Card, type Column } from './shared'
import { StatusBoard } from './StatusBoard'
import { useWorkMap } from './WorkMap'

const enc = encodeURIComponent

function sorted(cards: Card[], col: Column) {
  return cards.filter((c) => c.column === col).sort((a, b) => a.order - b.order)
}

/** Put a card in a column at an index and renumber that column (and the one it left). */
function place(cards: Card[], id: string, col: Column, index: number): Card[] {
  const card = cards.find((c) => c.id === id)
  if (!card) return cards
  const others = cards.filter((c) => c.id !== id)
  const target = sorted(others, col)
  const i = Math.max(0, Math.min(index, target.length))
  const moved = { ...card, column: col }
  target.splice(i, 0, moved)
  const renumbered = new Map<string, number>()
  target.forEach((c, n) => renumbered.set(c.id, n))
  if (card.column !== col) sorted(others, card.column).forEach((c, n) => renumbered.set(c.id, n))
  return [...others.filter((c) => c.column !== col), ...target].map((c) => (renumbered.has(c.id) ? { ...c, order: renumbered.get(c.id)! } : c))
}

export async function startAgent(root: string, card: Card, save: (fn: (cards: Card[]) => Card[]) => Promise<void>) {
  try {
    const prompt = card.notes.trim() ? `${card.title}\n\n${card.notes}` : card.title
    const t = await api.post<{ id: string }>('/api/sessions', { cwd: root, name: card.title.slice(0, 80), prompt })
    await save((cards) => {
      const moved = card.column === 'doing' ? cards : place(cards, card.id, 'doing', 0)
      return moved.map((c) => (c.id === card.id ? { ...c, sessionId: undefined } : c))
    })
    linkCardToSession(root, card.id, t.id)
    navigate(`/terminals/${t.id}`)
  } catch (e: any) {
    toast({ kind: 'error', title: 'Could not start the agent', body: e.message })
  }
}

function CardEditor({
  card,
  onSave,
  onDelete,
  onStart,
  onClose,
}: {
  card: Partial<Card> & { column: Column }
  onSave: (c: { title: string; notes: string; column: Column }) => void
  onDelete?: () => void
  onStart?: (v: { title: string; notes: string }) => void
  onClose: () => void
}) {
  const [title, setTitle] = useState(card.title || '')
  const [notes, setNotes] = useState(card.notes || '')
  const [column, setColumn] = useState<Column>(card.column)
  const [confirm, setConfirm] = useState(false)
  const isNew = !card.id
  const submit = () => title.trim() && onSave({ title: title.trim(), notes, column })
  return (
    <Modal
      title={isNew ? 'New card' : 'Edit card'}
      onClose={onClose}
      footer={
        <>
          {!isNew && onDelete && (
            <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => setConfirm(true)}>
              Delete
            </Button>
          )}
          <span className="spacer" />
          {!isNew && onStart && (
            <Button icon={<Play size={14} />} onClick={() => onStart({ title: title.trim(), notes })} disabled={!title.trim()}>
              Start an agent on this
            </Button>
          )}
          <Button variant="primary" onClick={submit} disabled={!title.trim()}>
            {isNew ? 'Add card' : 'Save'}
          </Button>
        </>
      }
    >
      <Field label="Title">
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What needs doing?"
          maxLength={500}
          onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey || !notes) && submit()}
        />
      </Field>
      <Field label="Notes" hint="Context for you, and for the agent if you start one: the title and notes become its first prompt.">
        <textarea className="textarea" rows={6} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Details, links, acceptance criteria…" />
      </Field>
      <Field label="Column">
        <select className="select" value={column} onChange={(e) => setColumn(e.target.value as Column)}>
          {COLUMNS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {confirm && (
        <Confirm
          title="Delete this card?"
          body={`“${card.title}” will be removed from the board.`}
          confirm="Delete"
          danger
          onDone={(ok) => {
            setConfirm(false)
            if (ok) onDelete?.()
          }}
        />
      )}
    </Modal>
  )
}

/** The project's work items when it has a status file, with the hand-made cards one click away; else the hand-made cards. */
export function BoardView({ root, onChange }: { root: string; onChange?: () => void }) {
  const { map } = useWorkMap(root)
  const [own, setOwn] = useState(false)
  const status = map?.status?.columns?.length && map.status.groups.length ? map.status : null
  if (!status) return <CardBoard root={root} onChange={onChange} />
  return (
    <div className="col" style={{ gap: 12, minWidth: 0 }}>
      <div className="tabs pj-sb-tabs" role="tablist">
        <button type="button" role="tab" className="tab" aria-selected={!own} onClick={() => setOwn(false)}>
          Work items
        </button>
        <button type="button" role="tab" className="tab" aria-selected={own} onClick={() => setOwn(true)}>
          Your cards
        </button>
      </div>
      {own ? <CardBoard root={root} onChange={onChange} /> : <StatusBoard root={root} status={status} />}
    </div>
  )
}

function CardBoard({ root, onChange }: { root: string; onChange?: () => void }) {
  const [cards, setCards] = useState<Card[] | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<(Partial<Card> & { column: Column }) | null>(null)
  const [drag, setDrag] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ col: Column; index: number } | null>(null)
  const sessions = useStore((s) => s.status?.sessions)
  const latest = useRef<Card[]>([])
  const chain = useRef<Promise<void>>(Promise.resolve())

  const load = useCallback(async () => {
    try {
      const b = await api.get<Board>(`/api/projects/board?root=${enc(root)}`)
      latest.current = b.cards
      setCards(b.cards)
      setError('')
    } catch (e: any) {
      setError(e.message)
    }
  }, [root])

  useEffect(() => {
    load()
  }, [load])

  /** Apply a change locally, then save the whole board; saves run in order. */
  const save = useCallback(
    (fn: (cards: Card[]) => Card[]) => {
      const next = fn(latest.current)
      latest.current = next
      setCards(next)
      const p = chain.current.then(async () => {
        try {
          const b = await api.put<Board>('/api/projects/board', { root, cards: latest.current })
          // Only adopt the server copy if nothing changed meanwhile.
          if (latest.current === next) {
            latest.current = b.cards
            setCards(b.cards)
          }
          onChange?.()
        } catch (e: any) {
          toast({ kind: 'error', title: 'The board was not saved', body: e.message })
          load()
        }
      })
      chain.current = p
      return p
    },
    [root, load, onChange],
  )

  if (error && !cards) return <div className="empty">{error}</div>
  if (!cards) {
    return (
      <div className="empty">
        <Spinner />
      </div>
    )
  }

  const addCard = (col: Column, title: string, notes: string) => {
    const now = new Date().toISOString()
    const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    save((cs) => [...cs.map((c) => (c.column === col ? { ...c, order: c.order + 1 } : c)), { id, title, notes, column: col, order: 0, createdAt: now, updatedAt: now }])
  }

  const onDragOverCol = (e: React.DragEvent, col: Column) => {
    if (!drag) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const body = e.currentTarget as HTMLElement
    const tiles = [...body.querySelectorAll<HTMLElement>('[data-card]')].filter((t) => t.dataset.card !== drag)
    let index = tiles.length
    for (let i = 0; i < tiles.length; i++) {
      const r = tiles[i].getBoundingClientRect()
      if (e.clientY < r.top + r.height / 2) {
        index = i
        break
      }
    }
    if (!drop || drop.col !== col || drop.index !== index) setDrop({ col, index })
  }

  const onDrop = (e: React.DragEvent, col: Column) => {
    e.preventDefault()
    const id = drag || e.dataTransfer.getData('text/plain')
    const index = drop?.col === col ? drop.index : sorted(latest.current, col).length
    setDrag(null)
    setDrop(null)
    if (id) save((cs) => place(cs, id, col, index))
  }

  return (
    <div className="pj-board">
      {COLUMNS.map((col) => {
        const list = sorted(cards, col.id)
        const visible = list.filter((c) => c.id !== drag)
        return (
          <section
            key={col.id}
            className={`pj-col ${drop?.col === col.id ? 'over' : ''}`}
            onDragOver={(e) => onDragOverCol(e, col.id)}
            onDragLeave={(e) => {
              if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDrop((d) => (d?.col === col.id ? null : d))
            }}
            onDrop={(e) => onDrop(e, col.id)}
          >
            <header className="pj-col-head">
              <span className="pj-col-title">{col.label}</span>
              <span className="xs muted num">{list.length || ''}</span>
              <span className="spacer" />
              <Button size="sm" variant="quiet" iconOnly icon={<Plus size={14} />} title={`Add to ${col.label.toLowerCase()}`} aria-label={`Add to ${col.label}`} onClick={() => setEditing({ column: col.id })} />
            </header>
            <div className="pj-col-body">
              {list.map((card) => {
                const s = card.sessionId ? sessions?.find((x) => x.id === card.sessionId) : undefined
                const idx = visible.indexOf(card)
                return (
                  <div key={card.id} style={{ display: 'contents' }}>
                    {drop?.col === col.id && drop.index === idx && drag && <div className="pj-drop-line" />}
                    <article
                      data-card={card.id}
                      className={`pj-card ${drag === card.id ? 'dragging' : ''} ${col.id === 'done' ? 'done' : ''}`}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', card.id)
                        e.dataTransfer.effectAllowed = 'move'
                        // Let the browser snapshot the tile before it fades.
                        setTimeout(() => setDrag(card.id), 0)
                      }}
                      onDragEnd={() => {
                        setDrag(null)
                        setDrop(null)
                      }}
                      onClick={() => setEditing(card)}
                      tabIndex={0}
                      onKeyDown={(e) => e.key === 'Enter' && setEditing(card)}
                    >
                      <div className="pj-card-title">{card.title}</div>
                      {card.notes.trim() && <div className="pj-card-notes">{card.notes.trim()}</div>}
                      <div className="pj-card-foot">
                        {s ? (
                          <button
                            type="button"
                            className="pj-card-session"
                            onClick={(e) => {
                              e.stopPropagation()
                              openSession(s)
                            }}
                            title={`Open ${s.name}`}
                          >
                            <StateDot state={s.running ? s.state : 'ended'} />
                            <span className="truncate">{s.running ? s.stateLabel : 'Session ended'}</span>
                          </button>
                        ) : (
                          <span className="xs muted">{ago(card.updatedAt)}</span>
                        )}
                        <span className="spacer" />
                        {col.id !== 'done' && (
                          <Button
                            size="sm"
                            variant="quiet"
                            className="pj-card-start"
                            icon={<Play size={12} />}
                            title="Start an agent on this"
                            onClick={(e) => {
                              e.stopPropagation()
                              startAgent(root, card, save)
                            }}
                          >
                            Start
                          </Button>
                        )}
                      </div>
                    </article>
                  </div>
                )
              })}
              {drop?.col === col.id && drop.index >= visible.length && drag && <div className="pj-drop-line" />}
              {list.length === 0 && !drag && (
                <button type="button" className="pj-col-empty" onClick={() => setEditing({ column: col.id })}>
                  {col.empty}
                  <span>Add a card</span>
                </button>
              )}
            </div>
          </section>
        )
      })}
      {editing && (
        <CardEditor
          card={editing}
          onClose={() => setEditing(null)}
          onSave={({ title, notes, column }) => {
            if (!editing.id) addCard(column, title, notes)
            else {
              const id = editing.id
              save((cs) => {
                const updated = cs.map((c) => (c.id === id ? { ...c, title, notes } : c))
                return column !== editing.column ? place(updated, id, column, 0) : updated
              })
            }
            setEditing(null)
          }}
          onDelete={editing.id ? () => (save((cs) => cs.filter((c) => c.id !== editing.id)), setEditing(null)) : undefined}
          onStart={
            editing.id
              ? ({ title, notes }) => {
                  const id = editing.id
                  const c = latest.current.find((x) => x.id === id)
                  setEditing(null)
                  if (!c) return
                  if (c.title !== title || c.notes !== notes) save((cs) => cs.map((x) => (x.id === id ? { ...x, title, notes } : x)))
                  startAgent(root, { ...c, title, notes }, save)
                }
              : undefined
          }
        />
      )}
    </div>
  )
}
