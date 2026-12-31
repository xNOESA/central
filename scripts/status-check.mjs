// Checks a project's status files as Central reads them, and prints what
// the Overview would show: docs/project-status.md is the format.
// usage: node scripts/status-check.mjs <project folder>
// Exits 1 when there is no status file or something is wrong with it.
import { resolve } from 'node:path'
import { defaultBranch } from '../server/workmap-git.ts'
import { STATUS_FILE, readStatus } from '../server/workmap-status.ts'

const root = resolve(process.argv[2] || '.')
const base = await defaultBranch(root)
const status = await readStatus(root, base)
if (!status) {
  console.log(`${root} has no ${STATUS_FILE}${base ? `, on ${base} or in the working tree` : ''}`)
  process.exit(1)
}
const items = status.groups.flatMap((g) => g.items)
console.log(`${status.title}: ${items.length} items in ${status.groups.length} groups, ${status.decisions.length} decisions waiting\n`)
for (const m of status.metrics) console.log(`  ${String(m.percent).padStart(3)}%  ${m.title}  (${m.kind === 'time' ? `day ${m.done} of ${m.total}` : `${m.done} of ${m.total} ${m.unit}`})`)
console.log()
for (const g of status.groups) {
  const by = new Map()
  for (const i of g.items) by.set(i.status, (by.get(i.status) || 0) + 1)
  console.log(`  ${String(g.percent).padStart(3)}%  ${g.name || '(no group)'}: ${[...by].map(([s, n]) => `${n} ${s || '(no status)'}`).join(', ')}`)
}
if (status.timeline) console.log(`\n  Timeline: week 1 starts ${status.timeline.start}, ${status.timeline.milestones.length} milestones; ${status.decisions.filter((d) => d.week !== null).length} waiting decisions give a week`)
const loose = status.decisions.filter((d) => !d.items.length).length
if (status.decisions.length) console.log(`\n  ${status.decisions.length - loose} of ${status.decisions.length} waiting decisions name an item`)
if (status.problems.length) {
  console.log('\nProblems:')
  for (const p of status.problems) console.log('  ' + p)
  process.exit(1)
}
console.log('\nNothing is wrong with it.')
