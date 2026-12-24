// Checks specs as plans: a spec's acceptance criteria as tasks, the tests,
// code and commits that name them, and a session put on a spec by its
// branch, its commits and its claims. Everything is made up.
// usage: node scripts/workmap-trace-test.mjs
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWorkMap } from '../server/workmap.ts'
import { mentionsIn, numbersIn, parseSpecDoc } from '../server/workmap-plans.ts'
import { isTest } from '../server/workmap-trace.ts'
import { asks, git, put, session, transcript } from './workmap-fixture.mjs'

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const SPEC = `# EX-001 Example limits

Owner: platform · Status: In build (week 3: the first slice) · Phase: 1

## Scope

1. Not a criterion.

## Acceptance criteria (testable, numbered)

Tests live in \`tests/\`.

1. **Default-deny.** Nothing is allowed until something is.
2. **Budgets.** A call over the cap is refused.
   1. A nested point.
3. **Rate limits.** The 31st request in a minute is refused.
4. The fourth has no bold lead. It goes on for a while.
5. **Never started.** Nothing names this one.

## Risks

1. Not a criterion either.
`
const SPEC2 = `# EX-002 Example tidy-up

Status: Approved

## Acceptance criteria

1. [x] **Done thing.**
2. **Other thing.**
   - [x] one part
   - [ ] another part
`

// ---------- the reader ----------
const doc = parseSpecDoc('specs/EX-001.md', SPEC)
is('a spec: its id, its status, its criteria', [doc.ref, doc.status, doc.criteria, doc.title, doc.tasks.map((t) => t.id)], ['EX-001', 'In build', true, 'EX-001 Example limits', ['1', '2', '3', '4', '5']])
is('a criterion is named by its bold lead, else its first sentence', doc.tasks.map((t) => t.title), ['Default-deny', 'Budgets', 'Rate limits', 'The fourth has no bold lead', 'Never started'])
const doc2 = parseSpecDoc('specs/EX-002.md', SPEC2)
is('task list items tick a criterion', doc2.tasks.map((t) => [t.steps.checked, t.steps.total]), [[1, 1], [1, 2]])
is('no numbered criteria: not a spec', parseSpecDoc('specs/README.md', '# Specs\n\n## Acceptance criteria\n\nSee each spec.\n'), null)
is('the id from the file name', parseSpecDoc('specs/EX-009.md', '# Something\n\n## Acceptance criteria\n\n1. One.\n').ref, 'EX-009')

const known = (x) => x === 'EX-001' || x === 'EX-002'
const said = (t, carry) => mentionsIn(t, known, carry).map((m) => m.ref + '#' + m.n)
is('numbers: lists and ranges', [numbersIn('3, 4, 8, 10 and 12'), numbersIn('2 to 6'), numbersIn('14-16'), numbersIn('14–15')], [['3', '4', '8', '10', '12'], ['2', '3', '4', '5', '6'], ['14', '15', '16'], ['14', '15']])
is('the spec named before the criterion', said('// EX-001 criterion 3 (with EX-002 criteria 1 and 2)'), ['EX-001#3', 'EX-002#1', 'EX-002#2'])
is('the spec named after it', said('limits: criterion 4 passes locally (EX-001)'), ['EX-001#4'])
is('no spec on the line: the one the file named last', [said('// Criterion 2, the rest', 'EX-001'), said('// Criterion 2, the rest')], [['EX-001#2'], []])
is('a spec nobody has: not counted', said('// ZZ-123 criterion 9'), [])
is('what a test is', ['tests/a.go', 'core/x_test.go', 'web/a.test.tsx', 'tests/unit/test_a.py', 'core/x.go', 'specs/EX-001.md'].map(isTest), [true, true, true, true, false, false])

// ---------- a repository ----------
const base = realpathSync(mkdtempSync(join(tmpdir(), 'central-workmap-')))
const root = join(base, 'example-project')
const worktree = join(base, 'example-project-limits')
mkdirSync(root, { recursive: true })
git(root, 'init', '-q', '-b', 'main')
put(root, 'specs/EX-001.md', SPEC)
put(root, 'specs/EX-002.md', SPEC2)
put(root, 'specs/README.md', '# Specs\n')
put(root, 'tests/deny_test.go', '// EX-001 criterion 1: nothing is allowed.\npackage tests\n// Criterion 2, the cap.\n')
put(root, 'core/limits.go', '// The window (EX-001 criterion 3).\npackage core\n')
put(root, 'docs/notes.md', 'EX-001 criterion 5 is discussed here.\n')
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'Start')
git(root, 'worktree', 'add', '-q', '-b', 'ex-001-limits', worktree)
put(worktree, 'tests/limits_test.go', '// EX-001 criteria 3 and 4.\npackage tests\n')
git(worktree, 'add', '.')
git(worktree, 'commit', '-q', '-m', 'limits: refuse the 31st request (EX-001)\n\nCriterion 4 passes locally.')

