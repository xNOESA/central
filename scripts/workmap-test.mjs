// Checks the work map as a whole, on a made-up repository: the state of
// each task of a plan, and a plan held by two checkouts.
// usage: node scripts/workmap-test.mjs
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWorkMap, checkPin } from '../server/workmap.ts'
import { factsReady } from '../server/workmap-sessions.ts'
import { PLAN, PLAN_REL, asks, buildRepo, put, session, transcript, uses } from './workmap-fixture.mjs'

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const base = realpathSync(mkdtempSync(join(tmpdir(), 'central-workmap-')))
const { root, worktree } = buildRepo(base)

let map = await buildWorkMap(root)
let plan = map.plans[0]
is('one plan', map.plans.map((p) => [p.file, p.slug, p.title]), [[PLAN_REL, 'example', 'Example Implementation Plan']])
is('its tasks: files there, a commit that names it, nothing yet', plan.tasks.map((t) => t.state), ['looks_done', 'looks_done', 'untouched'])
is('why task 1 looks done', plan.tasks[0].evidence.map((e) => e.kind), ['exists', 'commit'])
is('the commit is named', /Add the first module/.test(plan.tasks[0].evidence[1].text), true)
is('why task 2 looks done', [plan.tasks[1].evidence.map((e) => e.kind), /Wire it in/.test(plan.tasks[1].evidence[0].text)], [['trailer'], true])
is('nobody is on it yet', [plan.active, plan.sessions, plan.tasks.flatMap((t) => t.sessions)], [false, [], []])
is('where it is', plan.where, [root])

// Every box ticked: done, whatever git says.
put(root, PLAN_REL, PLAN.replace('- [ ] **Step 1: Implement**\n\n### Task 3', '- [x] **Step 1: Implement**\n\n### Task 3').replace(/- \[ \] \*\*Step 1: Implement\*\*\n$/, '- [x] **Step 1: Implement**\n'))
map = await buildWorkMap(root)
is('ticked tasks are done', map.plans[0].tasks.map((t) => t.state), ['looks_done', 'done', 'done'])
put(root, PLAN_REL, PLAN)

// The plan copied into the worktree and extended there.
put(worktree, PLAN_REL, PLAN + '\n### Task 4: Added in the worktree\n\n- [ ] **Step 1**\n')
map = await buildWorkMap(root)
plan = map.plans[0]
is('still one plan', map.plans.length, 1)
is('its tasks come from the newest copy', plan.tasks.map((t) => t.id), ['1', '2', '3', '4'])
is('held by both checkouts', plan.where, [worktree, root])
is('the same map asked from the worktree', (await buildWorkMap(worktree)).plans[0].tasks.length, 4)

// A folder that is not a repository.
const plain = join(base, 'plain')
put(plain, PLAN_REL, PLAN)
// Part of a task's files.
put(root, PLAN_REL, PLAN.replace('- Create: \`server/a.ts\`', '- Create: \`server/a.ts\`, \`server/never.ts\`'))
map = await buildWorkMap(root)
is('some of its files made: partly', [map.plans[0].tasks[0].state, /Never made: never\.ts/.test(map.plans[0].tasks[0].evidence[0].text)], ['partly', true])
put(root, PLAN_REL, PLAN)

map = await buildWorkMap(plain)
is('not a repository: the plan, with nothing known of its tasks', map.plans[0].tasks.map((t) => t.state), ['untouched', 'untouched', 'untouched'])
is('no plans at all', (await buildWorkMap(join(base, 'example-project', 'server'))).plans.length >= 0, true)

// ---------- sessions on the map ----------

