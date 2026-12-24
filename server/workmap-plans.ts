// Plan files as plans and tasks. A plan is a Markdown file with task
// headings ("### Task 1: Title"); each task may list the files it creates,
// modifies and tests, and has checkbox steps. The same plan can sit in more
// than one checkout of a repository (the main one and its worktrees).
// A spec is a plan too: a file with a numbered "Acceptance criteria" section,
// each criterion a task, named by the id in its title ("ABC-001 Sign-in").
// scripts/workmap-plans-test.mjs checks it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative } from 'node:path'

export interface PlanTask {
  /** The task's label as written ("3", "B2"), or L<line> for a task heading without one. */
  id: string
  /** The label as a number, when it is one. */
  n: number | null
  title: string
  line: number
  files: { create: string[]; modify: string[]; test: string[] }
  /** Paths its section's heading names, shared with the section's other tasks. */
  area: string[]
  steps: { total: number; checked: number }
}

export interface PlanDoc {
  /** Relative to its checkout. */
  file: string
  /** The file name without a leading date and without .md. */
  slug: string
  title: string
  tasks: PlanTask[]
  /** A spec: its tasks are its acceptance criteria. */
  criteria?: boolean
  /** The id tests, commits and branches name it by, such as ABC-001. */
  ref?: string
  /** What its "Status:" line says. */
  status?: string
}

export interface PlanCopy {
  worktree: string
  abs: string
  mtime: number
  doc: PlanDoc
}

export const PLANS_DIR = join('docs', 'superpowers', 'plans')
/** Where plans are looked for in a checkout, unless Central's settings say otherwise. */
export const PLAN_FOLDERS = [PLANS_DIR, 'specs']

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const TASK = /^Task\b\s*([A-Za-z]{0,2}\d+[A-Za-z]?)?\s*[:.—–-]?\s*(.*)$/i
const CHECKBOX = /^\s*[-*]\s+\[([ xX])\]/
const FILES = /^\s*\*\*Files:?\*\*:?\s*(.*)$/i
const FILE_LINE = /^\s*[-*]\s+(Create|Modify|Test)s?:\s*(.*)$/i
const LIST_ITEM = /^\s*[-*]\s+(?!\[[ xX]\])/

export function planSlug(file: string) {
  return basename(file)
    .replace(/\.md$/i, '')
    .replace(/^\d{4}-\d{2}-\d{2}-/, '')
}

/**
 * The paths named in backticks on a Files line; code in parentheses is a
 * note, not a path. A heading keeps its paths in parentheses and may name
 * them with * (loose).
 */
