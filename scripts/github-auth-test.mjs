// Checks how Central judges the GitHub sign-in: only GitHub refusing the
// token counts as signed out; no network, a timeout or odd output does not.
// usage: node scripts/github-auth-test.mjs
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'central-gh-auth-'))
// A stand-in for gh: prints whatever $FAKE_GH_OUT holds and counts its runs.
const fake = join(dir, 'gh')
// It reads its answer before the pause, as gh reads the token before asking GitHub.
writeFileSync(fake, `#!/bin/sh\necho run >> "${dir}/runs"\nout=$(cat "$FAKE_GH_OUT")\nsleep 0.3\nprintf '%s\\n' "$out"\n`)
chmodSync(fake, 0o755)
process.env.CENTRAL_GH_BIN = fake
process.env.CENTRAL_HOME = dir
const { checkGitHub, judgeAuth, recheckGitHub } = await import('../server/github-auth.ts')

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const hosts = (...accounts) => JSON.stringify({ hosts: { 'github.com': accounts } })
const me = { active: true, host: 'github.com', login: 'octocat', tokenSource: 'keyring' }
const refused = 'non-200 OK status code: 401 Unauthorized body: "{\\"message\\": \\"Bad credentials\\"}"'
const judged = (out) => {
  const j = judgeAuth(0, out)
  return [j.state, j.login]
}

is('signed in', judged(hosts({ ...me, state: 'success' })), ['ok', 'octocat'])
is('GitHub refused the token', judged(hosts({ ...me, state: 'error', error: refused })), ['error', 'octocat'])
is('the reason is said', /401|no longer/i.test(judgeAuth(0, hosts({ ...me, state: 'error', error: refused })).detail), true)
is('no network is not a sign-out', judged(hosts({ ...me, state: 'error', error: 'dial tcp: lookup api.github.com: no such host' })), ['unknown', 'octocat'])
is('a timeout is not a sign-out', judged(hosts({ ...me, state: 'timeout' })), ['unknown', 'octocat'])
is('only the active account counts', judged(hosts({ ...me, state: 'success' }, { ...me, login: 'other', active: false, state: 'error', error: refused })), ['ok', 'octocat'])
is('output that is not JSON', judged('panic: something'), ['unknown', ''])
is('nobody signed in', judged(JSON.stringify({ hosts: {} })), ['error', ''])

// Through gh itself.
const out = join(dir, 'out.json')
process.env.FAKE_GH_OUT = out
writeFileSync(out, hosts({ ...me, state: 'error', error: refused }))
const [a, b] = await Promise.all([checkGitHub(), checkGitHub()])
is('checked with gh', a.state, 'error')
is('two checks at once run gh once', [b === a, readFileSync(join(dir, 'runs'), 'utf8').trim().split('\n').length], [true, 1])
is('when it was checked', typeof a.checkedAt, 'number')
writeFileSync(out, hosts({ ...me, state: 'success' }))
is('checked again', (await checkGitHub()).state, 'ok')

// Signed in while a check that read the old token is still running: the
// check after the sign-in must not be that one.
writeFileSync(out, hosts({ ...me, state: 'error', error: refused }))
const stale = checkGitHub()
await new Promise((r) => setTimeout(r, 150))
writeFileSync(out, hosts({ ...me, state: 'success' }))
const after = recheckGitHub()
is('the check in flight read the old sign-in', (await stale).state, 'error')
is('the check after signing in reads the new one', (await after).state, 'ok')

// No gh at all: a process of its own, since the path is read at start.
const missing = execFileSync(
  process.execPath,
  ['--input-type=module', '-e', "const m = await import('./server/github-auth.ts'); console.log((await m.checkGitHub()).state)"],
  { env: { ...process.env, CENTRAL_GH_BIN: join(dir, 'no-such-gh') }, encoding: 'utf8' },
).trim()
is('gh not installed', missing, 'missing')

console.log(failures ? `${failures} failed` : 'all ok')
process.exit(failures ? 1 : 0)
