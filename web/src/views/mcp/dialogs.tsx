// Remove and copy dialogs for MCP servers.
import { useState } from 'react'
import { Check } from 'lucide-react'
import { Button, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { toast } from '../../lib/store'
import { type Location, type OpResponse, type ServerDef, sameDef, shortRoot, summarize } from './shared'

function Picks({ options, picked, setPicked, disabled = [], notes = {} }: { options: string[]; picked: string[]; setPicked: (p: string[]) => void; disabled?: string[]; notes?: Record<string, string> }) {
  return (
    <div className="mcp-account-picks">
      {options.map((n) => {
        const off = disabled.includes(n)
        const on = picked.includes(n)
        return (
          <button
            key={n}
            type="button"
            className="mcp-pick"
            aria-pressed={on}
            disabled={off}
            onClick={() => setPicked(on ? picked.filter((x) => x !== n) : [...picked, n])}
            title={notes[n]}
          >
            <span className="mcp-check">{on && <Check size={12} />}</span>
            {n}
            {notes[n] && <span className="xs muted">{notes[n]}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function RemoveDialog({ loc, home, onClose, onDone }: { loc: Location; home: string; onClose: () => void; onDone: () => void }) {
  const [picked, setPicked] = useState<string[]>(loc.accounts)
  const [busy, setBusy] = useState(false)
  const multi = loc.scope !== 'project' && loc.accounts.length > 1
  const label =
    loc.scope === 'project'
      ? 'Remove from .mcp.json'
      : picked.length === 1
        ? `Remove from ${picked[0]}`
        : `Remove from ${picked.length} accounts`

  async function go() {
    setBusy(true)
    try {
      const r = await api.post<OpResponse>('/api/mcp/remove', {
        scope: loc.scope,
        name: loc.name,
        root: loc.root,
        accounts: loc.scope === 'project' ? undefined : picked,
      })
      toast(summarize(r, 'Removed'), r.ok ? 4000 : 9000)
      onDone()
      onClose()
    } catch (e: any) {
      toast({ kind: 'error', title: "Couldn't remove", body: e.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Remove ${loc.name}?`}
      sub={
        loc.scope === 'user'
          ? 'Sessions already running keep it until they restart.'
          : loc.scope === 'local'
            ? `Local to ${shortRoot(loc.root, home)}.`
            : `Shared through ${shortRoot(loc.root, home)}/.mcp.json, so this affects everyone using the project.`
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" busy={busy} disabled={loc.scope !== 'project' && !picked.length} onClick={go} autoFocus>
            {label}
          </Button>
        </>
      }
    >
      {multi && (
        <div className="col">
          <span className="small muted">Choose the accounts to remove it from.</span>
          <Picks options={loc.accounts} picked={picked} setPicked={setPicked} />
        </div>
      )}
    </Modal>
  )
}

export function CopyDialog({
  name,
  defs,
  accounts,
  onClose,
  onDone,
}: {
  name: string
  defs: Record<string, ServerDef>
  accounts: string[]
  onClose: () => void
  onDone: () => void
}) {
  const sources = Object.keys(defs)
  const [from, setFrom] = useState(sources[0])
  const others = accounts.filter((a) => a !== from)
  const same = others.filter((a) => defs[a] && sameDef(defs[a], defs[from]))
  const differs = others.filter((a) => defs[a] && !sameDef(defs[a], defs[from]))
  const [picked, setPicked] = useState<string[]>(others.filter((a) => !defs[a]))
  const [busy, setBusy] = useState(false)
  const notes: Record<string, string> = {}
  for (const a of same) notes[a] = 'already the same'
  for (const a of differs) notes[a] = 'will be replaced'
  const targets = picked.filter((a) => !same.includes(a) && a !== from)

  async function go() {
    setBusy(true)
    try {
      const r = await api.post<OpResponse>('/api/mcp/copy', { name, from, to: targets, overwrite: targets.some((a) => differs.includes(a)) })
      toast(summarize(r, 'Copied'), r.ok ? 4000 : 9000)
      onDone()
      onClose()
    } catch (e: any) {
      toast({ kind: 'error', title: "Couldn't copy", body: e.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Copy ${name} to other accounts`}
      sub="Adds the same user-scope definition, secrets included, to each account you choose."
      onClose={onClose}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!targets.length} onClick={go}>
            {targets.length === 1 ? `Copy to ${targets[0]}` : targets.length ? `Copy to ${targets.length} accounts` : 'Copy'}
          </Button>
        </>
      }
    >
      {sources.length > 1 && (
        <div className="field">
          <span className="field-label">Copy from</span>
          <select
            className="select"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value)
              setPicked(accounts.filter((a) => a !== e.target.value && !defs[a]))
            }}
          >
            {sources.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <span className="field-label">To</span>
        {others.length ? (
          <Picks options={others} picked={picked} setPicked={setPicked} disabled={same} notes={notes} />
        ) : (
          <span className="small muted">There are no other accounts.</span>
        )}
      </div>
    </Modal>
  )
}
