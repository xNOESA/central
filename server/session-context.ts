// What fills a session's context right now, counting only what came after the
// last compaction. Measured where the transcript allows it, estimated where it
// doesn't:
//   setup    measured: what was in context at the first reply (Claude Code's
//            prompt, tools, CLAUDE.md, memory, the compaction summary)
//   claude   measured: every reply's output tokens (text, tool calls, thinking)
//   edits    estimated from the text of edits and new files (part of Claude's output)
//   tools, added   the rest of the real total, split by the size of each tool
//            result, message, hook output and reminder
// so the parts add up to the size the last reply reported.
import { createReadStream, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Express } from 'express'
import { CLAUDE_DIR } from './config.ts'
import { transcriptPath } from './history.ts'
import { findSession } from './sessions.ts'
import { estimateTokens } from './util.ts'

export type Category = 'setup' | 'tools' | 'claude' | 'edits' | 'added'
export interface ContextItem {
  label: string // "Read server/context.ts", "Bash npm run build"
  category: Category
  count: number
  tokens: number
}
export interface SessionContext {
  total: number | null // tokens in context at the last reply (from usage)
  pct: number | null // of the window, as the status line reported it
  compactions: number
  turns: number // your messages since the last compaction
  thinking: number // of Claude's output, the thinking (measured)
  categories: { key: Category; label: string; tokens: number }[]
  top: ContextItem[]
  advice: string[]
}

const LABELS: Record<Category, string> = {
  setup: 'Setup',
  tools: 'Tool output',
  claude: 'Claude’s replies and thinking',
  edits: 'Edits and new files',
  added: 'Messages and added context',
}
const IMAGE_TOKENS = 1600

function textTokens(c: unknown): number {
  if (typeof c === 'string') return estimateTokens(c)
  if (!Array.isArray(c)) return 0
  let n = 0
  for (const b of c) {
    if (b?.type === 'text') n += estimateTokens(String(b.text || ''))
    else if (b?.type === 'image') n += IMAGE_TOKENS
    else if (b?.type === 'tool_reference' || b?.type === 'document') n += estimateTokens(JSON.stringify(b))
  }
  return n
}

const short = (s: string, n = 70) => {
  const one = s.split('\n')[0].trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

/** How a tool call is named in the list: the tool and what it worked on. */
function targetOf(name: string, input: any, cwd: string): string {
  const rel = (p: string) => (cwd && p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p.replace(/^\/Users\/[^/]+/, '~'))
  if (input?.file_path) return `${name} ${rel(String(input.file_path))}`
  if (input?.notebook_path) return `${name} ${rel(String(input.notebook_path))}`
  if (name === 'Bash' && input?.command) return `Bash ${short(String(input.command).replace(/^(cd\s+\S+\s*(&&|;)\s*)+/, ''), 60)}`
  if ((name === 'Grep' || name === 'Glob') && input?.pattern) return `${name} ${short(String(input.pattern), 50)}`
  if (input?.url) return `${name} ${short(String(input.url), 60)}`
  if (name === 'Agent' && input?.description) return `Agent: ${short(String(input.description), 50)}`
  if (input?.query) return `${name} ${short(String(input.query), 50)}`
  return name.startsWith('mcp__') ? name.split('__').slice(1).join(' ') : name
}

interface Analysis {
  total: number | null
  compactions: number
  turns: number
  thinking: number
  categories: { key: Category; label: string; tokens: number }[]
  top: ContextItem[]
  reads: Map<string, number>
}

const cache = new Map<string, { key: string; value: Analysis }>()

async function analyse(path: string): Promise<Analysis> {
  const st = statSync(path)
  const key = `${st.mtimeMs}:${st.size}`
  const hit = cache.get(path)
  if (hit && hit.key === key) return hit.value

  let items = new Map<string, ContextItem>()
  let setup: number | null = null // context at the first reply after the last compaction
  let output = 0
  let thinking = 0
  let edits = 0
  let turns = 0
  let compactions = 0
  let total: number | null = null
  let seen = new Set<string>() // message ids already counted (one reply spans several records)
  let cwd = ''
  const calls = new Map<string, string>() // tool_use id -> label
  const add = (label: string, category: Category, tokens: number) => {
    if (tokens <= 0) return
    const it = items.get(label) || { label, category, count: 0, tokens: 0 }
    it.count++
    it.tokens += tokens
    items.set(label, it)
  }

  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of rl) {
    let rec: any
    try {
      rec = JSON.parse(line)
    } catch {
      continue
    }
    if (rec.isSidechain) continue
    if (!cwd && typeof rec.cwd === 'string') cwd = rec.cwd
    if (rec.type === 'system' && rec.subtype === 'compact_boundary') {
      // Only what came after the last compaction is still in context.
      compactions++
      items = new Map()
      setup = null
      output = thinking = edits = turns = 0
      total = null
      seen = new Set()
      continue
    }
    if (rec.type === 'assistant') {
      const u = rec.message?.usage
      const mid = String(rec.message?.id || rec.uuid || '')
      if (u && !seen.has(mid)) {
        seen.add(mid)
        const input = (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0)
        const out = Number(u.output_tokens) || 0
        if (input > 0) {
          if (setup === null) setup = input
          total = input + out
        }
        output += out
        thinking += Number(u.output_tokens_details?.thinking_tokens) || 0
      }
      for (const b of Array.isArray(rec.message?.content) ? rec.message.content : []) {
        if (b?.type !== 'tool_use') continue
        const label = targetOf(String(b.name || ''), b.input || {}, cwd)
        if (b.id) calls.set(b.id, label)
        const i = b.input || {}
        const written = String(i.content ?? i.new_string ?? i.new_source ?? '')
        if (written) {
          const n = estimateTokens(written)
          edits += n
          add(`${b.name === 'Write' ? 'Wrote' : 'Edited'} ${label.replace(/^\S+ /, '')}`, 'edits', n)
        }
      }
      continue
    }
    // Input that arrived before the first reply is part of the setup figure.
    if (setup === null) continue
    if (rec.type === 'user') {
      const c = rec.message?.content
      if (Array.isArray(c) && c.some((b: any) => b?.type === 'tool_result')) {
        for (const b of c) if (b?.type === 'tool_result') add(calls.get(b.tool_use_id) || 'Tool output', 'tools', textTokens(b.content))
      } else if (rec.isMeta) {
        add('Skill and command text', 'added', textTokens(c))
      } else if (rec.origin?.kind === 'human') {
        turns++
        add('Your messages', 'added', textTokens(c))
      } else {
        add('Notifications and reports', 'added', textTokens(c))
      }
    } else if (rec.type === 'attachment' && rec.attachment) {
      const a = rec.attachment
      const body = [a.content, a.stdout, a.text].filter((x) => typeof x === 'string').join('\n')
      const label = String(a.type || '').startsWith('hook') ? `Hook ${a.hookName || a.hookEvent || ''}`.trim() : a.filename ? `File ${basename(String(a.filename))}` : 'Reminders and attachments'
      add(label, 'added', estimateTokens(body))
    }
  }

  // Scale the estimated input items so setup + output + input = the real total.
  const est = { tools: 0, added: 0 }
  for (const it of items.values()) if (it.category === 'tools' || it.category === 'added') est[it.category] += it.tokens
  const s = setup || 0
  const measuredInput = total !== null ? Math.max(0, total - s - output) : est.tools + est.added
  const factor = est.tools + est.added > 0 ? Math.min(3, Math.max(0.5, measuredInput / (est.tools + est.added))) : 1
  for (const it of items.values()) if (it.category === 'tools' || it.category === 'added') it.tokens = Math.round(it.tokens * factor)
  const editShare = Math.min(edits, output)
  const parts: Record<Category, number> = {
    setup: s,
    tools: Math.round(est.tools * factor),
    claude: output - editShare,
    edits: editShare,
    added: Math.round(est.added * factor),
  }
  // Whatever the scaling couldn't place (rounding, clamping) belongs to the setup line.
  if (total !== null) parts.setup = Math.max(0, total - parts.tools - parts.claude - parts.edits - parts.added)

  const reads = new Map<string, number>()
  for (const it of items.values()) if (it.label.startsWith('Read ') && it.count >= 3) reads.set(it.label.slice(5), it.count)
  const value: Analysis = {
    total,
    compactions,
    turns,
    thinking,
    categories: (Object.keys(LABELS) as Category[]).map((k) => ({ key: k, label: LABELS[k], tokens: parts[k] })),
    top: [...items.values()]
      .filter((i) => i.label !== 'Your messages')
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 10),
    reads,
  }
  cache.set(path, { key, value })
  return value
}

