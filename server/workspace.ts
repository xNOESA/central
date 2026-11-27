// Everyday workspace: a notes scratchpad, saved workflows (commands you run
// often), a folder browser for pickers, and basic system info.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Express } from 'express'
import { CLAUDE_BIN, CS_BIN, DATA_DIR, GH_BIN, HOME } from './config.ts'
import { spawnTerminal } from './terminals.ts'
import { readJSON, writeFileAtomic, writeJSON } from './util.ts'

export interface Workflow {
  id: string
  name: string
  /** Shell command line, run in a terminal. */
  command: string
  /** Folder to run in; empty = home. */
  cwd: string
  icon: string
}

const NOTES = join(DATA_DIR, 'notes.md')
const WORKFLOWS = join(DATA_DIR, 'workflows.json')

const STARTER: Workflow[] = [
  { id: 'cs-dash', name: 'cs dashboard', command: 'cs', cwd: '', icon: 'gauge' },
  { id: 'claude-doctor', name: 'Claude doctor', command: 'claude doctor', cwd: '', icon: 'stethoscope' },
  { id: 'brew-up', name: 'Update Homebrew', command: 'brew update && brew upgrade', cwd: '', icon: 'package' },
]

export function expandHome(p: string) {
  if (!p) return HOME
  if (p === '~') return HOME
  if (p.startsWith('~/')) return join(HOME, p.slice(2))
  return resolve(p)
}

export function register(app: Express) {
  app.get('/api/system', (_req, res) => {
    res.json({
      host: hostname(),
      user: userInfo().username,
      home: HOME,
      dataDir: DATA_DIR,
      csBin: CS_BIN,
      claudeBin: CLAUDE_BIN,
      ghBin: GH_BIN,
      pid: process.pid,
      startedAt: Date.now() - Math.round(process.uptime() * 1000),
    })
  })

  app.get('/api/notes', (_req, res) => {
    let text = ''
    try {
      text = readFileSync(NOTES, 'utf8')
    } catch {}
    res.json({ text })
  })
  app.put('/api/notes', (req, res) => {
    const text = String(req.body?.text ?? '')
    writeFileAtomic(NOTES, text, 0o600)
    res.json({ ok: true, savedAt: Date.now() })
  })

  app.get('/api/workflows', (_req, res) => {
    res.json(readJSON<Workflow[]>(WORKFLOWS, STARTER))
  })
  app.put('/api/workflows', (req, res) => {
    const list = Array.isArray(req.body) ? req.body : []
    const clean: Workflow[] = list
      .filter((w: any) => w && typeof w.name === 'string' && typeof w.command === 'string' && w.command.trim())
      .map((w: any) => ({
        id: String(w.id || Math.random().toString(36).slice(2, 10)),
        name: w.name.trim().slice(0, 60),
        command: w.command,
        cwd: typeof w.cwd === 'string' ? w.cwd : '',
        icon: typeof w.icon === 'string' ? w.icon : 'play',
      }))
    writeJSON(WORKFLOWS, clean)
    res.json(clean)
  })
  app.post('/api/workflows/:id/run', (req, res) => {
    const w = readJSON<Workflow[]>(WORKFLOWS, STARTER).find((x) => x.id === req.params.id)
    if (!w) return res.status(404).json({ error: 'No such workflow' })
    res.json(spawnTerminal({ title: w.name, kind: 'command', commandLine: w.command, cwd: expandHome(w.cwd) }))
  })

  // Folder browser for pickers.
  app.get('/api/fs/dirs', (req, res) => {
    const dir = expandHome(String(req.query.path || '~'))
    try {
      const entries = readdirSync(dir, { withFileTypes: true })
        .filter((e) => {
          if (e.name.startsWith('.') && req.query.hidden !== '1') return false
          if (e.isDirectory()) return true
          if (e.isSymbolicLink()) {
            try {
              return statSync(join(dir, e.name)).isDirectory()
            } catch {
              return false
            }
          }
          return false
        })
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b))
      res.json({ path: dir, parent: dir === '/' ? null : dirname(dir), dirs: entries, home: HOME })
    } catch (e: any) {
      res.status(400).json({ error: `Can't open ${dir}: ${e.code || e.message}` })
    }
  })
}
