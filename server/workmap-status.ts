// A project's own status: the work items it lists, what each status is
// worth, and the percentages it wants shown. The project says all of it in
// .central/status.json, which names a JSON file of items and, if it has
// one, a JSON file of the decisions waiting on its owner. Central reads
// these, from the default branch when they are committed there and from
// the working tree otherwise, and never writes them.
// scripts/workmap-status-test.mjs checks it.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './workmap-git.ts'

export const STATUS_FILE = '.central/status.json'

type Where = Record<string, unknown>

export interface StatusConfig {
  title?: string
  items?: {
    file?: string
    /** The key that holds the list, when the file is not a list itself. */
    path?: string
    id?: string
    title?: string
    group?: string
    status?: string
    weight?: string
    when?: string
    /** The field naming the item's spec or plan, when its id is not that. */
    ref?: string
    /** What a weight counts: "plan-weeks", "points". */
    unit?: string
  }
  /** What each status is worth, from 0 to 1. */
  statuses?: Record<string, number>
  metrics?: { title?: string; where?: Where; by?: string; start?: string; end?: string }[]
  decisions?: {
    file?: string
    path?: string
    id?: string
    title?: string
    status?: string
    /** The statuses that still wait; without it, every status not worth 1. */
    open?: string[]
    priority?: string
    neededBy?: string
    detail?: string
    kind?: string
    /** The field naming the item it holds up; without it, the items its text names. */
    item?: string
    /** The fields whose text is searched for item ids. */
    mentions?: string[]
  }
}

export interface StatusItem {
  id: string
  title: string
  group: string
  status: string
  /** How far along its status puts it, 0 to 1. */
  fraction: number
  /** The status it is filed under: the one of the project's statuses its own begins with. */
  column: string
  weight: number
  when: string
  ref: string
  /** The plan or spec file it is built from, when the project has one. */
  plan: string | null
  /** That file's tasks or criteria: how many are done or look done. */
  parts: { settled: number; total: number } | null
  sessions: string[]
  /** The ids of the decisions waiting that name it. */
  decisions: string[]
}

export interface StatusDecision {
  id: string
  title: string
  status: string
  priority: string
  neededBy: string
  detail: string
  kind: string
  items: string[]
}

export interface StatusMetric {
  title: string
  kind: 'weight' | 'count' | 'time'
  percent: number
  done: number
  total: number
  unit: string
}

export interface ProjectStatus {
  file: string
  title: string
  /** The items file and the fields an item's id and status are in: what a change of status has to edit. */
  itemsFile: string
  fields: { id: string; status: string }
  /** Every status an item can be filed under, in the project's order. */
  columns: string[]
  metrics: StatusMetric[]
  groups: { name: string; percent: number; items: StatusItem[] }[]
  /** The decisions still waiting, most pressing first. */
  decisions: StatusDecision[]
  /** What could not be read or made sense of. */
  problems: string[]
}

const DONE = /^(done|complete|completed|finished|merged|shipped|closed|resolved)\b/i
const PRIORITY = ['critical', 'urgent', 'high', 'medium', 'normal', 'low']

const at = (o: unknown, path?: string): unknown => {
  if (!path) return undefined
  let v: any = o
  for (const k of path.split('.')) v = v == null ? undefined : v[k]
  return v
}
const text = (v: unknown): string => (v == null ? '' : Array.isArray(v) ? v.map(text).join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v))
const round = (n: number) => Math.round(n * 100) / 100
const listOf = (data: unknown, path?: string): unknown[] => {
  const v = path ? at(data, path) : data
  return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []
}

/** What a status is worth: as the project says, by its first words when it runs on ("Approved 2026-01-05"). */
function worth(status: string, scale: [string, number][] | null): [string, number] | null {
  const s = status.trim().toLowerCase()
  if (!scale) return [s, DONE.test(s) ? 1 : 0]
  let best: [string, number] | null = null
  for (const e of scale) {
    if (s === e[0]) return e
    if (s.startsWith(e[0]) && !/[a-z0-9]/.test(s[e[0].length] || '') && (!best || e[0].length > best[0].length)) best = e
  }
  return best
}

function matches(raw: unknown, where?: Where): boolean {
  if (!where) return true
  return Object.entries(where).every(([field, want]) => {
    const got = at(raw, field)
    const have = (Array.isArray(got) ? got : [got]).map((x) => text(x).toLowerCase())
    return (Array.isArray(want) ? want : [want]).some((w) => have.includes(text(w).toLowerCase()))
  })
}

