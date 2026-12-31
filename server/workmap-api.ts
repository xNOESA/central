// The work map over HTTP: a project's map, and the pins that correct it.
// The map is cached briefly and built once at a time per project; while a
// transcript is still being read it says so and is rebuilt sooner.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { settings } from './settings.ts'
import type { Express } from 'express'
import { DATA_DIR } from './config.ts'
import { overview } from './coord.ts'
import { lastPrompt } from './last-prompt.ts'
import { projectPlanFile, projectSessions, rootFrom } from './projects.ts'
import { backup, hash, readJSON, writeFileAtomic, writeJSON } from './util.ts'
import { type Pin, type WorkMap, NUDGE_LINE, NUDGE_MARK, buildWorkMap, checkPin } from './workmap.ts'

const TTL = 10_000
const TTL_PENDING = 1500

const pinsFile = (root: string) => join(DATA_DIR, 'workmap', `${hash(root)}.json`)

function readPins(root: string): Record<string, Pin> {
  const p = readJSON<{ pins?: Record<string, Pin> }>(pinsFile(root), {}).pins
  return p && typeof p === 'object' ? p : {}
}

async function build(root: string): Promise<WorkMap> {
  const [sessions, coord] = await Promise.all([projectSessions(root), overview(15_000)])
  const repo = coord.data.find((r) => r.Repo === `${root}/.git` || r.Repo.replace(/\/\.git$/, '') === root)
  const claims: Record<string, { pattern: string; note: string }[]> = {}
  // Newest first: claims pile up, and the latest say what a session is on now.
  for (const s of repo?.Sessions || []) {
    claims[s.ID] = [...(s.Claims || [])].sort((a, b) => (Date.parse(b.At) || 0) - (Date.parse(a.At) || 0)).map((c) => ({ pattern: c.Pattern, note: c.Note }))
  }
  return buildWorkMap(root, {
    planFile: projectPlanFile(root),
    planFolders: settings().planFolders,
    sessions,
    pins: readPins(root),
    claims,
    lastPrompt: (path) => lastPrompt(path)?.text || '',
  })
}

const cache = new Map<string, { at: number; value?: WorkMap; building: Promise<WorkMap> | null }>()

export function workMap(root: string, force = false): Promise<WorkMap> {
  let e = cache.get(root)
  if (!e) {
    e = { at: 0, building: null }
    cache.set(root, e)
  }
  const entry = e
  if (!force && entry.value && Date.now() - entry.at < (entry.value.pending ? TTL_PENDING : TTL)) return Promise.resolve(entry.value)
  // A build already running started before a forced change; let it finish, then build again.
  if (entry.building && !force) return entry.building
  const after = entry.building?.catch(() => undefined) ?? Promise.resolve(undefined)
  const p: Promise<WorkMap> = after
    .then(() => build(root))
    .then((v) => {
      entry.value = v
      entry.at = Date.now()
      return v
    })
    .finally(() => {
      if (entry.building === p) entry.building = null
    })
  entry.building = p
  return p
}

export function register(app: Express) {
  app.get('/api/projects/workmap', async (req, res) => {
    const root = await rootFrom(req, res, 'query')
    if (!root) return
    res.json(await workMap(root, req.query.refresh === '1'))
  })

  // Pin a session to a plan, a task, or (plan: null) to "not on a plan".
  app.put('/api/projects/workmap/pin', async (req, res) => {
    const root = await rootFrom(req, res)
    if (!root) return
    const map = await workMap(root)
    const { sessionId, plan = null, task = null } = req.body || {}
    const problem = checkPin(map, sessionId, { plan, task })
    if (problem) return res.status(400).json({ error: problem })
    // Pins of sessions that are no longer listed go with this write.
    const listed = new Set(map.sessions.map((s) => s.id))
    const pins = Object.fromEntries(Object.entries(readPins(root)).filter(([id]) => listed.has(id)))
    pins[sessionId] = { plan, task }
    writeJSON(pinsFile(root), { pins })
    res.json(await workMap(root, true))
  })

  app.delete('/api/projects/workmap/pin', async (req, res) => {
    const root = await rootFrom(req, res, 'query')
    if (!root) return
    const pins = readPins(root)
    delete pins[String(req.query.sessionId || '')]
    writeJSON(pinsFile(root), { pins })
    res.json(await workMap(root, true))
  })

  // Ask agents, in the project's CLAUDE.md, to name the plan task in each commit.
  app.post('/api/projects/workmap/nudge', async (req, res) => {
    const root = await rootFrom(req, res)
    if (!root) return
    const file = join(root, 'CLAUDE.md')
    let text = ''
    try {
      if (existsSync(file)) text = readFileSync(file, 'utf8')
    } catch (e: any) {
      return res.status(500).json({ error: `CLAUDE.md could not be read: ${e.message}` })
    }
    if (text.includes(NUDGE_MARK)) return res.status(409).json({ error: 'CLAUDE.md already asks for it.' })
    backup(file)
    writeFileAtomic(file, text ? `${text.replace(/\n*$/, '')}\n\n${NUDGE_LINE}\n` : `${NUDGE_LINE}\n`)
    res.json(await workMap(root, true))
  })
}
