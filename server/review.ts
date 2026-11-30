// Context review: what to trim, move, remove, fix or add in the context Claude
// loads for the user or a project, plus what sessions there really start with.
// Everything here is read-only and needs no model: it reads the context files
// (as the Context view scans them), recent transcripts and the MCP config.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Express, Request, Response } from 'express'
import { CLAUDE_DIR, HOME } from './config.ts'
import { type ContextFile, type ContextScan, contextRoot, HttpError, scanFor } from './context.ts'
import { snapshot } from './mcp.ts'
import { allowRules, covered, instructionsIn, type Repeated, repeatedInstructions, ruleFor } from './insights.ts'
import { estimateTokens, projectSlug, run } from './util.ts'

const DAYS = 30
const WINDOW_MS = DAYS * 24 * 3600 * 1000
const MAX_TRANSCRIPTS = 40 // most recent first; enough to judge, cheap enough to read
const MIN_SESSIONS_TO_JUDGE_USE = 5 // below this, "unused" means little
const BIG_FILE = 3000 // tokens loaded in every session by one file
const HUGE_FILE = 6000
const BIG_TOTAL = 15_000
const UNSCOPED_RULE = 500
const MEMORY_LINES = 200
const LONG_INDEX_LINE = 300 // chars; an index line is a pointer, not the memory

export type Action = 'trim' | 'move' | 'remove' | 'fix' | 'add' | 'tip'
export interface Finding {
  id: string
  level: 1 | 2 | 3 // 3 matters most
  action: Action
  title: string
  detail: string
  fileId?: string // a file in the Context view's scan, to open it
  tokens?: number // tokens it costs every session, when that's the point
  items?: string[] // names, for the "unused" findings
}

export interface Measured {
  sessions: number // transcripts read (main conversations, last 30 days)
  startMedian: number | null // tokens in context at the first reply
  startMin: number | null
  startMax: number | null
  peakMedian: number | null
  compacted: number // sessions that compacted at least once
  since: number | null // the oldest transcript read (ms)
}

export interface Review {
  scope: 'global' | 'project'
  root: string | null
  at: number
  alwaysTokens: number // the scan's estimate of files loaded in every session
  measured: Measured
  findings: Finding[]
  trend: { at: number; tokens: number }[] // start size of each session read, oldest first
  permissions: { rule: string; approvals: number; sessions: number }[] // prompts you approved that no rule allows yet
  prompts: { approved: number; unrulable: number } // permission prompts you approved, and how many no rule could skip
  repeated: Repeated[] // instructions you gave in more than one session
  settingsFile: string // where an allow rule goes
  instructionsFile: string // where a repeated instruction goes
  prompt: string // a first message for "Review with Claude"
}

// ---------- transcripts ----------

interface TranscriptFacts {
  start: number | null
  startAt: number | null // when the session began (ms)
  peak: number
  compactions: number
  skills: string[]
  agents: string[]
  commands: string[]
  mcp: string[] // server part of mcp__<server>__<tool>
  approvals: Record<string, number> // permission rule -> prompts you approved for it
  approved: number // every permission prompt you approved
  approvedOther: number // of those, the ones no allow rule could skip (safety checks, outside folders, questions)
  corrections: string[] // instruction-like sentences from what you typed
}

const factsCache = new Map<string, { key: string; facts: TranscriptFacts }>()

function usageTotal(u: any): number {
  if (!u || typeof u !== 'object') return 0
  return (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0)
}

const emptyFacts = (): TranscriptFacts => ({
  start: null,
  startAt: null,
  peak: 0,
  compactions: 0,
  skills: [],
  agents: [],
  commands: [],
  mcp: [],
  approvals: {},
  approved: 0,
  approvedOther: 0,
  corrections: [],
})

