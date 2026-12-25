// Checks the roadmap: a plan document's weeks, each week's brief and its
// tasks, how far each has got, and the sessions on them. Everything is
// made up.
// usage: node scripts/workmap-roadmap-test.mjs
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWorkMap } from '../server/workmap.ts'
import { parseBrief, parseRoadmap } from '../server/workmap-roadmap.ts'
import { asks, git, put, session, transcript } from './workmap-fixture.mjs'

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const PHASE = `# Phase 1 plan: the example core, weeks 1 to 4

## Plan weeks and dates

| Week | Ends |
| --- | --- |
| 1 | 7 Jan |

## Week by week

| Week | Work | Done when |
| --- | --- | --- |
| 1 | Build EX-001 (deny by default, \`budgets\`) | EX-001's criteria pass |
| 2 | Finish EX-001; start EX-002 | A call over the cap is refused |
| 3–4 | EX-002 and ZZ-999 | The tidy-up is merged |

## Risks

| Week | Risk |
| --- | --- |
| 9 | Not a row of the plan |
`
const BRIEF1 = `# Brief: week 1

## Tasks, in order

1. **Deny by default.** Spec: EX-001 criterion 1. Branch
   \`ex-001-deny\`.
   - A nested point.

2. **[careful] Budgets.** EX-001 criteria 2 and 3; criterion 1 was the
   first task's (with EX-002 criterion 1). Branch \`ex-001-budgets\`.

3. **Something with nothing to go on.** In the main session.

## Done when

1. Not a task.
`
const BRIEF2 = `# Brief: week 2

## Tasks

1. **Rate limits.** EX-001 criterion 3. Branch \`ex-001-limits\`.
`
const spec = (id, title, items) => `# ${id} ${title}\n\nStatus: In build\n\n## Acceptance criteria\n\n${items.map((t, i) => `${i + 1}. **${t}.**`).join('\n')}\n`

// ---------- the readers ----------
const road = parseRoadmap('docs/plan/phase-1-plan.md', PHASE)
is('a roadmap: its title, what a row is, its rows', [road.title, road.unit, road.rows.map((r) => r.label)], ['Phase 1 plan: the example core, weeks 1 to 4', 'Week', ['1', '2', '3–4']])
is('a row: its work, when it is done, the ids it names', [road.rows[1].work, road.rows[1].doneWhen, road.rows[1].ids], ['Finish EX-001; start EX-002', 'A call over the cap is refused', ['EX-001', 'EX-002']])
is('a row of two weeks covers both', road.rows[2].numbers, [3, 4])
is('no week-by-week table: not a roadmap', parseRoadmap('README.md', '# Notes\n\n| Week | Work |\n| --- | --- |\n| 1 | x |\n'), null)
const brief = parseBrief(BRIEF1)
is('a brief: its numbered tasks, by their bold lead', brief.map((t) => [t.id, t.title]), [['1', 'Deny by default'], ['2', 'Budgets'], ['3', 'Something with nothing to go on']])
is('no checkbox: neither ticked nor open', brief.map((t) => t.ticked), [undefined, undefined, undefined])
const boxed = parseBrief('## Tasks\n\n1. [x] **Done thing.** Branch `a`.\n2. [ ] **[careful] Open thing.**\n3) [X] Plain done thing. More.\n')
is('a checkbox on a task: ticked or open, and not part of its title', boxed.map((t) => [t.title, t.ticked]), [['Done thing', true], ['Open thing', false], ['Plain done thing', true]])
const withStatus = parseRoadmap('p.md', '## Schedule\n\n| Sprint | Work | Status | Done when |\n| --- | --- | --- | --- |\n| 1 | A | Done | it works |\n| 2 | B | ✅ merged | x |\n| 3 | C | In progress | y |\n| 4 | D | | z |\n')
is('a Status column: which rows say they are done', withStatus.rows.map((r) => [r.done, r.doneWhen]), [[true, 'it works'], [true, 'x'], [false, 'y'], [false, 'z']])
is('no Status column: no row is done by it', road.rows.map((r) => r.done), [false, false, false])
is('a task: the branch it names, the ids it names', [brief[0].branches, brief[1].branches, brief[1].ids, brief[2].branches], [['ex-001-deny'], ['ex-001-budgets'], ['EX-001', 'EX-002'], []])

// ---------- a repository ----------
const base = realpathSync(mkdtempSync(join(tmpdir(), 'central-workmap-')))
const root = join(base, 'example-project')
const worktree = join(base, 'example-project-budgets')
mkdirSync(root, { recursive: true })
git(root, 'init', '-q', '-b', 'main')
put(root, 'docs/plan/phase-1-plan.md', PHASE)
put(root, 'docs/plan/week-1.md', BRIEF1)
put(root, 'docs/plan/week-2.md', BRIEF2)
put(root, 'specs/EX-001.md', spec('EX-001', 'Example limits', ['Default-deny', 'Budgets', 'Rate limits']))
put(root, 'specs/EX-002.md', spec('EX-002', 'Example tidy-up', ['One thing']))
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'Start')
// Task 1's branch: merged, though no test names its criterion.
git(root, 'checkout', '-q', '-b', 'ex-001-deny')
put(root, 'core/deny.go')
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'deny: nothing is allowed (EX-001)')
git(root, 'checkout', '-q', 'main')
git(root, 'merge', '-q', '--no-ff', '-m', "Merge branch 'ex-001-deny'", 'ex-001-deny')
// Task 2's branch: a worktree with a commit and a session, not merged.
git(root, 'worktree', 'add', '-q', '-b', 'ex-001-budgets', worktree)
put(worktree, 'tests/budget_test.go', '// EX-001 criterion 2.\npackage tests\n')
git(worktree, 'add', '.')
git(worktree, 'commit', '-q', '-m', 'budgets: refuse a call over the cap (EX-001)')

