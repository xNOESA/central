// Git next to a terminal: the branch, what has changed, recent commits, and
// (through the GitHub CLI) pull requests and CI runs. Read-only: nothing here
// changes a repository.
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Express } from 'express'
import { GH_BIN, GIT_BIN, HOME } from './config.ts'
import { noteGitHubRefused } from './github-auth.ts'
import { run } from './util.ts'

const MAX_CHANGES = 200
const COMMITS = 15
const GITHUB_TTL = 30_000

export interface GitChange {
  path: string
  /** Two letters as git prints them: staged, then unstaged. '??' is untracked. */
  status: string
  added: number | null
  deleted: number | null
}

export interface GitCommit {
  short: string
  subject: string
  author: string
  at: string
  /** Not on the upstream branch yet. */
  local: boolean
}

export interface GitLocal {
  repo: boolean
  root: string
  branch: string
  detached: boolean
  upstream: string
  ahead: number
  behind: number
  changes: GitChange[]
  /** How many changed files there are, when the list was cut short. */
  changeCount: number
  commits: GitCommit[]
}

export type CheckState = 'pass' | 'fail' | 'running' | 'none'

export interface GitPull {
  number: number
  title: string
  url: string
  branch: string
  draft: boolean
  author: string
  updatedAt: string
  /** Its head is the branch this terminal is on. */
  current: boolean
  checks: { state: CheckState; passed: number; failed: number; running: number; total: number }
}

export interface GitRun {
  id: number
  workflow: string
  title: string
  state: CheckState
  /** GitHub's own word: queued, in_progress, success, failure, cancelled… */
  label: string
  url: string
  sha: string
  at: string
}

export interface GitHubInfo {
  /** Why there is nothing to show, in one line; null when the lists are real. */
  note: string | null
  pulls: GitPull[]
  runs: GitRun[]
  at: number
}

const homeReal = (() => {
  try {
    return realpathSync(HOME)
  } catch {
    return HOME
  }
})()

/** The folder as a real path under the home folder, or null. */
function folder(raw: unknown): string | null {
  if (typeof raw !== 'string' || !isAbsolute(raw) || raw.includes('\0')) return null
  try {
    const p = realpathSync(raw)
    return p === homeReal || p.startsWith(homeReal + '/') ? p : null
  } catch {
    return null
  }
}

function git(cwd: string, args: string[], timeout = 6000) {
  return run(GIT_BIN, ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args], {
    cwd,
    timeout,
    env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  })
}

const unquote = (p: string) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1) : p)

async function readLocal(cwd: string): Promise<GitLocal> {
  const none: GitLocal = { repo: false, root: cwd, branch: '', detached: false, upstream: '', ahead: 0, behind: 0, changes: [], changeCount: 0, commits: [] }
  const top = await git(cwd, ['rev-parse', '--show-toplevel'], 4000)
  if (top.code !== 0 || !top.stdout.trim()) return none
  const root = top.stdout.trim()
  const [st, stat, log, unpushed] = await Promise.all([
    git(cwd, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal']),
    git(cwd, ['diff', '--numstat', '--no-renames', 'HEAD']),
    git(cwd, ['log', `-${COMMITS}`, '--format=%H%x1f%h%x1f%s%x1f%an%x1f%cI%x1e']),
    git(cwd, ['rev-list', '--max-count=200', '@{upstream}..HEAD'], 4000),
  ])

  const counts = new Map<string, { added: number | null; deleted: number | null }>()
  for (const line of stat.stdout.split('\n')) {
    const [a, d, ...rest] = line.split('\t')
    if (!rest.length) continue
    // Binary files print "-".
    counts.set(unquote(rest.join('\t')), { added: a === '-' ? null : Number(a), deleted: d === '-' ? null : Number(d) })
  }

  const out: GitLocal = { ...none, repo: true, root }
  let oid = ''
  const changes: GitChange[] = []
  const add = (status: string, path: string) => {
    const p = unquote(path)
    changes.push({ path: p, status, added: counts.get(p)?.added ?? null, deleted: counts.get(p)?.deleted ?? null })
  }
  for (const line of st.stdout.split('\n')) {
    if (!line) continue
    if (line.startsWith('# branch.oid ')) oid = line.slice(13).trim()
    else if (line.startsWith('# branch.head ')) out.branch = line.slice(14).trim()
    else if (line.startsWith('# branch.upstream ')) out.upstream = line.slice(18).trim()
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line)
      if (m) {
        out.ahead = Number(m[1])
        out.behind = Number(m[2])
      }
    } else if (line.startsWith('1 ')) add(line.slice(2, 4), line.split(' ').slice(8).join(' '))
    else if (line.startsWith('2 ')) add(line.slice(2, 4), line.split(' ').slice(9).join(' ').split('\t')[0])
    else if (line.startsWith('u ')) add('UU', line.split(' ').slice(10).join(' '))
    else if (line.startsWith('? ')) add('??', line.slice(2))
  }
  if (out.branch === '(detached)') {
    out.detached = true
    out.branch = /^[0-9a-f]{40,}$/.test(oid) ? oid.slice(0, 7) : ''
  }
  out.changeCount = changes.length
  out.changes = changes.slice(0, MAX_CHANGES)

  const local = new Set(unpushed.code === 0 ? unpushed.stdout.split('\n').filter(Boolean) : [])
  if (log.code === 0)
    out.commits = log.stdout
      .split('\x1e')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const [hash, short, subject, author, at] = s.split('\x1f')
        return { short, subject: subject || '', author: author || '', at: at ? new Date(at).toISOString() : '', local: local.has(hash) }
      })
  return out
}

// ---------- GitHub ----------

