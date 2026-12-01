// Past sessions, read from Claude Code's shared history (~/.claude/projects).
// The transcript format is internal to Claude Code; everything here degrades
// to "unknown" rather than fail. Large files are only read at head and tail.
import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Express } from 'express'
import { CLAUDE_DIR, CODEX_DIR } from './config.ts'
import { findSession } from './sessions.ts'

export interface HistoryItem {
  id: string
  title: string
  firstPrompt: string
  cwd: string
  gitBranch: string
  path: string
  size: number
  modifiedAt: number
}

export interface Message {
  role: 'user' | 'assistant' | 'tool'
  text: string
  at: string | null
}

const cache = new Map<string, { key: string; item: HistoryItem }>()

function readSlice(path: string, start: number, len: number) {
  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.alloc(len)
    const n = readSync(fd, buf, 0, len, start)
    return buf.subarray(0, n).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

function lines(text: string, dropFirst: boolean) {
  const ls = text.split('\n')
  if (dropFirst) ls.shift()
  const out: any[] = []
  for (const l of ls) {
    if (!l.trim()) continue
    try {
      out.push(JSON.parse(l))
    } catch {}
  }
  return out
}

function textOf(content: any): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
}

function cleanPrompt(t: string) {
  // Strip Claude Code's own wrappers such as <command-name> or reminders.
  return t
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(command-message|command-args|local-command-stdout|local-command-caveat)>[\s\S]*?<\/\1>/g, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>/g, '$1')
    .trim()
}

function describe(path: string, id: string): HistoryItem {
  const st = statSync(path)
  const key = `${st.mtimeMs}:${st.size}`
  const hit = cache.get(path)
  if (hit && hit.key === key) return hit.item
  const head = lines(readSlice(path, 0, Math.min(st.size, 256 * 1024)), false)
  const tailStart = Math.max(0, st.size - 256 * 1024)
  const tail = tailStart > 0 ? lines(readSlice(path, tailStart, st.size - tailStart), true) : head
  let cwd = ''
  let gitBranch = ''
  let firstPrompt = ''
  let title = ''
  for (const r of head) {
    if (!cwd && r.cwd) cwd = r.cwd
    if (!gitBranch && r.gitBranch) gitBranch = r.gitBranch
    if (r.type === 'custom-title' && r.customTitle) title = r.customTitle
    if (!firstPrompt && r.type === 'user' && !r.isMeta && !r.isSidechain) {
      const t = cleanPrompt(textOf(r.message?.content))
      if (t) firstPrompt = t.slice(0, 400)
    }
  }
  for (const r of tail) {
    if (r.type === 'custom-title' && r.customTitle) title = r.customTitle
    if (r.cwd) cwd = cwd || r.cwd
  }
  const item: HistoryItem = { id, title, firstPrompt, cwd, gitBranch, path, size: st.size, modifiedAt: st.mtimeMs }
  cache.set(path, { key, item })
  return item
}

export function listHistory(limit = 300): HistoryItem[] {
  const root = join(CLAUDE_DIR, 'projects')
  const files: { path: string; id: string; m: number }[] = []
  let dirs: string[] = []
  try {
    dirs = readdirSync(root)
  } catch {
    return []
  }
  for (const d of dirs) {
    let fs: string[] = []
    try {
      fs = readdirSync(join(root, d))
    } catch {
      continue
    }
    for (const f of fs) {
      if (!f.endsWith('.jsonl')) continue
      const p = join(root, d, f)
      try {
        files.push({ path: p, id: f.slice(0, -6), m: statSync(p).mtimeMs })
      } catch {}
    }
  }
  files.sort((a, b) => b.m - a.m)
  const out: HistoryItem[] = []
  for (const f of files.slice(0, limit)) {
    try {
      out.push(describe(f.path, f.id))
    } catch {}
  }
  return out
}

export function transcriptPath(id: string): string | null {
  if (!/^[0-9a-f-]{8,64}$/i.test(id)) return null
  const root = join(CLAUDE_DIR, 'projects')
  try {
    for (const d of readdirSync(root)) {
      const p = join(root, d, id + '.jsonl')
      if (existsSync(p)) return p
    }
  } catch {}
  return null
}

function toolSummary(c: any): string {
  const i = c.input || {}
  const arg = i.command || i.file_path || i.path || i.pattern || i.url || i.description || i.prompt || i.query || ''
  return `${c.name}${arg ? ' · ' + String(arg).split('\n')[0].slice(0, 120) : ''}`
}

