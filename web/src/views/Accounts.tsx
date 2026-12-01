import { useState } from 'react'
import { LogIn, Plus, RefreshCw, Trash2, Users } from 'lucide-react'
import { Button, Confirm, Empty, Field, Meter, Modal, Panel, StateDot } from '../components/ui'
import { api } from '../lib/api'
import { ago, shortPath } from '../lib/format'
import { navigate } from '../lib/router'
import { toast, useStore } from '../lib/store'
import type { Account, Agent, TermInfo } from '../lib/types'

function AddAccount({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Agent>('claude')
  const [busy, setBusy] = useState(false)
  const valid = /^[a-z0-9][a-z0-9_-]{0,30}$/.test(name)
  const go = async () => {
    setBusy(true)
    try {
      const t = await api.post<TermInfo>('/api/accounts', { name, kind })
      onClose()
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ title: 'Could not add the account', body: e.message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Add an account"
      sub={
        kind === 'codex'
          ? "cs creates a Codex home folder for it, linked to your shared Codex sessions in ~/.codex, then opens Codex's sign-in in a terminal."
          : "cs creates a config folder for it, linked to your shared history, then opens Claude's sign-in in a terminal."
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid} busy={busy} onClick={go}>
            Add and sign in
          </Button>
        </>
      }
    >
      <Field label="Signs in to">
        <div className="row" style={{ gap: 8 }}>
          <Button variant={kind === 'claude' ? 'primary' : 'quiet'} size="sm" onClick={() => setKind('claude')}>
            Claude
          </Button>
          <Button variant={kind === 'codex' ? 'primary' : 'quiet'} size="sm" onClick={() => setKind('codex')}>
            OpenAI Codex
          </Button>
        </div>
      </Field>
      <Field label="Name" hint="The short name you'll pick it by, e.g. work or personal. Lower-case letters, numbers, - and _.">
        <input className="input" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} onKeyDown={(e) => e.key === 'Enter' && valid && go()} />
      </Field>
    </Modal>
  )
}

function AccountBlock({ a }: { a: Account }) {
  const sessions = useStore((s) => s.status?.sessions.filter((x) => x.running && x.profile === a.name)) || []
  const [removing, setRemoving] = useState(false)
  const signIn = async () => {
    const t = await api.post<TermInfo>(`/api/accounts/${a.name}/login`)
    navigate(`/terminals/${t.id}`)
  }
  const remove = async (ok: boolean) => {
    setRemoving(false)
    if (!ok) return
    const t = await api.del<TermInfo>(`/api/accounts/${a.name}`)
    navigate(`/terminals/${t.id}`)
  }
  return (
    <Panel
      title={
        <>
          {a.name}
          {a.kind === 'codex' && <span className="chip">Codex</span>}
          {a.plan && <span className="chip lavender">{a.plan}</span>}
          {a.signedIn === false && <span className="chip rose">signed out</span>}
        </>
      }
      sub={a.email}
      actions={
        <>
          <Button size="sm" variant="quiet" icon={<LogIn size={13} />} onClick={signIn}>
            Sign in again
          </Button>
          {a.name !== 'default' && <Button size="sm" variant="quiet" iconOnly icon={<Trash2 size={13} />} onClick={() => setRemoving(true)} aria-label={`Remove ${a.name}`} />}
        </>
      }
    >
      <div className="xs muted" style={{ marginBottom: 12 }}>
        {a.org && <span>{a.org} · </span>}
        <span className="mono">{shortPath(a.configDir)}</span>
        {a.seen && <span> · usage read {a.seen}</span>}
      </div>
      {a.note && <p className="small muted">{a.note}</p>}
      <div className="col" style={{ gap: 10 }}>
        {a.bars.map((b) => (
          <div key={b.label} style={{ display: 'grid', gridTemplateColumns: '64px 1fr 48px', gap: 12, alignItems: 'center' }}>
            <span className="small" style={{ color: 'var(--ink-2)' }}>
              {b.label === '$$' ? 'Extra' : b.label === '5h' ? '5 hours' : b.label === '7d' ? 'Week' : b.label}
            </span>
            <div>
              <Meter pct={b.pct} level={b.level} />
              {b.detail && <div className="xs muted" style={{ marginTop: 4 }}>{b.detail}</div>}
            </div>
            <span className="small num" style={{ textAlign: 'right' }}>
              {b.detail === 'reset' ? '—' : `${Math.round(b.pct)}%`}
            </span>
          </div>
        ))}
        {a.bars.length === 0 && <p className="small muted">No usage reading yet.</p>}
      </div>
      {a.byModel.length > 0 && (
        <div className="col" style={{ gap: 4, marginTop: 14 }}>
          {a.byModel.map((m) => (
            <div key={m.label} className="xs" style={{ color: 'var(--ink-2)' }}>
              <span className="muted">Models, {m.label === '5h' ? 'last 5 hours' : 'last 7 days'}: </span>
              {m.text}
            </div>
          ))}
        </div>
      )}
      {sessions.length > 0 && (
        <div className="col" style={{ gap: 2, marginTop: 14, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
          {sessions.map((s) => (
            <a key={s.id} href={`#/sessions/${s.id}`} className="row small" style={{ color: 'var(--ink)', padding: '4px 0' }}>
              <StateDot state={s.state} /> {s.name} <span className="muted xs">{s.project}</span>
            </a>
          ))}
        </div>
      )}
      {removing && (
        <Confirm
          title={`Remove ${a.name}?`}
          body={`cs signs it out and deletes its config folder. Your shared history in ${a.kind === 'codex' ? '~/.codex' : '~/.claude'} is untouched.`}
          confirm="Remove account"
          danger
          onDone={remove}
        />
      )}
    </Panel>
  )
}

export default function AccountsView() {
  const status = useStore((s) => s.status)
  const [adding, setAdding] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const accounts = status?.accounts || []

  const refresh = async () => {
    setRefreshing(true)
    try {
      await api.post('/api/status/refresh', { usage: true })
      toast({ title: 'Usage updated', kind: 'success' })
    } catch (e: any) {
      toast({ title: 'Could not refresh usage', body: e.message, kind: 'error' })
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="view">
      <div className="view-narrow">
        <div className="view-head">
          <div>
            <h1 className="view-title">Accounts</h1>
            <p className="view-sub">
              Claude and Codex accounts cs can run sessions under.{' '}
              {status?.usageAt ? `Usage read ${ago(status.usageAt)}.` : ''}
            </p>
          </div>
          <div className="row">
            <Button icon={<RefreshCw size={14} className={refreshing || status?.refreshing ? 'spin' : ''} />} onClick={refresh} disabled={refreshing}>
              Refresh usage
            </Button>
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
              Add account
            </Button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))', gap: 16 }}>
          {accounts.map((a) => (
            <AccountBlock key={a.name} a={a} />
          ))}
        </div>
        {accounts.length === 0 && <Empty icon={<Users size={26} />} title="No accounts yet" action={<Button onClick={() => setAdding(true)}>Add account</Button>} />}
        <p className="small muted" style={{ marginTop: 22, maxWidth: '72ch', lineHeight: 1.6 }}>
          Usage is read by asking Claude Code itself, every five minutes while Central is open. It makes no model call. Codex accounts
          show the limits Codex last reported in a session, so they update while a Codex session runs. Costs are at API
          prices, so on a subscription they show how much was used, not what you paid. Moving a session to an account in another
          organization means Claude can't reuse its earlier thinking there.
        </p>
      </div>
      {adding && <AddAccount onClose={() => setAdding(false)} />}
    </div>
  )
}