const names = (id: string) => new RegExp('(?<![A-Za-z0-9-])' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9]|[-.][A-Za-z0-9])')

/** The status, from the project's own files. Sessions are placed on it afterwards. */
export function buildStatus(config: StatusConfig, itemsData: unknown, decisionsData: unknown, now = Date.now()): ProjectStatus {
  const problems: string[] = []
  const f = config.items || {}
  const field = { id: f.id || 'id', title: f.title || 'title', group: f.group || 'group', status: f.status || 'status' }
  const scale = config.statuses && typeof config.statuses === 'object' ? Object.entries(config.statuses).map(([k, v]): [string, number] => [k.trim().toLowerCase(), Math.max(0, Math.min(1, Number(v) || 0))]) : null
  const written = new Map(Object.keys(config.statuses && typeof config.statuses === 'object' ? config.statuses : {}).map((k) => [k.trim().toLowerCase(), k.trim()]))
  const unknown = new Set<string>()
  const rows = listOf(itemsData, f.path)
  if (!rows.length) problems.push(f.file ? `${f.file} has no list of items${f.path ? ` under "${f.path}"` : ''}` : 'The status file names no items file ("items": {"file": …})')
  const items = rows.map((raw, i): { raw: unknown; item: StatusItem } => {
    const status = text(at(raw, field.status))
    const found = worth(status, scale)
    if (!found) unknown.add(status || '(none)')
    const fraction = found ? found[1] : 0
    const column = (scale && found && written.get(found[0])) || status.trim() || '(no status)'
    const w = f.weight ? Number(at(raw, f.weight)) : 1
    const id = text(at(raw, field.id)) || String(i + 1)
    return { raw, item: { id, title: text(at(raw, field.title)) || id, group: text(at(raw, field.group)), status, fraction, weight: Number.isFinite(w) && w >= 0 ? w : 0, column, when: text(at(raw, f.when)), ref: text(at(raw, f.ref)), plan: null, parts: null, sessions: [], decisions: [] } }
  })
  const twice = [...new Set(items.map((x) => x.item.id).filter((id, i, all) => all.indexOf(id) !== i))]
  if (twice.length) problems.push(`More than one item has the id ${twice.slice(0, 6).join(', ')}`)
  if (unknown.size) problems.push(`No worth is given for the status ${[...unknown].slice(0, 6).map((s) => `"${s}"`).join(', ')}; it counts as 0`)

  const sum = (list: StatusItem[], weighted: boolean) => {
    const total = list.reduce((n, x) => n + (weighted ? x.weight : 1), 0)
    const done = list.reduce((n, x) => n + x.fraction * (weighted ? x.weight : 1), 0)
    return { done: round(done), total: round(total), percent: total ? Math.round((done / total) * 100) : 0 }
  }
  const weighted = !!f.weight
  const metrics: StatusMetric[] = []
  for (const m of config.metrics?.length ? config.metrics : [{ title: 'Overall' }]) {
    if (m.start || m.end) {
      const a = Date.parse(m.start || '')
      const b = Date.parse(m.end || '')
      if (!(b > a)) {
        problems.push(`The metric "${m.title || ''}" needs a start date and a later end date`)
        continue
      }
      const day = 86_400_000
      const total = Math.round((b - a) / day)
      const done = Math.max(0, Math.min(total, Math.floor((now - a) / day)))
      metrics.push({ title: m.title || 'Time', kind: 'time', percent: Math.round((done / total) * 100), done, total, unit: 'days' })
      continue
    }
    const byWeight = m.by ? m.by === 'weight' : weighted
    const list = items.filter((x) => matches(x.raw, m.where)).map((x) => x.item)
    if (m.where && rows.length && !list.length) problems.push(`The metric "${m.title || ''}" matches no item`)
    metrics.push({ title: m.title || 'Overall', kind: byWeight ? 'weight' : 'count', ...sum(list, byWeight), unit: byWeight ? f.unit || 'weight' : 'items' })
  }

  const groups: ProjectStatus['groups'] = []
  for (const { item } of items) {
    let g = groups.find((x) => x.name === item.group)
    if (!g) groups.push((g = { name: item.group, percent: 0, items: [] }))
    g.items.push(item)
  }
  for (const g of groups) g.percent = sum(g.items, weighted).percent

  const d = config.decisions
  const decisions: StatusDecision[] = []
  if (d?.file) {
    const all = listOf(decisionsData, d.path)
    if (!all.length) problems.push(`${d.file} has no list of decisions`)
    const open = d.open?.map((s) => s.toLowerCase())
    const finders = items.map(({ item }) => ({ item, res: [...new Set([item.id, item.ref].filter(Boolean))].map(names) }))
    for (const raw of all) {
      const status = text(at(raw, d.status || 'status'))
      if (open ? !open.includes(status.toLowerCase()) : DONE.test(status.trim())) continue
      const id = text(at(raw, d.id || 'id'))
      const named = d.item ? text(at(raw, d.item)) : ''
      const hay = (d.mentions || [d.title || 'title', 'blocks']).map((k) => text(at(raw, k))).join('\n')
      const on = finders.filter((x) => (d.item ? named.split(/[\s,;]+/).includes(x.item.id) : x.res.some((re) => re.test(hay)))).map((x) => x.item)
      for (const item of on) item.decisions.push(id)
      decisions.push({ id, title: text(at(raw, d.title || 'title')), status, priority: text(at(raw, d.priority || 'priority')), neededBy: text(at(raw, d.neededBy || 'needed_by')), detail: text(at(raw, d.detail || 'next_step')), kind: text(at(raw, d.kind || 'kind')), items: on.map((x) => x.id) })
    }
    const rank = (p: string) => {
      const i = PRIORITY.indexOf(p.toLowerCase())
      return i < 0 ? PRIORITY.length : i
    }
    decisions.sort((a, b) => rank(a.priority) - rank(b.priority))
  }
  // The board's columns: the statuses in the order the project gives them, then any other an item has.
  const columns = [...new Set([...written.values(), ...items.map((x) => x.item.column)])]
  return { file: STATUS_FILE, title: config.title || 'Status', itemsFile: f.file || '', fields: { id: field.id, status: field.status }, columns, metrics, groups, decisions, problems }
}

