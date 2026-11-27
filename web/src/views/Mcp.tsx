// MCP servers across every Claude account: user, local, project and plugin.
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, ChevronRight, ClipboardCopy, Copy, FileJson, Pencil, Plug, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import '../styles/mcp.css'
import { Button, Empty, Panel, Spinner } from '../components/ui'
import { api, q } from '../lib/api'
import { ago, plural } from '../lib/format'
import { toast, useStore } from '../lib/store'
import { CopyDialog, RemoveDialog } from './mcp/dialogs'
import { type FormInit, ServerForm } from './mcp/ServerForm'
import {
  DefDetails,
  type Entry,
  HealthChip,
  type HealthResult,
  type HealthStatus,
  type Location,
  PresenceDot,
  type ProjectChoice,
  type ServerDef,
  type Snapshot,
  TransportChip,
  healthKey,
  healthLabel,
  healthTone,
  lastSeg,
  sameDef,
  shortRoot,
} from './mcp/shared'

interface ApiProject {
  root: string
  name?: string
}

export default function McpView() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [apiProjects, setApiProjects] = useState<ApiProject[]>([])
  const sessions = useStore((s) => s.status?.sessions)
  const storeAccounts = useStore((s) => s.status?.accounts)
  const [form, setForm] = useState<FormInit | null>(null)
  const [removing, setRemoving] = useState<Location | null>(null)
  const [copying, setCopying] = useState<string | null>(null)
  const [checking, setChecking] = useState<string[]>([])
  const [open, setOpen] = useState<string[]>([])
  const [filter, setFilter] = useState('')

  const sessionRoots = useMemo(() => [...new Set((sessions || []).map((s) => s.projectRoot).filter(Boolean))].sort(), [sessions])
  const sessionKey = sessionRoots.join('\n')

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true)
      try {
        let projs: ApiProject[] = []
        try {
          const r = await api.get<ApiProject[] | { projects: ApiProject[] }>('/api/projects')
          projs = (Array.isArray(r) ? r : r?.projects || []).filter((p) => p && typeof p.root === 'string')
        } catch {
          // Projects are optional; sessions and known configs still give us roots.
        }
        setApiProjects(projs)
        const roots = [...new Set([...projs.map((p) => p.root), ...sessionKey.split('\n').filter(Boolean)])]
        const s = await api.get<Snapshot>('/api/mcp' + q({ roots: roots.length ? JSON.stringify(roots) : undefined }))
        setSnap(s)
        setError('')
      } catch (e: any) {
        setError(e.message)
      } finally {
        setLoading(false)
      }
    },
    [sessionKey],
  )

  useEffect(() => {
    load()
  }, [load])

  const accounts = snap?.accounts || []
  const accountNames = accounts.map((a) => a.name)
  const home = snap?.home || ''
  const emailOf = (name: string) => storeAccounts?.find((a) => a.name === name)?.email || ''

  const projectChoices: ProjectChoice[] = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of apiProjects) m.set(p.root, p.name || lastSeg(p.root))
    for (const r of sessionRoots) if (!m.has(r)) m.set(r, lastSeg(r))
    for (const p of snap?.projects || []) if (!m.has(p.root)) m.set(p.root, p.name)
    return [...m.entries()].map(([root, name]) => ({ root, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [apiProjects, sessionRoots, snap])

  const f = filter.trim().toLowerCase()
  const match = (e: Entry) => !f || e.name.toLowerCase().includes(f) || e.target.toLowerCase().includes(f) || (e.plugin?.name || '').toLowerCase().includes(f)
  const entries = (snap?.entries || []).filter(match)
  const user = entries.filter((e) => e.scope === 'user')
  const local = entries.filter((e) => e.scope === 'local')
  const project = entries.filter((e) => e.scope === 'project')
  const plugin = entries.filter((e) => e.scope === 'plugin')

  const health = snap?.health || {}
  const statusOf = (account: string, root: string | null | undefined, name: string) => health[healthKey(account, root)]?.servers[name]

  async function check(account: string, root?: string) {
    const key = healthKey(account, root)
    setChecking((c) => [...c, key])
    try {
      const r = await api.post<HealthResult>('/api/mcp/health', { account, root })
      setSnap((s) => (s ? { ...s, health: { ...s.health, [r.key]: r } } : s))
      if (r.error) toast({ kind: 'error', title: `Health check for ${account} had trouble`, body: r.error })
    } catch (e: any) {
      toast({ kind: 'error', title: `Couldn't check ${account}`, body: e.message })
    } finally {
      setChecking((c) => c.filter((k) => k !== key))
    }
  }

  const toggleOpen = (id: string) => setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))

  const copyJson = (name: string, def: ServerDef) => {
    navigator.clipboard
      ?.writeText(JSON.stringify({ mcpServers: { [name]: def } }, null, 2))
      .then(() => toast({ kind: 'success', title: 'Copied as JSON', body: 'Includes any secrets in the definition.' }, 3000))
      .catch(() => toast({ kind: 'error', title: "Couldn't copy to the clipboard" }))
  }

  const total = (snap?.entries || []).filter((e) => e.scope !== 'plugin')
  const uniqueNames = new Set(total.map((e) => `${e.scope}|${e.root || ''}|${e.name}`)).size

  return (
    <div className="view mcp-view">
      <div className="view-head">
        <div>
          <h1 className="view-title">MCP servers</h1>
          <p className="view-sub">
            {snap
              ? `${plural(uniqueNames, 'server')} configured across ${plural(accounts.length, 'account')}${snap.test ? ' · test mode' : ''}`
              : 'Tools your Claude accounts can reach, by scope.'}
          </p>
        </div>
        <div className="row">
          <label className="mcp-search">
            <Search size={14} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter servers" spellCheck={false} />
          </label>
          <Button variant="quiet" iconOnly icon={<RefreshCw size={15} className={loading ? 'spin' : ''} />} aria-label="Refresh" title="Refresh" onClick={() => load()} />
          <Button icon={<FileJson size={15} />} onClick={() => setForm({ paste: true })} disabled={!snap}>
            Paste JSON
          </Button>
          <Button variant="primary" icon={<Plus size={15} />} onClick={() => setForm({})} disabled={!snap}>
            Add server
          </Button>
        </div>
      </div>

      {error && (
        <Panel>
          <div className="small mcp-bad" style={{ paddingTop: 12 }}>
            {error}
          </div>
        </Panel>
      )}

      {!snap && !error && (
        <div className="empty">
          <Spinner />
        </div>
      )}

      {snap && (
        <div className="col mcp-sections">
          {snap.warnings.map((w) => (
            <div key={w} className="small mcp-warning">
              {w}
            </div>
          ))}

          {/* ---------------- user scope: presence matrix ---------------- */}
          <Panel
            title="User"
            sub="Available in every project, per account"
            bodyClass="mcp-panel-body"
            actions={
              <Button size="sm" variant="quiet" icon={<Activity size={14} />} busy={accountNames.some((a) => checking.includes(healthKey(a)))} onClick={() => accountNames.forEach((a) => check(a))}>
                Check all accounts
              </Button>
            }
          >
            <Matrix
              accounts={accountNames}
              emailOf={emailOf}
              health={health}
              checking={checking}
              onCheck={(a) => check(a)}
              empty={
                <Empty icon={<Plug size={22} />} title={f ? 'No user servers match' : 'No user servers yet'} action={!f && <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => setForm({ scope: 'user' })}>Add server</Button>}>
                  {!f && 'User servers follow an account into every project. Add one here and choose which accounts get it.'}
                </Empty>
              }
              rows={groupBy(user, (e) => e.name).map(([name, list]) => {
                const defs = Object.fromEntries(list.map((e) => [e.account!, e.def]))
                const first = list[0]
                const allSame = list.every((e) => sameDef(e.def, first.def))
                const id = `user|${name}`
                const has = list.map((e) => e.account!)
                return {
                  id,
                  name,
                  transport: first.transport,
                  target: first.target,
                  differs: !allSame,
                  cells: accountNames.map((a) => {
                    const h = statusOf(a, null, name)
                    return { present: !!defs[a], status: h?.status, title: cellTitle(a, !!defs[a], h?.status, h?.text) }
                  }),
                  open: open.includes(id),
                  onToggle: () => toggleOpen(id),
                  actions: (
                    <>
                      {has.length < accountNames.length && (
                        <Button size="sm" variant="quiet" iconOnly icon={<Copy size={14} />} title="Copy to other accounts" aria-label={`Copy ${name} to other accounts`} onClick={() => setCopying(name)} />
                      )}
                      <Button
                        size="sm"
                        variant="quiet"
                        iconOnly
                        icon={<Pencil size={14} />}
                        title="Edit"
                        aria-label={`Edit ${name}`}
                        onClick={() => setForm({ location: { scope: 'user', name, accounts: allSame ? has : [has[0]] }, def: first.def })}
                      />
                      <Button size="sm" variant="quiet" iconOnly icon={<Trash2 size={14} />} title="Remove" aria-label={`Remove ${name}`} onClick={() => setRemoving({ scope: 'user', name, accounts: has })} />
                    </>
                  ),
                  details: (
                    <UserDetails
                      name={name}
                      list={list}
                      allSame={allSame}
                      health={health}
                      onEdit={(acct, def) => setForm({ location: { scope: 'user', name, accounts: [acct] }, def })}
                      onCopyJson={copyJson}
                    />
                  ),
                }
              })}
            />
            <Connectors snap={snap} />
          </Panel>

          {/* ---------------- local scope ---------------- */}
          <Panel
            title="Local"
            sub="One project, one account, only for you"
            bodyClass="mcp-panel-body"
            actions={
              <Button size="sm" variant="quiet" icon={<Plus size={14} />} onClick={() => setForm({ scope: 'local' })}>
                Add local server
              </Button>
            }
          >
            {local.length === 0 ? (
              <p className="small muted mcp-quiet-empty">{f ? 'No local servers match.' : 'No local servers. They suit personal tools or credentials you only need in one project.'}</p>
            ) : (
              groupBy(local, (e) => e.root!).map(([root, list]) => {
                const accts = [...new Set(list.map((e) => e.account!))]
                return (
                  <div key={root} className="mcp-group">
                    <GroupHead
                      title={lastSeg(root)}
                      path={shortRoot(root, home)}
                      actions={accts.map((a) => (
                        <CheckButton key={a} label={`Check ${a}`} busy={checking.includes(healthKey(a, root))} at={health[healthKey(a, root)]?.at} onClick={() => check(a, root)} />
                      ))}
                    />
                    <div className="mcp-rows">
                      {groupBy(list, (e) => e.name).map(([name, same]) => {
                        const id = `local|${root}|${name}`
                        const sameEverywhere = same.every((e) => sameDef(e.def, same[0].def))
                        const accs = same.map((e) => e.account!)
                        return (
                          <Row
                            key={id}
                            name={name}
                            entry={same[0]}
                            open={open.includes(id)}
                            onToggle={() => toggleOpen(id)}
                            badges={
                              <>
                                {same.map((e) => {
                                  const h = statusOf(e.account!, root, name)
                                  return h ? <HealthChip key={e.account} status={h.status} text={h.text} account={e.account} /> : <span key={e.account} className="chip">{e.account}</span>
                                })}
                              </>
                            }
                            actions={
                              <>
                                <Button
                                  size="sm"
                                  variant="quiet"
                                  iconOnly
                                  icon={<Pencil size={14} />}
                                  title="Edit"
                                  aria-label={`Edit ${name}`}
                                  onClick={() => setForm({ location: { scope: 'local', name, accounts: sameEverywhere ? accs : [accs[0]], root }, def: same[0].def })}
                                />
                                <Button size="sm" variant="quiet" iconOnly icon={<Trash2 size={14} />} title="Remove" aria-label={`Remove ${name}`} onClick={() => setRemoving({ scope: 'local', name, accounts: accs, root })} />
                              </>
                            }
                            details={
                              sameEverywhere ? (
                                <DetailBlock def={same[0].def} name={name} onCopyJson={copyJson} label={accs.length > 1 ? `Same in ${accs.join(', ')}` : undefined} />
                              ) : (
                                same.map((e) => (
                                  <DetailBlock
                                    key={e.account}
                                    def={e.def}
                                    name={name}
                                    label={e.account}
                                    onCopyJson={copyJson}
                                    onEdit={() => setForm({ location: { scope: 'local', name, accounts: [e.account!], root }, def: e.def })}
                                  />
                                ))
                              )
                            }
                          />
                        )
                      })}
                    </div>
                  </div>
                )
              })
            )}
          </Panel>

          {/* ---------------- project scope ---------------- */}
          <Panel
            title="Project"
            sub="Shared through .mcp.json with everyone in the project"
            bodyClass="mcp-panel-body"
            actions={
              <Button size="sm" variant="quiet" icon={<Plus size={14} />} onClick={() => setForm({ scope: 'project' })}>
                Add project server
              </Button>
            }
          >
            {project.length === 0 ? (
              <p className="small muted mcp-quiet-empty">{f ? 'No project servers match.' : 'No .mcp.json servers in your known projects. Add one to share a tool with a whole team.'}</p>
            ) : (
              groupBy(project, (e) => e.root!).map(([root, list]) => (
                <div key={root} className="mcp-group">
                  <GroupHead
                    title={lastSeg(root)}
                    path={`${shortRoot(root, home)}/.mcp.json`}
                    actions={<ProjectCheck accounts={accountNames} root={root} checking={checking} health={health} onCheck={check} />}
                  />
                  <div className="mcp-rows">
                    {list.map((e) => {
                      const id = `project|${root}|${e.name}`
                      const results = accountNames.map((a) => ({ a, h: statusOf(a, root, e.name) })).filter((x) => x.h)
                      return (
                        <Row
                          key={id}
                          name={e.name}
                          entry={e}
                          open={open.includes(id)}
                          onToggle={() => toggleOpen(id)}
                          badges={results.map(({ a, h }) => <HealthChip key={a} status={h!.status} text={h!.text} account={a} />)}
                          actions={
                            <>
                              <Button size="sm" variant="quiet" iconOnly icon={<Pencil size={14} />} title="Edit" aria-label={`Edit ${e.name}`} onClick={() => setForm({ location: { scope: 'project', name: e.name, accounts: [], root }, def: e.def })} />
                              <Button size="sm" variant="quiet" iconOnly icon={<Trash2 size={14} />} title="Remove" aria-label={`Remove ${e.name}`} onClick={() => setRemoving({ scope: 'project', name: e.name, accounts: [], root })} />
                            </>
                          }
                          details={<DetailBlock def={e.def} name={e.name} onCopyJson={copyJson} />}
                        />
                      )
                    })}
                  </div>
                </div>
              ))
            )}
          </Panel>

          {/* ---------------- plugins ---------------- */}
          <Panel title="Plugins" sub="Provided by installed plugins; manage them in Claude Code" bodyClass="mcp-panel-body">
            <Matrix
              accounts={accountNames}
              emailOf={emailOf}
              health={health}
              checking={checking}
              onCheck={(a) => check(a)}
              empty={<p className="small muted mcp-quiet-empty">{f ? 'No plugin servers match.' : 'None of your plugins bring MCP servers.'}</p>}
              rows={groupBy(plugin, (e) => `${e.plugin?.name}|${e.plugin?.source}`).map(([key, list]) => {
                const first = list[0]
                const id = `plugin|${key}`
                const servers = groupBy(list, (e) => e.name)
                const cells = accountNames.map((a) => {
                  const mine = list.filter((e) => e.account === a)
                  const enabled = mine.some((e) => e.plugin?.enabled !== false)
                  const h = health[healthKey(a)]
                  const statuses = h ? mine.map((e) => h.servers[e.name]?.status).filter(Boolean) as HealthStatus[] : []
                  const agg: HealthStatus | undefined = statuses.includes('failed')
                    ? 'failed'
                    : statuses.some((x) => x === 'auth' || x === 'pending')
                      ? 'auth'
                      : statuses.length && statuses.every((x) => x === 'connected')
                        ? 'connected'
                        : undefined
                  const counts = statuses.length ? summarizeStatuses(statuses) : ''
                  return {
                    present: enabled,
                    status: enabled ? agg : undefined,
                    title: !mine.length ? `${a}: not installed` : !enabled ? `${a}: plugin disabled` : `${a}: ${counts || 'installed'}`,
                    dim: mine.length > 0 && !enabled,
                  }
                })
                return {
                  id,
                  name: first.plugin?.name || first.name,
                  sub: <span className="xs muted">{first.plugin?.source === 'synced' ? 'From your organization' : 'Installed'}</span>,
                  target: servers.map(([n]) => n.replace(/^plugin:[^:]+:/, '')).join(', '),
                  sans: true,
                  cells,
                  open: open.includes(id),
                  onToggle: () => toggleOpen(id),
                  details: (
                    <div className="mcp-plugin-servers">
                      {servers.map(([n, es]) => {
                        const e = es[0]
                        const checks = es
                          .map((x) => ({ a: x.account!, h: health[healthKey(x.account!)] }))
                          .filter((x) => x.h)
                        return (
                          <div key={n} className="mcp-plugin-server">
                            <div className="row mcp-row-title">
                              <span className="mono mcp-name">{n.replace(/^plugin:[^:]+:/, '')}</span>
                              <TransportChip transport={e.transport} />
                              <span className="grow" />
                              <span className="row mcp-badges">
                                {checks.map(({ a, h }) => {
                                  const st = h!.servers[n]
                                  return st ? (
                                    <HealthChip key={a} status={st.status} text={st.text} account={a} />
                                  ) : (
                                    <span key={a} className="chip" title="Claude skips plugin servers that duplicate a connector or another server">
                                      {a}: not loaded
                                    </span>
                                  )
                                })}
                              </span>
                            </div>
                            <DefDetails def={e.def} />
                          </div>
                        )
                      })}
                      <span className="xs muted">From {shortRoot(first.file, home)}</span>
                    </div>
                  ),
                }
              })}
            />
          </Panel>
        </div>
      )}

      {form && snap && (
        <ServerForm init={form} accounts={snap.accounts} projects={projectChoices} home={home} onClose={() => setForm(null)} onSaved={() => load(true)} />
      )}
      {removing && <RemoveDialog loc={removing} home={home} onClose={() => setRemoving(null)} onDone={() => load(true)} />}
      {copying && snap && (
        <CopyDialog
          name={copying}
          defs={Object.fromEntries(snap.entries.filter((e) => e.scope === 'user' && e.name === copying).map((e) => [e.account!, e.def]))}
          accounts={accountNames}
          onClose={() => setCopying(null)}
          onDone={() => load(true)}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------- pieces

function groupBy<T>(items: T[], key: (t: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>()
  for (const i of items) {
    const k = key(i)
    const l = m.get(k)
    if (l) l.push(i)
    else m.set(k, [i])
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

function summarizeStatuses(list: HealthStatus[]) {
  const m = new Map<HealthStatus, number>()
  for (const s of list) m.set(s, (m.get(s) || 0) + 1)
  return [...m.entries()].map(([s, n]) => `${n} ${healthLabel(s).toLowerCase()}`).join(', ')
}

function cellTitle(account: string, present: boolean, status?: HealthStatus, text?: string) {
  if (!present) return `${account}: not configured`
  if (!status) return `${account}: configured`
  return `${account}: ${healthLabel(status)}${text && status !== 'connected' ? ` (${text})` : ''}`
}

interface MatrixRow {
  id: string
  name: string
  sub?: ReactNode
  transport?: string
  target: string
  sans?: boolean
  differs?: boolean
  cells: { present: boolean; status?: HealthStatus; title: string; dim?: boolean }[]
  open: boolean
  onToggle: () => void
  actions?: ReactNode
  details: ReactNode
}

function Matrix({
  accounts,
  emailOf,
  health,
  checking,
  onCheck,
  rows,
  empty,
}: {
  accounts: string[]
  emailOf: (a: string) => string
  health: Record<string, HealthResult>
  checking: string[]
  onCheck: (a: string) => void
  rows: MatrixRow[]
  empty: ReactNode
}) {
  if (!rows.length) return <>{empty}</>
  const cols = `minmax(0, 1fr) repeat(${accounts.length}, 68px) 96px`
  return (
    <div className="mcp-matrix" role="table">
      <div className="mcp-matrix-row mcp-matrix-head" role="row" style={{ gridTemplateColumns: cols }}>
        <span className="xs muted" role="columnheader">
          Server
        </span>
        {accounts.map((a) => {
          const h = health[healthKey(a)]
          const busy = checking.includes(healthKey(a))
          return (
            <span key={a} className="mcp-acct-head" role="columnheader" title={[a, emailOf(a), h ? `Checked ${ago(h.at)}` : ''].filter(Boolean).join('\n')}>
              <span className="xs truncate">{a}</span>
              <button type="button" className="mcp-check-mini" onClick={() => onCheck(a)} disabled={busy} aria-label={`Check health for ${a}`} title={h ? `Checked ${ago(h.at)}. Check again` : 'Check health'}>
                {busy ? <Spinner size={11} /> : <Activity size={11} />}
              </button>
            </span>
          )
        })}
        <span />
      </div>
      {rows.map((r) => (
        <Fragment key={r.id}>
          <div className="mcp-matrix-row mcp-row-main" role="row" style={{ gridTemplateColumns: cols }} aria-expanded={r.open}>
            <button type="button" className="mcp-row-toggle" onClick={r.onToggle}>
              <ChevronRight size={14} className={`mcp-chev ${r.open ? 'open' : ''}`} />
              <span className="mcp-row-text">
                <span className="row mcp-row-title">
                  <span className={`mcp-name truncate ${r.sans ? 'mcp-name-sans' : 'mono'}`}>{r.name}</span>
                  {r.transport && <TransportChip transport={r.transport} />}
                  {r.differs && <span className="chip sand">Differs</span>}
                  {r.sub}
                </span>
                <span className={`xs truncate mcp-target ${r.sans ? '' : 'mono'}`} title={r.target}>
                  {r.target}
                </span>
              </span>
            </button>
            {r.cells.map((c, i) => (
              <span key={accounts[i]} className={`mcp-cell ${c.dim ? 'dim' : ''}`} role="cell">
                <PresenceDot present={c.present} status={c.status} title={c.title} />
              </span>
            ))}
            <span className="row mcp-actions">{r.actions}</span>
          </div>
          {r.open && <div className="mcp-details">{r.details}</div>}
        </Fragment>
      ))}
    </div>
  )
}

function Row({
  name,
  entry,
  open,
  onToggle,
  badges,
  actions,
  details,
}: {
  name: string
  entry: Entry
  open: boolean
  onToggle: () => void
  badges?: ReactNode
  actions?: ReactNode
  details: ReactNode
}) {
  return (
    <>
      <div className="mcp-row mcp-row-main" aria-expanded={open}>
        <button type="button" className="mcp-row-toggle" onClick={onToggle}>
          <ChevronRight size={14} className={`mcp-chev ${open ? 'open' : ''}`} />
          <span className="mcp-row-text">
            <span className="row mcp-row-title">
              <span className="mono mcp-name truncate">{name}</span>
              <TransportChip transport={entry.transport} />
            </span>
            <span className="mono xs truncate mcp-target" title={entry.target}>
              {entry.target}
            </span>
          </span>
        </button>
        <span className="row mcp-badges">{badges}</span>
        <span className="row mcp-actions">{actions}</span>
      </div>
      {open && <div className="mcp-details">{details}</div>}
    </>
  )
}

function DetailBlock({ def, name, label, onEdit, onCopyJson }: { def: ServerDef; name: string; label?: string; onEdit?: () => void; onCopyJson: (n: string, d: ServerDef) => void }) {
  return (
    <div className="mcp-detail-block">
      <div className="row mcp-detail-head">
        {label && <span className="xs muted grow">{label}</span>}
        {!label && <span className="grow" />}
        {onEdit && (
          <Button size="sm" variant="quiet" icon={<Pencil size={13} />} onClick={onEdit}>
            Edit
          </Button>
        )}
        <Button size="sm" variant="quiet" icon={<ClipboardCopy size={13} />} onClick={() => onCopyJson(name, def)}>
          Copy JSON
        </Button>
      </div>
      <DefDetails def={def} />
    </div>
  )
}

function UserDetails({
  name,
  list,
  allSame,
  health,
  onEdit,
  onCopyJson,
}: {
  name: string
  list: Entry[]
  allSame: boolean
  health: Record<string, HealthResult>
  onEdit: (account: string, def: ServerDef) => void
  onCopyJson: (n: string, d: ServerDef) => void
}) {
  const checked = list.map((e) => ({ a: e.account!, h: health[healthKey(e.account!)]?.servers[name] })).filter((x) => x.h)
  return (
    <>
      {checked.length > 0 && (
        <div className="mcp-health-lines">
          {checked.map(({ a, h }) => (
            <div key={a} className="row small">
              <HealthChip status={h!.status} text={h!.text} account={a} />
              {h!.status !== 'connected' && <span className="xs muted truncate grow" title={h!.text}>{h!.text}</span>}
            </div>
          ))}
        </div>
      )}
      {allSame ? (
        <DetailBlock def={list[0].def} name={name} onCopyJson={onCopyJson} label={list.length > 1 ? `Same in ${list.map((e) => e.account).join(', ')}` : `In ${list[0].account}`} />
      ) : (
        list.map((e) => <DetailBlock key={e.account} def={e.def} name={name} label={e.account} onCopyJson={onCopyJson} onEdit={() => onEdit(e.account!, e.def)} />)
      )}
    </>
  )
}

function GroupHead({ title, path, actions }: { title: string; path: string; actions?: ReactNode }) {
  return (
    <div className="row mcp-group-head">
      <span className="mcp-group-title">{title}</span>
      <span className="xs muted mono truncate grow" title={path}>
        {path}
      </span>
      <span className="row mcp-group-actions">{actions}</span>
    </div>
  )
}

function CheckButton({ label, busy, at, onClick }: { label: string; busy: boolean; at?: number; onClick: () => void }) {
  return (
    <Button size="sm" variant="quiet" icon={<Activity size={13} />} busy={busy} onClick={onClick} title={at ? `Checked ${ago(at)}` : 'Runs claude mcp list; can take a little while'}>
      {label}
    </Button>
  )
}

function ProjectCheck({
  accounts,
  root,
  checking,
  health,
  onCheck,
}: {
  accounts: string[]
  root: string
  checking: string[]
  health: Record<string, HealthResult>
  onCheck: (a: string, root: string) => void
}) {
  const [acct, setAcct] = useState(accounts[0] || 'default')
  const key = healthKey(acct, root)
  return (
    <>
      {accounts.length > 1 && (
        <select className="select mcp-mini-select" value={acct} onChange={(e) => setAcct(e.target.value)} aria-label="Account to check with">
          {accounts.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      )}
      <CheckButton label="Check" busy={checking.includes(key)} at={health[key]?.at} onClick={() => onCheck(acct, root)} />
    </>
  )
}

/** Servers `claude mcp list` reported that aren't in any file we read: claude.ai connectors and the like. */
function Connectors({ snap }: { snap: Snapshot }) {
  const known = new Set(snap.entries.map((e) => e.name))
  const lines = snap.accounts
    .map((a) => {
      const h = snap.health[healthKey(a.name)]
      if (!h) return null
      // Unconfigured plugin placeholders are noise; everything else unknown to us is a connector.
      const extra = Object.entries(h.servers).filter(([n, s]) => !known.has(n) && s.status !== 'unconfigured' && !n.startsWith('plugin:'))
      return extra.length ? { account: a.name, extra } : null
    })
    .filter(Boolean) as { account: string; extra: [string, HealthResult['servers'][string]][] }[]
  if (!lines.length) return null
  const total = lines.reduce((n, l) => n + l.extra.length, 0)
  const connected = lines.reduce((n, l) => n + l.extra.filter(([, s]) => s.status === 'connected').length, 0)
  return (
    <details className="mcp-connectors">
      <summary className="small">
        <ChevronRight size={13} className="mcp-chev" />
        <span>Connectors from claude.ai</span>
        <span className="xs muted">
          {total} reported{connected ? `, ${connected} connected` : ''}
        </span>
      </summary>
      {lines.map((l) => (
        <div key={l.account} className="row mcp-connector-line">
          <span className="xs mcp-connector-acct">{l.account}</span>
          <span className="row mcp-connector-chips">
            {l.extra.map(([n, s]) => (
              <span key={n} className={`chip ${healthTone(s.status)}`} title={`${s.target}\n${healthLabel(s.status)}${s.status === 'connected' ? '' : `: ${s.text}`}`}>
                {n.replace(/^claude\.ai /, '')}
              </span>
            ))}
          </span>
        </div>
      ))}
    </details>
  )
}
