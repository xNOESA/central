// cs's per-project settings, plus Central's own pin and hide.
import { useState } from 'react'
import { EyeOff, Pin, PinOff } from 'lucide-react'
import { Button, Field, Panel } from '../../components/ui'
import { api } from '../../lib/api'
import { navigate } from '../../lib/router'
import { toast, useStore } from '../../lib/store'
import type { CsSettings } from './shared'

type Key = 'plan.file' | 'plan.command' | 'default_account' | 'allowed_accounts' | 'launch'

function fromSettings(s: CsSettings): Record<Key, string> {
  return {
    'plan.file': s.planFile,
    'plan.command': s.planCommand,
    default_account: s.defaultAccount,
    allowed_accounts: s.allowedAccounts.join(', '),
    launch: s.launch,
  }
}

export function ProjectSettings({
  root,
  name,
  settings,
  pinned,
  onSaved,
}: {
  root: string
  name: string
  settings: CsSettings
  pinned: boolean
  onSaved: () => void
}) {
  const accounts = useStore((s) => s.status?.accounts) || []
  const saved = fromSettings(settings)
  const [form, setForm] = useState<Record<Key, string>>(saved)
  const [busy, setBusy] = useState(false)
  const set = (k: Key, v: string) => setForm((f) => ({ ...f, [k]: v }))
  const changed = (Object.keys(form) as Key[]).filter((k) => form[k].trim() !== saved[k].trim())

  const launchBad = form.launch.trim() !== '' && !form.launch.includes('{claude}')

  const save = async () => {
    setBusy(true)
    let ok = 0
    for (const key of changed) {
      try {
        await api.post('/api/projects/settings', { root, key, value: form[key].trim() })
        ok++
      } catch (e: any) {
        toast({ kind: 'error', title: `Could not save ${key}`, body: e.message })
      }
    }
    setBusy(false)
    if (ok) toast({ kind: 'success', title: 'Project settings saved' })
    onSaved()
  }

  const allowed = form.allowed_accounts
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const toggleAllowed = (v: string) => {
    const has = allowed.some((a) => a.toLowerCase() === v.toLowerCase())
    set('allowed_accounts', (has ? allowed.filter((a) => a.toLowerCase() !== v.toLowerCase()) : [...allowed, v]).join(', '))
  }

  const pin = async () => {
    try {
      await api.post('/api/projects/pin', { root, pinned: !pinned })
      onSaved()
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not change the pin', body: e.message })
    }
  }
  const hide = async () => {
    try {
      await api.post('/api/projects/hide', { root, hidden: true })
      toast({ title: `${name} is hidden`, body: 'Show it again from the bottom of the projects list.' })
      navigate('/projects')
    } catch (e: any) {
      toast({ kind: 'error', title: 'Could not hide it', body: e.message })
    }
  }

  return (
    <div className="pj-settings">
      <Panel title="Claude sessions" sub="cs settings for this project">
        <div className="col" style={{ gap: 20, paddingTop: 6 }}>
          <Field
            label="Plan file"
            hint={
              <>
                Markdown file whose <code>- [ ]</code> / <code>- [x]</code> items are counted, relative to the project. Without it, cs looks for the newest{' '}
                <code>docs/superpowers/plans/*.md</code>, then <code>PLAN.md</code>, <code>TODO.md</code> and <code>docs/plan.md</code>.
              </>
            }
          >
            <input className="input mono" value={form['plan.file']} onChange={(e) => set('plan.file', e.target.value)} placeholder="docs/plan.md" spellCheck={false} />
          </Field>

          <Field
            label="Plan command"
            hint={
              <>
                Shell command, run in the project root, that prints <code>done total [label]</code>. At most once a minute, 5 second limit. When set, it wins over the
                plan file. Useful when the plan is not a checklist, for example a JSON tracker.
              </>
            }
          >
            <input className="input mono" value={form['plan.command']} onChange={(e) => set('plan.command', e.target.value)} placeholder="sh plan-progress.sh" spellCheck={false} />
          </Field>

          <Field label="Default account" hint="Account used when none is given.">
            <select className="select" value={form.default_account} onChange={(e) => set('default_account', e.target.value)}>
              <option value="">No default</option>
              {accounts.map((a) => (
                <option key={a.name} value={a.name}>
                  {a.label || a.name}
                  {a.email ? ` · ${a.email}` : ''}
                </option>
              ))}
              {form.default_account && !accounts.some((a) => a.name === form.default_account) && <option value={form.default_account}>{form.default_account}</option>}
            </select>
          </Field>

          <Field
            label="Allowed accounts"
            hint="Comma-separated emails, organization names or account names. Any other account is refused. Resuming or switching a session sends the project's whole conversation, code included, through the other account's organization. Leave empty to allow every account."
          >
            <input className="input" value={form.allowed_accounts} onChange={(e) => set('allowed_accounts', e.target.value)} placeholder="Every account may run this project" spellCheck={false} />
            {accounts.length > 0 && (
              <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                {[...new Map(accounts.map((a) => [(a.email || a.name).toLowerCase(), a])).values()].map((a) => {
                  const v = a.email || a.name
                  const on = allowed.some((x) => x.toLowerCase() === v.toLowerCase())
                  return (
                    <button key={a.name} type="button" className={`chip pj-chip-btn ${on ? 'accent' : ''}`} onClick={() => toggleAllowed(v)} aria-pressed={on}>
                      {v}
                    </button>
                  )
                })}
              </div>
            )}
          </Field>

          <Field
            label="Launch"
            hint={
              <>
                Command that wraps Claude, with <code>{'{claude}'}</code>, <code>{'{config_dir}'}</code> and <code>{'{state_dir}'}</code> placeholders. Use it to run
                Claude inside a sandbox; grant it exactly the config and state directories.
              </>
            }
          >
            <input
              className="input mono"
              value={form.launch}
              onChange={(e) => set('launch', e.target.value)}
              placeholder="nono run --allow-cwd --allow {config_dir} --allow {state_dir} -- {claude}"
              spellCheck={false}
            />
            {launchBad && <span className="xs" style={{ color: 'var(--rose)' }}>The launch command must contain {'{claude}'}.</span>}
          </Field>

          <div className="row">
            <span className="xs muted grow">Stored by cs in ~/.claude-sessions/projects.json. Nothing is added to the project.</span>
            {changed.length > 0 && (
              <Button variant="quiet" onClick={() => setForm(saved)} disabled={busy}>
                Discard
              </Button>
            )}
            <Button variant="primary" onClick={save} busy={busy} disabled={!changed.length || launchBad}>
              Save changes
            </Button>
          </div>
        </div>
      </Panel>

      <Panel title="In Central">
        <div className="rows">
          <div className="row pj-setting-row">
            <div className="grow">
              <div>{pinned ? 'Pinned to the top' : 'Pin to the top'}</div>
              <div className="xs muted">Pinned projects stay first in the list.</div>
            </div>
            <Button icon={pinned ? <PinOff size={14} /> : <Pin size={14} />} onClick={pin}>
              {pinned ? 'Unpin' : 'Pin'}
            </Button>
          </div>
          <div className="row pj-setting-row">
            <div className="grow">
              <div>Hide from the list</div>
              <div className="xs muted">Nothing is deleted. Hidden projects can be shown again from the projects list.</div>
            </div>
            <Button icon={<EyeOff size={14} />} onClick={hide}>
              Hide
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  )
}