/** One transcript's start size, peak, compactions, what it used, the prompts you approved and the instructions you gave. Cached by mtime and size. */
export async function factsOf(path: string, main: boolean): Promise<TranscriptFacts> {
  let st
  try {
    st = statSync(path)
  } catch {
    return emptyFacts()
  }
  const key = `${st.mtimeMs}:${st.size}`
  const hit = factsCache.get(path)
  if (hit && hit.key === key) return hit.facts
  const f = emptyFacts()
  const skills = new Set<string>()
  const agents = new Set<string>()
  const commands = new Set<string>()
  const mcp = new Set<string>()
  const tools = new Map<string, { name: string; input: any }>() // tool_use id -> call
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of rl) {
    if (f.startAt === null && line.includes('"timestamp"')) {
      const m = /"timestamp":"([^"]+)"/.exec(line)
      const t = m ? Date.parse(m[1]) : NaN
      if (!Number.isNaN(t)) f.startAt = t
    }
    if (line.includes('"type":"assistant"')) {
      try {
        const rec = JSON.parse(line)
        if (rec.type === 'assistant') {
          if (main && !rec.isSidechain) {
            const n = usageTotal(rec.message?.usage)
            if (n > 0) {
              if (f.start === null) f.start = n
              if (n > f.peak) f.peak = n
            }
          }
          const content = rec.message?.content
          if (Array.isArray(content)) for (const c of content) if (c?.type === 'tool_use' && c.id) tools.set(c.id, { name: String(c.name || ''), input: c.input || {} })
        }
      } catch {}
    } else if (line.includes('"user_temporary"') && line.includes('"permissionDecision"')) {
      // A permission prompt you answered yes to.
      try {
        const rec = JSON.parse(line)
        const d = rec.permissionDecision
        const id = Array.isArray(rec.message?.content) ? rec.message.content.find((c: any) => c?.type === 'tool_result')?.tool_use_id : null
        const call = id ? tools.get(id) : undefined
        // Allow rules can't skip safety checks or reach outside the working folders, so those don't count.
        if (d?.decision === 'accept' && d.source === 'user_temporary' && call && call.name !== 'AskUserQuestion') {
          f.approved++
          const rule = d.reasonCode !== 'safetyCheck' && d.reasonCode !== 'workingDir' ? ruleFor(call.name, call.input) : null
          if (rule) f.approvals[rule] = (f.approvals[rule] || 0) + 1
          else f.approvedOther++
        }
      } catch {}
    } else if (main && line.includes('"origin":{"kind":"human"')) {
      try {
        const rec = JSON.parse(line)
        const c = rec.message?.content
        const text =
          typeof c === 'string'
            ? c
            : Array.isArray(c)
              ? c
                  .filter((x: any) => x?.type === 'text')
                  .map((x: any) => x.text)
                  .join('\n')
              : ''
        if (rec.type === 'user' && !rec.isMeta && text) f.corrections.push(...instructionsIn(text))
      } catch {}
    }
    if (main && line.includes('"compact_boundary"')) f.compactions++
    if (line.includes('"name":"Skill"')) for (const m of line.matchAll(/"skill":"([^"]{1,200})"/g)) skills.add(m[1])
    if (line.includes('"subagent_type"')) for (const m of line.matchAll(/"subagent_type":"([^"]{1,200})"/g)) agents.add(m[1])
    if (line.includes('<command-name>')) for (const m of line.matchAll(/<command-name>\/?([^<]{1,200})<\/command-name>/g)) commands.add(m[1].trim())
    if (line.includes('"mcp__')) for (const m of line.matchAll(/"name":"mcp__([A-Za-z0-9_-]+?)__/g)) mcp.add(m[1])
  }
  f.skills = [...skills]
  f.agents = [...agents]
  f.commands = [...commands]
  f.mcp = [...mcp]
  factsCache.set(path, { key, facts: f })
  return f
}

/** Recent main transcripts (and their subagents) for one project, or for all projects. */
function recentTranscripts(root: string | null): { main: string[]; sub: string[]; oldest: number | null } {
  const dirs: string[] = []
  const projects = join(CLAUDE_DIR, 'projects')
  if (root) dirs.push(join(projects, projectSlug(root)))
  else {
    try {
      for (const d of readdirSync(projects)) dirs.push(join(projects, d))
    } catch {}
  }
  const since = Date.now() - WINDOW_MS
  const found: { path: string; mtime: number }[] = []
  for (const d of dirs) {
    let names: string[] = []
    try {
      names = readdirSync(d)
    } catch {
      continue
    }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue
      try {
        const st = statSync(join(d, n))
        if (st.mtimeMs >= since) found.push({ path: join(d, n), mtime: st.mtimeMs })
      } catch {}
    }
  }
  const recent = found.sort((a, b) => b.mtime - a.mtime).slice(0, MAX_TRANSCRIPTS)
  const main = recent.map((x) => x.path)
  const oldest = recent.length ? recent[recent.length - 1].mtime : null
  const sub: string[] = []
  for (const m of main) {
    const dir = join(m.slice(0, -'.jsonl'.length), 'subagents')
    try {
      for (const n of readdirSync(dir)) if (n.endsWith('.jsonl')) sub.push(join(dir, n))
    } catch {}
  }
  return { main, sub, oldest }
}

