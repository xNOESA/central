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
    /** A JSON file, or a Markdown file with a table of items. */
    file?: string
    /** The key that holds the list, when a JSON file is not a list itself. */
    path?: string
    /** The heading the table is under, in a Markdown file; without it, the file's first table. */
    table?: string
    /** The groups in the order to show them, each with the name to show: {"1": "Phase 1"}. */
    groups?: Record<string, string> | [string, string][]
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
  /** Statuses Central files an item under by itself: "criteria" names the one for an item whose spec's criteria (or plan's tasks) are all done or look done. */
  advance?: { criteria?: string }
  /** The calendar the plan's weeks run on: the day week 1 starts, a week's length in days, and the dates that matter. */
  timeline?: { start?: string; days?: number; milestones?: { title?: string; date?: string; week?: number }[] }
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
    /** The field with the number of the week (or sprint) it is needed by. */
    week?: string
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
  /** The status its own text files it under, when its criteria have moved it on from there. */
  moved: string | null
}

export interface StatusDecision {
  id: string
  title: string
  status: string
  priority: string
  neededBy: string
  /** The week (or sprint) it is needed by, when the project numbers it. */
  week: number | null
  detail: string
  kind: string
  items: string[]
}

export interface StatusTimeline {
  /** The day week 1 starts, as YYYY-MM-DD. */
  start: string
  /** How many days a week (or sprint) is. */
  days: number
  milestones: { title: string; date: string }[]
}

export interface StatusMetric {
  title: string
  kind: 'weight' | 'count' | 'time' | 'parts'
  /** The items it covers; absent from a metric by dates. */
  of?: string[]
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
  /** The status an item moves to once all its criteria are done or look done, and what that is worth; null when the project asks for none. */
  advance: { to: string; worth: number } | null
  /** Whether percentages go by the items' weights. */
  weighted: boolean
  /** The plan's calendar, when the project gives one. */
  timeline: StatusTimeline | null
  /** What could not be read or made sense of. */
  problems: string[]
}

const DONE = /^(done|complete|completed|finished|merged|shipped|closed|resolved)\b/i
const PRIORITY = ['critical', 'urgent', 'high', 'medium', 'normal', 'low']