const sessions = [session('on-budgets', worktree, transcript(base, 'on-budgets', asks('do the budgets'))), session('elsewhere', root, transcript(base, 'elsewhere', asks('tidy up')))]
const build = async (opts) => {
  let m
  for (let i = 0; i < 100; i++) {
    m = await buildWorkMap(root, { sessions, ...opts })
    if (!m.pending) break
    await new Promise((r) => setTimeout(r, 50))
  }
  return m
}
let map = await buildWorkMap(root)
let rows = map.roadmaps[0].rows
is('the roadmap is read from the default branch', [map.roadmaps.length, map.roadmaps[0].file, rows.map((r) => r.label)], [1, 'docs/plan/phase-1-plan.md', ['1', '2', '3–4']])
is('a week has its brief and its tasks', rows.map((r) => [r.brief, r.tasks.length]), [['docs/plan/week-1.md', 3], ['docs/plan/week-2.md', 1], [null, 0]])
is('tasks: its branch is merged, its branch exists, nothing to go on', rows[0].tasks.map((t) => t.state), ['looks_done', 'partly', 'untouched'])
is('why task 1 looks done', rows[0].tasks[0].evidence[0].text, 'Its branch is merged into main: ex-001-deny')
is('a criterion counts for the spec named right beside it, else for the spec the task is about', rows[0].tasks[1].evidence.map((e) => e.text), ['Branch ex-001-budgets exists and is not merged', '0 of the 4 criteria it names look done (EX-001 2, EX-001 3, EX-001 1, EX-002 1)'])
is('the weeks: some done, nothing yet, nothing yet', rows.map((r) => r.state), ['partly', 'untouched', 'untouched'])
is('where the work has reached: the last week with a brief', rows.map((r) => r.current), [false, true, false])
is('the specs a week names, and only those the project has', rows.map((r) => r.specs.map((s) => [s.ref, s.settled, s.total])), [[['EX-001', 0, 3]], [['EX-001', 0, 3], ['EX-002', 0, 1]], [['EX-002', 0, 1]]])

map = await build({})
rows = map.roadmaps[0].rows
is('a session is on the task whose branch it is on', rows[0].tasks.map((t) => [t.state, t.sessions]), [['looks_done', []], ['in_progress', ['on-budgets']], ['untouched', []]])
is('and its week is in progress', rows.map((r) => r.state), ['in_progress', 'untouched', 'untouched'])
is('what it last finished', map.sessions.find((s) => s.id === 'on-budgets').commits.map((c) => c.subject), ['budgets: refuse a call over the cap (EX-001)'])
is('a session nothing ties to the roadmap is on none of it', rows.flatMap((r) => [...r.sessions, ...r.tasks.flatMap((t) => t.sessions)]), ['on-budgets'])

// On a spec, and on no brief's task: under the current week when it builds that spec.
map = await build({ claims: { elsewhere: [{ pattern: 'specs/**', note: 'EX-002 tidy-up' }] } })
rows = map.roadmaps[0].rows
is('a session on a spec is under the week that builds it', rows.map((r) => r.sessions), [[], ['elsewhere'], []])

// What the documents say outright: a ticked task, a week whose Status says done.
put(root, 'docs/plan/week-1.md', BRIEF1.replace('3. **Something', '3. [x] **Something').replace('2. **[careful]', '2. [ ] **[careful]'))
put(root, 'docs/plan/week-2.md', BRIEF2.replace('1. **Rate', '1. [x] **Rate'))
put(root, 'docs/plan/phase-1-plan.md', PHASE.replace('| Week | Work | Done when |\n| --- | --- | --- |', '| Week | Work | Done when | Status |\n| --- | --- | --- | --- |').replace('The tidy-up is merged |', 'The tidy-up is merged | Done |').replace("EX-001's criteria pass |", "EX-001's criteria pass | |").replace('over the cap is refused |', 'over the cap is refused | |'))
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'Plans: tick what is finished')
map = await build({})
rows = map.roadmaps[0].rows
is('a ticked task is done, and says why; an open box changes nothing', rows[0].tasks.map((t) => [t.state, t.evidence.at(0)?.text]), [['looks_done', 'Its branch is merged into main: ex-001-deny'], ['in_progress', 'Branch ex-001-budgets exists and is not merged'], ['done', 'Ticked in the brief']])
is('a week of ticked tasks is done; so is a week whose Status says so', rows.map((r) => r.state), ['in_progress', 'done', 'done'])

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
