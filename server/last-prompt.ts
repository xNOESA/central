// The last message a person sent in a session, read from its transcript, to
// pin above the terminal. Transcripts grow to many megabytes and a long turn
// puts the message far from the end, so the first read goes backwards until it
// finds one, and later reads take in only what was added since.
// scripts/last-prompt-test.mjs checks it.
import { closeSync, openSync, readSync, statSync } from 'node:fs'

export interface LastPrompt {
  text: string
  at: string | null
}

const CHUNK = 1024 * 1024
/** How far back the first read goes before giving up. */
const FAR = 64 * 1024 * 1024
/** Enough to recall what was asked; a pasted log needn't travel with every status. */
const MAX_TEXT = 4000

interface Seen {
  /** Where the next read starts: just after the last whole line. */
  offset: number
  size: number
  prompt: LastPrompt | null
}
const seen = new Map<string, Seen>()

function textOf(content: any): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : c?.type === 'image' ? '[image]' : ''))
    .filter(Boolean)
    .join('\n')
}

/** The words themselves: without reminders, and with a slash command as it was typed. */
function clean(t: string) {
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(t)
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)
    return `${command[1].trim()} ${args ? args[1].trim() : ''}`.trim()
  }
  return t
    .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder\b[^>]*>/g, '')
    .replace(/<\/?pasted_content\b[^>]*>/g, '')
    .trim()
}

/** What a transcript record says a person sent, or null when it is anything else. */
export function promptIn(r: any): LastPrompt | null {
  let raw = ''
  if (r?.type === 'user') {
    // Reports from agents, notifications and tool results are "user" records
    // too; Claude Code marks the ones a person sent.
    if (r.isMeta || r.isSidechain || r.isCompactSummary || r.origin?.kind !== 'human') return null
    raw = textOf(r.message?.content)
  } else if (r?.type === 'attachment' && r.attachment?.type === 'queued_command') {
    // Sent while Claude was working.
    const a = r.attachment
    if (r.isSidechain || a.isMeta || a.commandMode !== 'prompt' || a.origin?.kind !== 'human') return null
    raw = textOf(a.prompt)
  } else if (r?.type === 'event_msg') {
    // Codex: finished items, or user_message in older logs.
    const p = r.payload
    if (p?.type === 'user_message' && typeof p.message === 'string') raw = p.message
    else if (p?.type === 'item_completed' && p.item?.type === 'UserMessage' && Array.isArray(p.item.content)) {
      raw = p.item.content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
    } else return null
  } else return null
  const text = clean(raw)
  if (!text) return null
  return { text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text, at: typeof r.timestamp === 'string' ? r.timestamp : null }
}

const MAYBE = /"human"|"user_message"|"UserMessage"/

/** The last prompt among whole lines of a transcript. */
function lastIn(text: string): LastPrompt | null {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!MAYBE.test(lines[i])) continue
    try {
      const p = promptIn(JSON.parse(lines[i]))
      if (p) return p
    } catch {}
  }
  return null
}

function read(fd: number, start: number, end: number) {
  const buf = Buffer.alloc(end - start)
  let n = 0
  while (n < buf.length) {
    const got = readSync(fd, buf, n, buf.length - n, start + n)
    if (!got) break
    n += got
  }
  return buf.subarray(0, n)
}

/** The last message a person sent in the session with this transcript; null when there is none to be found. */
export function lastPrompt(path: string): LastPrompt | null {
  if (!path || !path.endsWith('.jsonl')) return null
  let was = seen.get(path)
  let fd: number | undefined
  try {
    const size = statSync(path).size
    if (was && was.size === size) return was.prompt
    if (was && size < was.size) was = undefined // written anew
    fd = openSync(path, 'r')
    const from = was?.offset ?? Math.max(0, size - FAR)
    let prompt: LastPrompt | null = null
    let offset = from
    let ended = false // the last line break has been found
    let rest: Buffer = Buffer.alloc(0) // the start of a line whose beginning is in the chunk before
    for (let end = size; end > from && !prompt; ) {
      const start = Math.max(from, end - CHUNK)
      let buf = Buffer.concat([read(fd, start, end), rest])
      end = start
      if (!ended) {
        // A last line without its line break is still being written: leave it for the next read.
        const nl = buf.lastIndexOf(10)
        if (nl < 0) {
          rest = buf
          continue
        }
        offset = start + nl + 1
        buf = buf.subarray(0, nl)
        ended = true
      }
      const first = start > from ? buf.indexOf(10) : -1
      if (start > from && first < 0) {
        rest = buf
        continue
      }
      rest = buf.subarray(0, Math.max(0, first))
      prompt = lastIn(buf.subarray(first + 1).toString('utf8'))
    }
    prompt ??= was?.prompt ?? null
    seen.set(path, { offset, size, prompt })
    return prompt
  } catch {
    return was?.prompt ?? null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
