// Checks what gets pinned above a session's terminal: the last message a
// person sent, wherever it is in the transcript, and nothing else.
// usage: node scripts/last-prompt-test.mjs
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lastPrompt } from '../server/last-prompt.ts'

const dir = mkdtempSync(join(tmpdir(), 'central-last-prompt-'))
let files = 0
let failures = 0
const line = (r) => JSON.stringify({ timestamp: '2026-12-17T10:00:00Z', ...r }) + '\n'
const human = (content, extra = {}) => line({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content }, ...extra })
const tool = (text) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: text }] } })
const says = (text) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
const file = (text) => {
  const p = join(dir, `${++files}.jsonl`)
  writeFileSync(p, text)
  return p
}
const is = (label, got, want) => {
  const ok = got === want
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)?.slice(0, 120)}, want ${JSON.stringify(want)}`}`)
}
const text = (p) => lastPrompt(p)?.text

is('the last of two', text(file(human('first') + says('ok') + human('second') + says('done'))), 'second')
is('text in parts, with an image', text(file(human([{ type: 'text', text: 'look' }, { type: 'image' }]))), 'look\n[image]')
is('a tool result that quotes a message', text(file(human('real') + tool(human('quoted')))), 'real')
is(
  'agent reports, notifications and notes',
  text(
    file(
      human('real') +
        line({ type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>"human"' } }) +
        line({ type: 'user', origin: { kind: 'peer' }, message: { content: 'agent says "human"' } }) +
        human('a note', { isMeta: true }) +
        human('in a subagent', { isSidechain: true }),
    ),
  ),
  'real',
)
is('reminders removed', text(file(human('do it<system-reminder>\nnot this\n</system-reminder>'))), 'do it')
is('a slash command as typed', text(file(human('<command-message>loop</command-message>\n<command-name>/loop</command-name>\n<command-args>5m check</command-args>'))), '/loop 5m check')
is(
  'sent while Claude was working',
  text(file(human('first') + line({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'also this' } }))),
  'also this',
)
is('Codex, newer log', text(file(line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'codex' }] } } }))), 'codex')
is('Codex, older log', text(file(line({ type: 'event_msg', payload: { type: 'user_message', message: 'codex old' } }))), 'codex old')
is('nobody has written yet', text(file(says('hello'))), undefined)
is('no such file', text(join(dir, 'missing.jsonl')), undefined)

// Far from the end, with lines longer than one read.
const far = file(human('far back, ünïcode ✓') + tool('y'.repeat(2_500_000)) + says('z'.repeat(1_100_000)).repeat(3))
is('megabytes back', text(far), 'far back, ünïcode ✓')

// Followed as it grows.
const p = file(human('one') + says('…'))
is('before it grows', text(p), 'one')
appendFileSync(p, says('more'))
is('grown without a new message', text(p), 'one')
const next = human('two')
appendFileSync(p, next.slice(0, 40))
is('a line half written', text(p), 'one')
appendFileSync(p, next.slice(40))
is('then finished', text(p), 'two')
writeFileSync(p, human('new'))
is('written anew, shorter', text(p), 'new')

console.log(failures ? `${failures} failed` : 'all ok')
process.exit(failures ? 1 : 0)
