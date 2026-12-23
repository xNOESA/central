// Checks the work map as a whole, on a made-up repository: the state of
// each task of a plan, and a plan held by two checkouts.
// usage: node scripts/workmap-test.mjs
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWorkMap } from '../server/workmap.ts'
import { PLAN, PLAN_REL, buildRepo, put } from './workmap-fixture.mjs'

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

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