/** The tail of a Codex session's log as conversation lines. */
function codexMessages(path: string, max: number): Message[] {
  const size = statSync(path).size
  const start = Math.max(0, size - 3 * 1024 * 1024)
  const out: Message[] = []
  for (const r of lines(readSlice(path, start, size - start), start > 0)) {
    if (r.type !== 'event_msg') continue
    const at = r.timestamp || null
    // Paginated history (Codex's default) logs each finished item; older logs
    // have user_message / agent_message and the *_end tool events.
    const p = r.payload?.type === 'item_completed' ? { ...(r.payload.item || {}), type: r.payload.item?.type } : r.payload || {}
    const text = (parts: any) =>
      (Array.isArray(parts) ? parts.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : '').trim()
    const cmdOf = (c: any) => (Array.isArray(c) ? c.join(' ') : String(c || '')).split('\n')[0].slice(0, 120)
    const files = (c: any) => Object.keys(c || {}).join(', ').slice(0, 120)
    if (p.type === 'UserMessage' && text(p.content)) out.push({ role: 'user', text: text(p.content), at })
    else if (p.type === 'AgentMessage' && text(p.content)) out.push({ role: 'assistant', text: text(p.content), at })
    else if (p.type === 'CommandExecution') out.push({ role: 'tool', text: `shell · ${cmdOf(p.command)}`, at })
    else if (p.type === 'FileChange') out.push({ role: 'tool', text: `apply_patch · ${files(p.changes)}`, at })
    else if (p.type === 'user_message' && typeof p.message === 'string' && p.message.trim()) out.push({ role: 'user', text: p.message.trim(), at })
    else if (p.type === 'agent_message' && typeof p.message === 'string' && p.message.trim()) out.push({ role: 'assistant', text: p.message.trim(), at })
    else if (p.type === 'exec_command_end') out.push({ role: 'tool', text: `shell · ${cmdOf(p.command)}`, at })
    else if (p.type === 'patch_apply_end') out.push({ role: 'tool', text: `apply_patch · ${files(p.changes)}`, at })
  }
  const merged: Message[] = []
  for (const m of out) {
    const last = merged[merged.length - 1]
    if (m.role === 'tool' && last?.role === 'tool') last.text += '\n' + m.text
    else merged.push({ ...m })
  }
  return merged.slice(-max)
}

/** A Codex session log Central may read: a rollout file under the shared ~/.codex/sessions. */
function codexLog(path: string | undefined): string | null {
  if (!path) return null
  try {
    const real = realpathSync(path)
    const base = realpathSync(join(CODEX_DIR, 'sessions'))
    return real.startsWith(base + '/') && /\/rollout-[^/]+\.jsonl$/.test(real) ? real : null
  } catch {
    return null
  }
}

export function recentMessages(id: string, max = 80, codexPath?: string): Message[] {
  const log = codexLog(codexPath)
  if (log) return codexMessages(log, max)
  const path = transcriptPath(id)
  if (!path) return []
  const size = statSync(path).size
  const start = Math.max(0, size - 3 * 1024 * 1024)
  const recs = lines(readSlice(path, start, size - start), start > 0)
  const out: Message[] = []
  for (const r of recs) {
    if (r.isSidechain || r.isMeta) continue
    const at = r.timestamp || null
    if (r.type === 'user') {
      const c = r.message?.content
      if (Array.isArray(c) && c.every((x: any) => x?.type === 'tool_result')) continue
      const t = cleanPrompt(textOf(c))
      if (t) out.push({ role: 'user', text: t, at })
    } else if (r.type === 'assistant') {
      const c = r.message?.content
      if (!Array.isArray(c)) continue
      for (const part of c) {
        if (part?.type === 'text' && part.text?.trim()) out.push({ role: 'assistant', text: part.text.trim(), at })
        else if (part?.type === 'tool_use') out.push({ role: 'tool', text: toolSummary(part), at })
      }
    }
  }
  // Merge consecutive tool lines so the preview reads as a conversation.
  const merged: Message[] = []
  for (const m of out) {
    const last = merged[merged.length - 1]
    if (m.role === 'tool' && last?.role === 'tool') last.text += '\n' + m.text
    else merged.push({ ...m })
  }
  return merged.slice(-max)
}

export function register(app: Express) {
  app.get('/api/history', (req, res) => {
    res.json(listHistory(Math.min(1000, Number(req.query.limit) || 300)))
  })
  app.get('/api/history/:id/messages', (req, res) => {
    const s = findSession(req.params.id)
    res.json(recentMessages(req.params.id, 80, s?.agent === 'codex' ? s.transcriptPath : undefined))
  })
}
