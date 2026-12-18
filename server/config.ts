// Every filesystem location and external binary Central uses.
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const HOME = homedir()

/** Central's own data: token, boards, notes, workflows, backups. */
export const DATA_DIR = process.env.CENTRAL_HOME || join(HOME, '.central-cmd')

/** claude-sessions state (matches cs's own defaults; we never honour the
 *  CS_* variables of whatever session launched us). */
export const CS_HOME = join(HOME, '.claude-sessions')
export const CLAUDE_DIR = join(HOME, '.claude')
/** Codex's shared store (cs links each Codex account's sessions here). */
export const CODEX_DIR = process.env.CS_CODEX_DIR || join(HOME, '.codex')
export const CLAUDE_JSON = join(HOME, '.claude.json')

export const PORT = Number(process.env.CENTRAL_PORT || 7477)
export const DEV = process.argv.includes('--dev')

mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })

/** Find an executable on PATH plus a few usual install locations. */
export function which(name: string, extra: string[] = []): string | null {
  const dirs = [
    ...(process.env.PATH || '').split(delimiter),
    join(HOME, 'go', 'bin'),
    join(HOME, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...extra,
  ]
  for (const d of dirs) {
    if (!d) continue
    const p = join(d, name)
    if (existsSync(p)) return p
  }
  return null
}

export const CS_BIN = process.env.CENTRAL_CS_BIN || which('cs') || join(HOME, 'src', 'claude-sessions', 'cs')
export const CLAUDE_BIN = which('claude') || 'claude'
export const GIT_BIN = which('git') || 'git'
export const GH_BIN = process.env.CENTRAL_GH_BIN || which('gh')

/**
 * The environment for anything we launch. Central may itself have been
 * started from inside a Claude Code session; its session variables must not
 * leak into new shells or into cs (CS_SESSION changes cs's behaviour).
 */
export function cleanEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (/^(CLAUDE|CS_|TERM_SESSION_ID|TERM_PROGRAM|ITERM|VSCODE|npm_|INIT_CWD)/.test(k)) continue
    env[k] = v
  }
  // Make sure common tool locations are reachable even when launched from
  // the Dock with a minimal PATH.
  const path = new Set((env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':'))
  for (const p of [join(HOME, '.local', 'bin'), join(HOME, 'go', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']) path.add(p)
  env.PATH = [...path].join(':')
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Central'
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  return env
}