const at = (o: unknown, path?: string): unknown => {
  if (!path) return undefined
  let v: any = o
  for (const k of path.split('.')) {
    if (v == null || typeof v !== 'object') return undefined
    // A table's columns are named as its heading row writes them: "Id", "Status".
    v = k in v ? v[k] : v[Object.keys(v).find((x) => x.toLowerCase() === k.toLowerCase()) ?? k]
  }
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
    return { raw, item: { id, title: text(at(raw, field.title)) || id, group: text(at(raw, field.group)), status, fraction, weight: Number.isFinite(w) && w >= 0 ? w : 0, column, when: text(at(raw, f.when)), ref: text(at(raw, f.ref)), plan: null, parts: null, sessions: [], decisions: [], moved: null } }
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
    if (m.by === 'criteria' || m.by === 'tasks') {
      // Counted from the items' specs and plans, once those are read (partsMetrics).
      metrics.push({ title: m.title || 'Criteria', kind: 'parts', percent: 0, done: 0, total: 0, unit: m.by, of: list.map((x) => x.id) })
      continue
    }
    metrics.push({ title: m.title || 'Overall', kind: byWeight ? 'weight' : 'count', ...sum(list, byWeight), unit: byWeight ? f.unit || 'weight' : 'items', of: list.map((x) => x.id) })
  }

  const groups: ProjectStatus['groups'] = []
  for (const { item } of items) {
    let g = groups.find((x) => x.name === item.group)
    if (!g) groups.push((g = { name: item.group, percent: 0, items: [] }))
    g.items.push(item)
  }
  for (const g of groups) g.percent = sum(g.items, weighted).percent
  // A list of pairs keeps its order; an object's keys that are whole numbers come first, in number order.
  const pairs = Array.isArray(f.groups) ? f.groups.filter((p) => Array.isArray(p)).map((p): [string, unknown] => [text(p[0]), p[1]]) : f.groups && typeof f.groups === 'object' ? Object.entries(f.groups) : null
  if (pairs) {
    const named: Record<string, unknown> = Object.fromEntries(pairs)
    const order = pairs.map((p) => p[0])
    const rank = (n: string) => (order.indexOf(n) < 0 ? order.length : order.indexOf(n))
    groups.sort((a, b) => rank(a.name) - rank(b.name))
    for (const g of groups) if (typeof named[g.name] === 'string') g.name = named[g.name] as string
    for (const { item } of items) if (typeof named[item.group] === 'string') item.group = named[item.group] as string
  }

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
      const wk = at(raw, d.week || 'needed_by_week')
      const week = wk === null || wk === undefined || wk === '' || !Number.isFinite(Number(wk)) ? null : Number(wk)
      decisions.push({ id, title: text(at(raw, d.title || 'title')), status, priority: text(at(raw, d.priority || 'priority')), neededBy: text(at(raw, d.neededBy || 'needed_by')), week, detail: text(at(raw, d.detail || 'next_step')), kind: text(at(raw, d.kind || 'kind')), items: on.map((x) => x.id) })
    }
    const rank = (p: string) => {
      const i = PRIORITY.indexOf(p.toLowerCase())
      return i < 0 ? PRIORITY.length : i
    }
    decisions.sort((a, b) => rank(a.priority) - rank(b.priority))
  }
  let advance: ProjectStatus['advance'] = null
  const to = config.advance && typeof config.advance === 'object' ? text(config.advance.criteria).trim() : ''
  if (to) {
    const e = scale?.find((x) => x[0] === to.toLowerCase())
    if (e) advance = { to: written.get(e[0]) || to, worth: e[1] }
    else problems.push(`"advance" names the status "${to}", which "statuses" does not list`)
  }
  let timeline: StatusTimeline | null = null
  const tl = config.timeline
  if (tl && typeof tl === 'object') {
    const day = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) && Number.isFinite(Date.parse(s.trim() + 'T00:00:00Z')) ? s.trim() : '')
    const start = day(tl.start)
    const days = Number.isFinite(Number(tl.days)) && Number(tl.days) >= 1 ? Math.round(Number(tl.days)) : 7
    if (!start) problems.push('The timeline needs the day week 1 starts ("timeline": {"start": "2026-01-05"})')
    else {
      const milestones: StatusTimeline['milestones'] = []
      for (const m of Array.isArray(tl.milestones) ? tl.milestones : []) {
        // A milestone by week is on that week's last day.
        const date = day(m?.date) || (Number.isFinite(Number(m?.week)) && Number(m?.week) >= 1 ? new Date(Date.parse(start + 'T00:00:00Z') + (Number(m.week) * days - 1) * 86_400_000).toISOString().slice(0, 10) : '')
        if (date) milestones.push({ title: text(m.title) || date, date })
        else problems.push(`The milestone "${text(m?.title)}" needs a date ("2026-03-01") or a week`)
      }
      milestones.sort((a, b) => a.date.localeCompare(b.date))
      timeline = { start, days, milestones }
    }
  }
  // The board's columns: the statuses in the order the project gives them, then any other an item has.
  const columns = [...new Set([...written.values(), ...items.map((x) => x.item.column)])]
  return { file: STATUS_FILE, title: config.title || 'Status', itemsFile: f.file || '', fields: { id: field.id, status: field.status }, columns, metrics, groups, decisions, advance, weighted, timeline, problems }
}

/**
 * Moves the items whose criteria are all done or look done to the status the
 * project names for that, once their specs are read. An item already further
 * along stays. The percentages follow; the project's file is not touched.
 */
export function advanceItems(status: ProjectStatus) {
  const a = status.advance
  if (!a) return
  const items = status.groups.flatMap((g) => g.items)
  let any = false
  for (const i of items) {
    if (!i.parts || !i.parts.total || i.parts.settled < i.parts.total || i.fraction >= a.worth) continue
    i.moved = i.column
    i.column = a.to
    i.fraction = a.worth
    any = true
  }
  if (!any) return
  const share = (list: StatusItem[], weighted: boolean) => {
    const total = list.reduce((n, x) => n + (weighted ? x.weight : 1), 0)
    const done = list.reduce((n, x) => n + x.fraction * (weighted ? x.weight : 1), 0)
    return { done: round(done), total: round(total), percent: total ? Math.round((done / total) * 100) : 0 }
  }
  const byId = new Map(items.map((i) => [i.id, i]))
  for (const m of status.metrics) if (m.kind === 'weight' || m.kind === 'count') Object.assign(m, share((m.of || []).map((id) => byId.get(id)).filter((i): i is StatusItem => !!i), m.kind === 'weight'))
  for (const g of status.groups) g.percent = share(g.items, status.weighted).percent
}

