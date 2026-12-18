// Git beside a terminal: the branch, what has changed, recent commits, and
// pull requests and CI runs from GitHub. Something to glance at while the
// work happens in the terminal; the only things to click open GitHub.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, Check, Circle, GitBranch, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { api, q } from '../lib/api'
import { ago, plural } from '../lib/format'
import { openExternal } from '../lib/links'

type CheckState = 'pass' | 'fail' | 'running' | 'none'

interface Change {
  path: string
  status: string
  added: number | null
  deleted: number | null
}

interface Local {
  repo: boolean
  root: string
  branch: string
  detached: boolean
  upstream: string
  ahead: number
  behind: number
  changes: Change[]
  changeCount: number
  commits: { short: string; subject: string; author: string; at: string; local: boolean }[]
}

interface Pull {
  number: number
  title: string
  url: string
  branch: string
  draft: boolean
  author: string
  updatedAt: string
  current: boolean
  checks: { state: CheckState; passed: number; failed: number; running: number; total: number }
}

interface Run {
  id: number
  workflow: string
  title: string
  state: CheckState
  label: string
  url: string
  sha: string
  at: string
}

interface GitHub {
  note: string | null
  pulls: Pull[]
  runs: Run[]
}

const LOCAL_EVERY = 5_000
const GITHUB_EVERY = 60_000

/** One letter for a file, and what it means. */
function describe(status: string): { letter: string; tone: string; label: string } {
  if (status === '??') return { letter: 'U', tone: 'add', label: 'Untracked' }
  if (status === 'UU') return { letter: '!', tone: 'del', label: 'Conflict' }
  const staged = status[0] !== '.'
  const both = staged && status[1] !== '.'
  const c = staged ? status[0] : status[1]
  const where = both ? 'staged, with more changes since' : staged ? 'staged' : 'not staged'
  const name = c === 'A' ? 'Added' : c === 'D' ? 'Deleted' : c === 'R' ? 'Renamed' : c === 'C' ? 'Copied' : c === 'T' ? 'Type changed' : 'Modified'
  return { letter: c, tone: c === 'A' ? 'add' : c === 'D' ? 'del' : 'mod', label: `${name}, ${where}` }
}

function StateIcon({ state }: { state: CheckState }) {
  if (state === 'pass') return <Check size={12} className="git-state pass" aria-label="Passed" />
  if (state === 'fail') return <X size={12} className="git-state fail" aria-label="Failed" />
  if (state === 'running') return <LoaderCircle size={12} className="git-state running" aria-label="Running" />
  return <Circle size={8} className="git-state none" aria-label="No result" />
}

function checksText(c: Pull['checks']) {
  if (!c.total) return 'No checks'
  if (c.failed) return `${c.failed} of ${plural(c.total, 'check')} failed`
  if (c.running) return `${c.running} of ${plural(c.total, 'check')} running`
  return `${plural(c.total, 'check')} passed`
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="git-section">
      <h4>
        {title}
        {count !== undefined && count > 0 && <span className="git-count">{count}</span>}
      </h4>
      {children}
    </section>
  )
}

