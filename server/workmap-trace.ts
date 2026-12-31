// Which acceptance criteria the repository's tests, code and commits name:
// the links a traceability matrix holds, read from what is already written
// ("ABC-001 criterion 4" in a test's comment or a commit message). Nothing
// here says a test passes; only that one was written for the criterion.
// scripts/workmap-trace-test.mjs checks it.
import { commitOf, git } from './workmap-git.ts'
import { idsIn, mentionsIn, numbersIn } from './workmap-plans.ts'

export interface Cited {
  tests: string[]
  code: string[]
}

/** A commit that names a criterion. */
export interface Said {
  ref: string
  n: string
  hash: string
  subject: string
  at: string
}

export interface Trace {
  /** For each branch asked about, the files that name each criterion, by "REF#n". */
  on: Map<string, Map<string, Cited>>
  /** Commits on any branch that name a criterion; newest first. */
  said: Said[]
}

export const key = (ref: string, n: string) => `${ref}#${n}`

const TEST = /(^|\/)(tests?|__tests__|e2e|spec)\/|_test\.[A-Za-z]+$|\.(test|spec)\.[A-Za-z]+$|(^|\/)test_[^/]+$/

/** Whether a path is a test, by the usual ways of naming one. */
export function isTest(path: string): boolean {
  return TEST.test(path)
}

// Only the matches are asked for, never the lines: generated files can have lines of many thousands of characters.
const PHRASE = 'criteri(on|a) +[0-9][0-9 ,andtohrug–-]{0,60}'
const PROSE = [':(exclude)*.md', ':(exclude)*.txt', ':(exclude)docs/']
const files = new Map<string, Promise<Map<string, Cited>>>()

interface Hit {
  path: string
  line: number
  col: number
  text: string
}

/** The matches of a pattern in the files of one commit: where each is, and its text. */
async function matches(root: string, sha: string, flags: string[], pattern: string, paths: string[]): Promise<Hit[]> {
  const r = await git(root, ['-c', 'core.quotePath=false', 'grep', '-z', '-I', '-n', '--column', '-o', ...flags, '-E', pattern, sha, '--', ...paths], 30_000)
  const out: Hit[] = []
  if (r.code !== 0) return out
  for (const row of r.stdout.split('\n')) {
    const [name, line, col, ...rest] = row.split('\0')
    if (rest.length) out.push({ path: name.slice(sha.length + 1), line: Number(line), col: Number(col), text: rest.join('\0') })
  }
  return out
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The criteria the files of one commit name. A criterion belongs to the
 * spec the file named last before it, else to the next one named on its
 * line. Prose (Markdown, docs/) is left out: a spec citing another is not
 * work on it.
 */
function cited(root: string, sha: string, known: Set<string>): Promise<Map<string, Cited>> {
  const id = sha + '|' + [...known].sort().join(',')
  let p = files.get(id)
  if (!p) {
    if (files.size > 300) files.clear()
    p = (async () => {
      const out = new Map<string, Cited>()
      const phrases = await matches(root, sha, ['-i'], PHRASE, PROSE)
      if (!phrases.length) return out
      const paths = [...new Set(phrases.map((h) => h.path))]
      // The specs' ids, in those files alone when they can be listed on one command line.
      const prefixes = [...new Set([...known].map((k) => escaped(k.replace(/-\d+$/, ''))))]
      const few = paths.length <= 3000 && paths.reduce((n, x) => n + x.length + 12, 0) < 200_000
      const ids = (await matches(root, sha, [], `(${prefixes.join('|')})-[0-9]+`, few ? paths.map((x) => ':(literal)' + x) : PROSE)).filter((h) => known.has(h.text))
      const byPath = new Map<string, (Hit & { phrase: boolean })[]>()
      for (const h of ids) byPath.set(h.path, [...(byPath.get(h.path) || []), { ...h, phrase: false }])
      for (const h of phrases) if (byPath.has(h.path)) byPath.get(h.path)!.push({ ...h, phrase: true })
      for (const [path, hits] of byPath) {
        hits.sort((a, b) => a.line - b.line || a.col - b.col)
        let last: string | null = null
        hits.forEach((h, i) => {
          if (!h.phrase) {
            last = h.text
            return
          }
          const ref = last ?? hits.slice(i + 1).find((x) => !x.phrase && x.line === h.line)?.text
          if (!ref) return
          for (const n of numbersIn(h.text.replace(/^\D+/, ''))) {
            const k = key(ref, n)
            const c = out.get(k) || { tests: [], code: [] }
            const list = isTest(path) ? c.tests : c.code
            if (!list.includes(path) && list.length < 20) list.push(path)
            out.set(k, c)
          }
        })
      }
      return out
    })()
    files.set(id, p)
  }
  return p
}

/** The commits (merges aside: they repeat what they merge), on any branch, whose message names a criterion of a known spec; newest first. */
async function said(root: string, known: Set<string>): Promise<Said[]> {
  const r = await git(root, ['log', '--all', '--no-merges', '-n', '3000', '-i', '-E', '--grep=criteri(on|a) +[0-9]', '--format=%H%x1f%s%x1f%aI%x1f%B%x1e'], 15_000)
  if (r.code !== 0) return []
  const out: Said[] = []
  for (const rec of r.stdout.split('\x1e')) {
    const [hash, subject, at, body] = rec.replace(/^\n+/, '').split('\x1f')
    if (!hash || body === undefined) continue
    // A message names its spec once, often after the criterion ("… criterion 3 … (ABC-001)").
    const first = idsIn(body).find((x) => known.has(x)) ?? null
    for (const m of mentionsIn(body, (x) => known.has(x), first)) out.push({ ...m, hash, subject, at })
  }
  return out
}

/** What names the criteria of these specs, on each of these branches and in the commits of all. */
export async function readTrace(root: string, refs: string[], known: Set<string>): Promise<Trace> {
  const on = new Map<string, Map<string, Cited>>()
  const [commits] = await Promise.all([
    said(root, known),
    ...refs.map(async (ref) => {
      const sha = await commitOf(root, ref)
      if (sha) on.set(ref, await cited(root, sha, known))
    }),
  ])
  return { on, said: commits }
}
