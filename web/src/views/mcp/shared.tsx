// Shapes, helpers and small pieces shared by the MCP view and its dialogs.
import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

export type Scope = 'user' | 'local' | 'project' | 'plugin'
export type WritableScope = 'user' | 'local' | 'project'
export type Transport = 'stdio' | 'http' | 'sse' | 'ws'

export interface ServerDef {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  [k: string]: unknown
}

export interface Entry {
  scope: Scope
  name: string
  def: ServerDef
  transport: string
  target: string
  account?: string
  root?: string
  plugin?: { id: string; name: string; source: 'installed' | 'synced'; enabled: boolean }
  file: string
}

export interface McpAccount {
  name: string
  isDefault: boolean
  configDir: string | null
  configFile: string
  exists: boolean
}

export type HealthStatus = 'connected' | 'failed' | 'pending' | 'auth' | 'disabled' | 'unconfigured' | 'unknown'

export interface HealthResult {
  key: string
  account: string
  root: string | null
  at: number
  ok: boolean
  error?: string
  servers: Record<string, { status: HealthStatus; text: string; target: string }>
  raw: string
}

export interface Snapshot {
  accounts: McpAccount[]
  entries: Entry[]
  projects: { root: string; name: string; hasMcpJson: boolean }[]
  health: Record<string, HealthResult>
  warnings: string[]
  home: string
  test: boolean
}

export interface OpResult {
  name: string
  account?: string
  root?: string
  ok: boolean
  message: string
}

export interface OpResponse {
  ok: boolean
  results: OpResult[]
}

export interface ProjectChoice {
  root: string
  name: string
}

/** Where an existing server lives, for edits and removals. */
export interface Location {
  scope: WritableScope
  name: string
  accounts: string[]
  root?: string
}

export const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/

export const healthKey = (account: string, root?: string | null) => `${account}|${root || ''}`

export function transportOf(def: ServerDef): Transport {
  const t = String(def.type || '').toLowerCase()
  if (t === 'http' || t === 'sse' || t === 'ws') return t
  if (!t && def.url && !def.command) return 'http'
  return 'stdio'
}

export function sameDef(a: ServerDef | undefined, b: ServerDef | undefined) {
  return stable(a) === stable(b)
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    // `type: "stdio"` and no type mean the same thing.
    return (
      '{' +
      Object.keys(o)
        .filter((k) => o[k] !== undefined && !(k === 'type' && o[k] === 'stdio'))
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stable(o[k]))
        .join(',') +
      '}'
    )
  }
  return JSON.stringify(v ?? null)
}

export function healthTone(s: HealthStatus | undefined): '' | 'accent' | 'rose' | 'sand' {
  if (s === 'connected') return 'accent'
  if (s === 'failed') return 'rose'
  if (s === 'pending' || s === 'auth') return 'sand'
  return ''
}

export function healthLabel(s: HealthStatus) {
  return (
    {
      connected: 'Connected',
      failed: 'Failed',
      pending: 'Pending approval',
      auth: 'Needs sign-in',
      disabled: 'Disabled',
      unconfigured: 'Not configured',
      unknown: 'Unknown',
    } as const
  )[s]
}

/** A status dot: filled when present, a ring when absent, tinted by health. */
export function PresenceDot({ present, status, title }: { present: boolean; status?: HealthStatus; title?: string }) {
  const tone = healthTone(status)
  return <span className={`mcp-presence ${present ? 'on' : 'off'} ${tone}`} title={title} aria-label={title} />
}

export function HealthChip({ status, text, account }: { status: HealthStatus; text?: string; account?: string }) {
  const tone = healthTone(status)
  return (
    <span className={`chip ${tone}`} title={text}>
      {account ? `${account}: ` : ''}
      {healthLabel(status)}
    </span>
  )
}

export function TransportChip({ transport }: { transport: string }) {
  return <span className={`chip mcp-transport ${transport === 'stdio' ? '' : 'lavender'}`}>{transport}</span>
}

/** A key and a masked value with a per-row reveal toggle. */
export function SecretRow({ k, v }: { k: string; v: string }) {
  const [show, setShow] = useState(false)
  return (
    <div className="mcp-kv-row">
      <span className="mono xs mcp-kv-key truncate" title={k}>
        {k}
      </span>
      <span className={`mono xs grow ${show ? '' : 'muted'} mcp-kv-val`}>{show ? v || '(empty)' : '••••'}</span>
      <button type="button" className="mcp-reveal" onClick={() => setShow(!show)} aria-label={show ? `Hide ${k}` : `Reveal ${k}`} title={show ? 'Hide' : 'Reveal'}>
        {show ? <EyeOff size={13} /> : <Eye size={13} />}
      </button>
    </div>
  )
}

/** Read-only details of a definition, secrets masked. */
export function DefDetails({ def }: { def: ServerDef }) {
  const t = transportOf(def)
  const kv = t === 'stdio' ? def.env : def.headers
  const entries = Object.entries(kv || {})
  return (
    <div className="mcp-def">
      {t === 'stdio' ? (
        <div className="mcp-def-line">
          <span className="xs muted mcp-def-label">Command</span>
          <code className="mcp-cmd">
            {def.command}
            {(def.args || []).map((a, i) => (
              <span key={i} className="mcp-arg">
                {' '}
                {/\s/.test(a) ? JSON.stringify(a) : a}
              </span>
            ))}
          </code>
        </div>
      ) : (
        <div className="mcp-def-line">
          <span className="xs muted mcp-def-label">URL</span>
          <code className="mcp-cmd">{def.url}</code>
        </div>
      )}
      {entries.length > 0 && (
        <div className="mcp-def-line">
          <span className="xs muted mcp-def-label">{t === 'stdio' ? 'Environment' : 'Headers'}</span>
          <div className="grow mcp-kv">
            {entries.map(([k, v]) => (
              <SecretRow key={k} k={k} v={String(v)} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function summarize(r: OpResponse, verb: string) {
  const ok = r.results.filter((x) => x.ok).length
  const bad = r.results.filter((x) => !x.ok)
  if (!bad.length) {
    const names = [...new Set(r.results.map((x) => x.name))]
    const where = [...new Set(r.results.map((x) => x.account || '.mcp.json'))]
    return { kind: 'success' as const, title: verb, body: `${names.join(', ')} · ${where.join(', ')}` }
  }
  return {
    kind: 'error' as const,
    title: ok ? `${verb}, with problems` : `Couldn't finish`,
    body: bad.map((x) => `${x.name}${x.account ? ` (${x.account})` : ''}: ${x.message}`).join('\n'),
  }
}

export function shortRoot(p: string | undefined, home: string) {
  if (!p) return ''
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p
}

export function lastSeg(p: string) {
  return p.split('/').filter(Boolean).pop() || p
}