export function GitPanel({ cwd, paused }: { cwd: string; paused?: boolean }) {
  const [local, setLocal] = useState<Local | null>(null)
  const [github, setGithub] = useState<GitHub | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const loadLocal = useCallback(
    () =>
      api
        .get<Local>(`/api/git${q({ cwd })}`)
        .then((v) => {
          if (!alive.current) return
          setLocal(v)
          setError('')
        })
        .catch((e) => alive.current && setError(e.message)),
    [cwd],
  )
  const loadGithub = useCallback(
    (refresh = false) =>
      api
        .get<GitHub>(`/api/git/github${q({ cwd, refresh: refresh ? 1 : undefined })}`)
        .then((v) => alive.current && setGithub(v))
        .catch((e) => alive.current && setGithub((g) => g ?? { note: e.message, pulls: [], runs: [] })),
    [cwd],
  )

  // Poll while the panel can be seen: the working tree often, GitHub rarely.
  useEffect(() => {
    if (paused) return
    let a: number | undefined
    let b: number | undefined
    const start = () => {
      stop()
      if (document.hidden) return
      loadLocal()
      loadGithub()
      a = window.setInterval(loadLocal, LOCAL_EVERY)
      b = window.setInterval(() => loadGithub(), GITHUB_EVERY)
    }
    const stop = () => {
      window.clearInterval(a)
      window.clearInterval(b)
    }
    start()
    document.addEventListener('visibilitychange', start)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', start)
    }
  }, [paused, loadLocal, loadGithub])

  // A new branch has its own pull request and runs.
  const branch = local?.branch
  const first = useRef(true)
  useEffect(() => {
    if (first.current) first.current = false
    else if (branch) loadGithub(true)
  }, [branch, loadGithub])

  const refresh = async () => {
    setBusy(true)
    await Promise.all([loadLocal(), loadGithub(true)])
    if (alive.current) setBusy(false)
  }

  return (
    <aside className="git-panel" aria-label="Git">
      <header className="git-head">
        <GitBranch size={13} />
        <span className="git-branch truncate" title={local?.upstream ? `Tracks ${local.upstream}` : undefined}>
          {!local ? 'Git' : !local.repo ? 'Not a repository' : local.detached ? `Detached${local.branch ? ` at ${local.branch}` : ''}` : local.branch}
        </span>
        {!!local?.ahead && (
          <span className="git-ab" title={`${plural(local.ahead, 'commit')} to push`}>
            <ArrowUp size={11} />
            {local.ahead}
          </span>
        )}
        {!!local?.behind && (
          <span className="git-ab" title={`${plural(local.behind, 'commit')} to pull`}>
            <ArrowDown size={11} />
            {local.behind}
          </span>
        )}
        <span className="spacer" />
        <button className={`pane-btn ${busy ? 'spin' : ''}`} title="Refresh" onClick={refresh} disabled={busy}>
          <RefreshCw size={12} />
        </button>
      </header>

      <div className="git-body">
        {error && <p className="git-note">{error}</p>}
        {local && !local.repo && <p className="git-note">This terminal's folder is not in a git repository.</p>}
        {local?.repo && (
          <>
            <Section title="Changes" count={local.changeCount}>
              {local.changes.length === 0 ? (
                <p className="git-note">Nothing changed.</p>
              ) : (
                <ul className="git-list">
                  {local.changes.map((c) => {
                    const d = describe(c.status)
                    const cut = c.path.replace(/\/$/, '').lastIndexOf('/') + 1
                    return (
                      <li key={c.path} className="git-row" title={`${c.path}\n${d.label}`}>
                        <span className={`git-letter ${d.tone}`}>{d.letter}</span>
                        <span className="git-path truncate">
                          {c.path.slice(cut)}
                          {cut > 0 && <span className="git-dir"> {c.path.slice(0, cut - 1)}</span>}
                        </span>
                        {!!c.added && <span className="git-add">+{c.added}</span>}
                        {!!c.deleted && <span className="git-del">−{c.deleted}</span>}
                      </li>
                    )
                  })}
                  {local.changeCount > local.changes.length && <li className="git-note">and {local.changeCount - local.changes.length} more</li>}
                </ul>
              )}
            </Section>

            <Section title="Commits">
              {local.commits.length === 0 ? (
                <p className="git-note">No commits yet.</p>
              ) : (
                <ul className="git-list">
                  {local.commits.map((c) => (
                    <li key={c.short} className="git-row two" title={`${c.subject}\n${c.author}${c.local ? '\nNot pushed yet' : ''}`}>
                      <span className={`git-dot ${c.local ? 'local' : ''}`} />
                      <span className="git-main">
                        <span className="truncate">{c.subject}</span>
                        <span className="git-meta truncate">
                          <code>{c.short}</code> · {ago(c.at)}
                          {c.local && ' · not pushed'}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Pull requests" count={github?.pulls.length}>
              {!github ? (
                <p className="git-note">Asking GitHub…</p>
              ) : github.note ? (
                <p className="git-note">{github.note}</p>
              ) : github.pulls.length === 0 ? (
                <p className="git-note">No open pull requests.</p>
              ) : (
                <ul className="git-list">
                  {github.pulls.map((p) => (
                    <li key={p.number}>
                      <button className={`git-row two link ${p.current ? 'current' : ''}`} title={`Open #${p.number} on GitHub`} onClick={() => openExternal(p.url)}>
                        <StateIcon state={p.checks.state} />
                        <span className="git-main">
                          <span className="truncate">{p.title}</span>
                          <span className="git-meta truncate">
                            #{p.number} · {p.current ? 'this branch' : p.branch}
                            {p.draft && ' · draft'} · {checksText(p.checks)}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {github && !github.note && (
              <Section title="CI runs">
                {github.runs.length === 0 ? (
                  <p className="git-note">No runs{local.detached ? '' : ' for this branch'}.</p>
                ) : (
                  <ul className="git-list">
                    {github.runs.map((r) => (
                      <li key={r.id}>
                        <button className="git-row two link" title="Open this run on GitHub" onClick={() => openExternal(r.url)}>
                          <StateIcon state={r.state} />
                          <span className="git-main">
                            <span className="truncate">{r.workflow || r.title}</span>
                            <span className="git-meta truncate">
                              {r.label} · <code>{r.sha}</code> · {ago(r.at)}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