const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

interface Used {
  sessions: number
  skills: Set<string>
  agents: Set<string>
  commands: Set<string>
  mcp: Set<string>
  measured: Measured
  trend: { at: number; tokens: number }[]
  approvals: Map<string, { approvals: number; sessions: number }>
  approved: number
  approvedOther: number
  instructions: string[][] // per session
}

async function usage(root: string | null): Promise<Used> {
  const { main, sub, oldest } = recentTranscripts(root)
  const used: Used = {
    sessions: 0,
    skills: new Set(),
    agents: new Set(),
    commands: new Set(),
    mcp: new Set(),
    measured: emptyMeasured(),
    trend: [],
    approvals: new Map(),
    approved: 0,
    approvedOther: 0,
    instructions: [],
  }
  const starts: number[] = []
  const peaks: number[] = []
  for (const p of main) {
    const f = await factsOf(p, true)
    if (f.start !== null) {
      starts.push(f.start)
      peaks.push(f.peak)
      if (f.startAt) used.trend.push({ at: f.startAt, tokens: f.start })
    }
    if (f.compactions) used.measured.compacted++
    if (f.corrections.length) used.instructions.push(f.corrections)
    collect(used, f, true)
  }
  for (const p of sub) collect(used, await factsOf(p, false), false)
  used.trend.sort((a, b) => a.at - b.at)
  used.sessions = starts.length
  used.measured = {
    sessions: starts.length,
    startMedian: median(starts),
    startMin: starts.length ? Math.min(...starts) : null,
    startMax: starts.length ? Math.max(...starts) : null,
    peakMedian: median(peaks),
    compacted: used.measured.compacted,
    since: oldest,
  }
  return used
}

function collect(used: Used, f: TranscriptFacts, newSession: boolean) {
  used.approved += f.approved
  used.approvedOther += f.approvedOther
  for (const [rule, n] of Object.entries(f.approvals)) {
    const a = used.approvals.get(rule) || { approvals: 0, sessions: 0 }
    a.approvals += n
    if (newSession) a.sessions++
    used.approvals.set(rule, a)
  }
  for (const x of f.skills) used.skills.add(x)
  for (const x of f.agents) used.agents.add(x)
  for (const x of f.commands) used.commands.add(x)
  for (const x of f.mcp) used.mcp.add(x)
}

function emptyMeasured(): Measured {
  return { sessions: 0, startMedian: null, startMin: null, startMax: null, peakMedian: null, compacted: 0, since: null }
}

// ---------- reading files ----------

function textOf(f: ContextFile): string | null {
  if (!f.exists || f.outside || f.bytes > 1024 * 1024) return null
  try {
    return readFileSync(f.path, 'utf8')
  } catch {
    return null
  }
}

