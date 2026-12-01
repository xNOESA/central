// Start a Claude Code or Codex session through cs, in a terminal Central owns.
import { useEffect, useMemo, useState } from 'react'
import { FolderOpen, Sparkles } from 'lucide-react'
import { api } from '../lib/api'
import { navigate } from '../lib/router'
import { setState, toast, useStore } from '../lib/store'
import { pct, shortPath } from '../lib/format'
import type { Account, TermInfo } from '../lib/types'
import { FolderBrowser } from './FolderBrowser'
import { Button, Field, Meter, Modal } from './ui'

interface ProjectLite {
  root: string
  name: string
}

/** Headroom on an account: the fuller of its 5-hour and weekly windows. */
export function accountLoad(a: Account) {
  const values = [pct(a.fiveHour), pct(a.week)].filter((v): v is number => v !== null)
  return values.length ? Math.max(...values) : null
}

export function NewSessionDialog({ initial }: { initial: { cwd?: string; name?: string; prompt?: string } }) {
  const accounts = useStore((s) => s.status?.accounts) || []
  const settings = useStore((s) => s.settings)
  const [projects, setProjects] = useState<ProjectLite[]>([])
  const [cwd, setCwd] = useState(initial.cwd || '')
  const [browsing, setBrowsing] = useState(false)
  const [account, setAccount] = useState(settings?.defaultAccount || '')
  const [name, setName] = useState(initial.name || '')
  const [prompt, setPrompt] = useState(initial.prompt || '')
  const [flags, setFlags] = useState(settings?.defaultClaudeArgs || '')
  const [busy, setBusy] = useState(false)
  // The account decides the tool: a Codex account starts Codex.
  const codex = accounts.find((a) => a.name === account)?.kind === 'codex'
  const pick = (name: string) => {
    const next = accounts.find((a) => a.name === name)?.kind === 'codex'
    // The default flags are Claude's; don't hand them to Codex, or lose them coming back.
    if (next !== codex) setFlags(next ? '' : settings?.defaultClaudeArgs || '')
    setAccount(name)
  }
  const close = () => setState({ newSession: null })

  useEffect(() => {
    api
      .get<ProjectLite[]>('/api/projects')
      .then((p) => {
        setProjects(p)
        if (!initial.cwd && p[0]) setCwd((c) => c || p[0].root)
      })
      .catch(() => {})
  }, [initial.cwd])

  // Suggest the Claude account with the most headroom, unless one is set.
  const signedIn = useMemo(() => accounts.filter((a) => a.signedIn !== false && a.kind !== 'codex'), [accounts])
  useEffect(() => {
    if (account || !signedIn.length) return
    const best = [...signedIn].sort((a, b) => (accountLoad(a) ?? 50) - (accountLoad(b) ?? 50))[0]
    setAccount(best.name)
  }, [signedIn, account])

  const launch = async () => {
    if (!cwd) return toast({ title: 'Choose a folder first', kind: 'error' })
    setBusy(true)
    try {
      const t = await api.post<TermInfo>('/api/sessions', { cwd, account, name: name.trim(), prompt: prompt.trim(), claudeArgs: flags })
      close()
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ title: 'Could not start the session', body: e.message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const inList = projects.some((p) => p.root === cwd)

  return (
    <Modal
      title="New session"
      sub="Starts Claude Code, or Codex on a Codex account, with cs in a terminal here."
      onClose={close}
      wide
      footer={
        <>
          <Button variant="quiet" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" icon={<Sparkles size={15} />} busy={busy} onClick={launch}>
            Start session
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 22 }}>
        <div className="col" style={{ gap: 16 }}>
          <Field label="Folder">
            <div className="row">
              <select className="select" value={inList ? cwd : '__other'} onChange={(e) => (e.target.value === '__other' ? setBrowsing(true) : setCwd(e.target.value))}>
                {!inList && <option value="__other">{cwd ? shortPath(cwd) : 'Choose a folder…'}</option>}
                {projects.map((p) => (
                  <option key={p.root} value={p.root}>
                    {p.name}: {shortPath(p.root)}
                  </option>
                ))}
              </select>
              <Button iconOnly icon={<FolderOpen size={15} />} onClick={() => setBrowsing((b) => !b)} aria-label="Browse folders" />
            </div>
          </Field>
          {browsing && (
            <FolderBrowser
              start={cwd || '~/src'}
              onPick={(p) => {
                setCwd(p)
                setBrowsing(false)
              }}
              onCancel={() => setBrowsing(false)}
            />
          )}
          <Field label="Name" hint={codex ? 'Shown on the dashboard.' : 'Shown on the dashboard. Leave empty to let Claude name it.'}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Fix the relay" />
          </Field>
          <Field label="First message" hint="Sent once when the session starts.">
            <textarea className="textarea" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={codex ? 'What should Codex work on?' : 'What should Claude work on?'} />
          </Field>
          <Field
            label={codex ? 'Codex flags' : 'Claude flags'}
            hint={codex ? <>Passed to codex, for example <code>-m gpt-5-codex</code></> : <>Repeated whenever the session is relaunched, for example <code>--model opus</code></>}
          >
            <input className="input mono" value={flags} onChange={(e) => setFlags(e.target.value)} placeholder={codex ? '-m gpt-5-codex' : '--model opus'} />
          </Field>
        </div>

        <Field label="Account">
          <div className="col" style={{ gap: 6 }}>
            {accounts.map((a) => {
              const load = accountLoad(a)
              const off = a.signedIn === false
              return (
                <label
                  key={a.name}
                  className="row"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 11,
                    border: `1px solid ${account === a.name ? 'var(--accent)' : 'var(--line)'}`,
                    background: account === a.name ? 'var(--accent-soft)' : 'transparent',
                    cursor: off ? 'not-allowed' : 'pointer',
                    opacity: off ? 0.55 : 1,
                    alignItems: 'flex-start',
                  }}
                >
                  <input type="radio" name="acct" checked={account === a.name} disabled={off} onChange={() => pick(a.name)} style={{ marginTop: 3, accentColor: 'var(--accent)' }} />
                  <div className="grow col" style={{ gap: 5 }}>
                    <div className="row" style={{ gap: 6 }}>
                      <b style={{ fontWeight: 650 }}>{a.name}</b>
                      {a.kind === 'codex' && <span className="chip lavender">Codex</span>}
                      <span className="muted xs truncate">{off ? 'signed out' : a.email}</span>
                    </div>
                    <div className="row xs muted" style={{ gap: 8 }}>
                      <span style={{ width: 22 }}>5h</span>
                      <div className="grow">
                        <Meter pct={pct(a.fiveHour)} level={levelOf(pct(a.fiveHour))} />
                      </div>
                      <span className="num" style={{ width: 34, textAlign: 'right' }}>{a.fiveHour}</span>
                    </div>
                    <div className="row xs muted" style={{ gap: 8 }}>
                      <span style={{ width: 22 }}>wk</span>
                      <div className="grow">
                        <Meter pct={pct(a.week)} level={levelOf(pct(a.week))} />
                      </div>
                      <span className="num" style={{ width: 34, textAlign: 'right' }}>{a.week}</span>
                    </div>
                    {load !== null && load >= 90 && <span className="xs" style={{ color: 'var(--rose)' }}>Nearly out of usage</span>}
                  </div>
                </label>
              )
            })}
            {accounts.length === 0 && <span className="muted small">No accounts found. cs will use its default.</span>}
          </div>
        </Field>
      </div>
    </Modal>
  )
}

export function levelOf(p: number | null) {
  if (p === null) return 0
  return p >= 90 ? 2 : p >= 75 ? 1 : 0
}
