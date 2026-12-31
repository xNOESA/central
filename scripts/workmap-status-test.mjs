// Checks a project's own status: the items it lists, what each status is
// worth, its percentages, the decisions waiting, and the sessions on its
// items. Everything is made up.
// usage: node scripts/workmap-status-test.mjs
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWorkMap } from '../server/workmap.ts'
import { advanceItems, buildStatus, parseTable } from '../server/workmap-status.ts'
import { asks, git, put, session, transcript } from './workmap-fixture.mjs'

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const CONFIG = {
  title: 'Delivery',
  items: { file: 'plan/rows.json', path: 'rows', group: 'phase', weight: 'size', when: 'weeks', ref: 'spec', unit: 'plan-weeks' },
  statuses: { 'Not started': 0, 'In build': 0.5, Built: 0.8, Done: 1 },
  metrics: [{ title: 'Everything' }, { title: 'Phase 1', where: { phase: 'Phase 1' } }, { title: 'Demo', where: { milestones: 'Demo' }, by: 'count' }, { title: 'Calendar', start: '2026-01-01', end: '2026-01-11' }],
  decisions: { file: 'plan/decisions.json', open: ['Open', 'Waiting'] },
}
const ROWS = {
  rows: [
    { id: 'EX-001', title: 'Example limits', phase: 'Phase 1', status: 'Done', size: 2, weeks: '1–2', milestones: ['Demo'] },
    { id: 'EX-002', title: 'Example tidy-up', phase: 'Phase 1', status: 'In build (since Monday)', size: 2, weeks: '3', milestones: ['Demo', 'Launch'] },
    { id: 'EX-003.A', title: 'Example sign-in, first part', phase: 'Phase 2', status: 'Built', size: 1, weeks: '4', spec: 'EX-003' },
    { id: 'EX-003.B', title: 'Example sign-in, second part', phase: 'Phase 2', status: 'Not started', size: 5, weeks: '5–6', spec: 'EX-003' },
  ],
}
const DECISIONS = [
  { id: 'D-1', title: 'Choose a region', status: 'Done', priority: 'High', blocks: 'EX-002' },
  { id: 'D-2', title: 'Approve the EX-002 spec', status: 'Open', priority: 'Low', kind: 'Approval', needed_by: 'Week 3', next_step: 'Read it' },
  { id: 'D-3', title: 'Pick a vendor', status: 'Waiting', priority: 'High', blocks: 'EX-003.B and the launch' },
  { id: 'D-4', title: 'Name the product', status: 'Open', priority: 'Medium', blocks: 'Nothing yet; EX-0021 is not a row' },
]

// ---------- the reader ----------
let st = buildStatus(CONFIG, ROWS, DECISIONS, Date.parse('2026-01-04T12:00:00Z'))
is('items in their groups, in the file\'s order', st.groups.map((g) => [g.name, g.items.map((i) => i.id)]), [['Phase 1', ['EX-001', 'EX-002']], ['Phase 2', ['EX-003.A', 'EX-003.B']]])
is('what a status is worth, by its first words when it runs on', st.groups.flatMap((g) => g.items.map((i) => i.fraction)), [1, 0.5, 0.8, 0])
is('the columns of its board: the statuses in the project\'s order, and where each item is filed', [st.columns, st.groups.flatMap((g) => g.items.map((i) => i.column))], [['Not started', 'In build', 'Built', 'Done'], ['Done', 'In build', 'Built', 'Not started']])
is('what a change of status has to edit', [st.itemsFile, st.fields], ['plan/rows.json', { id: 'id', status: 'status' }])
is('a metric by weight: everything, and one phase', st.metrics.slice(0, 2).map((m) => [m.title, m.kind, m.done, m.total, m.percent, m.unit]), [['Everything', 'weight', 3.8, 10, 38, 'plan-weeks'], ['Phase 1', 'weight', 3, 4, 75, 'plan-weeks']])
is('a metric by count, over the items a field picks', [st.metrics[2].title, st.metrics[2].kind, st.metrics[2].done, st.metrics[2].total, st.metrics[2].percent, st.metrics[2].unit], ['Demo', 'count', 1.5, 2, 75, 'items'])
is('a metric by dates', [st.metrics[3].kind, st.metrics[3].done, st.metrics[3].total, st.metrics[3].percent], ['time', 3, 10, 30])
is('each group has its percentage', st.groups.map((g) => g.percent), [75, 13])
is('the decisions waiting, most pressing first', st.decisions.map((d) => [d.id, d.status, d.items]), [['D-3', 'Waiting', ['EX-003.B']], ['D-4', 'Open', []], ['D-2', 'Open', ['EX-002']]])
is('an item has the decisions that name it', st.groups.flatMap((g) => g.items.map((i) => i.decisions)), [[], ['D-2'], [], ['D-3']])
is('a decision: when it is needed, and what to do', [st.decisions[2].neededBy, st.decisions[2].detail, st.decisions[2].kind], ['Week 3', 'Read it', 'Approval'])
is('nothing is wrong with it', st.problems, [])

