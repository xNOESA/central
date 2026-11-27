// Regression check for Central's request authentication. Run against a live
// server: node scripts/security-check.mjs [port]
// Every "blocked" case must fail and every "allowed" case must pass.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import WebSocket from 'ws'

const port = Number(process.argv[2] || process.env.CENTRAL_PORT || 7477)
const T = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const base = `http://127.0.0.1:${port}`
const own = base
const evil = 'http://127.0.0.1:9999'
let failures = 0
const created = []

async function http(path, { method = 'GET', headers = {}, body } = {}) {
  const r = await fetch(base + path, { method, headers, body, redirect: 'manual' })
  const text = await r.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  if (json?.id && path.toLowerCase().includes('terminals') && method === 'POST') created.push(json.id)
  return { status: r.status, json, text }
}

function expect(name, ok) {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}`)
  if (!ok) failures++
}

const cookie = `central_token=${T}`
const jsonBody = JSON.stringify({ title: 'security-check', commandLine: 'true' })

// Blocked: no token, any casing or encoding of /api.
for (const p of ['/API/terminals', '/Api/terminals', '/%61pi/terminals', '/api/terminals']) {
  const r = await http(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: jsonBody })
  expect(`blocked: POST ${p} without token (got ${r.status})`, r.status === 401 || r.status === 404)
}
for (const p of ['/API/system', '/Api/status', '/%61pi/system']) {
  const r = await http(p)
  expect(`blocked: GET ${p} without token returns no data (got ${r.status})`, !r.json || r.json.error === 'locked')
}
// Blocked: cookie from another local origin, or with no origin on an unsafe request.
{
  const r = await http('/api/terminals', { method: 'POST', headers: { Cookie: cookie, Origin: evil, 'Content-Type': 'text/plain' }, body: 'x' })
  expect(`blocked: cross-port POST with cookie (got ${r.status})`, r.status === 401)
}
{
  const r = await http('/api/terminals', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: jsonBody })
  expect(`blocked: cookie POST without Origin (got ${r.status})`, r.status === 401)
}
{
  const r = await http('/api/workflows/claude-doctor/run', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'text/plain' }, body: '' })
  expect(`blocked: remote-site workflow run (got ${r.status})`, r.status === 401)
}
{
  // fetch() ignores a custom Host header, so use a raw request (DNS rebinding case).
  const status = await new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path: '/api/status', headers: { 'x-central-token': T, Host: 'evil.com' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', () => resolve(0))
    req.end()
  })
  expect(`blocked: foreign Host (got ${status})`, status === 421)
}

function wsTry(headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers })
    ws.on('open', () => {
      ws.close()
      resolve(true)
    })
    ws.on('error', () => resolve(false))
  })
}
expect('blocked: WebSocket from another local port', !(await wsTry({ Cookie: cookie, Origin: evil })))
expect('blocked: WebSocket with cookie but no Origin', !(await wsTry({ Cookie: cookie })))
expect('blocked: WebSocket without token', !(await wsTry({ Origin: own })))

// Allowed: Central's own page, and header-token clients like the launcher.
{
  const r = await http('/api/terminals', { method: 'POST', headers: { Cookie: cookie, Origin: own, 'Content-Type': 'application/json' }, body: jsonBody })
  expect(`allowed: own-origin POST with cookie (got ${r.status})`, r.status === 200)
}
{
  const r = await http('/api/status', { headers: { 'x-central-token': T } })
  expect(`allowed: header token without Origin (got ${r.status})`, r.status === 200 && Array.isArray(r.json?.sessions))
}
expect('allowed: WebSocket from own origin with cookie', await wsTry({ Cookie: cookie, Origin: own }))
{
  const r = await http('/today')
  expect(`allowed: page load without token (got ${r.status})`, r.status === 200)
}

for (const id of created) await http(`/api/terminals/${id}`, { method: 'DELETE', headers: { 'x-central-token': T } })
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