const parsed = new Map<string, unknown>()

/** A file of the project as JSON: the default branch's copy, else the working tree's. undefined when there is none; an Error when it is not JSON. */
async function json(root: string, base: string, rel: string): Promise<unknown> {
  let key = ''
  let body: string | null = null
  if (base) {
    const blob = await git(root, ['rev-parse', '--verify', '-q', `${base}:${rel}`])
    if (blob.code === 0 && blob.stdout.trim()) {
      key = 'blob:' + blob.stdout.trim()
      if (parsed.has(key)) return parsed.get(key)
      const shown = await git(root, ['show', blob.stdout.trim()], 10_000)
      if (shown.code === 0) body = shown.stdout
    }
  }
  if (body === null) {
    try {
      const abs = join(root, rel)
      const st = statSync(abs)
      key = `file:${abs}:${st.mtimeMs}:${st.size}`
      if (parsed.has(key)) return parsed.get(key)
      body = readFileSync(abs, 'utf8')
    } catch {
      return undefined
    }
  }
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch (e: any) {
    value = new Error(`${rel} is not valid JSON: ${e.message}`)
  }
  if (parsed.size > 200) parsed.clear()
  parsed.set(key, value)
  return value
}

const inside = (rel: unknown): rel is string => typeof rel === 'string' && !!rel && !rel.startsWith('/') && !rel.split(/[\\/]/).includes('..')

/** The project's status, or null when it has no status file. */
export async function readStatus(root: string, base: string, now = Date.now()): Promise<ProjectStatus | null> {
  const config = await json(root, base, STATUS_FILE)
  if (config === undefined) return null
  const broken = (why: string): ProjectStatus => ({ file: STATUS_FILE, title: 'Status', itemsFile: '', fields: { id: 'id', status: 'status' }, columns: [], metrics: [], groups: [], decisions: [], problems: [why] })
  if (config instanceof Error) return broken(config.message)
  if (!config || typeof config !== 'object' || Array.isArray(config)) return broken(`${STATUS_FILE} is not an object`)
  const c = config as StatusConfig
  const problems: string[] = []
  const load = async (rel: unknown) => {
    if (rel === undefined) return undefined
    if (!inside(rel)) {
      problems.push(`A file must be named by its path inside the project: ${text(rel)}`)
      return undefined
    }
    const v = await json(root, base, rel)
    if (v === undefined) problems.push(`${rel} is not in the project`)
    if (v instanceof Error) problems.push(v.message)
    return v instanceof Error ? undefined : v
  }
  const items = await load(c.items?.file)
  const decisions = await load(c.decisions?.file)
  const status = buildStatus(c, items, decisions, now)
  // A file that could not be read says so itself; "no list" would only repeat it.
  if (problems.length) status.problems = [...problems, ...status.problems.filter((p) => !p.includes(' has no list of '))]
  return status
}