/** "in 38 sessions since Nov 22": the evidence behind an "unused" finding. */
function period(used: Used) {
  const since = used.measured.since ? new Date(used.measured.since).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
  return `${plural(used.sessions, 'session')}${since ? ` since ${since}` : ''}`
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

// ---------- the checks ----------

function sizeFindings(files: ContextFile[], out: Finding[], scope: 'global' | 'project') {
  for (const f of files) {
    if (!f.exists || f.loading !== 'always' || f.kind === 'settings') continue
    const own = f.alwaysTokens - f.imports.reduce((n, i) => n + i.tokens, 0)
    if (f.alwaysTokens >= BIG_FILE) {
      const where = f.scope === 'global' ? 'every session in every project' : 'every session here'
      out.push({
        id: `big:${f.id}`,
        level: f.alwaysTokens >= HUGE_FILE ? 3 : 2,
        action: f.kind === 'rules' ? 'move' : 'trim',
        title: `${f.name} adds ~${k(f.alwaysTokens)} tokens to ${where}`,
        detail:
          f.kind === 'memory'
            ? 'Keep MEMORY.md to one short line per memory; the detail belongs in the memory files, which load only when relevant.'
            : `Keep what changes how Claude works. Move reference material (long how-tos, API notes, examples) into a rule with \`paths:\` so it loads only for matching files, or into a skill that loads on demand, and cut what Claude can read from the code itself.${own < f.alwaysTokens * 0.5 ? ' Most of it comes from @imports, which load in full every time.' : ''}`,
        fileId: f.id,
        tokens: f.alwaysTokens,
      })
    }
    for (const imp of f.imports) {
      if (!imp.exists) {
        out.push({
          id: `import:${f.id}:${imp.raw}`,
          level: 3,
          action: 'fix',
          title: `${f.name} imports @${imp.raw}, which doesn't exist`,
          detail: 'Fix the path or remove the line; Claude gets nothing from it.',
          fileId: f.id,
        })
      }
    }
    if (f.kind === 'rules' && f.alwaysTokens >= UNSCOPED_RULE && f.alwaysTokens < BIG_FILE) {
      out.push({
        id: `scope:${f.id}`,
        level: 1,
        action: 'move',
        title: `${f.name} loads in every session (~${k(f.alwaysTokens)} tokens)`,
        detail: 'If it is about certain files (a language, a folder, tests), add `paths:` frontmatter so it loads only when Claude works with them.',
        fileId: f.id,
        tokens: f.alwaysTokens,
      })
    }
  }
  const total = files.filter((f) => f.exists).reduce((n, f) => n + f.alwaysTokens, 0)
  if (total >= BIG_TOTAL) {
    out.push({
      id: 'total',
      level: 2,
      action: 'trim',
      title: `~${k(total)} tokens of instructions load before any work starts`,
      detail: `That is read on every request${scope === 'global' ? ' in every project' : ''}. Long always-on instructions also dilute the ones that matter; start with the largest files below.`,
      tokens: total,
    })
  }
}

/** Lines (of some length) that appear in more than one always-loaded file. */
function duplicateFindings(files: ContextFile[], out: Finding[]) {
  const always = files.filter((f) => f.exists && f.loading === 'always' && (f.kind === 'instructions' || f.kind === 'rules'))
  const seen = new Map<string, Set<string>>() // line -> file ids
  const byId = new Map(always.map((f) => [f.id, f]))
  for (const f of always) {
    const text = textOf(f)
    if (!text) continue
    for (const raw of text.split('\n')) {
      const line = raw
        .replace(/^[\s>*\-+#\d.]+/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
      if (line.length < 40) continue
      const ids = seen.get(line) || new Set<string>()
      ids.add(f.id)
      seen.set(line, ids)
    }
  }
  const pairs = new Map<string, number>()
  for (const ids of seen.values()) {
    if (ids.size < 2) continue
    const list = [...ids].sort()
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) pairs.set(`${list[i]}\n${list[j]}`, (pairs.get(`${list[i]}\n${list[j]}`) || 0) + 1)
  }
  for (const [pair, n] of pairs) {
    if (n < 2) continue
    const [a, b] = pair.split('\n').map((id) => byId.get(id)!)
    // Point at the narrower file: the project copy of a global rule is the one to drop.
    const target = a.scope === 'project' && b.scope === 'global' ? a : b.scope === 'project' && a.scope === 'global' ? b : b
    const other = target === a ? b : a
    out.push({
      id: `dup:${pair}`,
      level: n >= 5 ? 2 : 1,
      action: 'remove',
      title: `${plural(n, 'line')} in ${target.name} repeat ${other.name}`,
      detail: `Both load in every session${other.scope === 'global' && target.scope === 'project' ? ' (the global file applies here already)' : ''}, so the copies only cost tokens. Keep each instruction in one place.`,
      fileId: target.id,
    })
  }
}

/** Which of these paths (inside the repository at root) exist on some local branch. */
async function onSomeBranch(root: string, paths: string[]): Promise<Set<string>> {
  const found = new Set<string>()
  const inRepo = paths.filter((p) => p.startsWith(root + '/'))
  if (!inRepo.length) return found
  const refs = await run('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: root, timeout: 5000 })
  if (refs.code !== 0) return found
  const branches = refs.stdout.split('\n').filter(Boolean).slice(0, 500)
  const asked: string[] = []
  const queries: string[] = []
  for (const p of inRepo) {
    for (const b of branches) {
      asked.push(p)
      queries.push(`${b}:${p.slice(root.length + 1)}`)
    }
  }
  const res = await run('git', ['cat-file', '--batch-check'], { cwd: root, timeout: 10_000, input: queries.join('\n') + '\n' })
  if (res.code !== 0) return found
  res.stdout.split('\n').forEach((line, i) => {
    if (/^[0-9a-f]{7,} (blob|tree) \d+$/.test(line) && asked[i]) found.add(asked[i])
  })
  return found
}

async function memoryFindings(scan: ContextScan, out: Finding[]) {
  if (scan.scope !== 'project' || !scan.memoryDir) return
  const index = scan.files.find((f) => f.kind === 'memory' && f.name === 'MEMORY.md' && f.exists)
  const memFiles = scan.files.filter((f) => f.kind === 'memory' && f.exists && f.name !== 'MEMORY.md')
  if (!index) {
    if (memFiles.length) {
      out.push({
        id: 'memory:noindex',
        level: 2,
        action: 'fix',
        title: `${plural(memFiles.length, 'memory file')} but no MEMORY.md`,
        detail: 'Claude finds its memories through the index; without it they are not loaded.',
      })
    }
    return
  }
  const text = textOf(index) || ''
  const lines = text.split('\n')
  const filled = lines.filter((l) => l.trim()).length
  if (lines.length > MEMORY_LINES) {
    out.push({
      id: 'memory:cut',
      level: 3,
      action: 'trim',
      title: `MEMORY.md has ${lines.length} lines; only the first ${MEMORY_LINES} load`,
      detail: `${plural(lines.length - MEMORY_LINES, 'line')} at the end are never seen. Merge related entries, delete ones that no longer hold, and keep one short line per memory.`,
      fileId: index.id,
    })
  } else if (lines.length > MEMORY_LINES * 0.8) {
    out.push({
      id: 'memory:near',
      level: 1,
      action: 'trim',
      title: `MEMORY.md is at ${lines.length} of ${MEMORY_LINES} lines`,
      detail: 'Past the limit the newest entries stop loading. A good moment to merge and prune.',
      fileId: index.id,
    })
  }
  // Index lines that grew into the memory itself: the whole index loads every session.
  const long = lines.filter((l) => l.length > LONG_INDEX_LINE)
  if (long.length) {
    const cost = long.reduce((n, l) => n + estimateTokens(l), 0)
    const name = (l: string) => l.match(/\[([^\]]+)\]/)?.[1] || l.slice(0, 40)
    out.push({
      id: 'memory:long',
      level: cost >= 1000 ? 2 : 1,
      action: 'trim',
      title: `${plural(long.length, 'line')} of MEMORY.md ${long.length === 1 ? 'is' : 'are'} long (~${k(cost)} tokens in every session)`,
      detail: 'The index loads in full every session; the memory files load only when relevant. Move the detail into the linked file and keep a one-line pointer with a hook.',
      items: long
        .sort((a, b) => b.length - a.length)
        .slice(0, 8)
        .map((l) => `${name(l)} (${l.length.toLocaleString('en-US')} chars)`),
      fileId: index.id,
      tokens: cost,
    })
  }
  // Index links to missing files, and memory files nobody links to.
  const linked = new Set<string>()
  for (const m of text.matchAll(/\]\(([^)\s]+\.md)\)/g)) {
    const target = basename(m[1])
    linked.add(target)
    if (!existsSync(join(scan.memoryDir, m[1]))) {
      out.push({
        id: `memory:missing:${m[1]}`,
        level: 2,
        action: 'fix',
        title: `MEMORY.md links to ${m[1]}, which doesn't exist`,
        detail: 'Remove the line, or restore the memory.',
        fileId: index.id,
      })
    }
  }
  const orphans = memFiles.filter((f) => !linked.has(basename(f.path)))
  if (orphans.length && filled > 0) {
    out.push({
      id: 'memory:orphans',
      level: 1,
      action: 'fix',
      title: `${plural(orphans.length, 'memory file')} not listed in MEMORY.md`,
      detail: 'Claude only learns a memory exists from the index. Add a line for each one worth keeping, or delete it.',
      items: orphans.map((f) => f.name),
      fileId: orphans[0].id,
    })
  }
  // Memories naming files that are gone are likely out of date. A file missing
  // from the checkout may only live on another branch (a brief, a spec under
  // review): that isn't stale, so ask git before flagging it.
  const missing: { memory: string; raw: string; abs: string }[] = []
  for (const f of memFiles) {
    const body = textOf(f)
    if (!body) continue
    for (const m of body.matchAll(/`([~/.\w-][^`\s]*\/[^`\s]*\.[A-Za-z]{1,5})(?::\d+)?`/g)) {
      const raw = m[1]
      if (raw.includes('*') || raw.includes('<') || /^https?:/.test(raw)) continue
      const abs = raw.startsWith('~/') ? join(HOME, raw.slice(2)) : isAbsolute(raw) ? raw : resolve(scan.root!, raw)
      if (!abs.startsWith(HOME)) continue
      if (!existsSync(abs)) {
        missing.push({ memory: f.name, raw, abs })
        break
      }
    }
  }
  const onBranch = await onSomeBranch(
    scan.root!,
    missing.map((m) => m.abs),
  )
  const stale = missing.filter((m) => !onBranch.has(m.abs)).map((m) => `${m.memory}: ${m.raw}`)
  if (stale.length) {
    out.push({
      id: 'memory:stale',
      level: 1,
      action: 'remove',
      title: `${plural(stale.length, 'memory', 'memories')} mention files that no longer exist`,
      detail: 'They may describe code that has moved or gone. Check them, then update or delete.',
      items: stale.slice(0, 12),
    })
  }
}

