// Move a running session to another account (cs switch), including the
// cross-organization choice cs asks about on the command line.
import { useState } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import { api } from '../lib/api'
import { toast, useStore } from '../lib/store'
import { pct } from '../lib/format'
import type { Session } from '../lib/types'
import { levelOf } from './NewSession'
import { Button, Meter, Modal, Toggle } from './ui'

interface Result {
  ok: boolean
  crossOrg?: boolean
  message: string
}

export function SwitchDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  // A session moves between accounts of its own tool only.
  const accounts = (useStore((s) => s.status?.accounts) || []).filter((a) => a.kind === session.agent)
  const [target, setTarget] = useState('')
  const [force, setForce] = useState(false)
  const [busy, setBusy] = useState(false)
  const [cross, setCross] = useState<string | null>(null)
  const [error, setError] = useState('')

  const go = async (mode?: 'compact' | 'as-is') => {
    if (!target) return
    setBusy(true)
    setError('')
    try {
      const r = await api.post<Result>(`/api/sessions/${session.id}/switch`, { account: target, mode, force })
      if (r.ok) {
        toast({ title: `Moving to ${target}`, body: r.message, kind: 'success' })
        onClose()
      } else if (r.crossOrg) setCross(r.message)
      else setError(r.message)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (cross)
    return (
      <Modal
        title="This account is in another organization"
        onClose={onClose}
        footer={
          <>
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button busy={busy} onClick={() => go('as-is')}>
              Switch as it is
            </Button>
            <Button variant="primary" busy={busy} onClick={() => go('compact')}>
              Compact, then switch
            </Button>
          </>
        }
      >
        <p className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.6 }}>
          Claude's earlier thinking can't be reused in another organization, so replies there are slower and use more tokens until the
          history moves on.
        </p>
        <p className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.6 }}>
          <b>Compact, then switch</b> summarizes the session on {session.profile} first, so nothing is left behind. It costs one summarizing
          request on the current account. <b>Switch as it is</b> keeps the full history and accepts the slowdown.
        </p>
        <details className="xs muted">
          <summary style={{ cursor: 'pointer' }}>What cs said</summary>
          <p style={{ marginTop: 6 }}>{cross}</p>
        </details>
      </Modal>
    )

  return (
    <Modal
      title={`Move “${session.name}”`}
      sub={`Now on ${session.profile}${session.account ? ` (${session.account})` : ''}. The session restarts under the new account and keeps its conversation.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={<ArrowRightLeft size={15} />} disabled={!target} busy={busy} onClick={() => go()}>
            Move session
          </Button>
        </>
      }
    >
      <div className="col" style={{ gap: 6 }}>
        {accounts
          .filter((a) => a.name !== session.profile)
          .map((a) => {
            const off = a.signedIn === false
            return (
              <label
                key={a.name}
                className="row"
                style={{
                  padding: '10px 12px',
                  borderRadius: 11,
                  border: `1px solid ${target === a.name ? 'var(--accent)' : 'var(--line)'}`,
                  background: target === a.name ? 'var(--accent-soft)' : 'transparent',
                  cursor: off ? 'not-allowed' : 'pointer',
                  opacity: off ? 0.5 : 1,
                }}
              >
                <input type="radio" name="target" disabled={off} checked={target === a.name} onChange={() => setTarget(a.name)} style={{ accentColor: 'var(--accent)' }} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <b style={{ fontWeight: 650 }}>{a.name}</b>
                    <span className="xs muted truncate">{off ? 'signed out' : a.email}</span>
                    {a.org && session.org && a.org !== session.org && <span className="chip sand">other organization</span>}
                  </div>
                </div>
                <div style={{ width: 120 }}>
                  <div className="xs muted num" style={{ textAlign: 'right', marginBottom: 3 }}>
                    week {a.week}
                  </div>
                  <Meter pct={pct(a.week)} level={levelOf(pct(a.week))} />
                </div>
              </label>
            )
          })}
      </div>
      <label className="row small" style={{ color: 'var(--ink-2)' }}>
        <Toggle checked={force} onChange={setForce} label="Don't wait" />
        {session.state === 'background'
          ? "Don't wait for its background work to finish (switching now stops it)"
          : "Don't wait for the current turn to finish"}
      </label>
      {error && (
        <p className="small" style={{ color: 'var(--rose)' }}>
          {error}
        </p>
      )}
    </Modal>
  )
}
