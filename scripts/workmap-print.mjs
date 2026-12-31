// Prints a project's work map as text, to compare with what you know of the
// project: each plan's tasks with their states, who is on what and why, and
// the sessions that follow no plan. It reads the project and cs's session
// records directly, so no server needs to be running.
// usage: node scripts/workmap-print.mjs <project folder>
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { lastPrompt } from '../server/last-prompt.ts'
import { checkouts } from '../server/workmap-git.ts'
import { factsReady } from '../server/workmap-sessions.ts'
import { buildWorkMap } from '../server/workmap.ts'

const root = resolve(process.argv[2] || '.')
const started = Date.now()

// The sessions cs knows that work in one of the project's checkouts.
const cos = (await checkouts(root)).map((c) => c.path)
const within = (p) => !!p && (cos.length ? cos : [root]).some((c) => p === c || p.startsWith(c + '/'))
const alive = (pid) => {
  try {
    return !!pid && (process.kill(pid, 0), true)
  } catch (e) {
    return e?.code === 'EPERM'
  }
}
const dir = join(homedir(), '.claude-sessions', 'state', 'sessions')
const sessions = []
const names = new Map()
let files = []
try {
  files = readdirSync(dir).filter((f) => f.endsWith('.json'))
} catch {}
for (const f of files) {
  try {
    const s = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    if (!s?.ID || !(within(s.Cwd) || within(s.ProjectRoot))) continue
    const running = s.State !== 'ended' && alive(s.WrapperPID)
    names.set(s.ID, `${s.Name || s.ID.slice(0, 8)} (${running ? s.State || 'running' : 'ended'})`)
    sessions.push({
      id: s.ID,
      running,
      cwd: s.Cwd || '',
      projectRoot: s.ProjectRoot || '',
      startedAt: s.StartedAt || null,
      updatedAt: s.UpdatedAt || null,
      transcriptPath: s.TranscriptPath || '',
      background: (Array.isArray(s.Background) ? s.Background : []).map((b) => ({ type: String(b?.Type || ''), description: String(b?.Description || ''), detail: String(b?.Detail || '') })),
    })
  } catch {}
}
const recent = sessions.filter((s) => s.running || Date.now() - (Date.parse(s.updatedAt || '') || 0) < 24 * 3600_000)
await Promise.all(recent.map((s) => factsReady(s.transcriptPath)))
const read = Date.now() - started

// Claims, when cs is there to ask.
const claims = {}
try {
  const repos = JSON.parse(execFileSync('cs', ['coord', 'overview', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }))
  for (const r of repos) for (const s of r.Sessions || []) claims[s.ID] = [...(s.Claims || [])].sort((a, b) => (Date.parse(b.At) || 0) - (Date.parse(a.At) || 0)).map((c) => ({ pattern: c.Pattern, note: c.Note }))
} catch {}

const map = await buildWorkMap(root, { sessions, claims, lastPrompt: (p) => lastPrompt(p)?.text || '' })
const MARK = { done: '[done]       ', in_progress: '[in progress]', looks_done: '[looks done] ', partly: '[partly]     ', untouched: '[ ]          ' }
const one = (t) => t.replace(/\s+/g, ' ').trim()
const cut = (t, n = 110) => (one(t).length > n ? one(t).slice(0, n) + '…' : one(t))
const by = new Map(map.sessions.map((s) => [s.id, s]))
const quiet = process.argv.includes('--brief')

function who(id, pad) {
  const s = by.get(id)
  const link = s.link ? `  ${s.link.task ? s.link.taskConfidence : s.link.confidence}${s.pinned ? ', pinned' : ''}` : ''
  console.log(`${pad}→ ${names.get(id) || id}${link}  [${s.branch || 'no branch'}${s.checkout && s.checkout !== root ? ` in ${s.checkout.replace(root + '/', '')}` : ''}]`)
  if (s.lastPrompt) console.log(`${pad}    asked: ${cut(s.lastPrompt)}`)
  if (s.lastChange) console.log(`${pad}    last change: ${s.lastChange.rel}${s.lastChange.at ? ` at ${s.lastChange.at}` : ''}`)
  for (const e of s.link?.evidence || []) console.log(`${pad}    · ${cut(e.text, 140)}`)
  for (const c of s.claims.slice(0, 2)) console.log(`${pad}    claims ${c.pattern}${c.note ? `: ${cut(c.note, 90)}` : ''}`)
  if (s.claims.length > 2) console.log(`${pad}    and ${s.claims.length - 2} older claims`)
  for (const a of s.subagents) console.log(`${pad}    agent: ${cut(a.description, 90)}`)
}

console.log(`${root}\n`)
for (const road of map.roadmaps || []) {
  const settled = road.rows.filter((r) => r.state === 'done' || r.state === 'looks_done').length
  console.log(`▸ ${road.title}  (${road.file}; ${settled} of ${road.rows.length} done or looking done)`)
  for (const r of road.rows) {
    const open = r.current || r.sessions.length || r.tasks.some((t) => t.sessions.length)
    if (quiet && !open) continue
    console.log(`  ${MARK[r.state]} ${road.unit} ${r.label}${r.current ? '  ← now' : ''}: ${cut(r.work, 110)}`)
    if (!open) continue
    if (r.specs.length) console.log(`                  specs: ${r.specs.map((s) => `${s.ref} ${s.settled}/${s.total}`).join(', ')}`)
    for (const id of r.sessions) who(id, '                  ')
    for (const t of r.tasks) {
      console.log(`      ${MARK[t.state]} Task ${t.id}: ${cut(t.title, 100)}`)
      if (!quiet) for (const e of t.evidence) console.log(`                      · ${cut(e.text, 140)}`)
      for (const id of t.sessions) who(id, '                    ')
    }
  }
  console.log('')
}
if (!map.plans.length) console.log('No plan files.\n')
for (const p of map.plans) {
  if (quiet && !p.active) continue
  const done = p.tasks.filter((t) => t.state === 'done' || t.state === 'looks_done').length
  console.log(`${p.active ? '●' : '○'} ${p.title}  (${p.file.split('/').pop()}${p.status ? `; ${p.status}` : ''}; ${done} of ${p.tasks.length} done or looking done${p.where.length > 1 ? `; in ${p.where.length} checkouts` : ''})`)
  for (const id of p.sessions) who(id, '    ')
  for (const t of p.tasks) {
    console.log(`    ${MARK[t.state]} ${p.criteria ? 'Criterion' : 'Task'} ${t.id}: ${t.title}`)
    if (!quiet) for (const e of t.evidence) console.log(`                    · ${cut(e.text, 140)}`)
    for (const id of t.sessions) who(id, '                  ')
  }
  console.log('')
}
if (quiet) console.log(`(${map.plans.filter((p) => !p.active).length} other plans not shown)\n`)
if (map.unplanned.length) console.log('Not on a plan')
for (const g of map.unplanned) {
  console.log(`  ${g.kind === 'none' ? 'No branch' : g.title}${g.label ? `: ${cut(g.label, 90)}` : ''}`)
  for (const id of g.sessions) who(id, '    ')
}
console.log(`\n${map.sessions.length} sessions. Transcripts read in ${read} ms, the map built in ${Date.now() - started - read} ms.${map.nudge ? ' CLAUDE.md does not ask for the commit line.' : ''}`)
process.exit(0)
