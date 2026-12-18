// Whether GitHub still accepts the saved `gh` sign-in. Sessions' `gh` uses
// the same login (through nono's credential proxy), so when GitHub refuses it
// they fail with 401 until someone signs in again. Central checks now and
// then, and at once when its own GitHub calls are refused, and offers to sign
// in from a terminal pane. Central never reads the token: it only runs gh.
// scripts/github-auth-test.mjs checks it.
import { existsSync } from 'node:fs'
import type { Express } from 'express'
import { GH_BIN, HOME } from './config.ts'
import { listTerminals, spawnTerminal } from './terminals.ts'
import { run } from './util.ts'

export interface GitHubAuth {
  /** ok; error: GitHub refused the token, or nobody is signed in; unknown: couldn't tell (no network); missing: no gh. */
  state: 'ok' | 'error' | 'unknown' | 'missing'
  login: string
  detail: string
  checkedAt: number | null
}

const EVERY_MS = 5 * 60_000
/** A refused call asks for a check at most this often. */
const REFUSED_MS = 60_000

let current: GitHubAuth = { state: 'unknown', login: '', detail: '', checkedAt: null }
let checking: Promise<GitHubAuth> | null = null
let lastRefused = 0
/** The sign-in terminal while it runs, so a second click goes to it. */
let signingIn = ''
const listeners: (() => void)[] = []

/** Judges `gh auth status --json hosts` for github.com's active account. */
export function judgeAuth(code: number, stdout: string): GitHubAuth {
  const at = Date.now()
  let accounts: any[]
  try {
    const hosts = JSON.parse(stdout)?.hosts
    if (!hosts || typeof hosts !== 'object') throw new Error('no hosts')
    accounts = Array.isArray(hosts['github.com']) ? hosts['github.com'] : []
  } catch {
    const line = stdout.trim().split('\n')[0] || `gh auth status ended with code ${code}`
    return { state: 'unknown', login: '', detail: line.slice(0, 200), checkedAt: at }
  }
  const a = accounts.find((x) => x?.active) || accounts[0]
  if (!a) return { state: 'error', login: '', detail: 'Nobody is signed in to GitHub with gh.', checkedAt: at }
  const login = String(a.login || '')
  if (a.state === 'success') return { state: 'ok', login, detail: '', checkedAt: at }
  const error = String(a.error || a.state || '')
  // gh says "error" for no network too; only GitHub's own refusal is a sign-out.
  if (a.state === 'error' && /\b401\b|Bad credentials/i.test(error)) {
    return { state: 'error', login, detail: 'GitHub says the saved token is no longer valid.', checkedAt: at }
  }
  return { state: 'unknown', login, detail: error.split('\n')[0].slice(0, 200), checkedAt: at }
}

/** Checks the sign-in; calls made while a check runs share it. */
export function checkGitHub(): Promise<GitHubAuth> {
  if (checking) return checking
  checking = (async (): Promise<GitHubAuth> => {
    if (!GH_BIN || !existsSync(GH_BIN)) return { state: 'missing', login: '', detail: 'The GitHub CLI (gh) is not installed.', checkedAt: Date.now() }
    const r = await run(GH_BIN, ['auth', 'status', '--hostname', 'github.com', '--json', 'hosts'], {
      cwd: HOME,
      timeout: 20_000,
      env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    })
    return judgeAuth(r.code, r.stdout || r.stderr)
  })().then((next) => {
    const changed = next.state !== current.state || next.login !== current.login || next.detail !== current.detail
    current = next
    checking = null
    if (changed) for (const l of listeners) l()
    return next
  })
  return checking
}

/** Checks afresh: a check already running may have read the sign-in from before (after a sign-in, say). */
export async function recheckGitHub(): Promise<GitHubAuth> {
  if (checking) await checking
  return checkGitHub()
}

export function gitHubAuth(): GitHubAuth {
  return current
}

/** Called with each change of the sign-in's state. */
export function onGitHubChange(l: () => void) {
  listeners.push(l)
}

/** A GitHub call was refused (401): check now rather than at the next round. */
export function noteGitHubRefused() {
  const now = Date.now()
  if (now - lastRefused < REFUSED_MS) return
  lastRefused = now
  void checkGitHub()
}

export function register(app: Express) {
  void checkGitHub()
  setInterval(() => void checkGitHub(), EVERY_MS)
  app.post('/api/github/check', async (_req, res) => {
    res.json(await checkGitHub())
  })
  // Signs in again in a terminal pane: gh shows a code and opens GitHub in the browser.
  app.post('/api/github/login', (_req, res) => {
    if (!GH_BIN || !existsSync(GH_BIN)) return res.status(400).json({ error: 'The GitHub CLI (gh) is not installed.' })
    const open = listTerminals().find((t) => t.id === signingIn && !t.exited)
    if (open) return res.json(open)
    const t = spawnTerminal({
      title: 'Sign in to GitHub',
      kind: 'command',
      // The scopes the token had: gh's defaults plus workflow.
      argv: [GH_BIN, 'auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https', '--scopes', 'workflow'],
      onExit: () => void recheckGitHub(),
    })
    signingIn = t.id
    res.json(t)
  })
}
