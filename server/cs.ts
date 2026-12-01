// Which cs Central is talking to, and whether it is new enough.
//
// Central drives cs through its commands and reads its JSON, so a cs that is
// too old fails in confusing ways (a panel that stays empty, a command that
// prints its usage). This checks `cs version` against the oldest release
// Central works with, again whenever the binary changes (an upgrade with
// `make install` replaces it), and says plainly what to do.
import { statSync } from 'node:fs'
import { CS_BIN, HOME } from './config.ts'
import { run } from './util.ts'

/**
 * The oldest cs Central works with: 0.2.0 added `cs coord overview`, behind
 * "Working here now"; 0.4.0 reports background work and won't switch a
 * session's account while that work would be stopped; 0.5.0 runs Codex
 * accounts and sessions (`--codex`, Kind and Agent in `cs status --json`).
 */
export const MIN_CS = '0.5.0'

export interface CsCheck {
  found: boolean
  version: string // "" when unknown
  min: string
  problem: string | null // what is wrong, for people; null when all is well
}

const UPDATE = 'Update it with `git pull && make install` in ~/src/claude-sessions.'

let current: CsCheck = { found: false, version: '', min: MIN_CS, problem: null }
let seen = '' // the binary's identity (mtime and size) when last checked
let checking: Promise<CsCheck> | null = null

/** Parses "cs 0.3.0" (or "0.3.0") into numbers; null when it isn't a version. */
export function parseVersion(s: string): number[] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(s)
  return m ? m.slice(1).map(Number) : null
}

/** Whether version a is older than b; both "x.y.z". */
export function older(a: number[], b: number[]) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i]
  }
  return false
}

/** Judges a `cs version` result. */
export function judge(found: boolean, code: number, output: string): CsCheck {
  if (!found) {
    return {
      found,
      version: '',
      min: MIN_CS,
      problem: 'cs (claude-sessions) wasn\'t found. Install it with `make install` in ~/src/claude-sessions (see docs/SETUP.md), or set CENTRAL_CS_BIN to its path.',
    }
  }
  const v = code === 0 ? parseVersion(output) : null
  if (!v) {
    return { found, version: '', min: MIN_CS, problem: `Couldn't tell which cs this is (\`cs version\` said: ${output.trim().slice(0, 120) || 'nothing'}). ${UPDATE}` }
  }
  const version = v.join('.')
  if (older(v, parseVersion(MIN_CS)!)) {
    return { found, version, min: MIN_CS, problem: `cs ${version} is older than Central needs (${MIN_CS} or newer), so some panels stay empty. ${UPDATE}` }
  }
  return { found, version, min: MIN_CS, problem: null }
}

function identity(): string | null {
  try {
    const st = statSync(CS_BIN)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

/** Checks cs when its binary changed since the last check; cheap otherwise. */
export function checkCs(): Promise<CsCheck> {
  const id = identity()
  if (id === null) {
    seen = ''
    current = judge(false, 0, '')
    return Promise.resolve(current)
  }
  if (id === seen) return Promise.resolve(current)
  if (!checking) {
    checking = run(CS_BIN, ['version'], { cwd: HOME, timeout: 10_000 }).then((r) => {
      seen = id
      current = judge(true, r.code, r.stdout || r.stderr)
      checking = null
      return current
    })
  }
  return checking
}

/** The last check's result. */
export function csCheck(): CsCheck {
  return current
}
