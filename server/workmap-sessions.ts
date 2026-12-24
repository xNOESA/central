// What a session's transcript says about its work: the plan files its tool
// calls named, the files it edited, and the branch and folder it was last
// in. Transcripts grow to hundreds of megabytes, so the first read streams
// in the background and later reads take in only what was added; a caller
// gets what is known so far and never waits.
// scripts/workmap-sessions-test.mjs checks it.
import { createReadStream, statSync } from 'node:fs'

export interface SessionFacts {
  /** Plan files named in tool calls, from docs/superpowers/plans/ on; the one named last comes first. */
  plans: { file: string; count: number; lastAt: string }[]
  /** Files edited (absolute paths), each with the time of its last edit; newest first. */
  edits: { path: string; at: string }[]
  branch: string
  cwd: string
  /** Its latest tool calls' inputs as text, newest first: where it is working shows in the paths they name. */
  recent: string[]
  /** The first read is still running. */
  pending: boolean
}

const MAX_EDITS = 300
const MAX_RECENT = 40
const RECENT_CHARS = 4000
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const PLAN_REF = /docs\/superpowers\/plans\/([\w.-]+\.md)/g
const TOOL_USE = Buffer.from('"tool_use"')
const PLANS_DIR = Buffer.from('superpowers/plans/')

interface State {
  /** Where the next read starts: just after the last whole line. */
  offset: number
  size: number
  plans: Map<string, { count: number; lastAt: string }>
  edits: Map<string, string>
  recent: string[]
  branch: string
  cwd: string
  reading: Promise<void> | null
  /** The whole file has been read once. */
  read: boolean
}

const states = new Map<string, State>()

/** Lines parsed as JSON since the server started; tests read it to see that nothing is read twice. */
export let linesParsed = 0

// Two transcripts at a time, so a cold start doesn't read ten at once.
let active = 0
const waiting: (() => void)[] = []

function take(st: State, line: Buffer, last: boolean) {
  const tool = line.includes(TOOL_USE)
  if (!tool && !last) return
  let r: any
  try {
    r = JSON.parse(line.toString('utf8'))
    linesParsed++
  } catch {
    return
  }
  if (typeof r?.gitBranch === 'string' && r.gitBranch) st.branch = r.gitBranch
  if (typeof r?.cwd === 'string' && r.cwd) st.cwd = r.cwd
  const content = r?.type === 'assistant' ? r.message?.content : null
  if (!tool || !Array.isArray(content)) return
  const at = typeof r.timestamp === 'string' ? r.timestamp : ''
  const named = line.includes(PLANS_DIR)
  for (const c of content) {
    if (c?.type !== 'tool_use' || !c.input || typeof c.input !== 'object') continue
    const text = JSON.stringify(c.input)
    st.recent.push(text.length > RECENT_CHARS ? text.slice(0, RECENT_CHARS) : text)
    if (st.recent.length > MAX_RECENT * 2) st.recent = st.recent.slice(-MAX_RECENT)
    if (named) {
      const seen = new Set<string>()
      for (const m of text.matchAll(PLAN_REF)) seen.add(m[1])
      for (const name of seen) {
        const file = `docs/superpowers/plans/${name}`
        const p = st.plans.get(file) || { count: 0, lastAt: '' }
        st.plans.delete(file)
        st.plans.set(file, { count: p.count + 1, lastAt: at || p.lastAt })
      }
    }
    if (EDIT_TOOLS.has(c.name)) {
      const path = c.input.file_path || c.input.notebook_path
      if (typeof path === 'string' && path.startsWith('/')) {
        st.edits.delete(path)
        st.edits.set(path, at)
        if (st.edits.size > MAX_EDITS) st.edits.delete(st.edits.keys().next().value!)
      }
    }
  }
}

async function read(path: string, st: State, size: number) {
  if (active >= 2) await new Promise<void>((r) => waiting.push(r))
  active++
  try {
    let rest: Buffer = Buffer.alloc(0)
    let pos = st.offset
    let held: Buffer | null = null // the newest whole line, parsed at the end for the branch and folder
    const stream = createReadStream(path, { start: st.offset, end: size - 1, highWaterMark: 1024 * 1024 })
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let buf = rest.length ? Buffer.concat([rest, chunk]) : chunk
      let from = 0
      for (let nl = buf.indexOf(10, from); nl >= 0; nl = buf.indexOf(10, from)) {
        if (held) take(st, held, false)
        held = buf.subarray(from, nl)
        pos += nl - from + 1
        from = nl + 1
      }
      // Copied, so a held line doesn't keep a whole chunk alive longer than needed.
      rest = Buffer.from(buf.subarray(from))
      if (held) held = Buffer.from(held)
    }
    if (held) take(st, held, true)
    // A last line without its line break is still being written: leave it for the next read.
    st.offset = pos
    st.size = size
    st.read = true
  } catch {
    // Unreadable now; the next call tries again from the same place.
  } finally {
    active--
    waiting.shift()?.()
  }
}

function start(path: string, st: State, size: number) {
  st.reading = read(path, st, size).finally(() => {
    st.reading = null
  })
}

function view(st: State | undefined): SessionFacts {
  if (!st) return { plans: [], edits: [], branch: '', cwd: '', recent: [], pending: false }
  return {
    plans: [...st.plans].map(([file, p]) => ({ file, ...p })).reverse(),
    edits: [...st.edits].map(([path, at]) => ({ path, at })).reverse(),
    branch: st.branch,
    cwd: st.cwd,
    recent: st.recent.slice(-MAX_RECENT).reverse(),
    pending: !st.read,
  }
}

/** What is known of a session's work now. The first call for a transcript starts reading it and returns nothing yet. */
export function sessionFacts(transcriptPath: string): SessionFacts {
  if (!transcriptPath || !transcriptPath.endsWith('.jsonl')) return view(undefined)
  let size: number
  try {
    size = statSync(transcriptPath).size
  } catch {
    return view(undefined)
  }
  let st = states.get(transcriptPath)
  if (st && size < st.size && !st.reading) st = undefined // written anew
  if (!st) {
    st = { offset: 0, size: 0, plans: new Map(), edits: new Map(), recent: [], branch: '', cwd: '', reading: null, read: false }
    states.set(transcriptPath, st)
  }
  if (size <= st.offset) {
    // Nothing whole to read (an empty transcript, or the same half line as before).
    if (!st.reading) {
      st.read = true
      st.size = size
    }
  } else if (!st.reading && (!st.read || size !== st.size)) start(transcriptPath, st, size)
  return view(st)
}

/** Resolves when everything now in the transcript has been read. */
export async function factsReady(transcriptPath: string): Promise<void> {
  for (;;) {
    sessionFacts(transcriptPath)
    const reading = states.get(transcriptPath)?.reading
    if (!reading) return
    await reading
  }
}

/** Forget transcripts no session uses any more. */
export function keepOnly(paths: Set<string>) {
  for (const p of states.keys()) if (!paths.has(p) && !states.get(p)!.reading) states.delete(p)
}
