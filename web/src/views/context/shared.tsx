// Shapes and small helpers shared by the Context view (see server/context.ts).
export { renderMarkdown } from '../../lib/markdown'

export type Kind = 'instructions' | 'rules' | 'memory' | 'agents' | 'commands' | 'skills' | 'settings'
export type Loading = 'always' | 'description' | 'lazy' | 'conditional' | 'config'

export interface ContextImport {
  raw: string
  path: string
  display: string
  exists: boolean
  tokens: number
  depth: number
  outside: boolean
  error?: string
}

export interface ContextFile {
  id: string
  path: string
  display: string
  name: string
  kind: Kind
  loading: Loading
  exists: boolean
  ghost: boolean
  bytes: number
  tokens: number
  alwaysTokens: number
  description?: string
  mtime: number | null
  language: 'markdown' | 'json' | 'text'
  editable: boolean
  outside: boolean
  imports: ContextImport[]
  note?: string
  template?: string
  scope: 'global' | 'project'
}

export interface ContextScan {
  scope: 'global' | 'project'
  root: string | null
  home: string
  claudeDir: string
  slug: string | null
  memoryDir: string | null
  files: ContextFile[]
  totals: { always: number; onDemand: number; files: number; existing: number }
}

export interface FileData {
  path: string
  exists: boolean
  content: string
  mtime: number | null
  size: number
  tokens?: number
  language: 'markdown' | 'json' | 'text'
  editable: boolean
}

export const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: 'instructions', label: 'Instructions', hint: 'CLAUDE.md files, read at the start of every session.' },
  { kind: 'rules', label: 'Rules', hint: 'Topic files in .claude/rules, loaded like CLAUDE.md.' },
  { kind: 'memory', label: 'Memory', hint: 'Notes Claude keeps for itself. The index is always loaded.' },
  { kind: 'agents', label: 'Agents', hint: 'Subagents. Only their descriptions are loaded up front.' },
  { kind: 'commands', label: 'Commands', hint: 'Slash commands. Only their descriptions are loaded up front.' },
  { kind: 'skills', label: 'Skills', hint: 'Skills. Only their names and descriptions are loaded up front.' },
  { kind: 'settings', label: 'Settings', hint: 'Permissions and configuration. Not part of the prompt.' },
]

export const LOADING_LABEL: Record<Loading, string> = {
  always: 'Always loaded',
  description: 'Description only',
  lazy: 'On demand',
  conditional: 'Conditional',
  config: 'Configuration',
}

export const LOADING_HINT: Record<Loading, string> = {
  always: 'In context from the first message of every session.',
  description: 'Claude sees the name and description up front and reads the body only when it uses it.',
  lazy: 'Read only when Claude works nearby or decides it is relevant.',
  conditional: 'Loaded only when Claude works with matching files.',
  config: 'Shapes how Claude Code behaves; not sent to the model as text.',
}

/** Tokens a file costs in every session. */
export function alwaysOf(f: ContextFile) {
  return f.exists ? f.alwaysTokens : 0
}

export function dirOf(p: string) {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

export function baseOf(p: string) {
  return p.slice(p.lastIndexOf('/') + 1)
}

/** POSIX relative path from directory `from` to `to`. */
export function relativePath(from: string, to: string) {
  const a = from.split('/').filter(Boolean)
  const b = to.split('/').filter(Boolean)
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  const up = a.length - i
  const rest = b.slice(i)
  const out = [...Array(up).fill('..'), ...rest].join('/')
  return out || '.'
}

/** The @import text for `target`, as seen from a file in `fromDir`. */
export function importText(fromDir: string, target: string, home: string) {
  const rel = relativePath(fromDir, target)
  const ups = rel.split('/').filter((s) => s === '..').length
  if (ups > 2 && target.startsWith(home + '/')) return '@~/' + target.slice(home.length + 1)
  return '@' + rel
}

export function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function storageSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {}
}

/** Starter text for new rules, agents, commands and skills. */
export function newFileTemplate(kind: Kind, name: string) {
  const title = name.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
  switch (kind) {
    case 'rules':
      return `# ${title}\n\n- \n`
    case 'agents':
      return `---\nname: ${name}\ndescription: When Claude should hand work to this agent.\n---\n\nYou are a focused assistant for ${title.toLowerCase()}.\n`
    case 'commands':
      return `---\ndescription: What /${name} does, in one line.\n---\n\n`
    case 'skills':
      return `---\nname: ${name}\ndescription: When Claude should use this skill.\n---\n\n# ${title}\n\n`
    default:
      return `# ${title}\n\n`
  }
}