/** Skills, agents and commands put a description in every session; flag the unused ones. */
function unusedFindings(files: ContextFile[], used: Used, out: Finding[], scope: 'global' | 'project') {
  if (used.sessions < MIN_SESSIONS_TO_JUDGE_USE) return
  const where = scope === 'global' ? 'any project' : 'this project'
  const groups: { kind: 'skills' | 'agents' | 'commands'; label: string; isUsed: (f: ContextFile) => boolean }[] = [
    {
      kind: 'skills',
      label: 'skill',
      isUsed: (f) => {
        const n = f.name.replace(/\.md$/, '')
        return [...used.skills, ...used.commands].some((x) => x === n || x.endsWith(`:${n}`))
      },
    },
    { kind: 'agents', label: 'agent', isUsed: (f) => [...used.agents].some((x) => x === f.name.replace(/\.md$/, '') || x.endsWith(`:${f.name.replace(/\.md$/, '')}`)) },
    { kind: 'commands', label: 'command', isUsed: (f) => [...used.commands].some((x) => x === f.name.replace(/\.md$/, '') || x.endsWith(`:${f.name.replace(/\.md$/, '')}`)) },
  ]
  for (const g of groups) {
    const unused = files.filter((f) => f.exists && f.kind === g.kind && f.scope === scope && !g.isUsed(f))
    if (!unused.length) continue
    const tokens = unused.reduce((n, f) => n + f.alwaysTokens, 0)
    const synced = unused.filter((f) => f.note?.startsWith('Synced')).length
    const managed =
      synced === unused.length
        ? ' They all come from claude.ai, so turn off the ones you don\u2019t need there (Settings › Capabilities); Central can\u2019t remove them here.'
        : synced
          ? ` ${synced} come from claude.ai and are turned off there (Settings › Capabilities).`
          : ''
    out.push({
      id: `unused:${g.kind}`,
      level: tokens >= 1000 ? 2 : 1,
      action: 'remove',
      title: `${plural(unused.length, g.label)} not used in the last ${period(used)}`,
      detail: `Each one's description is in every session (~${k(tokens)} tokens together), and none was used in the last ${period(used)} in ${where}. Remove the ones you don't need, or sharpen their descriptions so Claude knows when to use them.${managed}`,
      tokens,
      items: [...new Set(unused.map((f) => f.name.replace(/\.md$/, '')))],
    })
  }
}

