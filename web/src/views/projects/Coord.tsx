import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { ago } from '../../lib/format'

/** Machine and Place are set for work on another machine (through a cs hub). */
export interface CoordEdit { Repo: string; Worktree: string; Branch: string; Rel: string; At: string; Machine?: string; Place?: string }
export interface CoordClaim { Session: string; Pattern: string; Note: string; At: string }
export interface CoordNote { Session: string; Name: string; Text: string; At: string; Machine?: string }
export interface CoordSession { ID: string; Name: string; Who: string; Profile: string; State: string; Machine?: string; Edits: CoordEdit[] | null; Claims: CoordClaim[] | null }
export interface CoordOverlap { Rel: string; Sessions: string[]; Branches: string[] | null }
export interface CoordRepo { Repo: string; Name: string; Sessions: CoordSession[] | null; Overlaps: CoordOverlap[] | null; Notes: CoordNote[] | null }

/** What cs knows about live sessions' work, refreshed while the page is visible. */
export function useCoord(intervalMs = 15_000) {
  const [repos, setRepos] = useState<CoordRepo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    const load = () =>
      api
        .get<{ repos: CoordRepo[] | null; error: string | null }>('/api/coord')
        .then((r) => {
          if (!alive) return
          setRepos(r.repos || [])
          setError(r.error)
        })
        // A server without /api/coord (not restarted since an update): show nothing.
        .catch(() => alive && setRepos((cur) => cur ?? []))
    load()
    const t = setInterval(() => document.visibilityState === 'visible' && load(), intervalMs)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [intervalMs])
  return { repos, error }
}

/** The repository a project folder belongs to (its main checkout's .git). */
export function repoFor(repos: CoordRepo[] | null, root: string) {
  return repos?.find((r) => r.Repo === `${root}/.git` || r.Repo.replace(/\/\.git$/, '') === root) || null
}

function worktreeLabel(repo: string, wt: string) {
  const main = repo.replace(/\/\.git$/, '')
  if (wt === main) return 'main checkout'
  return wt.startsWith(main + '/') ? wt.slice(main.length + 1) : wt
}

const MAX_FILES = 6

/** "Working here now": each live session's files, its claims, overlaps and notes. */
export function WorkingHere({ root }: { root: string }) {
  const { repos, error } = useCoord()
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const repo = repoFor(repos, root)
  const sessions = repo?.Sessions || []
  const overlaps = repo?.Overlaps || []
  const notes = repo?.Notes || []
  const nameOf = (id: string) => {
    const s = sessions.find((x) => x.ID === id)
    if (!s) return id.slice(0, 8)
    return s.Machine ? `${s.Name} on ${s.Machine}` : s.Name
  }
  if (repos === null && !error) return null
  if (error && !repos?.length) {
    return (
      <section className="panel">
        <header className="panel-head">
          <h3 className="panel-title">Working here now</h3>
        </header>
        <div className="pj-quiet-empty">{error}</div>
      </section>
    )
  }
  if (!sessions.length && !notes.length) return null
  return (
    <section className="panel">
      <header className="panel-head">
        <h3 className="panel-title">
          Working here now <span className="sub">{sessions.length || ''}</span>
        </h3>
      </header>
      {overlaps.length > 0 && (
        <div className="co-overlaps" role="status">
          <div className="co-overlaps-title">
            {overlaps.length === 1 ? '1 file is' : `${overlaps.length} files are`} being changed by more than one session
          </div>
          {overlaps.map((o) => (
            <div key={o.Rel} className="co-overlap">
              <span className="mono xs truncate">{o.Rel}</span>
              <span className="xs muted truncate">
                {o.Sessions.map(nameOf).join(', ')}
                {o.Branches?.length ? ` · ${o.Branches.join(', ')}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="list">
        {sessions.map((s) => {
          const edits = s.Edits || []
          const shown = open[s.ID] ? edits : edits.slice(0, MAX_FILES)
          const overlapping = new Set(overlaps.filter((o) => o.Sessions.includes(s.ID)).map((o) => o.Rel))
          return (
            <div key={s.ID} className="co-sess">
              <div className="co-sess-head">
                <span className="truncate">{s.Name}</span>
                <span className="xs muted truncate">{[s.Who, s.Machine && `on ${s.Machine}`, s.State].filter(Boolean).join(' · ')}</span>
              </div>
              {edits.length === 0 && !(s.Claims || []).length && <div className="xs muted co-line">No edits yet.</div>}
              {shown.map((e) => (
                <div
                  key={(e.Machine || '') + e.Worktree + e.Rel}
                  className="co-line"
                  title={`${e.Rel}\n${e.Machine ? `${e.Place || ''} on ${e.Machine}` : worktreeLabel(e.Repo, e.Worktree)}`}
                >
                  <span className={`mono xs truncate grow ${overlapping.has(e.Rel) ? 'co-hot' : ''}`}>{e.Rel}</span>
                  {e.Branch && <span className="chip co-branch">{e.Branch}</span>}
                  <span className="xs muted num">{ago(e.At)}</span>
                </div>
              ))}
              {edits.length > MAX_FILES && (
                <button type="button" className="pj-link xs co-more" onClick={() => setOpen({ ...open, [s.ID]: !open[s.ID] })}>
                  {open[s.ID] ? 'Show fewer' : `Show all ${edits.length}`}
                </button>
              )}
              {(s.Claims || []).map((c) => (
                <div key={c.Pattern} className="co-line">
                  <span className="chip lavender">Claims</span>
                  <span className="mono xs truncate">{c.Pattern}</span>
                  {c.Note && <span className="xs muted truncate grow">{c.Note}</span>}
                </div>
              ))}
            </div>
          )
        })}
      </div>
      {notes.length > 0 && (
        <div className="co-notes">
          {notes.slice(-5).map((n) => (
            <div key={n.Session + n.At} className="co-line">
              <span className="xs muted num">{ago(n.At)}</span>
              <span className="xs">
                <strong>{n.Name}</strong>
                {n.Machine ? ` on ${n.Machine}` : ''}: {n.Text}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