const base2 = realpathSync(mkdtempSync(join(tmpdir(), 'central-workmap-')))
const two = buildRepo(base2)
// The worktree's copy of the plan has one more task, and is the newer copy.
put(two.worktree, PLAN_REL, PLAN + '\n### Task 4: Added in the worktree\n\n**Files:**\n- Create: \`web/e.tsx\`\n\n- [ ] **Step 1**\n')
const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString()
const reads = (dir) => uses('Read', { file_path: join(dir, PLAN_REL) }, { cwd: dir })
const edits = (dir, rel, extra = {}) => uses('Edit', { file_path: join(dir, rel) }, { cwd: dir, ...extra })
const t = (id, text) => transcript(base2, id, text)
const sessions = [
  session('on-task-3', two.root, t('on-task-3', asks('build the view') + reads(two.root) + edits(two.root, 'server/b.ts') + edits(two.root, 'web/c.tsx', { gitBranch: 'main' })), {
    lastPrompt: { text: 'build the view' },
    background: [{ type: 'subagent', description: 'Review the view', detail: 'general-purpose' }, { type: 'shell', description: 'npm test', detail: 'npm test' }],
  }),
  session('ended-on-1', two.root, t('ended-on-1', reads(two.root) + edits(two.root, 'server/a.ts', { gitBranch: 'main' })), { running: false, updatedAt: ago(2) }),
  session('long-gone', two.root, t('long-gone', reads(two.root)), { running: false, updatedAt: ago(25) }),
  session('in-worktree', two.worktree, t('in-worktree', edits(two.worktree, 'web/e.tsx', { gitBranch: 'feature-x' }))),
  session('no-signal', two.root, t('no-signal', asks('what does this do'))),
  session('folder-gone', join(base2, 'removed-worktree'), t('folder-gone', asks('carry on', { cwd: join(base2, 'removed-worktree') }))),
]
for (const s of sessions) await factsReady(s.transcriptPath)
const claims = { 'no-signal': [{ pattern: 'server/**', note: 'ABC-12 tidy the server' }] }
const lastPrompt = (p) => (p.includes('no-signal') ? 'what does this do' : '')

map = await buildWorkMap(two.root, { sessions, claims, lastPrompt })
plan = map.plans[0]
const by = (id) => map.sessions.find((s) => s.id === id)
const at = (id) => by(id)?.link && [by(id).link.task, by(id).link.confidence, by(id).link.taskConfidence]
is('who is listed: running, or heard from in the last day', map.sessions.map((s) => s.id), ['on-task-3', 'ended-on-1', 'in-worktree', 'no-signal', 'folder-gone'])
is('the plan is active', plan.active, true)
is('named the plan and changed its file: on task 3', at('on-task-3'), ['3', 'confident', 'likely'])
is('a file two tasks list did not decide it', by('on-task-3').link.evidence.at(-1).text, 'Changed web/c.tsx, which only Task 3 lists')
is('task 3 is in progress, with its session', [plan.tasks[2].state, plan.tasks[2].sessions], ['in_progress', ['on-task-3']])
is('what it last changed, and was asked', [by('on-task-3').lastChange.rel, by('on-task-3').lastPrompt], ['web/c.tsx', 'build the view'])
is('its agents, not its shells', by('on-task-3').subagents, [{ description: 'Review the view', detail: 'general-purpose' }])
is('ended two hours ago: still on its task, not live', [at('ended-on-1'), by('ended-on-1').live], [['1', 'confident', 'likely'], false])
is('an ended session does not put a task in progress', [plan.tasks[0].state, plan.tasks[0].sessions], ['looks_done', ['ended-on-1']])
is("in the worktree: matched against the worktree's copy of the plan", [at('in-worktree'), by('in-worktree').branch, by('in-worktree').checkout], [['4', 'exact', 'likely'], 'feature-x', two.worktree])
is('why: its branch names a task, and it changed a file only task 4 lists', by('in-worktree').link.evidence.map((e) => e.kind), ['trailer', 'branch', 'files', 'files'].filter((k) => by('in-worktree').link.evidence.some((e) => e.kind === k)))
is('task 4 is in progress', [plan.tasks[3].state, plan.tasks[3].sessions], ['in_progress', ['in-worktree']])
is('no signal: not on a plan', [by('no-signal').link, by('no-signal').branch, by('no-signal').lastPrompt], [null, 'main', 'what does this do'])
is('its folder is gone: listed, with no checkout', [by('folder-gone').link, by('folder-gone').checkout, by('folder-gone').branch], [null, '', ''])
is('those on no plan, by ticket and the rest', map.unplanned.map((g) => [g.kind, g.title, g.label, g.sessions]), [['ticket', 'ABC-12', 'ABC-12 tidy the server', ['no-signal']], ['none', '', '', ['folder-gone']]])

