// A project's roadmap: the phases its plan documents lay out week by week,
// each week's tasks from its brief, and how far each has got. A roadmap is
// a Markdown file with a "Week by week" section holding a table (Week |
// Work | Done when); a week's brief is the file week-<n>.md beside it, with
// a "Tasks" section of numbered tasks. Both are read from the default
// branch, where merged plans are. A task with a ticked checkbox
// ("1. [x] …") is done, and so is a week whose Status cell says so. scripts/workmap-roadmap-test.mjs checks it.
import { dirname, join } from 'node:path'
import { commitOf, git } from './workmap-git.ts'
import { idsIn } from './workmap-plans.ts'

export interface BriefTask {
  id: string
  title: string
  /** Every id such as ABC-001 the task names. */
  ids: string[]
  /** The branches it says the work is on. */
  branches: string[]
  /** Its text, for the criteria it names. */
  text: string
  /** Its checkbox, when it has one: "1. [x] …" is ticked. */
  ticked?: boolean
}

export interface RoadRow {
  /** The first cell as written: "17", "17–18". */
  label: string
  /** The numbers the label covers. */
  numbers: number[]
  work: string
  doneWhen: string
  ids: string[]
  /** Its Status cell says it is done, when the table has that column. */
  done: boolean
  /** The brief's file, when the week has one. */
  brief: string | null
  tasks: BriefTask[]
}

export interface RoadDoc {
  file: string
  title: string
  /** What a row is: Week, Sprint, Milestone. */
  unit: string
  rows: RoadRow[]
}

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const SECTION = /^(week by week|sprint by sprint|schedule|milestones)\b/i
const UNIT = /^(week|sprint|milestone|iteration)s?$/i
const TASKS = /^tasks\b/i
const FINISHED = /^(\[x\]|✅|✓|☑|✔)|^(done|complete|completed|finished|merged|shipped|closed)\b/i

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim())

function numbersOf(label: string): number[] {
  const m = /(\d+)(?:\s*(?:[-–]|to)\s*(\d+))?/.exec(label)
  if (!m) return []
  const a = Number(m[1])
  const b = m[2] && Number(m[2]) >= a && Number(m[2]) - a <= 60 ? Number(m[2]) : a
  return Array.from({ length: b - a + 1 }, (_, i) => a + i)
}

/** A roadmap's rows, or null when the file has no such table. */
export function parseRoadmap(file: string, text: string): RoadDoc | null {
  let title = ''
  let inside = false
  let level = 0
  let head: string[] | null = null
  let unit = ''
  const rows: RoadRow[] = []
  for (const raw of text.split('\n')) {
    const h = HEADING.exec(raw)
    if (h) {
      if (h[1].length === 1 && !title) title = h[2]
      if (inside && h[1].length <= level) inside = false
      if (!rows.length && SECTION.test(h[2])) {
        inside = true
        level = h[1].length
        head = null
      }
      continue
    }
    if (!inside || !raw.trim().startsWith('|')) continue
    const c = cells(raw)
    if (!head) {
      if (c.length >= 2 && UNIT.test(c[0])) {
        head = c
        unit = c[0][0].toUpperCase() + c[0].slice(1).toLowerCase().replace(/s$/, '')
      }
      continue
    }
    if (c.every((x) => /^:?-+:?$/.test(x))) continue
    const done = head.findIndex((x) => /done/i.test(x))
    const status = head.findIndex((x) => /^(status|state)$/i.test(x))
    const label = c[0].replace(/[*_`]/g, '')
    rows.push({ label, numbers: numbersOf(label), work: c[1] || '', doneWhen: (done > 1 ? c[done] : status === 2 ? '' : c[2]) || '', done: status > 0 && FINISHED.test((c[status] || '').replace(/[*_`~]/g, '').trim()), ids: [...new Set(idsIn(c[1] || ''))], brief: null, tasks: [] })
  }
  return rows.length ? { file, title: title || file, unit, rows } : null
}