st = buildStatus({ items: { file: 'rows.json' } }, [{ id: 'a', status: 'Done' }, { id: 'b', status: 'started' }], undefined)
is('no scale: only done counts; no metrics: one, overall, by count', [st.metrics.map((m) => [m.title, m.kind, m.percent]), st.problems], [[['Overall', 'count', 50]], []])
st = buildStatus({ items: { file: 'rows.json' }, statuses: { done: 1 }, metrics: [{ title: 'None', where: { phase: 'x' } }, { title: 'When', start: '2026-02-01', end: '2026-01-01' }] }, [{ id: 'a', status: 'Odd' }], undefined)
is('what is wrong is said', st.problems, ['No worth is given for the status "Odd"; it counts as 0', 'The metric "None" matches no item', 'The metric "When" needs a start date and a later end date'])
is('two items with one id: said', buildStatus({ items: { file: 'rows.json' } }, [{ id: 'a', status: 'Done' }, { id: 'a', status: 'Done' }], undefined).problems, ['More than one item has the id a'])
is('no items: said too', buildStatus({ items: { file: 'rows.json' } }, { other: 1 }, undefined).problems, ['rows.json has no list of items'])

// ---------- the plan's calendar ----------
st = buildStatus({ ...CONFIG, timeline: { start: '2026-01-05', milestones: [{ title: 'Launch', week: 6 }, { title: 'Demo', date: '2026-01-23' }] }, decisions: { ...CONFIG.decisions, week: 'week' } }, ROWS, [{ id: 'D-5', title: 'Soon', status: 'Open', week: 3 }, { id: 'D-6', title: 'Whenever', status: 'Open', week: null }], 0)
is('a timeline: the day week 1 starts, a week of 7 days, milestones by date or by week, in order', st.timeline, { start: '2026-01-05', days: 7, milestones: [{ title: 'Demo', date: '2026-01-23' }, { title: 'Launch', date: '2026-02-15' }] })
is('a decision has the week it is needed by, when it gives one', st.decisions.map((d) => [d.id, d.week]), [['D-5', 3], ['D-6', null]])
is('no timeline asked for: none', buildStatus(CONFIG, ROWS, DECISIONS, 0).timeline, null)
st = buildStatus({ ...CONFIG, timeline: { start: 'next spring' } }, ROWS, DECISIONS, 0)
is('a timeline without a start day: said', [st.timeline, st.problems], [null, ['The timeline needs the day week 1 starts ("timeline": {"start": "2026-01-05"})']])
is('a milestone without a day: said', buildStatus({ ...CONFIG, timeline: { start: '2026-01-05', milestones: [{ title: 'Some day' }] } }, ROWS, DECISIONS, 0).problems, ['The milestone "Some day" needs a date ("2026-03-01") or a week'])

