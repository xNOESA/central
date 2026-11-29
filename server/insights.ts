// Habits read from transcripts: the permission rule an approved tool call
// would need, and the instructions you keep giving Claude.
import { join } from 'node:path'
import { CLAUDE_DIR } from './config.ts'
import { readJSON } from './util.ts'

// ---------- permission rules ----------

/** Tools with subcommands: a rule needs the subcommand (and npm's script name). */
const SUBCOMMANDS: Record<string, number> = { npm: 3, pnpm: 3, yarn: 3, bun: 3, gh: 3, git: 2, go: 2, cargo: 2, docker: 2, kubectl: 2, make: 2, uv: 3, brew: 2, swift: 2 }
/** Never suggested: allowing these by prefix would allow far too much. */
const NEVER = /^(rm|sudo|su|mv|cp|chmod|chown|dd|kill|pkill|killall|sh|bash|zsh|eval|exec|xargs|env|curl|wget|ssh|scp|open|osascript|launchctl|git (push|reset|clean|checkout|rebase|restore|branch -D)|gh (api|repo delete|pr merge))\b/
const WORD = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/

/** The command a Bash call really runs: first segment, without `cd … &&`, env assignments or wrappers. */
function firstCommand(cmd: string): string[] {
  let s = cmd.trim().replace(/^\(+/, '')
  // Drop leading `cd somewhere &&` (or ;) steps.
  for (let i = 0; i < 3; i++) {
    const m = /^cd\s+\S+\s*(&&|;)\s*/.exec(s)
    if (!m) break
    s = s.slice(m[0].length)
  }
  const seg = s.split(/&&|\|\||;|\||\n/)[0].trim()
  const words = seg.split(/\s+/).filter(Boolean)
  while (words.length && (/^[A-Z_][A-Z0-9_]*=/.test(words[0]) || ['time', 'nohup', 'command'].includes(words[0]))) words.shift()
  return words
}

/** The allow rule that would have saved this prompt, or null when none is sensible. */
export function ruleFor(name: string, input: any): string | null {
  if (name === 'Bash') {
    const words = firstCommand(String(input?.command || ''))
    if (!words.length) return null
    const bin = words[0].split('/').pop()!
    if (!WORD.test(bin)) return null
    const want = SUBCOMMANDS[bin] || 1
    const prefix = [bin]
    for (const w of words.slice(1, want)) {
      if (!WORD.test(w) || w.startsWith('-')) break
      prefix.push(w)
    }
    if (SUBCOMMANDS[bin] && prefix.length < 2) return null // `git` alone is everything git does
    const p = prefix.join(' ')
    if (NEVER.test(p)) return null
    return `Bash(${p}:*)`
  }
  if (name === 'WebFetch') {
    try {
      return `WebFetch(domain:${new URL(String(input?.url)).hostname})`
    } catch {
      return null
    }
  }
  if (name.startsWith('mcp__')) return name
  if (name === 'WebSearch') return 'WebSearch'
  return null // edits are a mode (acceptEdits), and other tools rarely ask
}

/** Allow rules already in the settings that apply (user, and the project's shared and local). */
export function allowRules(root: string | null): Set<string> {
  const files = [join(CLAUDE_DIR, 'settings.json'), join(CLAUDE_DIR, 'settings.local.json')]
  if (root) files.push(join(root, '.claude', 'settings.json'), join(root, '.claude', 'settings.local.json'))
  const out = new Set<string>()
  for (const f of files) {
    const allow = readJSON<any>(f, {})?.permissions?.allow
    if (Array.isArray(allow)) for (const r of allow) if (typeof r === 'string') out.add(r)
  }
  return out
}

/** Whether a rule is already covered: the same rule, or a broader `Bash(x:*)`. */
export function covered(rule: string, allowed: Set<string>) {
  if (allowed.has(rule)) return true
  const m = /^Bash\((.+):\*\)$/.exec(rule)
  if (!m) return false
  const words = m[1].split(' ')
  for (let i = 1; i <= words.length; i++) {
    const p = words.slice(0, i).join(' ')
    if (allowed.has(`Bash(${p}:*)`) || allowed.has(`Bash(${p} *)`)) return true
  }
  return allowed.has('Bash')
}

// ---------- instructions you repeat ----------

/** Imperatives at the start of a sentence, or corrections anywhere in it. */
const IMPERATIVE = /^(please\s+)?(don'?t|do not|never|always|stop|avoid|make sure|remember to|no need to|keep|use|prefer)\b/i
const CORRECTION = /\b(i (told|asked) you|you (keep|kept|forgot|should(n'?t)?|need to|must)|instead of|rather than|not what i (asked|meant))\b/i

/** Instruction-like sentences in a message you typed (pasted material and code left out). */
export function instructionsIn(text: string): string[] {
  const own = text
    .replace(/<pasted_content[\s\S]*?<\/pasted_content>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]{1,80}>[\s\S]*?<\/[^>]{1,80}>/g, ' ')
    .split('\n')
    .filter((l) => !l.trim().startsWith('>'))
    .join('\n')
    .slice(0, 1500)
  const out: string[] = []
  for (const raw of own.split(/(?<=[.!?])\s+|\n+/)) {
    const s = raw.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').replace(/^[-*\d.)\s]+/, '').trim()
    if (s.length < 12 || s.length > 220 || s.includes('?')) continue
    if (IMPERATIVE.test(s) || CORRECTION.test(s)) out.push(s)
  }
  return out
}

const STOP = new Set(
  'the a an and or but to of in on for with this that it its is are be was were you your i me my we our they them do does did not dont don t no yes please just also so if then than when as at by from into out up about can could should would will all any some more most very really make sure always never use using'.split(
    ' ',
  ),
)
const wordsOf = (s: string) => new Set(s.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9]{3,}/g)?.filter((w) => !STOP.has(w)) || [])
function similar(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0
  let both = 0
  for (const w of a) if (b.has(w)) both++
  return both / (a.size + b.size - both)
}

export interface Repeated {
  text: string // the shortest way you said it
  sessions: number
  examples: string[]
}

/** Instructions given in more than one session, most repeated first. */
export function repeatedInstructions(bySession: string[][], max = 8): Repeated[] {
  const groups: { words: Set<string>; texts: string[]; sessions: Set<number> }[] = []
  bySession.forEach((list, si) => {
    for (const t of list) {
      const w = wordsOf(t)
      if (w.size < 2) continue
      const g = groups.find((x) => similar(x.words, w) >= 0.45)
      if (g) {
        g.texts.push(t)
        g.sessions.add(si)
      } else groups.push({ words: w, texts: [t], sessions: new Set([si]) })
    }
  })
  return groups
    .filter((g) => g.sessions.size >= 2)
    .sort((a, b) => b.sessions.size - a.sessions.size)
    .slice(0, max)
    .map((g) => {
      const uniq = [...new Set(g.texts)]
      return { text: uniq.reduce((x, y) => (y.length < x.length ? y : x)), sessions: g.sessions.size, examples: uniq.slice(0, 3) }
    })
}
