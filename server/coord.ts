// Who is working where: cs records which files each live session edits and
// what it claims (`cs coord`). Central shows it per project and flags files
// that more than one session is changing.
import type { Express } from 'express'
import { CS_BIN, HOME } from './config.ts'
import { csCheck } from './cs.ts'
import { run } from './util.ts'

export interface CoordEdit { Repo: string; Worktree: string; Branch: string; Rel: string; At: string; Machine?: string; Place?: string }
export interface CoordClaim { Session: string; Repo: string; Pattern: string; Note: string; At: string }
export interface CoordNote { Session: string; Name: string; Repo: string; Text: string; At: string }
export interface CoordSession { ID: string; Name: string; Who: string; Profile: string; State: string; Edits: CoordEdit[] | null; Claims: CoordClaim[] | null }
export interface CoordOverlap { Rel: string; Sessions: string[]; Branches: string[] | null }
export interface CoordRepo { Repo: string; Name: string; Sessions: CoordSession[] | null; Overlaps: CoordOverlap[] | null; Notes: CoordNote[] | null }

let cache: { at: number; data: CoordRepo[]; error: string | null } = { at: 0, data: [], error: null }
let inflight: Promise<void> | null = null

async function refresh() {
  if (csCheck().problem) {
    // Missing or too old: the banner on every view says what to do.
    cache = { at: Date.now(), data: [], error: null }
    return
  }
  const r = await run(CS_BIN, ['coord', 'overview'], { cwd: HOME, timeout: 15_000 })
  if (r.code !== 0) {
    cache = { ...cache, at: Date.now(), error: r.stderr.trim().replace(/^cs: /, '') || 'cs coord overview failed' }
    return
  }
  try {
    cache = { at: Date.now(), data: JSON.parse(r.stdout) as CoordRepo[], error: null }
  } catch {
    cache = { ...cache, at: Date.now(), error: 'cs coord overview gave unreadable output.' }
  }
}

export async function overview(maxAgeMs = 5_000) {
  if (Date.now() - cache.at > maxAgeMs) {
    inflight ??= refresh().finally(() => (inflight = null))
    await inflight
  }
  return cache
}

export function register(app: Express) {
  app.get('/api/coord', async (_req, res) => {
    const c = await overview()
    res.json({ repos: c.data, error: c.error })
  })
}
