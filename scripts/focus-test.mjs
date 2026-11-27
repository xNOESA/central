// Regression: typing in the New session dialog must keep focus in that field.
// usage: node scripts/focus-test.mjs   (BASE=http://127.0.0.1:5199 for dev)
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

const base = process.env.BASE || 'http://127.0.0.1:7477'
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
await page.goto(`${base}/auth?t=${token}&next=%23/today`, { waitUntil: 'networkidle2' })
await new Promise((r) => setTimeout(r, 1000))
const [btn] = await page.$$('xpath/.//button[contains(., "New session")]')
await btn.click()
await new Promise((r) => setTimeout(r, 800))
let ok = true
const fields = [
  ['Name', 'input.input:not(.mono)'],
  ['First message', 'textarea'],
  ['Claude flags', 'input.mono'],
]
for (const [label, sel] of fields) {
  await page.click(`.modal ${sel}`)
  await page.keyboard.type('hello world', { delay: 15 })
  const r = await page.evaluate((s) => {
    const el = document.querySelector(`.modal ${s}`)
    return { value: el.value, focused: document.activeElement === el }
  }, sel)
  const pass = r.value === 'hello world' && r.focused
  ok &&= pass
  console.log(`${pass ? 'ok  ' : 'FAIL'}  ${label}: value=${JSON.stringify(r.value)} focused=${r.focused}`)
}
await browser.close()
process.exit(ok ? 0 : 1)
