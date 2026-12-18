// Regression: a terminal running an inline TUI must stay coherent through
// pane focus changes, leaving and returning to Terminals, a reload and a
// window resize. Run it against a preview instance, never the live server.
// usage: BASE=http://127.0.0.1:5199 node scripts/term-garble-test.mjs [screenshot.png]
// LAYOUT=1|2|4 picks the panes; SIM_FR, SIM_IDLE, SIM_BULK and SIM_CLEAR shape
// what the terminals run (scripts/tui-sim.mjs). The case that used to fail:
//   LAYOUT=1 SIM_FR=30 SIM_IDLE=1
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const sim = fileURLToPath(new URL('./tui-sim.mjs', import.meta.url))
const shot = process.argv[2]
const layout = Number(process.env.LAYOUT || 2)
const fr = Number(process.env.SIM_FR || 5)
const simEnv = ['SIM_FR', 'SIM_CLEAR', 'SIM_BULK', 'SIM_MS', 'SIM_IDLE'].filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]} `).join('')
const base = process.env.BASE || 'http://127.0.0.1:5199'
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900 })
page.on('pageerror', (e) => console.log('pageerror:', String(e)))
await page.goto(`${base}/auth?t=${token}&next=%23/today`, { waitUntil: 'networkidle2' })
await page.evaluate((layout) => {
  localStorage.setItem('central.term.layout', String(layout))
  localStorage.setItem('central.term.panes', '[null,null,null,null]')
}, layout)
const ids = await page.evaluate(async (cmd, count) => {
  const mk = () =>
    fetch('/api/terminals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commandLine: cmd, title: 'sim' }) }).then((r) => r.json())
  const ids = []
  for (let i = 0; i < count; i++) ids.push((await mk()).id)
  return ids
}, `${simEnv}${process.execPath} ${sim}`, layout)
await page.goto(`${base}/#/terminals`)
await page.reload({ waitUntil: 'networkidle2' })
await wait(3000)

// Why a pane's screen is wrong, or '' when it shows exactly one whole frame at the bottom.
const inspect = () =>
  page.evaluate((fr) =>
    [...document.querySelectorAll('.pane')].map((pane) => {
      const rows = [...pane.querySelectorAll('.xterm-rows > div')].map((d) => d.textContent.replace(/ /g, ' ').trimEnd())
      if (!rows.length) return 'no terminal'
      if (rows.length <= fr) return '' // the frame doesn't fit this pane; nothing to judge
      const tops = rows.flatMap((r, i) => (r.startsWith('╭') ? [i] : []))
      if (tops.length !== 1) return `${tops.length} frame tops on screen`
      const at = tops[0]
      const w = rows[at].length
      const body = rows.slice(at + 1, at + fr - 1)
      const ns = new Set()
      for (const [i, r] of body.entries()) {
        const m = r.match(/^│ frame (\d+) line (\d+) w=(\d+) *│$/)
        if (!m || Number(m[2]) !== i) return `frame row ${i} is ${JSON.stringify(r.slice(0, 60))}`
        if (Number(m[3]) !== w || r.length !== w) return `frame drawn for ${m[3]} columns, shown at ${w}`
        ns.add(m[1])
      }
      if (ns.size !== 1) return 'frame rows from different frames'
      if (!rows[at + fr - 1]?.startsWith('╰')) return 'no frame bottom'
      if (rows.slice(at + fr).some((r) => r)) return 'text under the frame'
      const stray = rows.slice(0, at).find((r) => r && !/^(history line \d+ x+|log entry at frame \d+ y+)$/.test(r))
      if (stray) return 'stray text above the frame: ' + JSON.stringify(stray.slice(0, 60))
      return ''
    }),
    fr,
  )

let failures = 0
// A sample can land mid-update; a pane is wrong only when it stays wrong.
async function check(step) {
  let last = []
  for (let i = 0; i < 6; i++) {
    last = await inspect()
    if (last.length && last.every((x) => !x)) return console.log(`ok    ${step}`)
    await wait(250)
  }
  failures++
  console.log(`FAIL  ${step}: ${last.map((x, i) => `pane ${i + 1}: ${x || 'ok'}`).join('; ')}`)
}

await check('first view')
for (let i = 0; i < 4; i++) {
  const heads = await page.$$('.pane-head')
  if (heads.length < 2) break
  await heads[(i + 1) % 2].click()
  await wait(1200)
  await check(`focus pane ${((i + 1) % 2) + 1}`)
}
for (let i = 0; i < 5; i++) {
  await page.evaluate(() => (location.hash = '#/today'))
  await wait(600)
  await page.evaluate(() => (location.hash = '#/terminals'))
  await wait(1500)
  await check('left Terminals and came back')
}
await page.reload({ waitUntil: 'networkidle2' })
await wait(2500)
await check('reload')
await page.setViewport({ width: 1100, height: 760 })
await wait(1500)
await check('window made smaller')
await page.setViewport({ width: 1440, height: 900 })
await wait(1500)
await check('window made larger')
for (let i = 0; i < 2; i++) {
  const heads = await page.$$('.pane-head')
  if (heads.length < 2) break
  await heads[i].click()
  await wait(1200)
  await check(`focus pane ${i + 1} after resizing`)
}
if (shot) await page.screenshot({ path: shot })
await page.evaluate((ids) => Promise.all(ids.map((id) => fetch(`/api/terminals/${id}`, { method: 'DELETE' }))), ids)
await browser.close()
console.log(failures ? `${failures} step(s) failed` : 'all steps ok')
process.exit(failures ? 1 : 0)
