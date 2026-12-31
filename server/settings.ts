// Central's own preferences, in ~/.central-cmd/settings.json.
import { join } from 'node:path'
import type { Express } from 'express'
import { DATA_DIR, HOME } from './config.ts'
import { readJSON, writeJSON } from './util.ts'

export interface Settings {
  /** Show a macOS notification when a session starts waiting for you. */
  desktopNotifications: boolean
  /** Ask Claude Code for each account's usage every five minutes (as `cs` does). */
  refreshUsage: boolean
  /** Folders scanned for git repositories to list as projects. */
  workspaceRoots: string[]
  /** Projects hidden from the list. */
  hiddenProjects: string[]
  /** Folders in a project whose .md files are its plans or specs, for the project Overview. */
  planFolders: string[]
  /** Extra flags passed to claude for new sessions, e.g. "--model opus". */
  defaultClaudeArgs: string
  defaultAccount: string
  theme: 'system' | 'light' | 'dark'
}

const FILE = join(DATA_DIR, 'settings.json')

const DEFAULTS: Settings = {
  desktopNotifications: true,
  refreshUsage: true,
  workspaceRoots: [join(HOME, 'src')],
  hiddenProjects: [],
  planFolders: ['docs/superpowers/plans', 'specs'],
  defaultClaudeArgs: '',
  defaultAccount: '',
  theme: 'system',
}

let current: Settings = { ...DEFAULTS, ...readJSON<Partial<Settings>>(FILE, {}) }

export function settings(): Settings {
  return current
}

export function updateSettings(patch: Partial<Settings>) {
  const next: Settings = { ...current }
  for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    if (patch[k] === undefined) continue
    if (typeof patch[k] !== typeof DEFAULTS[k] || Array.isArray(patch[k]) !== Array.isArray(DEFAULTS[k])) continue
    ;(next as any)[k] = patch[k]
  }
  current = next
  writeJSON(FILE, current)
  return current
}

export function register(app: Express) {
  app.get('/api/settings', (_req, res) => {
    res.json(current)
  })
  app.put('/api/settings', (req, res) => {
    res.json(updateSettings(req.body || {}))
  })
}
