// Plan files as plans and tasks. A plan is a Markdown file with task
// headings ("### Task 1: Title"); each task may list the files it creates,
// modifies and tests, and has checkbox steps. The same plan can sit in more
// than one checkout of a repository (the main one and its worktrees).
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
}

export interface PlanCopy {
  worktree: string
  abs: string
  mtime: number
  doc: PlanDoc
}

export const PLANS_DIR = join('docs', 'superpowers', 'plans')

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

function readCopy(worktree: string, abs: string, file: string): PlanCopy | null {
  try {
    const doc = parsePlanDoc(file, readFileSync(abs, 'utf8'))
    return doc ? { worktree, abs, mtime: statSync(abs).mtimeMs, doc } : null
  } catch {
    return null
  }
}

/**
 * Every plan in these checkouts, by its path relative to the checkout. The
 * same path in two checkouts is one plan with two copies, newest first.
 * planFile is the project's configured plan file, when it has one.
 */
export function findPlans(checkouts: string[], planFile?: string): Map<string, PlanCopy[]> {
  const out = new Map<string, PlanCopy[]>()
  const add = (c: PlanCopy | null) => {
    if (!c) return
    const list = out.get(c.doc.file) || []
    if (!list.some((x) => x.abs === c.abs)) list.push(c)
    out.set(c.doc.file, list)
  }
  for (const dir of checkouts) {
    let names: string[] = []
    try {
      names = readdirSync(join(dir, PLANS_DIR)).filter((f) => f.endsWith('.md'))
    } catch {}
    for (const n of names.sort()) add(readCopy(dir, join(dir, PLANS_DIR, n), join(PLANS_DIR, n)))
    if (planFile && !isAbsolute(planFile)) add(readCopy(dir, join(dir, planFile), planFile))
  }
  if (planFile && isAbsolute(planFile)) {
    const home = checkouts.find((d) => !relative(d, planFile).startsWith('..'))
    add(readCopy(home || checkouts[0] || '', planFile, home ? relative(home, planFile) : planFile))
  }
  for (const list of out.values()) list.sort((a, b) => b.mtime - a.mtime)
  return out
}
