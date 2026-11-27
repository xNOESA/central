// Add or edit an MCP server, or import several from pasted JSON.
import { useEffect, useMemo, useState } from 'react'
import { Check, Eye, EyeOff, FolderOpen, Plus, X } from 'lucide-react'
import { Button, Field, Modal, Tabs, Toggle } from '../../components/ui'
import { Editor } from '../../components/Editor'
import { FolderBrowser } from '../../components/FolderBrowser'
import { api } from '../../lib/api'
import { toast } from '../../lib/store'
import {
  type Location,
  type McpAccount,
  NAME_RE,
  type OpResponse,
  type OpResult,
  type ProjectChoice,
  type ServerDef,
  type Transport,
  type WritableScope,
  shortRoot,
  summarize,
  transportOf,
} from './shared'

interface KV {
  id: number
  k: string
  v: string
  show: boolean
}

let seq = 0
const kvRows = (m?: Record<string, string>): KV[] => Object.entries(m || {}).map(([k, v]) => ({ id: ++seq, k, v: String(v), show: false }))
const kvMap = (rows: KV[]) => {
  const out: Record<string, string> = {}
  for (const r of rows) if (r.k.trim()) out[r.k.trim()] = r.v
  return out
}

/** Split a command line the way a shell would, enough for pasted commands. */
function splitCommand(s: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  let has = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i]
      else cur += c
    } else if (c === '"' || c === "'") {
      quote = c
      has = true
    } else if (c === '\\' && i + 1 < s.length) {
      cur += s[++i]
      has = true
    } else if (/\s/.test(c)) {
      if (cur || has) out.push(cur)
      cur = ''
      has = false
    } else {
      cur += c
      has = true
    }
  }
  if (cur || has) out.push(cur)
  return out
}

