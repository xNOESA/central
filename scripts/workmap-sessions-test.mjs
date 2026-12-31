// Checks what the work map reads from a session's transcript: the plan
// files its tool calls named and the files it edited, read once and then
// only as far as the transcript has grown.
// usage: node scripts/workmap-sessions-test.mjs
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as reader from '../server/workmap-sessions.ts'

const { factsReady, sessionFacts } = reader
const dir = mkdtempSync(join(tmpdir(), 'central-workmap-sessions-'))
let files = 0
let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)?.slice(0, 300)}, want ${JSON.stringify(want)}`}`)
}
const line = (r) => JSON.stringify({ timestamp: '2026-01-01T10:00:00Z', gitBranch: 'main', cwd: '/x', ...r }) + '\n'
const uses = (name, input, extra = {}) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', id: 't', name, input }] }, ...extra })
const result = (text) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: text }] } })
const human = (text) => line({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } })
const file = (text) => {
  const p = join(dir, `${++files}.jsonl`)
  writeFileSync(p, text)
  return p
}
const facts = async (p) => {
  await factsReady(p)
  return sessionFacts(p)
}
const PLAN = 'docs/superpowers/plans/2026-01-01-example.md'

let p = file(
  uses('Read', { file_path: `/x/${PLAN}` }, { timestamp: '2026-01-01T10:00:00Z' }) +
    result(`the plan says docs/superpowers/plans/2026-01-01-quoted.md and "tool_use"`) +
    human('please follow docs/superpowers/plans/2026-01-01-asked.md') +
    uses('Bash', { command: `grep -n Task ${PLAN} docs/superpowers/plans/2026-01-02-other.md` }, { timestamp: '2026-01-01T10:05:00Z' }) +
    uses('Edit', { file_path: '/x/server/a.ts', old_string: 'a', new_string: 'b' }, { timestamp: '2026-01-01T10:06:00Z' }) +
    uses('Write', { file_path: '/x/server/b.ts', content: 'b' }, { timestamp: '2026-01-01T10:07:00Z' }) +
    uses('NotebookEdit', { notebook_path: '/x/n.ipynb' }, { timestamp: '2026-01-01T10:08:00Z', isSidechain: true }) +
    uses('Edit', { file_path: '/x/server/a.ts' }, { timestamp: '2026-01-01T10:09:00Z', gitBranch: 'feature-x', cwd: '/x/wt' }) +
    uses('Read', { file_path: '/x/server/c.ts' }, { gitBranch: 'feature-x', cwd: '/x/wt' }) +
    uses('Edit', { file_path: 'relative.ts' }, { gitBranch: 'feature-x', cwd: '/x/wt' }) +
    line({ type: 'system', gitBranch: undefined, cwd: undefined }),
)
is('the first call does not wait', sessionFacts(p).pending, true)
let f = await facts(p)
is('read', f.pending, false)
is('plans named in tool calls, the one named last first', f.plans.map((x) => [x.file, x.count]), [['docs/superpowers/plans/2026-01-02-other.md', 1], [PLAN, 2]])
is('when it was last named', f.plans[1].lastAt, '2026-01-01T10:05:00Z')
is('edits, newest first, each file once', f.edits.map((e) => [e.path, e.at]), [['/x/server/a.ts', '2026-01-01T10:09:00Z'], ['/x/n.ipynb', '2026-01-01T10:08:00Z'], ['/x/server/b.ts', '2026-01-01T10:07:00Z']])
is('the newest branch and folder', [f.branch, f.cwd], ['feature-x', '/x/wt'])
is('its latest tool calls, newest first', [f.recent.length, f.recent[0], f.recent[1]], [8, '{"file_path":"relative.ts"}', '{"file_path":"/x/server/c.ts"}'])

// Only what was added is read again.
let before = reader.linesParsed
is('asked again, nothing is parsed', [(await facts(p)).edits.length, reader.linesParsed - before], [3, 0])
appendFileSync(p, uses('Write', { file_path: '/x/server/d.ts' }, { timestamp: '2026-01-01T11:00:00Z' }) + human('thanks'))
f = await facts(p)
is('after two more lines: the edit, and the last line for its branch', [f.edits[0].path, f.edits.length, reader.linesParsed - before], ['/x/server/d.ts', 4, 2])
is('the branch of the newest record', f.branch, 'main')

// A line still being written.
const whole = uses('Edit', { file_path: '/x/late.ts' }, { timestamp: '2026-01-01T12:00:00Z' })
appendFileSync(p, whole.slice(0, 40))
is('half a line is left alone', (await facts(p)).edits[0].path, '/x/server/d.ts')
appendFileSync(p, whole.slice(40))
is('and read once it is whole', (await facts(p)).edits[0].path, '/x/late.ts')

// Written anew, smaller.
writeFileSync(p, uses('Edit', { file_path: '/x/fresh.ts' }))
f = await facts(p)
is('a transcript written anew starts over', f.edits.map((e) => e.path), ['/x/fresh.ts'])

is('no transcript', sessionFacts(''), { plans: [], edits: [], branch: '', cwd: '', recent: [], pending: false })
is('a transcript that is not there', sessionFacts(join(dir, 'gone.jsonl')).edits, [])
is('not a transcript', sessionFacts(join(dir, 'notes.txt')).pending, false)
is('lines that are not JSON', (await facts(file('{"type":"tool_use" broken\n' + uses('Edit', { file_path: '/x/ok.ts' })))).edits.map((e) => e.path), ['/x/ok.ts'])
is('an empty transcript', await facts(file('')), { plans: [], edits: [], branch: '', cwd: '', recent: [], pending: false })

// More edits than are kept.
let many = ''
for (let i = 0; i < 320; i++) many += uses('Edit', { file_path: `/x/f${i}.ts` })
f = await facts(file(many))
is('the newest 300 edits are kept', [f.edits.length, f.edits[0].path, f.edits[299].path], [300, '/x/f319.ts', '/x/f20.ts'])
is('and the latest 40 tool calls', [f.recent.length, f.recent[0], f.recent[39]], [40, '{"file_path":"/x/f319.ts"}', '{"file_path":"/x/f280.ts"}'])
is('a long tool call is cut', (await facts(file(uses('Write', { file_path: '/x/long.ts', content: 'y'.repeat(9000) })))).recent[0].length, 4000)

// A long transcript: answers at once, complete when read.
const big = join(dir, 'big.jsonl')
const filler = result('x'.repeat(1024 * 1024))
writeFileSync(big, uses('Read', { file_path: `/x/${PLAN}` }))
for (let i = 0; i < 50; i++) appendFileSync(big, filler + (i === 25 ? uses('Edit', { file_path: '/x/middle.ts' }) : ''))
appendFileSync(big, uses('Edit', { file_path: '/x/end.ts' }, { gitBranch: 'long' }))
before = reader.linesParsed
const started = Date.now()
const first = sessionFacts(big)
is('50 MB: the first call returns at once', [first.pending, Date.now() - started < 50], [true, true])
f = await facts(big)
is('50 MB: complete once read', [f.pending, f.plans.map((x) => x.file), f.edits.map((e) => e.path), f.branch], [false, [PLAN], ['/x/end.ts', '/x/middle.ts'], 'long'])
is('50 MB: only the lines with tool calls are parsed', reader.linesParsed - before, 3)
console.log(`      read in ${Date.now() - started} ms`)

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