export function pathsIn(text: string, loose = false): string[] {
  let t = text
  for (let prev = ''; !loose && prev !== t; ) {
    prev = t
    t = t.replace(/\([^()]*\)/g, ' ')
  }
  const out: string[] = []
  for (const m of t.matchAll(/`([^`]+)`/g)) {
    let p = m[1].trim().replace(/:\d+(-\d+)?$/, '')
    if (!p || /[\s<>]/.test(p) || (!loose && p.includes('*')) || p.startsWith('~') || p.startsWith('/') || p.startsWith('-')) continue
    if (p.startsWith('./')) p = p.slice(2)
    if (!p.includes('/') && !/\.[A-Za-z0-9]+$/.test(p)) continue
    if (!out.includes(p)) out.push(p)
  }
  return out
}

const globs = new Map<string, RegExp>()

/**
 * Whether a path in the repository is one a plan lists. A plan may name a
 * file by its whole path, by the end of it ("Sources/Core/Models.swift" for
 * a file in Packages/Core/, or "Models.swift" alone), by a folder
 * ("server/") or with * and ** ("web/src/**").
 */
export function fileMatches(listed: string, rel: string): boolean {
  if (listed === rel) return true
  if (listed.endsWith('/')) return rel.startsWith(listed)
  if (listed.includes('*')) {
    let re = globs.get(listed)
    if (!re) {
      const body = listed
        .split(/(\*\*\/?|\*)/)
        .map((part) => (part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
        .join('')
      re = new RegExp(`^${body}$`)
      globs.set(listed, re)
    }
    return re.test(rel)
  }
  // The end of a path, or a folder named without its closing slash.
  return rel.endsWith('/' + listed) || rel.startsWith(listed + '/') || rel.includes('/' + listed + '/')
}

/** Every path a task lists as its own. */
export function taskFiles(t: PlanTask): string[] {
  return [...t.files.create, ...t.files.modify, ...t.files.test]
}

/** A plan file's tasks, or null when it has no task heading (a ledger, notes). */
export function parsePlanDoc(file: string, text: string): PlanDoc | null {
  const tasks: PlanTask[] = []
  let title = ''
  let fence = false
  let task: PlanTask | null = null
  let level = 0
  let inFiles = false
  let area: string[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '')
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence
    const h = fence ? null : HEADING.exec(raw)
    if (h) {
      inFiles = false
      const depth = h[1].length
      const t = depth >= 2 ? TASK.exec(h[2]) : null
      if (t) {
        const n = t[1] && /^\d+$/.test(t[1]) ? Number(t[1]) : null
        task = { id: t[1] || `L${i + 1}`, n, title: t[2].trim(), line: i + 1, files: { create: [], modify: [], test: [] }, area, steps: { total: 0, checked: 0 } }
        level = depth
        tasks.push(task)
      } else {
        if (depth === 1 && !title) title = h[2]
        if (!task || depth <= level) {
          task = null
          area = pathsIn(h[2], true)
        }
      }
      continue
    }
    if (!task) continue
    // Counted inside fences too, as cs and the Plan tab count them.
    const box = CHECKBOX.exec(raw)
    if (box) {
      task.steps.total++
      if (box[1] !== ' ') task.steps.checked++
    }
    if (fence) continue
    const files: RegExpExecArray | null = FILES.exec(raw)
    if (files) {
      inFiles = true
      // On one line: "Create `a`; modify `b`, `c`; test `d`."
      for (const part of files[1].split(';')) {
        const kind = /^\s*(create|modify|test)/i.exec(part)?.[1].toLowerCase() as 'create' | 'modify' | 'test' | undefined
        for (const p of pathsIn(part)) if (!task.files[kind || 'modify'].includes(p)) task.files[kind || 'modify'].push(p)
      }
      continue
    }
    if (!inFiles || !raw.trim()) continue
    const f = FILE_LINE.exec(raw)
    if (f) {
      const kind = f[1].toLowerCase() as 'create' | 'modify' | 'test'
      for (const p of pathsIn(f[2])) if (!task.files[kind].includes(p)) task.files[kind].push(p)
    } else if (!LIST_ITEM.test(raw)) inFiles = false
  }
  if (!tasks.length) return null
  return { file, slug: planSlug(file), title: title || planSlug(file), tasks }
}

const CRITERIA = /^acceptance criteria\b/i
const CRITERION = /^ ?(\d+)[.)]\s+(?:\[([ xX])\]\s+)?(.*)$/
const ID = /(?<![A-Za-z0-9])([A-Z][A-Z0-9]*-\d+)(?![A-Za-z0-9])/g
const CITED = /criteri(?:on|a)\s+(\d+(?:\s*(?:,\s*(?:and\s+)?|and\s+|to\s+|through\s+|[-–]\s*)\d+)*)/gi

/** Every id such as ABC-12 in a text, in order. */
export function idsIn(text: string): string[] {
  return [...text.matchAll(ID)].map((m) => m[1])
}

/** "3, 4 and 8 to 10" as 3, 4, 8, 9, 10. */
export function numbersIn(list: string): string[] {
  const out: string[] = []
  for (const m of list.matchAll(/(\d+)(?:\s*(?:to|through|[-–])\s*(\d+))?/g)) {
    const a = Number(m[1])
    let b = m[2] ? Number(m[2]) : a
    if (b < a || b - a > 60) b = a
    for (let i = a; i <= b; i++) if (!out.includes(String(i))) out.push(String(i))
  }
  return out
}

/**
 * The criteria a text names, as in "ABC-001 criterion 4" or "criteria 2 to 6
 * (ABC-001)". A criterion belongs to the spec named last before it; with
 * none before it (or none within near characters, when that is given), to
 * the one the text before this one named (carry), else to the first one
 * named after it.
 */
export function mentionsIn(text: string, known: (ref: string) => boolean, carry: string | null = null, near = Infinity): { ref: string; n: string }[] {
  const refs = [...text.matchAll(ID)].filter((m) => known(m[1])).map((m) => ({ at: m.index, ref: m[1] }))
  const out: { ref: string; n: string }[] = []
  for (const m of text.matchAll(CITED)) {
    let ref: string | null = null
    for (const r of refs) if (r.at < m.index && m.index - r.at - r.ref.length <= near) ref = r.ref
    ref ??= carry ?? refs[0]?.ref ?? null
    if (!ref) continue
    for (const n of numbersIn(m[1])) if (!out.some((x) => x.ref === ref && x.n === n)) out.push({ ref, n })
  }
  return out
}

function criterionTitle(s: string) {
  const bold = /^\*\*(.+?)\*\*/.exec(s)
  if (bold) return bold[1].replace(/[.:]$/, '')
  const plain = s.replace(/[*_`]/g, '')
  const end = plain.search(/[.;:](\s|$)/)
  const first = end > 0 ? plain.slice(0, end) : plain
  return first.length > 90 ? first.slice(0, 89).trimEnd() + '…' : first
}