const mcpPart = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '_')

function mcpFindings(root: string | null, used: Used, out: Finding[]) {
  let snap
  try {
    snap = snapshot(root ? [root] : [])
  } catch {
    return
  }
  const applies = snap.entries.filter((e) =>
    root ? (e.scope === 'project' || e.scope === 'local') && e.root === root : e.scope === 'user' || (e.scope === 'plugin' && e.plugin?.enabled),
  )
  const isUsed = (name: string) => [...used.mcp].some((x) => x === mcpPart(name) || x.endsWith(`_${mcpPart(name)}`))
  if (used.sessions >= MIN_SESSIONS_TO_JUDGE_USE) {
    const names = [...new Set(applies.filter((e) => !isUsed(e.name)).map((e) => e.name))]
    // Plugins bring servers in batches; name the plugin once.
    const byPlugin = new Map<string, string[]>()
    const unused: string[] = []
    for (const n of names) {
      const m = /^plugin:([^:]+):(.+)$/.exec(n)
      if (!m) unused.push(n)
      else byPlugin.set(m[1], [...(byPlugin.get(m[1]) || []), m[2]])
    }
    for (const [plugin, servers] of byPlugin) unused.push(servers.length === 1 && servers[0] === plugin ? `${plugin} plugin` : `${plugin} plugin: ${servers.join(', ')}`)
    if (names.length) {
      out.push({
        id: 'unused:mcp',
        level: 1,
        action: 'remove',
        title: `${plural(names.length, 'MCP server')} not used in the last ${period(used)}`,
        detail: `None of their tools were called in the last ${period(used)}. Each server still starts with every session and lists its tools (and any server instructions). Remove the ones you don't need in MCP servers${byPlugin.size ? ', or disable the plugins that bring them (/plugin)' : ''}.`,
        items: unused,
      })
    }
  }
  const failed = new Set<string>()
  for (const h of Object.values(snap.health) as any[]) {
    if (root ? h.root !== root : h.root) continue
    for (const [name, s] of Object.entries(h.servers || {}) as [string, any][]) if (s.status === 'failed' && applies.some((e) => e.name === name)) failed.add(name)
  }
  if (failed.size) {
    out.push({
      id: 'mcp:failed',
      level: 2,
      action: 'fix',
      title: `${plural(failed.size, 'MCP server')} failed the last health check`,
      detail: 'Fix or remove them in MCP servers; a failing server slows every session start and gives nothing.',
      items: [...failed],
    })
  }
}

