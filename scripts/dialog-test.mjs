// Dev helper: screenshot the New session dialog and the account switch dialog.
// usage: node scripts/dialog-test.mjs <outdir> [base]
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

const out = process.argv[2]
const base = process.argv[3] || 'http://127.0.0.1:7477'
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
await page.goto(`${base}/auth?t=${token}&next=%23/today`, { waitUntil: 'networkidle2' })
await page.evaluate(() => localStorage.setItem('central.theme', 'light'))
await page.reload({ waitUntil: 'networkidle2' })
await wait(1500)
const [btn] = await page.$$('xpath/.//button[contains(., "New session")]')
await btn.click()
await wait(1500)
await page.screenshot({ path: join(out, 'dialog-new-session.png') })
await page.keyboard.press('Escape')
// Session detail → Move to another account.
const status = await page.evaluate(async () => (await fetch('/api/status')).json())
const s = status.sessions.find((x) => x.running && x.managed && x.profile === 'ultra') || status.sessions.find((x) => x.running && x.managed)
if (s) {
  await page.goto(`${base}/#/sessions/${s.id}`, { waitUntil: 'networkidle2' })
  await wait(1500)
  const [mv] = await page.$$('xpath/.//button[contains(., "Move to another account")]')
  await mv.click()
  await wait(800)
  await page.screenshot({ path: join(out, 'dialog-switch.png') })
}
console.log(errors.length ? 'ERRORS ' + errors.join('\n') : 'no page errors')
await browser.close()
