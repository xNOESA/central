// Prints a project's work map as text, to compare with what you know of the
// project. It reads the project directly, so no server needs to be running.
// usage: node scripts/workmap-print.mjs <project folder>
import { resolve } from 'node:path'
import { buildWorkMap } from '../server/workmap.ts'

const root = resolve(process.argv[2] || '.')
const started = Date.now()
const map = await buildWorkMap(root)
const MARK = { done: '[done]      ', in_progress: '[in progress]', looks_done: '[looks done]', partly: '[partly]    ', untouched: '[ ]         ' }

console.log(`${root}\n`)
if (!map.plans.length) console.log('No plan files.\n')
for (const p of map.plans) {
  const done = p.tasks.filter((t) => t.state === 'done' || t.state === 'looks_done').length
  console.log(`${p.active ? '●' : '○'} ${p.title}  (${p.file.split('/').pop()}; ${done} of ${p.tasks.length} done or looking done${p.where.length > 1 ? `; in ${p.where.length} checkouts` : ''})`)
  for (const t of p.tasks) {
    console.log(`    ${MARK[t.state]} Task ${t.id}: ${t.title}`)
    for (const e of t.evidence) console.log(`                   · ${e.text}`)
  }
  console.log('')
}
console.log(`Read in ${Date.now() - started} ms.`)