function gh(cwd: string, args: string[]) {
  return run(GH_BIN!, args, { cwd, timeout: 20_000, env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' } })
}

const firstLine = (s: string, fallback: string) => s.trim().split('\n')[0] || fallback

const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])

/** A pull request's checks (check runs and commit statuses), counted. */
function rollup(items: unknown): GitPull['checks'] {
  const c = { state: 'none' as CheckState, passed: 0, failed: 0, running: 0, total: 0 }
  for (const it of Array.isArray(items) ? items : []) {
    // A check run has status + conclusion; a commit status has only state.
    const done = it?.status ? it.status === 'COMPLETED' : true
    const result = String(it?.conclusion || it?.state || '').toUpperCase()
    c.total++
    if (!done || result === 'PENDING' || result === 'EXPECTED' || result === '') c.running++
    else if (FAILED.has(result)) c.failed++
    else if (PASSED.has(result)) c.passed++
    else c.running++
  }
  c.state = c.failed ? 'fail' : c.running ? 'running' : c.total ? 'pass' : 'none'
  return c
}

function runState(status: string, conclusion: string): CheckState {
  if (status !== 'completed') return 'running'
  if (conclusion === 'success') return 'pass'
  if (conclusion === 'skipped' || conclusion === 'neutral' || conclusion === 'cancelled') return 'none'
  return 'fail'
}

async function readGitHub(cwd: string): Promise<GitHubInfo> {
  const empty = (note: string): GitHubInfo => ({ note, pulls: [], runs: [], at: Date.now() })
  const [remotes, head] = await Promise.all([git(cwd, ['remote', '-v'], 4000), git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 4000)])
  if (remotes.code !== 0) return empty('Not a git repository.')
  if (!/github\.com[:/]/i.test(remotes.stdout)) return empty('This repository is not on GitHub.')
  if (!GH_BIN) return empty('Install the GitHub CLI (gh) to see pull requests and CI.')
  const branch = head.code === 0 ? head.stdout.trim() : ''

  const [prs, runs] = await Promise.all([
    gh(cwd, ['pr', 'list', '--limit', '10', '--json', 'number,title,url,isDraft,headRefName,updatedAt,author,statusCheckRollup']),
    gh(cwd, ['run', 'list', '--limit', '8', ...(branch ? ['--branch', branch] : []), '--json', 'databaseId,workflowName,displayTitle,status,conclusion,url,headSha,createdAt']),
  ])
  // Refused: the saved sign-in is no longer good, so check it now.
  if (/HTTP 401|Bad credentials/i.test(prs.stderr + runs.stderr)) noteGitHubRefused()
  if (prs.code !== 0 && runs.code !== 0) return empty(firstLine(prs.stderr, 'gh could not reach GitHub.'))

  const out: GitHubInfo = { note: null, pulls: [], runs: [], at: Date.now() }
  try {
    const list = prs.code === 0 ? JSON.parse(prs.stdout) : []
    out.pulls = (Array.isArray(list) ? list : [])
      .map((p: any): GitPull => ({
        number: p.number,
        title: String(p.title || ''),
        url: String(p.url || ''),
        branch: String(p.headRefName || ''),
        draft: !!p.isDraft,
        author: String(p.author?.login || ''),
        updatedAt: String(p.updatedAt || ''),
        current: !!branch && p.headRefName === branch,
        checks: rollup(p.statusCheckRollup),
      }))
      .sort((a, b) => Number(b.current) - Number(a.current))
  } catch {}
  try {
    const list = runs.code === 0 ? JSON.parse(runs.stdout) : []
    out.runs = (Array.isArray(list) ? list : []).map((r: any): GitRun => ({
      id: r.databaseId,
      workflow: String(r.workflowName || ''),
      title: String(r.displayTitle || ''),
      state: runState(String(r.status || ''), String(r.conclusion || '')),
      label: String(r.status === 'completed' ? r.conclusion || 'completed' : r.status || '').replace(/_/g, ' '),
      url: String(r.url || ''),
      sha: String(r.headSha || '').slice(0, 7),
      at: String(r.createdAt || ''),
    }))
  } catch {}
  return out
}

// Several panes can sit in one repository, and the page asks again every
// minute: one answer per folder for a short while, and one request in flight.
const github = new Map<string, { at: number; value?: GitHubInfo; pending: Promise<GitHubInfo> | null }>()

function loadGitHub(cwd: string, force: boolean): Promise<GitHubInfo> {
  let e = github.get(cwd)
  if (!e) {
    e = { at: 0, pending: null }
    github.set(cwd, e)
  }
  const entry = e
  if (!force && entry.value && Date.now() - entry.at < GITHUB_TTL) return Promise.resolve(entry.value)
  if (entry.pending) return entry.pending
  entry.pending = readGitHub(cwd)
    .catch((err): GitHubInfo => ({ note: String(err?.message || err), pulls: [], runs: [], at: Date.now() }))
    .then((v) => {
      entry.value = v
      entry.at = Date.now()
      return v
    })
    .finally(() => {
      entry.pending = null
    })
  return entry.pending
}

export function register(app: Express) {
  /** Branch, changes and commits for the repository a folder is in. */
  app.get('/api/git', async (req, res) => {
    const cwd = folder(req.query.cwd)
    if (!cwd) return res.status(400).json({ error: 'That folder was not found in your home folder.' })
    res.json(await readLocal(cwd))
  })

  /** Pull requests and CI runs, from the GitHub CLI. ?refresh=1 skips the short cache. */
  app.get('/api/git/github', async (req, res) => {
    const cwd = folder(req.query.cwd)
    if (!cwd) return res.status(400).json({ error: 'That folder was not found in your home folder.' })
    res.json(await loadGitHub(cwd, req.query.refresh === '1'))
  })
}