// ---------- moved by its criteria ----------
st = buildStatus({ ...CONFIG, advance: { criteria: 'built' } }, ROWS, DECISIONS, 0)
is('the status an item moves to when its criteria are done, as the project writes it', [st.advance, st.problems], [{ to: 'Built', worth: 0.8 }, []])
const parts = (s) => Object.fromEntries(s.groups.flatMap((g) => g.items.map((i) => [i.id, i])))
parts(st)['EX-001'].parts = { settled: 3, total: 3 }
parts(st)['EX-002'].parts = { settled: 4, total: 4 }
parts(st)['EX-003.B'].parts = { settled: 1, total: 2 }
advanceItems(st)
is('an item whose criteria are all done moves there; one further along, or part done, stays', st.groups.flatMap((g) => g.items.map((i) => [i.id, i.column, i.moved, i.fraction])), [['EX-001', 'Done', null, 1], ['EX-002', 'Built', 'In build', 0.8], ['EX-003.A', 'Built', null, 0.8], ['EX-003.B', 'Not started', null, 0]])
is('the percentages follow', [st.metrics.slice(0, 3).map((m) => [m.done, m.percent]), st.groups.map((g) => g.percent)], [[[4.4, 44], [3.6, 90], [1.8, 90]], [90, 13]])
is('a status the scale does not list: said, and nothing moves', [buildStatus({ ...CONFIG, advance: { criteria: 'Shipped' } }, ROWS, DECISIONS, 0).advance, buildStatus({ ...CONFIG, advance: { criteria: 'Shipped' } }, ROWS, DECISIONS, 0).problems], [null, ['"advance" names the status "Shipped", which "statuses" does not list']])
is('not asked for: nothing moves', buildStatus(CONFIG, ROWS, DECISIONS, 0).advance, null)

// ---------- items from a Markdown table ----------
const DOC = '# Plan\n\n| Not | This |\n| --- | --- |\n| a | b |\n\n## Feature registry\n\nSome words.\n\n| Id | Feature | Phase | Status |\n| --- | --- | --- | --- |\n| EX-001 | Example limits | 1 | Done |\n| `EX-002` | A \\| B | 2 | In build (week 3) |\n| EX-003 | Later | Later | Draft |\n\nAfter.\n\n| Id | X |\n| --- | --- |\n| no | no |\n'
const table = parseTable(DOC, 'feature registry')
is('a table under a heading: its rows, by the heading row\'s names', table, [{ Id: 'EX-001', Feature: 'Example limits', Phase: '1', Status: 'Done' }, { Id: 'EX-002', Feature: 'A | B', Phase: '2', Status: 'In build (week 3)' }, { Id: 'EX-003', Feature: 'Later', Phase: 'Later', Status: 'Draft' }])
is('no heading asked for: the first table', parseTable(DOC).length, 1)
is('no such heading: nothing', parseTable(DOC, 'nowhere'), [])
st = buildStatus({ items: { file: 'plan.md', title: 'Feature', group: 'Phase', groups: { Later: 'Some day', 2: 'Phase 2' } }, statuses: { Draft: 0, 'In build': 0.5, Done: 1 }, metrics: [{ title: 'Built' }, { title: 'Criteria', by: 'criteria' }] }, table, undefined)
is('a table\'s columns are found whatever their case; groups are named and ordered as the project says', st.groups.map((g) => [g.name, g.percent, g.items.map((i) => [i.id, i.title, i.group])]), [['Phase 2', 50, [['EX-002', 'A | B', 'Phase 2']]], ['Some day', 0, [['EX-003', 'Later', 'Some day']]], ['1', 100, [['EX-001', 'Example limits', '1']]]])
is('groups as a list of pairs keep their order', buildStatus({ items: { file: 'plan.md', group: 'Phase', groups: [['2', 'Two'], ['1', 'One']] } }, table, undefined).groups.map((g) => g.name), ['Two', 'One', 'Later'])
is('a metric by criteria waits for the specs', [st.metrics[1].kind, st.metrics[1].of, st.metrics[1].total], ['parts', ['EX-001', 'EX-002', 'EX-003'], 0])