/** Accept `{name: def}`, `{"mcpServers": {...}}`, `{"servers": {...}}`, or a bare definition. */
function parsePaste(text: string): { servers: Record<string, unknown> | null; single: boolean; error: string } {
  const t = text.trim()
  if (!t) return { servers: null, single: false, error: '' }
  let v: any
  try {
    v = JSON.parse(t)
  } catch {
    try {
      v = JSON.parse(`{${t.replace(/,\s*$/, '')}}`)
    } catch (e: any) {
      return { servers: null, single: false, error: `Not valid JSON: ${e.message}` }
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { servers: null, single: false, error: 'Expected a JSON object' }
  if (v.mcpServers && typeof v.mcpServers === 'object') return { servers: v.mcpServers, single: false, error: '' }
  if (v.mcp?.servers && typeof v.mcp.servers === 'object') return { servers: v.mcp.servers, single: false, error: '' }
  if (v.servers && typeof v.servers === 'object' && !Array.isArray(v.servers)) return { servers: v.servers, single: false, error: '' }
  if (typeof v.command === 'string' || typeof v.url === 'string') return { servers: { '': v }, single: true, error: '' }
  return { servers: v, single: false, error: '' }
}

export interface FormInit {
  location?: Location
  def?: ServerDef
  scope?: WritableScope
  accounts?: string[]
  root?: string
  paste?: boolean
}

export function ServerForm({
  init,
  accounts,
  projects,
  home,
  onClose,
  onSaved,
}: {
  init: FormInit
  accounts: McpAccount[]
  projects: ProjectChoice[]
  home: string
  onClose: () => void
  onSaved: () => void
}) {
  const editing = init.location
  const def0 = init.def || {}
  const [tab, setTab] = useState<'form' | 'paste'>(init.paste && !editing ? 'paste' : 'form')

  const [name, setName] = useState(editing?.name || '')
  const [transport, setTransport] = useState<Transport>(init.def ? transportOf(def0) : 'stdio')
  const [command, setCommand] = useState(def0.command || '')
  const [args, setArgs] = useState<{ id: number; v: string }[]>((def0.args || []).map((v) => ({ id: ++seq, v })))
  const [env, setEnv] = useState<KV[]>(kvRows(def0.env))
  const [url, setUrl] = useState(def0.url || '')
  const [headers, setHeaders] = useState<KV[]>(kvRows(def0.headers))

  const [scope, setScope] = useState<WritableScope>(editing?.scope || init.scope || 'user')
  const [picked, setPicked] = useState<string[]>(editing?.accounts || init.accounts || [accounts[0]?.name].filter(Boolean))
  const [root, setRoot] = useState(editing?.root || init.root || '')

  const [paste, setPaste] = useState('')
  const [pasteName, setPasteName] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [preview, setPreview] = useState<{ name: string; ok: boolean; message: string }[]>([])

  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<OpResult[] | null>(null)
  const [error, setError] = useState('')

  const parsed = useMemo(() => parsePaste(paste), [paste])
  const pasteServers = useMemo(() => {
    if (!parsed.servers) return null
    if (parsed.single) return pasteName ? { [pasteName]: parsed.servers[''] } : null
    return parsed.servers
  }, [parsed, pasteName])

  // Validate pasted servers on the server, which owns the rules.
  useEffect(() => {
    if (tab !== 'paste' || !pasteServers || !Object.keys(pasteServers).length) {
      setPreview([])
      return
    }
    const t = setTimeout(() => {
      api
        .post<{ servers: { name: string; def?: ServerDef; error?: string }[] }>('/api/mcp/validate', { servers: pasteServers })
        .then((r) =>
          setPreview(
            r.servers.map((s) => ({
              name: s.name,
              ok: !!s.def,
              message: s.def ? describeDef(s.def) : s.error || 'Invalid',
            })),
          ),
        )
        .catch((e) => setPreview([{ name: '', ok: false, message: e.message }]))
    }, 300)
    return () => clearTimeout(t)
  }, [pasteServers, tab])

  function buildDef(): ServerDef {
    if (transport === 'stdio') {
      const d: ServerDef = { ...passthrough(def0, ['command', 'args', 'env', 'type', 'url', 'headers']) }
      d.command = command.trim()
      d.args = args.map((a) => a.v)
      const e = kvMap(env)
      if (Object.keys(e).length) d.env = e
      return d
    }
    const d: ServerDef = { ...passthrough(def0, ['command', 'args', 'env', 'type', 'url', 'headers']), type: transport, url: url.trim() }
    const h = kvMap(headers)
    if (Object.keys(h).length) d.headers = h
    return d
  }

  function whereProblem(): string {
    if (scope !== 'project' && !picked.length) return 'Choose at least one account.'
    if (scope !== 'user' && !root) return 'Choose a project folder.'
    return ''
  }

  function formProblem(): string {
    if (!NAME_RE.test(name)) return 'Name: letters, numbers, dot, dash or underscore.'
    if (transport === 'stdio' && !command.trim()) return 'A command is required.'
    if (transport === 'ws' && !/^wss?:\/\/\S+$/.test(url.trim())) return 'A URL starting with ws:// or wss:// is required.'
    if ((transport === 'http' || transport === 'sse') && !/^https?:\/\/\S+$/.test(url.trim())) return 'A URL starting with http:// or https:// is required.'
    return whereProblem()
  }

  const target = () => ({ scope, root: scope === 'user' ? undefined : root, accounts: scope === 'project' ? undefined : picked })

  async function finish(r: OpResponse, verb: string) {
    setResults(r.results)
    onSaved()
    const s = summarize(r, verb)
    toast(s, r.ok ? 4000 : 9000)
    if (r.ok) onClose()
  }

  async function saveForm() {
    const p = formProblem()
    if (p) return setError(p)
    setError('')
    setBusy(true)
    setResults(null)
    try {
      const def = buildDef()
      if (editing) {
        const sameLoc = editing.scope === scope && editing.name === name && (scope === 'user' || editing.root === root)
        if (sameLoc) {
          const r = await api.post<OpResponse>('/api/mcp/servers', { ...target(), servers: { [name]: def }, overwrite: true })
          await finish(r, 'Saved')
        } else {
          const r = await api.post<OpResponse>('/api/mcp/servers', { ...target(), servers: { [name]: def }, overwrite: false })
          if (!r.ok) return finish(r, 'Saved')
          const rm = await api.post<OpResponse>('/api/mcp/remove', {
            scope: editing.scope,
            name: editing.name,
            accounts: editing.scope === 'project' ? undefined : editing.accounts,
            root: editing.root,
          })
          await finish({ ok: rm.ok, results: [...r.results, ...rm.results] }, 'Moved')
        }
      } else {
        const r = await api.post<OpResponse>('/api/mcp/servers', { ...target(), servers: { [name]: def }, overwrite: false })
        await finish(r, 'Added')
      }
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function savePaste() {
    if (!pasteServers) return setError(parsed.error || (parsed.single ? 'Give this server a name.' : 'Paste some JSON first.'))
    const good = preview.filter((p) => p.ok).map((p) => p.name)
    if (!good.length) return setError('Nothing valid to import yet.')
    const wp = whereProblem()
    if (wp) return setError(wp)
    setError('')
    setBusy(true)
    setResults(null)
    try {
      const servers = Object.fromEntries(good.map((n) => [n, pasteServers[n]]))
      const r = await api.post<OpResponse>('/api/mcp/servers', { ...target(), servers, overwrite })
      await finish(r, good.length === 1 ? 'Imported 1 server' : `Imported ${good.length} servers`)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const splitHint = transport === 'stdio' && /\s/.test(command.trim()) && args.length === 0

  return (
    <Modal
      wide
      title={editing ? `Edit ${editing.name}` : 'Add MCP server'}
      sub={editing ? 'Changes are written with the claude CLI, or to .mcp.json for project servers.' : 'Give Claude a new tool to reach for.'}
      onClose={onClose}
      footer={
        <>
          {error && <span className="small mcp-form-error grow">{error}</span>}
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={tab === 'form' ? saveForm : savePaste}>
            {tab === 'paste' ? 'Import' : editing ? 'Save changes' : 'Add server'}
          </Button>
        </>
      }
    >
      {!editing && (
        <div className="mcp-seg">
          <Tabs
            value={tab}
            onChange={(v) => {
              setTab(v)
              setError('')
            }}
            items={[
              { value: 'form', label: 'Form' },
              { value: 'paste', label: 'Paste JSON' },
            ]}
          />
        </div>
      )}

      {tab === 'form' ? (
        <>
          <div className="mcp-form-grid">
            <Field label="Name" hint="How Claude refers to it, as in mcp__name__tool.">
              <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="github" spellCheck={false} autoComplete="off" />
            </Field>
            <Field label="Transport">
              <div className="mcp-seg">
                <Tabs
                  value={transport}
                  onChange={setTransport}
                  items={[
                    { value: 'stdio', label: 'Local command' },
                    { value: 'http', label: 'HTTP' },
                    { value: 'sse', label: 'SSE' },
                    ...(transportOf(def0) === 'ws' ? [{ value: 'ws' as Transport, label: 'WebSocket' }] : []),
                  ]}
                />
              </div>
            </Field>
          </div>

          {transport === 'stdio' ? (
            <>
              <Field
                label="Command"
                hint={
                  splitHint ? (
                    <button
                      type="button"
                      className="mcp-link"
                      onClick={() => {
                        const parts = splitCommand(command.trim())
                        setCommand(parts[0] || '')
                        setArgs(parts.slice(1).map((v) => ({ id: ++seq, v })))
                      }}
                    >
                      Split into command and arguments
                    </button>
                  ) : (
                    'The program to run, such as npx, uvx, node or a full path.'
                  )
                }
              >
                <input className="input mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" spellCheck={false} autoComplete="off" />
              </Field>
              <Field label="Arguments">
                <div className="col mcp-list-edit">
                  {args.map((a, i) => (
                    <div key={a.id} className="row mcp-edit-row">
                      <input
                        className="input mono"
                        value={a.v}
                        placeholder={i === 0 ? '-y' : 'argument'}
                        spellCheck={false}
                        onChange={(e) => setArgs(args.map((x) => (x.id === a.id ? { ...x, v: e.target.value } : x)))}
                      />
                      <Button size="sm" variant="quiet" iconOnly icon={<X size={14} />} aria-label="Remove argument" onClick={() => setArgs(args.filter((x) => x.id !== a.id))} />
                    </div>
                  ))}
                  <div>
                    <Button size="sm" variant="quiet" icon={<Plus size={14} />} onClick={() => setArgs([...args, { id: ++seq, v: '' }])}>
                      Add argument
                    </Button>
                  </div>
                </div>
              </Field>
              <KVEditor label="Environment variables" addLabel="Add variable" keyHint="API_KEY" rows={env} setRows={setEnv} />
            </>
          ) : (
            <>
              <Field label="URL">
                <input
                  className="input mono"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={transport === 'sse' ? 'https://example.com/sse' : 'https://example.com/mcp'}
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
              <KVEditor label="Headers" addLabel="Add header" keyHint="Authorization" rows={headers} setRows={setHeaders} />
            </>
          )}
        </>
      ) : (
        <>
          <Field label="JSON" hint='Paste a block from any docs page: {"mcpServers": {...}}, {"name": {...}}, or a single definition.'>
            <div className="mcp-paste">
              <Editor value={paste} onChange={setPaste} language="json" minHeight="180px" />
            </div>
          </Field>
          {parsed.error && <div className="small mcp-form-error">{parsed.error}</div>}
          {parsed.single && (
            <Field label="Name for this server">
              <input className="input mono" value={pasteName} onChange={(e) => setPasteName(e.target.value)} placeholder="github" spellCheck={false} />
            </Field>
          )}
          {preview.length > 0 && (
            <div className="mcp-preview">
              {preview.map((p) => (
                <div key={p.name} className="row mcp-preview-row">
                  {p.ok ? <Check size={14} className="mcp-ok" /> : <X size={14} className="mcp-bad" />}
                  <span className="mono small">{p.name || 'JSON'}</span>
                  <span className={`xs truncate grow ${p.ok ? 'muted' : 'mcp-bad'}`}>{p.message}</span>
                </div>
              ))}
            </div>
          )}
          <label className="row small mcp-inline-toggle">
            <Toggle checked={overwrite} onChange={setOverwrite} label="Replace servers that already exist" />
            <span>Replace servers that already exist</span>
          </label>
        </>
      )}

      <div className="mcp-divider" />

      <WhereFields
        scope={scope}
        setScope={setScope}
        picked={picked}
        setPicked={setPicked}
        root={root}
        setRoot={setRoot}
        accounts={accounts}
        projects={projects}
        home={home}
        editing={editing}
      />

      {results && results.some((r) => !r.ok) && (
        <div className="mcp-preview">
          {results.map((r, i) => (
            <div key={i} className="row mcp-preview-row">
              {r.ok ? <Check size={14} className="mcp-ok" /> : <X size={14} className="mcp-bad" />}
              <span className="mono small">{r.name}</span>
              {r.account && <span className="chip">{r.account}</span>}
              <span className={`xs grow ${r.ok ? 'muted' : 'mcp-bad'}`}>{r.message}</span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

function passthrough(d: ServerDef, drop: string[]): ServerDef {
  const out: ServerDef = {}
  for (const [k, v] of Object.entries(d)) if (!drop.includes(k)) out[k] = v
  return out
}

function describeDef(d: ServerDef) {
  const t = transportOf(d)
  if (t === 'stdio') return `stdio · ${[d.command, ...(d.args || [])].join(' ')}`
  return `${t} · ${d.url}`
}

function KVEditor({ label, addLabel, keyHint, rows, setRows }: { label: string; addLabel: string; keyHint: string; rows: KV[]; setRows: (r: KV[]) => void }) {
  const upd = (id: number, p: Partial<KV>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...p } : r)))
  return (
    <Field label={label} hint={rows.length ? 'Values are hidden until you reveal them.' : undefined}>
      <div className="col mcp-list-edit">
        {rows.map((r) => (
          <div key={r.id} className="row mcp-edit-row">
            <input className="input mono mcp-kv-k" value={r.k} placeholder={keyHint} spellCheck={false} autoComplete="off" onChange={(e) => upd(r.id, { k: e.target.value })} />
            <input
              className="input mono grow"
              type={r.show ? 'text' : 'password'}
              value={r.v}
              placeholder="value"
              spellCheck={false}
              autoComplete="new-password"
              onChange={(e) => upd(r.id, { v: e.target.value })}
            />
            <Button
              size="sm"
              variant="quiet"
              iconOnly
              icon={r.show ? <EyeOff size={14} /> : <Eye size={14} />}
              aria-label={r.show ? 'Hide value' : 'Reveal value'}
              title={r.show ? 'Hide' : 'Reveal'}
              onClick={() => upd(r.id, { show: !r.show })}
            />
            <Button size="sm" variant="quiet" iconOnly icon={<X size={14} />} aria-label="Remove" onClick={() => setRows(rows.filter((x) => x.id !== r.id))} />
          </div>
        ))}
        <div>
          <Button size="sm" variant="quiet" icon={<Plus size={14} />} onClick={() => setRows([...rows, { id: ++seq, k: '', v: '', show: true }])}>
            {addLabel}
          </Button>
        </div>
      </div>
    </Field>
  )
}

function WhereFields({
  scope,
  setScope,
  picked,
  setPicked,
  root,
  setRoot,
  accounts,
  projects,
  home,
  editing,
}: {
  scope: WritableScope
  setScope: (s: WritableScope) => void
  picked: string[]
  setPicked: (a: string[]) => void
  root: string
  setRoot: (r: string) => void
  accounts: McpAccount[]
  projects: ProjectChoice[]
  home: string
  editing?: Location
}) {
  const [browse, setBrowse] = useState(false)
  const known = projects.some((p) => p.root === root)
  const toggle = (n: string) => setPicked(picked.includes(n) ? picked.filter((x) => x !== n) : [...picked, n])
  const scopeHint = {
    user: 'Available in every project, for the accounts you choose.',
    local: 'Only in this project, only for you, for the accounts you choose.',
    project: 'Written to .mcp.json in the project, shared with everyone who opens it.',
  }[scope]
  return (
    <>
      <Field label="Where" hint={scopeHint}>
        <div className="mcp-seg">
          <Tabs
            value={scope}
            onChange={setScope}
            items={[
              { value: 'user', label: 'User' },
              { value: 'local', label: 'Local' },
              { value: 'project', label: 'Project' },
            ]}
          />
        </div>
      </Field>

      {scope !== 'project' && (
        <Field
          label={
            <span className="row">
              <span>Accounts</span>
              {accounts.length > 1 && (
                <button type="button" className="mcp-link xs" onClick={() => setPicked(picked.length === accounts.length ? [] : accounts.map((a) => a.name))}>
                  {picked.length === accounts.length ? 'Clear' : 'All accounts'}
                </button>
              )}
            </span>
          }
          hint={editing && editing.scope === scope ? 'Accounts you leave unticked keep their current copy.' : undefined}
        >
          <div className="mcp-account-picks">
            {accounts.map((a) => (
              <button
                key={a.name}
                type="button"
                className="mcp-pick"
                aria-pressed={picked.includes(a.name)}
                onClick={() => toggle(a.name)}
                title={a.configDir || '~/.claude.json'}
              >
                <span className="mcp-check">{picked.includes(a.name) && <Check size={12} />}</span>
                {a.name}
              </button>
            ))}
          </div>
        </Field>
      )}

      {scope !== 'user' && (
        <Field label="Project">
          <div className="row">
            <select
              className="select grow"
              value={known ? root : root ? '__custom' : ''}
              onChange={(e) => {
                if (e.target.value === '__browse') setBrowse(true)
                else if (e.target.value !== '__custom') setRoot(e.target.value)
              }}
            >
              <option value="">Choose a project</option>
              {projects.map((p) => (
                <option key={p.root} value={p.root}>
                  {p.name} · {shortRoot(p.root, home)}
                </option>
              ))}
              {root && !known && <option value="__custom">{shortRoot(root, home)}</option>}
              <option value="__browse">Another folder…</option>
            </select>
            <Button iconOnly icon={<FolderOpen size={15} />} aria-label="Browse for a folder" title="Browse" onClick={() => setBrowse(!browse)} />
          </div>
          {browse && (
            <div style={{ marginTop: 8 }}>
              <FolderBrowser
                start={root || '~'}
                onPick={(p) => {
                  setRoot(p)
                  setBrowse(false)
                }}
                onCancel={() => setBrowse(false)}
              />
            </div>
          )}
        </Field>
      )}
    </>
  )
}
