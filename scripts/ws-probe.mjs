// Dev helper: attach to the newest terminal over the WebSocket and print its scrollback.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const port = process.env.CENTRAL_PORT || 7477
const terms = await (await fetch(`http://127.0.0.1:${port}/api/terminals`, { headers: { 'x-central-token': token } })).json()
console.log('terminals:', terms.map((t) => `${t.id} ${t.title} exited=${JSON.stringify(t.exited)}`))
const t = terms.at(-1)
if (!t) process.exit(0)
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'x-central-token': token } })
ws.on('open', () => {
  ws.send(JSON.stringify({ t: 'term.attach', id: t.id }))
  if (process.argv.length > 2) ws.send(JSON.stringify({ t: 'term.in', id: t.id, d: process.argv[2] + '\r' }))
})
ws.on('message', (m) => {
  const msg = JSON.parse(String(m))
  if (msg.t === 'term.replay') console.log('REPLAY', JSON.stringify(msg.d.slice(-600)))
  if (msg.t === 'term.out') console.log('OUT', JSON.stringify(msg.d.slice(0, 300)))
})
setTimeout(() => process.exit(0), 2500)
