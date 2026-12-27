// Checks a project's own status: the items it lists, what each status is
// worth, its percentages, the decisions waiting, and the sessions on its
// items. Everything is made up.
// usage: node scripts/workmap-status-test.mjs
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWorkMap } from '../server/workmap.ts'
import { buildStatus } from '../server/workmap-status.ts'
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

put(root, '.central/status.json', '{ "items": ')
map = await buildWorkMap(root)
is('a status file that is not JSON: the committed one still stands', map.status.problems, [])

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