let map = await buildWorkMap(root)
const plan = (m, file) => m.plans.find((p) => p.file === file)
is('the specs are the plans', map.plans.map((p) => p.file).sort(), ['specs/EX-001.md', 'specs/EX-002.md'])
let p1 = plan(map, 'specs/EX-001.md')
is('a spec carries its id and status', [p1.ref, p1.status, p1.criteria], ['EX-001', 'In build', true])
is('criteria: a test on main, the same file further down, code, a commit, nothing', p1.tasks.map((t) => t.state), ['looks_done', 'looks_done', 'partly', 'partly', 'untouched'])
is('why 1 looks done', [p1.tasks[0].evidence.length, /A test on main names it: deny_test.go/.test(p1.tasks[0].evidence[0].text)], [1, true])
is('why 3 is partly there', p1.tasks[2].evidence.map((e) => e.text.replace(/: .*/, '')), ['Code on main names it'])
is('why 4 is partly there', [p1.tasks[3].evidence.map((e) => e.kind), /names it: limits: refuse/.test(p1.tasks[3].evidence[0].text)], [['commit'], true])
is('prose that names a criterion says nothing', p1.tasks[4].evidence, [])
is('ticked criteria are done', plan(map, 'specs/EX-002.md').tasks.map((t) => t.state), ['done', 'untouched'])
is('a commit line is not asked for where every plan is a spec', map.nudge, false)

// ---------- sessions ----------
const t1 = transcript(base, 'in-worktree', asks('do the limits'))
const t2 = transcript(base, 'in-main', asks('tidy up'))
const sessions = [session('in-worktree', worktree, t1), session('in-main', root, t2)]
const build = async (opts) => {
  let m
  for (let i = 0; i < 100; i++) {
    m = await buildWorkMap(root, { sessions, ...opts })
    if (!m.pending) break
    await new Promise((r) => setTimeout(r, 50))
  }
  return m
}
const of = (m, id) => m.sessions.find((s) => s.id === id)
const where = (m, id) => {
  const l = of(m, id).link
  return l && [l.plan, l.task, l.confidence, l.evidence.map((e) => e.kind)]
}
map = await build({})
is('on the spec its branch and its commit name, at the criterion it last committed', where(map, 'in-worktree'), ['specs/EX-001.md', '4', 'confident', ['branch', 'trailer', 'trailer']])
is('nothing names a spec: not on one', where(map, 'in-main'), null)
p1 = plan(map, 'specs/EX-001.md')
is('the branch a session works on is searched too', p1.tasks[2].evidence.map((e) => e.text.replace(/: .*/, '')), ['A test on ex-001-limits names it', 'Code on main names it'])
is('the criterion is in progress', [p1.active, p1.tasks[3].state, p1.tasks[3].sessions], [true, 'in_progress', ['in-worktree']])

map = await build({ claims: { 'in-worktree': [{ pattern: 'tests/**', note: 'EX-001 limits: criteria 2-3' }, { pattern: 'core/**', note: 'EX-002 earlier work' }], 'in-main': [{ pattern: 'specs/**', note: 'EX-002 tidy-up' }] } })
is('what it says it is on outweighs what it last committed', where(map, 'in-worktree').slice(0, 2), ['specs/EX-001.md', '2'])
is('a claim that names criteria says so', of(map, 'in-worktree').link.evidence.at(-1).text, 'Its claim names criteria 2, 3')
is('a claim alone: on the spec, as a guess, criterion not known', where(map, 'in-main'), ['specs/EX-002.md', null, 'likely', ['named']])
is('a criterion a test on main names stays looking done', plan(map, 'specs/EX-001.md').tasks[1].state, 'looks_done')

map = await buildWorkMap(root, { planFolders: ['docs/superpowers/plans'] })
is('only the folders asked for are read', map.plans.length, 0)

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