async function additionFindings(scan: ContextScan, out: Finding[]) {
  if (scan.scope !== 'project' || !scan.root) return
  const root = scan.root
  const main = scan.files.filter((f) => f.exists && f.kind === 'instructions' && f.loading === 'always' && dirname(f.path).startsWith(root))
  const claude = scan.files.find((f) => f.path === join(root, 'CLAUDE.md'))
  if (!main.length) {
    out.push({
      id: 'add:claude',
      level: 3,
      action: 'add',
      title: 'No CLAUDE.md for this project',
      detail: 'Every session starts without the basics: how to build and test, the layout, the conventions. Run /init in a session here, or create one from the file list.',
      fileId: claude?.id,
    })
    return
  }
  const text = main.map((f) => textOf(f) || '').join('\n')
  const has = (p: string) => existsSync(join(root, p))
  let testCmd = ''
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      if (pkg.scripts?.test) testCmd = 'npm test'
      else if (pkg.scripts?.typecheck) testCmd = 'npm run typecheck'
    } catch {}
  }
  if (!testCmd && has('go.mod')) testCmd = 'go test ./...'
  if (!testCmd && (has('pyproject.toml') || has('pytest.ini'))) testCmd = 'pytest'
  if (!testCmd && has('Cargo.toml')) testCmd = 'cargo test'
  if (!testCmd && has('Makefile')) {
    try {
      if (/^test:/m.test(readFileSync(join(root, 'Makefile'), 'utf8'))) testCmd = 'make test'
    } catch {}
  }
  if (testCmd && !/\btest|typecheck|check\b/i.test(text)) {
    out.push({
      id: 'add:test',
      level: 2,
      action: 'add',
      title: 'CLAUDE.md doesn’t say how to check changes',
      detail: `The project looks like it uses \`${testCmd}\`. One line on how to build and test saves Claude from guessing, and from skipping the check.`,
      fileId: (claude?.exists ? claude : main[0]).id,
    })
  }
  const local = scan.files.find((f) => f.path === join(root, 'CLAUDE.local.md') && f.exists)
  if (local && has('.git')) {
    const r = await run('git', ['-c', 'core.fsmonitor=false', 'check-ignore', '-q', 'CLAUDE.local.md'], { cwd: root, timeout: 5000 })
    if (r.code === 1) {
      out.push({
        id: 'fix:local-ignored',
        level: 3,
        action: 'fix',
        title: 'CLAUDE.local.md is not ignored by git',
        detail: 'It is meant for your private notes; add it to .gitignore so it isn’t committed.',
        fileId: local.id,
      })
    }
  }
}

function sessionFindings(m: Measured, alwaysTokens: number, out: Finding[], scope: 'global' | 'project') {
  if (m.sessions >= 3 && m.compacted / m.sessions >= 0.3) {
    out.push({
      id: 'tip:compaction',
      level: 1,
      action: 'tip',
      title: `${m.compacted} of ${m.sessions} recent sessions filled their context and compacted`,
      detail:
        'Compaction keeps a summary and loses detail. Start a fresh session (or /clear) between unrelated tasks, and let subagents do wide searches so their reading stays out of the main conversation.',
    })
  }
  if (m.startMedian !== null && m.startMedian >= 50_000) {
    out.push({
      id: 'tip:start',
      level: 1,
      action: 'tip',
      title: `Sessions${scope === 'project' ? ' here' : ''} start at ~${k(m.startMedian)} tokens before any work`,
      detail: `About ${k(alwaysTokens)} of that is the files above; the rest is Claude Code's own prompt, tool and MCP lists, skill and agent descriptions. Unused MCP servers and plugins are the usual way to bring it down.`,
    })
  }
}

