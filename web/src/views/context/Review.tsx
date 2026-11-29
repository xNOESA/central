// Suggestions for the context in view: what to trim, move, remove, fix or add,
// what sessions here really start with, and a way to hand it all to Claude.
import { useCallback, useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react'
import { api, q } from '../../lib/api'
import { tokens as fmtTokens } from '../../lib/format'
import { setState, toast } from '../../lib/store'
import { Sparkline } from '../../components/Sparkline'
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
interface Repeated {
  text: string
  sessions: number
  examples: string[]
}
interface ReviewData {
  scope: 'global' | 'project'
  root: string | null
  alwaysTokens: number
  measured: Measured
  findings: Finding[]
  trend: { at: number; tokens: number }[]
  permissions: { rule: string; approvals: number; sessions: number }[]
  prompts: { approved: number; unrulable: number }
  repeated: Repeated[]
  settingsFile: string
  instructionsFile: string
  prompt: string
}

interface FileRead {
  exists: boolean
  content: string
  mtime: number | null
}

/** Change a context file through Central's careful save (backup, conflict check). */
async function changeFile(path: string, root: string | null, change: (content: string, exists: boolean) => string) {
  const f = await api.get<FileRead>('/api/context/file' + q({ path, root }))
  await api.put('/api/context/file', { path, root, content: change(f.content, f.exists), mtime: f.exists ? f.mtime : null })
}

function short(path: string) {
  return path.replace(/^\/Users\/[^/]+/, '~')
}

function Permissions({ data, root, onDone }: { data: ReviewData; root: string | null; onDone: () => void }) {
  const [busy, setBusy] = useState('')
  const allow = async (rule: string) => {
    if (!confirm(`Allow ${rule} without asking?\n\nIt is added to ${short(data.settingsFile)}.`)) return
    setBusy(rule)
    try {
      await changeFile(data.settingsFile, root, (content) => {
        let o: any = {}
        try {
          o = content.trim() ? JSON.parse(content) : {}
        } catch {
          throw new Error(`${short(data.settingsFile)} isn’t valid JSON; fix it in the editor first.`)
        }
        o.permissions = o.permissions || {}
        const list: string[] = Array.isArray(o.permissions.allow) ? o.permissions.allow : []
        if (!list.includes(rule)) list.push(rule)
        o.permissions.allow = list
        return JSON.stringify(o, null, 2) + '\n'
      })
      toast({ kind: 'success', title: 'Allowed', body: `${rule} in ${short(data.settingsFile)}` })
      onDone()
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not add the rule', body: e.message })
    } finally {
      setBusy('')
    }
  }
  if (!data.permissions.length) {
    if (!data.prompts.approved) return null
    return (
      <li className="rv-row">
        <span className="chip">Prompts</span>
        <div className="rv-body">
          <div className="rv-row-title">No permission rules to suggest</div>
          <div className="muted small">
            Of the {data.prompts.approved} permission prompts you approved in these sessions, {data.prompts.unrulable === data.prompts.approved ? 'all' : data.prompts.unrulable} were safety checks or
            reached outside the project, which allow rules can’t skip{data.prompts.unrulable < data.prompts.approved ? '; the others came up only once' : ''}.
          </div>
        </div>
      </li>
    )
  }
  return (
    <li className="rv-row">
      <span className="chip accent">Allow</span>
      <div className="rv-body">
        <div className="rv-row-title">Prompts you keep approving</div>
        <div className="muted small">Allowing a command saves the prompt next time. Rules go to {short(data.settingsFile)}; risky commands (rm, push, sudo…) are never suggested.</div>
        <div className="rv-rules">
          {data.permissions.map((p) => (
            <div key={p.rule} className="rv-rule">
              <span className="mono small truncate" title={p.rule}>
                {p.rule}
              </span>
              <span className="muted xs">
                {p.approvals}× in {p.sessions} {p.sessions === 1 ? 'session' : 'sessions'}
              </span>
              <Button size="sm" variant="quiet" icon={<ShieldCheck size={13} />} disabled={busy === p.rule} onClick={() => allow(p.rule)}>
                Allow
              </Button>
            </div>
          ))}
        </div>
      </div>
    </li>
  )
}

function RepeatedRow({ r, data, root, onDone }: { r: Repeated; data: ReviewData; root: string | null; onDone: () => void }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(r.text)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const line = text.trim()
    if (!line) return
    setBusy(true)
    try {
      await changeFile(data.instructionsFile, root, (content, exists) => (exists && content.trim() ? `${content.trimEnd()}\n\n- ${line}\n` : `- ${line}\n`))
      toast({ kind: 'success', title: 'Added', body: `To ${short(data.instructionsFile)}` })
      setEditing(false)
      onDone()
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not add it', body: e.message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rv-said">
      {editing ? (
        <div className="rv-said-edit">
          <input className="input" value={text} onChange={(e) => setText(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Enter' && save()} aria-label="Instruction to add" />
          <Button size="sm" variant="primary" icon={<Check size={13} />} disabled={busy} onClick={save}>
            Add
          </Button>
          <Button size="sm" variant="quiet" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <>
          <span className="rv-quote" title={r.examples.join('\n')}>
            “{r.text}”
          </span>
          <span className="muted xs">{r.sessions} sessions</span>
          <Button size="sm" variant="quiet" onClick={() => setEditing(true)} title={`Add it as a line in ${short(data.instructionsFile)}; you can reword it first`}>
            Add to {data.instructionsFile.split('/').pop()}
          </Button>
          <Button
            size="sm"
            variant="quiet"
            iconOnly
            icon={<Copy size={13} />}
            aria-label="Copy"
            title="Copy"
            onClick={() => navigator.clipboard?.writeText(r.text).then(() => toast({ kind: 'success', title: 'Copied' }))}
          />
        </>
      )}
    </div>
  )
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
  if (data?.repeated.length) counts.set('add', (counts.get('add') || 0) + 1)
  const where = root ? 'here' : 'across projects'

  return (
    <section className="panel rv" aria-label="Context suggestions">
      <header className="rv-head">
        <button className="rv-toggle" onClick={toggle} aria-expanded={open}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span className="rv-title">Suggestions</span>
          {busy && !data && <Spinner />}
          {data && !data.findings.length && !data.permissions.length && !data.repeated.length && <span className="muted small">Nothing to change</span>}
          {[...counts].map(([a, n]) => (
            <span key={a} className={`chip ${TONE[a]}`}>
              {LABEL[a]} {n}
            </span>
          ))}
          {data && data.permissions.length > 0 && <span className="chip accent">Allow {data.permissions.length}</span>}
        </button>
        {m && m.sessions > 0 && (
          <span
            className="rv-measured muted small"
            title={`From the usage on the first reply of each of the last ${m.sessions} sessions ${where}: ${fmtTokens(m.startMin || 0)} to ${fmtTokens(m.startMax || 0)}. Typical peak ${fmtTokens(m.peakMedian || 0)}; ${m.compacted} compacted.`}
          >
            Sessions {where} start at ~{fmtTokens(m.startMedian || 0)} tokens · {fmtTokens(data!.alwaysTokens)} from these files
          </span>
        )}
        {data && data.trend.length > 2 && (
          <Sparkline points={data.trend.map((t) => ({ at: t.at, value: t.tokens }))} format={(v) => `${fmtTokens(v)} at start`} label="Tokens at the start of each session" />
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
      {open && data && (data.findings.length > 0 || data.permissions.length > 0 || data.repeated.length > 0 || data.prompts.approved > 0) && (
        <ul className="rv-list">
          {data.repeated.length > 0 && (
            <li className="rv-row">
              <span className="chip accent">Add</span>
              <div className="rv-body">
                <div className="rv-row-title">Things you keep telling Claude</div>
                <div className="muted small">Said in more than one session. If they still hold, a line in {short(data.instructionsFile)} says it once for every session.</div>
                {data.repeated.map((r) => (
                  <RepeatedRow key={r.text} r={r} data={data} root={root} onDone={load} />
                ))}
              </div>
            </li>
          )}
          <Permissions data={data} root={root} onDone={load} />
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
      {open && data && !data.findings.length && !data.permissions.length && !data.repeated.length && !data.prompts.approved && (
        <p className="muted small rv-empty">
          No oversized, duplicated, broken or unused context found{m?.sessions ? ` in the last ${m.sessions} sessions` : ''}. Review with Claude for a judgment on the content itself.
        </p>
      )}
    </section>
  )
}