/** A metric by criteria or tasks: how many of its items' parts are done or look done. */
export function partsMetrics(status: ProjectStatus) {
  const byId = new Map(status.groups.flatMap((g) => g.items).map((i) => [i.id, i]))
  for (const m of status.metrics) {
    if (m.kind !== 'parts') continue
    const parts = (m.of || []).map((id) => byId.get(id)?.parts).filter((p): p is { settled: number; total: number } => !!p)
    m.done = parts.reduce((n, p) => n + p.settled, 0)
    m.total = parts.reduce((n, p) => n + p.total, 0)
    m.percent = m.total ? Math.round((m.done / m.total) * 100) : 0
  }
}

/** The rows of a Markdown table, each an object by the heading row's names: the first table under a heading that contains `under`, or the file's first. */
export function parseTable(md: string, under?: string): Record<string, string>[] {
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim().replace(/\\\|/g, '|'))
  const want = under?.trim().toLowerCase()
  let inside = !want
  let head: string[] | null = null
  const rows: Record<string, string>[] = []
  for (const raw of md.split('\n')) {
    const h = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(raw)
    if (h) {
      if (rows.length) break
      if (want) inside = h[1].toLowerCase().includes(want)
      head = null
      continue
    }
    if (!inside) continue
    if (!raw.trim().startsWith('|')) {
      if (rows.length) break
      head = null
      continue
    }
    const c = cells(raw)
    if (!head) head = c.map((x) => x.replace(/[*_`]/g, ''))
    else if (!c.every((x) => /^:?-+:?$/.test(x))) rows.push(Object.fromEntries(head.map((k, i) => [k, (c[i] || '').replace(/^`(.*)`$/, '$1')])))
  }
  return rows
}

const parsed = new Map<string, unknown>()

/** A file of the project as data: the default branch's copy, else the working tree's. JSON, or for a Markdown file the rows of a table. undefined when there is none; an Error when it cannot be read as that. */
async function json(root: string, base: string, rel: string, table?: string): Promise<unknown> {
  const md = /\.(md|markdown)$/i.test(rel)
  const as = md ? `|table:${table || ''}` : ''
  let key = ''
  let body: string | null = null
  if (base) {
    const blob = await git(root, ['rev-parse', '--verify', '-q', `${base}:${rel}`])
    if (blob.code === 0 && blob.stdout.trim()) {
      key = 'blob:' + blob.stdout.trim() + as
      if (parsed.has(key)) return parsed.get(key)
      const shown = await git(root, ['show', blob.stdout.trim()], 10_000)
      if (shown.code === 0) body = shown.stdout
    }
  }
  if (body === null) {
    try {
      const abs = join(root, rel)
      const st = statSync(abs)
      key = `file:${abs}:${st.mtimeMs}:${st.size}${as}`
      if (parsed.has(key)) return parsed.get(key)
      body = readFileSync(abs, 'utf8')
    } catch {
      return undefined
    }
  }
  let value: unknown
  try {
    value = md ? parseTable(body, table) : JSON.parse(body)
    if (md && !(value as unknown[]).length) value = new Error(`${rel} has no table${table ? ` under a heading with "${table}"` : ''}`)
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
  const broken = (why: string): ProjectStatus => ({ file: STATUS_FILE, title: 'Status', itemsFile: '', fields: { id: 'id', status: 'status' }, columns: [], metrics: [], groups: [], decisions: [], advance: null, weighted: false, timeline: null, problems: [why] })
  if (config instanceof Error) return broken(config.message)
  if (!config || typeof config !== 'object' || Array.isArray(config)) return broken(`${STATUS_FILE} is not an object`)
  const c = config as StatusConfig
  const problems: string[] = []
  const load = async (rel: unknown, table?: string) => {
    if (rel === undefined) return undefined
    if (!inside(rel)) {
      problems.push(`A file must be named by its path inside the project: ${text(rel)}`)
      return undefined
    }
    const v = await json(root, base, rel, table)
    if (v === undefined) problems.push(`${rel} is not in the project`)
    if (v instanceof Error) problems.push(v.message)
    return v instanceof Error ? undefined : v
  }
  const items = await load(c.items?.file, typeof c.items?.table === 'string' ? c.items.table : undefined)
  const decisions = await load(c.decisions?.file)
  const status = buildStatus(c, items, decisions, now)
  // A file that could not be read says so itself; "no list" would only repeat it.
  if (problems.length) status.problems = [...problems, ...status.problems.filter((p) => !p.includes(' has no list of '))]
  return status
}
