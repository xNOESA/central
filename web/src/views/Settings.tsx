import { useEffect, useState } from 'react'
import { FolderOpen, Plus, Power, Trash2 } from 'lucide-react'
import { FolderBrowser } from '../components/FolderBrowser'
import { toggleTheme } from '../components/Rail'
import { Button, Confirm, Field, Panel, Tabs, Toggle } from '../components/ui'
import { api } from '../lib/api'
import { applyTheme, setState, toast, useStore } from '../lib/store'
import { ago, shortPath } from '../lib/format'
import type { Settings, Workflow } from '../lib/types'

interface SystemInfo {
  host: string
  user: string
  home: string
  dataDir: string
  csBin: string
  claudeBin: string
  ghBin: string | null
  pid: number
  startedAt: number
}

function Row({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="row" style={{ padding: '14px 0', alignItems: 'flex-start', gap: 24 }}>
      <div className="grow">
        <div style={{ fontWeight: 600 }}>{title}</div>
        {hint && <div className="small muted" style={{ marginTop: 2, maxWidth: '60ch' }}>{hint}</div>}
      </div>
      <div style={{ flex: 'none' }}>{children}</div>
    </div>
  )
}

function WorkflowsEditor() {
  const [flows, setFlows] = useState<Workflow[] | null>(null)
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    api.get<Workflow[]>('/api/workflows').then(setFlows).catch(() => setFlows([]))
  }, [])
  const update = (i: number, patch: Partial<Workflow>) => {
    setFlows((f) => f!.map((w, j) => (j === i ? { ...w, ...patch } : w)))
    setDirty(true)
  }
  const save = async () => {
    try {
      setFlows(await api.put<Workflow[]>('/api/workflows', flows))
      setDirty(false)
      toast({ title: 'Workflows saved', kind: 'success' })
    } catch (e: any) {
      toast({ title: 'Could not save', body: e.message, kind: 'error' })
    }
  }
  return (
    <Panel
      title="Workflows"
      sub="Commands you run often, one click from Today and ⌘K"
      actions={
        <>
          <Button
            size="sm"
            variant="quiet"
            icon={<Plus size={13} />}
            onClick={() => {
              setFlows((f) => [...(f || []), { id: Math.random().toString(36).slice(2, 10), name: '', command: '', cwd: '', icon: 'play' }])
              setDirty(true)
            }}
          >
            Add
          </Button>
          <Button size="sm" variant="primary" disabled={!dirty} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="col" style={{ gap: 8 }}>
        {(flows || []).map((w, i) => (
          <div key={w.id} style={{ display: 'grid', gridTemplateColumns: '1fr 2fr 1fr auto', gap: 8 }}>
            <input className="input" placeholder="Name" value={w.name} onChange={(e) => update(i, { name: e.target.value })} />
            <input className="input mono" placeholder="Command" value={w.command} onChange={(e) => update(i, { command: e.target.value })} />
            <input className="input mono" placeholder="Folder (optional)" value={w.cwd} onChange={(e) => update(i, { cwd: e.target.value })} />
            <Button
              variant="quiet"
              iconOnly
              icon={<Trash2 size={14} />}
              aria-label="Remove"
              onClick={() => {
                setFlows((f) => f!.filter((_, j) => j !== i))
                setDirty(true)
              }}
            />
          </div>
        ))}
        {flows?.length === 0 && <p className="small muted">No workflows yet.</p>}
      </div>
    </Panel>
  )
}

function GpuToggle() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem('central.renderer') === 'webgl'
    } catch {
      return false
    }
  })
  return (
    <Toggle
      checked={on}
      label="GPU-accelerated terminals"
      onChange={(v) => {
        setOn(v)
        try {
          if (v) localStorage.setItem('central.renderer', 'webgl')
          else localStorage.removeItem('central.renderer')
        } catch {}
      }}
    />
  )
}

