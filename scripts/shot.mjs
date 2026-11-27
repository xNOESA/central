// Dev helper: screenshot Central views with the installed Chrome.
// usage: node scripts/shot.mjs <outdir> [--dark] [--base http://127.0.0.1:5199] route1 route2 ...
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

const args = process.argv.slice(2)
const out = args.shift()
let base = 'http://127.0.0.1:5199'
let dark = false
let width = 1440, height = 900
const routes = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dark') dark = true
  else if (args[i] === '--base') base = args[++i]
  else if (args[i] === '--size') [width, height] = args[++i].split('x').map(Number)
  else routes.push(args[i])
}
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check'],
})
const page = await browser.newPage()
await page.setViewport({ width, height, deviceScaleFactor: 2 })
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }])
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await page.goto(`${base}/auth?t=${token}`, { waitUntil: 'networkidle2' })
await page.evaluate((d) => { try { localStorage.setItem('central.theme', d ? 'dark' : 'light') } catch {} }, dark)
for (const r of routes) {
  await page.goto(`${base}/#${r}`, { waitUntil: 'networkidle2' })
  await page.reload({ waitUntil: 'networkidle2' })
  await new Promise((res) => setTimeout(res, 2500))
  const name = (r.replace(/[^a-z0-9]+/gi, '_') || 'root') + (dark ? '-dark' : '') + '.png'
  await page.screenshot({ path: join(out, name) })
  console.log('shot', name)
}
if (errors.length) console.log('PAGE ERRORS:\n' + [...new Set(errors)].join('\n'))
await browser.close()
