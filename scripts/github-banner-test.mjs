// Checks the "Sign in to GitHub" banner end to end. Run it against a preview
// instance whose gh is the stand-in below, never the live server:
//   node scripts/github-banner-test.mjs --fake <dir>   # writes <dir>/gh, prints how to start the preview
//   BASE=http://127.0.0.1:5199 FAKE_DIR=<dir> node scripts/github-banner-test.mjs
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

if (process.argv[2] === '--fake') {
  const dir = process.argv[3]
  // auth status prints $dir/status.json; auth login waits as the real one does.
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh\nif [ "$2" = login ]; then echo "! First copy your one-time code: 1234-ABCD"; sleep 600; exit 0; fi\ncat "${dir}/status.json"\n`,
  )
  chmodSync(join(dir, 'gh'), 0o755)
  console.log(`start the preview with CENTRAL_GH_BIN=${join(dir, 'gh')}`)
  process.exit(0)
}

const dir = process.env.FAKE_DIR
const base = process.env.BASE || 'http://127.0.0.1:5199'
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const me = { active: true, host: 'github.com', login: 'octocat', tokenSource: 'keyring' }
const say = (account) => writeFileSync(join(dir, 'status.json'), JSON.stringify({ hosts: { 'github.com': [{ ...me, ...account }] } }))

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900 })
page.on('pageerror', (e) => console.log('pageerror:', String(e)))
await page.goto(`${base}/auth?t=${token}&next=%23/today`, { waitUntil: 'networkidle2' })
const check = () => page.evaluate(() => fetch('/api/github/check', { method: 'POST' }).then((r) => r.json()))
const banner = () => page.evaluate(() => document.querySelector('.gh-banner')?.textContent?.replace(/\s+/g, ' ').trim() || '')

say({ state: 'error', error: 'non-200 OK status code: 401 Unauthorized body: "Bad credentials"' })
await check()
await wait(1500)
is('a refused sign-in shows the banner', (await banner()).includes("GitHub refused Central's saved sign-in"), true)
is('with a button to sign in', await page.evaluate(() => document.querySelector('.gh-banner button')?.textContent?.trim()), 'Sign in to GitHub')

await page.click('.gh-banner button')
await wait(1500)
const first = await page.evaluate(() => location.hash)
is('the button opens a terminal', /^#\/terminals\/t\d+-/.test(first), true)
const id = first.split('/').pop()
const title = await page.evaluate((id) => fetch('/api/terminals').then((r) => r.json()).then((ts) => ts.find((t) => t.id === id)?.title), id)
is('named for what it does', title, 'Sign in to GitHub')
await page.evaluate(() => (location.hash = '#/today'))
await wait(500)
await page.click('.gh-banner button')
await wait(1500)
is('a second click goes to the same terminal', await page.evaluate(() => location.hash), first)

// Signed in: when the sign-in terminal ends, Central checks again by itself.
say({ state: 'success' })
await page.evaluate((id) => fetch(`/api/terminals/${id}`, { method: 'DELETE' }), id)
await wait(2000)
is('signed in again: no banner', await banner(), '')

say({ state: 'timeout' })
await check()
await wait(1500)
is('a timeout shows no banner', await banner(), '')

await browser.close()
console.log(failures ? `${failures} failed` : 'all ok')
process.exit(failures ? 1 : 0)