// ---------- the prompt for "Review with Claude" ----------

function promptFor(scan: ContextScan, findings: Finding[], m: Measured, repeated: Repeated[]): string {
  const where = scan.scope === 'project' ? `this project (${scan.root})` : 'my user-level setup (~/.claude: CLAUDE.md, rules, skills, agents, commands)'
  const lines = [
    `Review the Claude Code context for ${where} and propose how to make it leaner and more useful.`,
    '',
    'Look at every file Claude loads here: CLAUDE.md files and their @imports, .claude/rules, ' +
      (scan.memoryDir ? `the memory in ${scan.memoryDir}, ` : '') +
      'skills, agents, commands, and the MCP servers that apply.',
    '',
    'For each, suggest concrete changes:',
    '- remove: stale, duplicated, or obvious from the code or from Claude Code defaults;',
    '- move: detail that only matters for some files into a rule with `paths:`, or into a skill that loads on demand;',
    `- add: what is missing, such as ${scan.scope === 'project' ? 'how to build and test, conventions, and ' : 'preferences that apply everywhere, and '}corrections I had to give more than once (recent conversations are in ` +
      join(CLAUDE_DIR, 'projects', scan.root ? projectSlug(scan.root) : '') +
      ');',
    '- rewrite: vague instructions into short, specific ones.',
    '',
  ]
  if (m.sessions)
    lines.push(
      `Sessions${scan.scope === 'project' ? ' here' : ''} start at about ${k(m.startMedian || 0)} tokens (median of the last ${m.sessions}); ${m.compacted} compacted.`,
      '',
    )
  if (findings.length) {
    lines.push('Central’s automatic review found:')
    for (const f of findings) lines.push(`- ${f.title}${f.items?.length ? ` (${f.items.slice(0, 15).join(', ')})` : ''}`)
    lines.push('')
  }
  if (repeated.length) {
    lines.push('Things I told Claude in more than one session (candidates for standing instructions, if they still hold):')
    for (const r of repeated) lines.push(`- "${r.text}" (${r.sessions} sessions)`)
    lines.push('')
  }
  lines.push('Show me the proposed changes as a list first, with the token savings where you can estimate them, and wait for my OK before editing anything.')
  return lines.join('\n')
}

// ---------- the review ----------

export async function review(root: string | null): Promise<Review> {
  const scan = scanFor(root)
  const scope = scan.scope
  // A project's sessions also load the global files; check those for duplicates too.
  const files = root ? [...scanFor(null).files.filter((f) => f.loading === 'always'), ...scan.files] : scan.files
  const used = await usage(root)
  const findings: Finding[] = []
  sizeFindings(scan.files, findings, scope)
  duplicateFindings(files, findings)
  await memoryFindings(scan, findings)
  unusedFindings(scan.files, used, findings, scope)
  mcpFindings(root, used, findings)
  await additionFindings(scan, findings)
  sessionFindings(used.measured, scan.totals.always, findings, scope)
  findings.sort((a, b) => b.level - a.level || (b.tokens || 0) - (a.tokens || 0))
  const allowed = allowRules(root)
  const permissions = [...used.approvals]
    .filter(([rule, a]) => a.approvals >= 2 && !covered(rule, allowed))
    .map(([rule, a]) => ({ rule, ...a }))
    .sort((a, b) => b.approvals - a.approvals)
    .slice(0, 15)
  const repeated = repeatedInstructions(used.instructions)
  return {
    scope,
    root,
    at: Date.now(),
    alwaysTokens: scan.totals.always,
    measured: used.measured,
    findings,
    trend: used.trend,
    permissions,
    prompts: { approved: used.approved, unrulable: used.approvedOther },
    repeated,
    settingsFile: root ? join(root, '.claude', 'settings.local.json') : join(CLAUDE_DIR, 'settings.json'),
    instructionsFile: root ? join(root, 'CLAUDE.md') : join(CLAUDE_DIR, 'CLAUDE.md'),
    prompt: promptFor(scan, findings, used.measured, repeated),
  }
}

export function register(app: Express) {
  app.get('/api/context/review', async (req: Request, res: Response) => {
    try {
      res.json(await review(contextRoot(req)))
    } catch (e: any) {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message })
      else res.status(500).json({ error: String(e?.message || e) })
    }
  })
}