function adviceFor(v: Analysis, pct: number | null): string[] {
  const out: string[] = []
  const total = v.total || 0
  const tools = v.categories.find((c) => c.key === 'tools')!.tokens
  const share = total ? tools / total : 0
  if (pct !== null && pct >= 85) out.push('Close to the limit: Claude Code will compact on its own soon. Compact now with a focus (/compact keep the decisions about …), or /clear if the next task is unrelated.')
  else if (pct !== null && pct >= 60 && share >= 0.35)
    out.push(`${Math.round(share * 100)}% of it is tool output Claude has already used. /compact keeps a summary and frees that room; give it a focus so the parts you still need survive.`)
  else if (pct !== null && pct < 40) out.push('Plenty of room left.')
  const big = v.top[0]
  if (big && total && big.tokens / total >= 0.1) out.push(`One item, ${big.label}${big.count > 1 ? ` (${big.count}×)` : ''}, is ${Math.round((big.tokens / total) * 100)}% of the context.`)
  for (const [file, n] of [...v.reads].slice(0, 2)) out.push(`${file} was read ${n} times since the last compaction.`)
  if (v.compactions) out.push(`Compacted ${v.compactions === 1 ? 'once' : `${v.compactions} times`} so far; this counts what came after the last one.`)
  if (v.turns >= 40 && (pct ?? 0) >= 50) out.push(`${v.turns} messages in this stretch. If the work has moved on to something new, a fresh session starts lighter than compacting.`)
  return out
}

/** Only transcripts under ~/.claude/projects are read. */
function safePath(p: string): string | null {
  if (!p) return null
  try {
    const real = realpathSync(p)
    const base = realpathSync(join(CLAUDE_DIR, 'projects'))
    return real.startsWith(base + '/') && real.endsWith('.jsonl') ? real : null
  } catch {
    return null
  }
}

export function register(app: Express) {
  app.get('/api/sessions/:id/context', async (req, res) => {
    const id = String(req.params.id)
    const s = findSession(id)
    if (s?.agent === 'codex') return res.status(404).json({ error: "Central can't break down a Codex session's context yet." })
    const path = safePath(s?.transcriptPath || transcriptPath(id) || '')
    if (!path) return res.status(404).json({ error: 'No conversation recorded for this session yet.' })
    try {
      const v = await analyse(path)
      const pct = s?.contextPct ?? null
      const out: SessionContext = {
        total: v.total,
        pct,
        compactions: v.compactions,
        turns: v.turns,
        thinking: v.thinking,
        categories: v.categories,
        top: v.top,
        advice: adviceFor(v, pct),
      }
      res.json(out)
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message || e) })
    }
  })
}