// ---------- a repository ----------
const base = realpathSync(mkdtempSync(join(tmpdir(), 'central-workmap-')))
const root = join(base, 'example-project')
const worktree = join(base, 'example-project-tidy')
const second = join(base, 'example-project-sign-in')
mkdirSync(root, { recursive: true })
git(root, 'init', '-q', '-b', 'main')
const spec = (id, title, items) => `# ${id} ${title}\n\nStatus: In build\n\n## Acceptance criteria\n\n${items.map((t, i) => `${i + 1}. **${t}.**`).join('\n')}\n`
put(root, 'specs/EX-003.md', spec('EX-003', 'Example sign-in', ['One', 'Two']))
put(root, 'README.md', '# Example\n')
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'Start')
let map = await buildWorkMap(root)
is('no status file: no status', map.status, null)

put(root, '.central/status.json', JSON.stringify(CONFIG))
map = await buildWorkMap(root)
is('a status file whose items file is missing says so', [map.status.groups.length, map.status.problems], [0, ['plan/rows.json is not in the project', 'plan/decisions.json is not in the project']])
put(root, 'plan/rows.json', JSON.stringify(ROWS))
put(root, 'plan/decisions.json', JSON.stringify(DECISIONS))
map = await buildWorkMap(root)
is('read from the working tree until it is committed', [map.status.title, map.status.groups.length, map.status.decisions.length, map.status.problems], ['Delivery', 2, 3, []])
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'The status and its rows')
put(root, 'plan/rows.json', '{ not json')
map = await buildWorkMap(root)
is('once committed, the default branch\'s copy is the one read', [map.status.groups.length, map.status.problems], [2, []])
git(root, 'checkout', '-q', '--', 'plan/rows.json')
is('an item built from a spec knows it, and how far its criteria are', map.status.groups[1].items.map((i) => [i.id, i.plan, i.parts]), [['EX-003.A', 'specs/EX-003.md', { settled: 0, total: 2 }], ['EX-003.B', 'specs/EX-003.md', { settled: 0, total: 2 }]])

git(root, 'worktree', 'add', '-q', '-b', 'tidy/ex-002-sweep', worktree)
git(root, 'worktree', 'add', '-q', '-b', 'ex-003-sign-in', second)
const sessions = [
  session('on-tidy', worktree, transcript(base, 'on-tidy', asks('tidy up'))),
  session('on-sign-in', second, transcript(base, 'on-sign-in', asks('build sign-in'))),
  session('elsewhere', root, transcript(base, 'elsewhere', asks('look around'))),
]
for (let i = 0; i < 100; i++) {
  map = await buildWorkMap(root, { sessions })
  if (!map.pending) break
  await new Promise((r) => setTimeout(r, 50))
}
const on = Object.fromEntries(map.status.groups.flatMap((g) => g.items.map((i) => [i.id, i.sessions])))
is('a session is on the item its branch names', on['EX-002'], ['on-tidy'])
is('a session on a spec is on the first of its items not yet finished', [on['EX-003.A'], on['EX-003.B']], [['on-sign-in'], []])
is('a session nothing ties to an item is on none', on['EX-001'], [])

// A Markdown table as the items, and a metric by criteria.
put(root, 'plan.md', '# Plan\n\n## Registry\n\n| Id | Feature | Status |\n| --- | --- | --- |\n| EX-003 | Example sign-in | In build |\n')
put(root, '.central/status.json', JSON.stringify({ items: { file: 'plan.md', table: 'registry', title: 'Feature' }, statuses: { 'In build': 0.5 }, metrics: [{ title: 'Criteria', by: 'criteria' }] }))
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'The items are a table')
map = await buildWorkMap(root, { sessions })
is('items from a table; a metric by criteria counts the spec\'s', [map.status.groups[0].items.map((i) => [i.id, i.title, i.sessions]), map.status.metrics.map((m) => [m.kind, m.done, m.total, m.unit])], [[['EX-003', 'Example sign-in', ['on-sign-in']]], [['parts', 0, 2, 'criteria']]])

put(root, '.central/status.json', '{ "items": ')
map = await buildWorkMap(root)
is('a status file that is not JSON: the committed one still stands', map.status.problems, [])

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