/** The numbered tasks of a brief's "Tasks" section. */
export function parseBrief(text: string): BriefTask[] {
  const out: BriefTask[] = []
  let inside = false
  let level = 0
  let item: { id: string; lines: string[]; ticked?: boolean } | null = null
  const close = () => {
    if (!item) return
    const body = item.lines.join('\n')
    const bold = /^\*\*(.+?)\*\*/s.exec(body)
    const plain = (bold ? bold[1] : body.split(/(?<=[.;:])\s/)[0]).replace(/\s+/g, ' ').replace(/^\[[^\]]*\]\s*/, '').replace(/[*_]/g, '').replace(/[.:]$/, '')
    out.push({
      id: item.id,
      title: plain.length > 110 ? plain.slice(0, 109).trimEnd() + '…' : plain,
      ids: [...new Set(idsIn(body))],
      branches: [...new Set([...body.matchAll(/\bbranch(?:es)?:?\s+`([^`\s]+)`/gi)].map((m) => m[1]))],
      text: body,
      ...(item.ticked === undefined ? {} : { ticked: item.ticked }),
    })
    item = null
  }
  for (const raw of text.split('\n')) {
    const h = HEADING.exec(raw)
    if (h) {
      if (inside && h[1].length <= level) {
        close()
        inside = false
      }
      if (!out.length && !inside && TASKS.test(h[2])) {
        inside = true
        level = h[1].length
      }
      continue
    }
    if (!inside) continue
    const m = /^(\d+)[.)]\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(raw)
    if (m && !out.some((t) => t.id === m[1])) {
      close()
      item = { id: m[1], lines: [m[3]], ...(m[2] === undefined ? {} : { ticked: m[2] !== ' ' }) }
    } else if (item) item.lines.push(raw.trim())
  }
  close()
  return out
}

export interface Roads {
  docs: RoadDoc[]
  /** Branch names the default branch's merge commits name. */
  merged: (branch: string) => boolean
  /** Branches that exist, here or on a remote. */
  exists: (branch: string) => boolean
}

const read = new Map<string, Promise<Roads>>()

/** The roadmaps on the default branch, with each week's brief. */
export function readRoadmaps(root: string, base: string): Promise<Roads> {
  return (async () => {
    const sha = base ? await commitOf(root, base) : ''
    const none: Roads = { docs: [], merged: () => false, exists: () => false }
    if (!sha) return none
    const id = root + '|' + sha
    let p = read.get(id)
    if (!p) {
      if (read.size > 50) read.clear()
      p = load(root, sha).catch(() => none)
      read.set(id, p)
    }
    const roads = await p
    // Branches come and go without the default branch moving.
    const refs = await git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'], 10_000)
    const names = new Set(refs.code === 0 ? refs.stdout.split('\n').flatMap((r) => [r, r.replace(/^[^/]+\//, '')]) : [])
    return { ...roads, exists: (b) => names.has(b) }
  })()
}

async function load(root: string, sha: string): Promise<Roads> {
  const found = await git(root, ['-c', 'core.quotePath=false', 'grep', '-z', '-l', '-I', '-i', '-E', '^#+ +(week by week|sprint by sprint|schedule|milestones)', sha, '--', '*.md'], 15_000)
  const files = found.code === 0 ? found.stdout.split('\0').map((f) => f.slice(sha.length + 1)).filter(Boolean).slice(0, 40) : []
  const show = async (path: string) => {
    const r = await git(root, ['show', `${sha}:${path}`], 10_000)
    return r.code === 0 ? r.stdout : ''
  }
  const docs: RoadDoc[] = []
  for (const file of files.sort()) {
    const doc = parseRoadmap(file, await show(file))
    if (!doc) continue
    const dir = dirname(file)
    const ls = await git(root, ['-c', 'core.quotePath=false', 'ls-tree', '--name-only', sha, dir === '.' ? './' : dir + '/'], 10_000)
    const beside = new Set(ls.code === 0 ? ls.stdout.split('\n') : [])
    for (const row of doc.rows) {
      for (const n of row.numbers) {
        const brief = join(dir, `${doc.unit.toLowerCase()}-${n}.md`)
        if (!beside.has(brief)) continue
        row.brief ??= brief
        // A row of two weeks has both briefs' tasks, each under its own number.
        const tasks = parseBrief(await show(brief))
        row.tasks.push(...(row.numbers.length > 1 ? tasks.map((t) => ({ ...t, id: `${n}.${t.id}` })) : tasks))
      }
    }
    docs.push(doc)
  }
  const log = await git(root, ['log', sha, '--merges', '-n', '4000', '--format=%s'], 15_000)
  const subjects = log.code === 0 ? log.stdout.split('\n') : []
  const done = new Set<string>()
  for (const s of subjects) {
    const pr = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(s)
    const br = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(s)
    if (pr) done.add(pr[1])
    if (br) done.add(br[1].replace(/^origin\//, ''))
  }
  return { docs, merged: (b) => done.has(b), exists: () => false }
}