export default function SettingsView() {
  const settings = useStore((s) => s.settings)
  const accounts = useStore((s) => s.status?.accounts) || []
  const theme = useStore((s) => s.theme)
  const [sys, setSys] = useState<SystemInfo | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [stopping, setStopping] = useState(false)

  useEffect(() => {
    api.get<SystemInfo>('/api/system').then(setSys).catch(() => {})
  }, [])

  const patch = async (p: Partial<Settings>) => {
    try {
      const next = await api.put<Settings>('/api/settings', p)
      setState({ settings: next })
    } catch (e: any) {
      toast({ title: 'Could not save', body: e.message, kind: 'error' })
    }
  }

  if (!settings) return <div className="view" />

  const themePref = (() => {
    try {
      return (localStorage.getItem('central.theme') as 'light' | 'dark' | null) || 'system'
    } catch {
      return 'system'
    }
  })()

  return (
    <div className="view">
      <div className="view-narrow col" style={{ gap: 18, maxWidth: 900 }}>
        <div className="view-head" style={{ marginBottom: 4 }}>
          <div>
            <h1 className="view-title">Settings</h1>
            <p className="view-sub">Stored in {sys ? shortPath(sys.dataDir) : '~/.central-cmd'}.</p>
          </div>
        </div>

        <Panel title="General" bodyClass="panel-body rows">
          <Row title="Appearance" hint="System follows your Mac.">
            <Tabs
              value={themePref}
              onChange={(v) => {
                try {
                  if (v === 'system') localStorage.removeItem('central.theme')
                  else localStorage.setItem('central.theme', v)
                } catch {}
                applyTheme(v)
                patch({ theme: v })
              }}
              items={[
                { value: 'system', label: 'System' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ]}
            />
          </Row>
          <Row title="Notify me when a session needs me" hint="A macOS notification when any session starts waiting for your input.">
            <Toggle checked={settings.desktopNotifications} onChange={(v) => patch({ desktopNotifications: v })} label="Notifications" />
          </Row>
          <Row title="GPU-accelerated terminals" hint="Faster with very busy output. Turn off if a terminal shows nothing. Applies to newly opened terminals.">
            <GpuToggle />
          </Row>
          <Row title="Check account usage every five minutes" hint="Asks Claude Code for each account's limits, as the cs dashboard does. No model call is made.">
            <Toggle checked={settings.refreshUsage} onChange={(v) => patch({ refreshUsage: v })} label="Refresh usage" />
          </Row>
        </Panel>

        <Panel title="New sessions" bodyClass="panel-body rows">
          <Row title="Default account" hint="Preselected when you start a session. Otherwise Central suggests the account with the most headroom.">
            <select className="select" style={{ width: 220 }} value={settings.defaultAccount} onChange={(e) => patch({ defaultAccount: e.target.value })}>
              <option value="">Most headroom</option>
              {accounts
                .filter((a) => a.kind !== 'codex')
                .map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.name}
                  </option>
                ))}
            </select>
          </Row>
          <Row title="Default Claude flags" hint={<>Passed to claude after <code>--</code>, for example <code>--model opus</code>.</>}>
            <input
              className="input mono"
              style={{ width: 220 }}
              defaultValue={settings.defaultClaudeArgs}
              onBlur={(e) => e.target.value !== settings.defaultClaudeArgs && patch({ defaultClaudeArgs: e.target.value })}
              placeholder="--model opus"
            />
          </Row>
        </Panel>

        <Panel
          title="Project folders"
          sub="Git repositories in these folders appear under Projects"
          actions={
            <Button size="sm" variant="quiet" icon={<FolderOpen size={13} />} onClick={() => setBrowsing(true)}>
              Add folder
            </Button>
          }
        >
          <div className="col" style={{ gap: 6 }}>
            {settings.workspaceRoots.map((r) => (
              <div key={r} className="row">
                <span className="mono small grow">{shortPath(r)}</span>
                <Button
                  size="sm"
                  variant="quiet"
                  iconOnly
                  icon={<Trash2 size={13} />}
                  aria-label={`Remove ${r}`}
                  onClick={() => patch({ workspaceRoots: settings.workspaceRoots.filter((x) => x !== r) })}
                />
              </div>
            ))}
            {browsing && (
              <FolderBrowser
                start="~"
                onCancel={() => setBrowsing(false)}
                onPick={(p) => {
                  setBrowsing(false)
                  if (!settings.workspaceRoots.includes(p)) patch({ workspaceRoots: [...settings.workspaceRoots, p] })
                }}
              />
            )}
            {settings.hiddenProjects.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>
                  Hidden projects
                </div>
                {settings.hiddenProjects.map((r) => (
                  <div key={r} className="row">
                    <span className="mono small grow muted">{shortPath(r)}</span>
                    <Button size="sm" variant="quiet" onClick={() => patch({ hiddenProjects: settings.hiddenProjects.filter((x) => x !== r) })}>
                      Show
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Panel>

        <WorkflowsEditor />

        <Panel title="About Central">
          {sys && (
            <div className="col small" style={{ gap: 6, color: 'var(--ink-2)' }}>
              <div>
                Server running as pid <span className="mono">{sys.pid}</span> since {ago(sys.startedAt)}, on {sys.host}.
              </div>
              <div>
                cs: <span className="mono">{shortPath(sys.csBin)}</span>
              </div>
              <div>
                claude: <span className="mono">{shortPath(sys.claudeBin)}</span>
              </div>
              <div>
                GitHub CLI: <span className="mono">{sys.ghBin ? shortPath(sys.ghBin) : 'not found'}</span>
              </div>
              <div className="muted" style={{ marginTop: 6 }}>
                Terminals and the sessions in them live in the server, so they keep running after you close the window. Stopping the server
                ends them; sessions can be resumed later.
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <Button variant="danger" size="sm" icon={<Power size={13} />} onClick={() => setStopping(true)}>
                  Stop server
                </Button>
                <span className="xs muted">Theme now {theme}.</span>
                <Button size="sm" variant="quiet" onClick={toggleTheme}>
                  Switch theme
                </Button>
              </div>
            </div>
          )}
        </Panel>
      </div>
      {stopping && (
        <Confirm
          title="Stop the Central server?"
          body="Every terminal closes, including Claude sessions running in them. You can resume those sessions later."
          confirm="Stop server"
          danger
          onDone={(ok) => {
            setStopping(false)
            if (ok) api.post('/api/shutdown').catch(() => {})
          }}
        />
      )}
    </div>
  )
}