/**
 * A spec's acceptance criteria as tasks, or null when the file has no
 * numbered "Acceptance criteria" section. A criterion written as a task
 * list item ("3. [x] …"), or with task list items beneath it, is ticked as
 * a plan's steps are.
 */
export function parseSpecDoc(file: string, text: string): PlanDoc | null {
  const tasks: PlanTask[] = []
  let title = ''
  let status = ''
  let headings = 0
  let fence = false
  let level = 0 // of the criteria heading, while inside its section
  let task: PlanTask | null = null
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '')
    if (/^\s*(```|~~~)/.test(raw)) fence = !fence
    const h = fence ? null : HEADING.exec(raw)
    if (h) {
      headings++
      const depth = h[1].length
      if (depth === 1 && !title) title = h[2]
      if (level && depth <= level) {
        level = 0
        task = null
      }
      if (!level && !tasks.length && CRITERIA.test(h[2])) level = depth
      continue
    }
    if (!status && headings <= 1) status = (/\bStatus:\s*([^·|(\n]+)/i.exec(raw)?.[1] || '').replace(/[*_`]/g, '').trim().slice(0, 40)
    if (!level) continue
    const c = fence ? null : CRITERION.exec(raw)
    if (c && !tasks.some((t) => t.id === c[1])) {
      task = { id: c[1], n: Number(c[1]), title: criterionTitle(c[3]), line: i + 1, files: { create: [], modify: [], test: [] }, area: [], steps: { total: 0, checked: 0 } }
      if (c[2] !== undefined) {
        task.steps.total++
        if (c[2] !== ' ') task.steps.checked++
      }
      tasks.push(task)
      continue
    }
    const box = task && CHECKBOX.exec(raw)
    if (task && box) {
      task.steps.total++
      if (box[1] !== ' ') task.steps.checked++
    }
  }
  if (!tasks.length) return null
  const stem = basename(file).replace(/\.md$/i, '')
  const ref = /^([A-Z][A-Z0-9]*-\d+)(?![A-Za-z0-9])/.exec(title)?.[1] || (/^[A-Z][A-Z0-9]*-\d+$/.test(stem) ? stem : undefined)
  return { file, slug: planSlug(file), title: title || stem, tasks, criteria: true, ref, status: status || undefined }
}

// Specs are long and there can be one copy of each in every worktree: read a file again only when it has changed.
const read = new Map<string, { mtime: number; size: number; doc: PlanDoc | null }>()

function readCopy(worktree: string, abs: string, file: string): PlanCopy | null {
  try {
    const st = statSync(abs)
    let hit = read.get(abs)
    if (!hit || hit.mtime !== st.mtimeMs || hit.size !== st.size) {
      const text = readFileSync(abs, 'utf8')
      hit = { mtime: st.mtimeMs, size: st.size, doc: parsePlanDoc(file, text) || parseSpecDoc(file, text) }
      if (read.size > 5000) read.clear()
      read.set(abs, hit)
    }
    return hit.doc ? { worktree, abs, mtime: st.mtimeMs, doc: hit.doc } : null
  } catch {
    return null
  }
}

/**
 * Every plan in these checkouts, by its path relative to the checkout. The
 * same path in two checkouts is one plan with two copies, newest first.
 * planFile is the project's configured plan file, when it has one; folders
 * are the folders, relative to a checkout, whose .md files are read.
 */
export function findPlans(checkouts: string[], planFile?: string, folders: string[] = PLAN_FOLDERS): Map<string, PlanCopy[]> {
  const out = new Map<string, PlanCopy[]>()
  const add = (c: PlanCopy | null) => {
    if (!c) return
    const list = out.get(c.doc.file) || []
    if (!list.some((x) => x.abs === c.abs)) list.push(c)
    out.set(c.doc.file, list)
  }
  for (const dir of checkouts) {
    for (const folder of folders) {
      if (!folder || isAbsolute(folder) || folder.split(/[\\/]/).includes('..')) continue
      let names: string[] = []
      try {
        names = readdirSync(join(dir, folder)).filter((f) => f.endsWith('.md'))
      } catch {}
      for (const n of names.sort()) add(readCopy(dir, join(dir, folder, n), join(folder, n)))
    }
    if (planFile && !isAbsolute(planFile)) add(readCopy(dir, join(dir, planFile), planFile))
  }
  if (planFile && isAbsolute(planFile)) {
    const home = checkouts.find((d) => !relative(d, planFile).startsWith('..'))
    add(readCopy(home || checkouts[0] || '', planFile, home ? relative(home, planFile) : planFile))
  }
  for (const list of out.values()) list.sort((a, b) => b.mtime - a.mtime)
  return out
}