// A session started in the main checkout that works in the worktree through commands.
const inWorktree = uses('Bash', { command: `sh ${two.root}/.git/tool.sh && cd '${two.worktree}' && npm test` }, { cwd: two.root, gitBranch: 'main' })
const scripted = session('scripted', two.root, t('scripted', inWorktree.repeat(3) + uses('Bash', { command: 'ls' }, { cwd: two.root, gitBranch: 'main' })))
const passing = session('passing', two.root, t('passing', inWorktree + uses('Bash', { command: 'ls' }, { cwd: two.root, gitBranch: 'main' })))
await factsReady(scripted.transcriptPath)
await factsReady(passing.transcriptPath)
map = await buildWorkMap(two.root, { sessions: [scripted, passing] })
is('placed by the worktree its commands name, not the folder it started in', [by('scripted').checkout, by('scripted').branch], [two.worktree, 'feature-x'])
is('one command there in passing is not working there', [by('passing').checkout, by('passing').branch], [two.root, 'main'])
map = await buildWorkMap(two.root, { sessions, claims, lastPrompt })
plan = map.plans[0]
is('nothing is still being read', map.pending, false)
is('no CLAUDE.md yet: the commit line can be offered', map.nudge, true)
put(two.root, 'CLAUDE.md', '# Example\n\nEnd each commit message with \`Plan: <file> Task <n>\`.\n')
is('once CLAUDE.md asks for it, no more', (await buildWorkMap(two.root, { sessions })).nudge, false)

// Two sessions share the main checkout, so what git shows there is nobody's in particular.
put(two.root, 'web/d.css')
map = await buildWorkMap(two.root, { sessions })
is('a shared checkout: its changes tie no session to a task', [by('no-signal').link, by('no-signal').lastChange], [null, null])
map = await buildWorkMap(two.root, { sessions: sessions.filter((s) => s.id === 'no-signal') })
is('and its last change is a file not yet committed', by('no-signal').lastChange?.at, null)
is('alone in the checkout: what git shows is its work', [by('no-signal').link?.task ?? null, by('no-signal').link?.evidence.at(-1).text], ['3', 'Changed web/d.css, which only Task 3 lists'])

// Pins.
map = await buildWorkMap(two.root, { sessions, pins: { 'no-signal': { plan: PLAN_REL, task: '2' }, 'on-task-3': { plan: null, task: null } } })
plan = map.plans[0]
is('a pin moves a session', [at('no-signal'), by('no-signal').pinned, plan.tasks[1].sessions], [['2', 'exact', 'exact'], true, ['no-signal']])
is('a pin to "not on a plan"', [by('on-task-3').link, by('on-task-3').pinned, map.unplanned.some((g) => g.sessions.includes('on-task-3'))], [null, true, true])
is('nobody else is pinned', by('ended-on-1').pinned, false)
is('a pin can be set on a task of a plan', checkPin(map, 'no-signal', { plan: PLAN_REL, task: '4' }), null)
is('or on a plan, or on none', [checkPin(map, 'no-signal', { plan: PLAN_REL, task: null }), checkPin(map, 'no-signal', { plan: null, task: null })], [null, null])
is('not on a task the plan lacks', checkPin(map, 'no-signal', { plan: PLAN_REL, task: '9' }), 'That task is not in the plan.')
is('not on a plan that is not there', checkPin(map, 'no-signal', { plan: 'docs/gone.md', task: null }), 'That plan was not found.')
is('not for a session from elsewhere', checkPin(map, 'stranger', { plan: PLAN_REL, task: '1' }), 'That session is not working in this project.')

// A transcript not read yet: the map answers at once and says so.
const fresh = session('just-started', two.root, t('just-started', reads(two.root) + edits(two.root, 'web/c.tsx')))
const started = Date.now()
map = await buildWorkMap(two.root, { sessions: [fresh] })
is('a transcript still being read: answered meanwhile, and marked', [map.pending, by('just-started').link?.confidence === 'confident'], [true, false])
await factsReady(fresh.transcriptPath)
map = await buildWorkMap(two.root, { sessions: [fresh] })
is('and right once it is read', [map.pending, at('just-started')], [false, ['3', 'confident', 'likely']])
void started

// A session that ended on a branch its checkout has since left.
const moved = session('moved-on', two.worktree, t('moved-on', edits(two.worktree, 'elsewhere.txt', { gitBranch: 'old-branch' })), { running: false, updatedAt: ago(1) })
await factsReady(moved.transcriptPath)
map = await buildWorkMap(two.root, { sessions: [moved] })
is("ended on another branch: the checkout's state now is not its work", [by('moved-on').branch, by('moved-on').link], ['old-branch', null])

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
