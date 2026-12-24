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

/** Files that more than one live session is changing. Nothing when there are none. */
export function Overlaps({ root }: { root: string }) {
  const { repos } = useCoord()
  const repo = repoFor(repos, root)
  const overlaps = repo?.Overlaps || []
  if (!overlaps.length) return null
  const nameOf = (id: string) => {
    const s = (repo?.Sessions || []).find((x) => x.ID === id)
    if (!s) return id.slice(0, 8)
    return s.Machine ? `${s.Name} on ${s.Machine}` : s.Name
  }
  return (
    <div className="co-overlaps wm-overlaps" role="status">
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
  )
}

/** The latest notes sessions left for each other in this repository. */
export function Notes({ root }: { root: string }) {
  const { repos } = useCoord()
  const notes = repoFor(repos, root)?.Notes || []
  if (!notes.length) return null
  return (
    <section className="panel">
      <header className="panel-head">
        <h3 className="panel-title">Notes between sessions</h3>
      </header>
      <div className="co-notes wm-notes">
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
    </section>
  )
}
