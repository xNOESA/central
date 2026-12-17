// Regression: with GPU rendering on, panes must not show pieces of other
// letters. The panes share one cache of drawn letters (xterm's texture atlas);
// when it fills, pages are merged and moved, and a pane could go on drawing
// from its old copy of a page. The text was right, so only pixels show it:
// each pane is compared with itself after everything has been uploaded again.
// Run it against a preview instance, never the live server.
// usage: BASE=http://127.0.0.1:5199 node scripts/atlas-test.mjs [wrong.png]
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const sim = fileURLToPath(new URL('./colour-sim.mjs', import.meta.url))
const shot = process.argv[2]
const base = process.env.BASE || 'http://127.0.0.1:5199'
const rounds = Number(process.env.ROUNDS || 12)
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
page.on('pageerror', (e) => console.log('pageerror:', String(e)))
await page.goto(`${base}/auth?t=${token}&next=%23/today`, { waitUntil: 'networkidle2' })
const ids = await page.evaluate(async (cmd) => {
  localStorage.setItem('central.term.layout', '4')
  localStorage.setItem('central.term.panes', '[null,null,null,null]')
  localStorage.setItem('central.renderer', 'webgl')
  const ids = []
  for (let i = 0; i < 4; i++) {
    const r = await fetch('/api/terminals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commandLine: cmd, title: 'atlas' }),
    })
    ids.push((await r.json()).id)
  }
  return ids
}, `${process.execPath} ${sim}`)
await page.goto(`${base}/#/terminals`)
await page.reload({ waitUntil: 'networkidle2' })
await wait(3000)
const gpu = await page.evaluate(() => [...document.querySelectorAll('.pane')].filter((p) => p.querySelector('.xterm-screen canvas:not([class])')).length)
if (gpu !== 4) console.log(`FAIL  only ${gpu} of 4 panes draw with the GPU; nothing to test`)

/** The share of pixels, in percent, that differ between two screenshots. */
const differ = (a, b) =>
  page.evaluate(
    async (a, b) => {
      const px = async (d) => {
        const img = new Image()
        img.src = 'data:image/png;base64,' + d
        await img.decode()
        const c = new OffscreenCanvas(img.width, img.height)
        const x = c.getContext('2d')
        x.drawImage(img, 0, 0)
        return x.getImageData(0, 0, img.width, img.height).data
      }
      const p = await px(a)
      const q = await px(b)
      let n = 0
      for (let i = 0; i < p.length; i += 4) {
        if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 40) n++
      }
      return (400 * n) / p.length
    },
    a,
    b,
  )

let failures = gpu === 4 ? 0 : 1
for (let r = 1; gpu === 4 && r <= rounds; r++) {
  // Enter asks each terminal for another burst of new colours.
  for (const box of await page.$$('.pane .xterm-helper-textarea')) {
    await box.focus()
    await page.keyboard.press('Enter')
  }
  await wait(1200)
  const before = await page.screenshot({ encoding: 'base64' })
  // Touching the theme makes every pane upload and draw everything again.
  await page.evaluate(() => {
    const el = document.documentElement
    el.setAttribute('data-theme', el.getAttribute('data-theme') || 'dark')
  })
  await wait(400)
  const wrong = await differ(before, await page.screenshot({ encoding: 'base64' }))
  const bad = wrong > 0.3
  if (bad && !failures && shot) writeFileSync(shot, Buffer.from(before, 'base64'))
  if (bad) failures++
  console.log(`${bad ? 'FAIL' : 'ok  '}  round ${r}: ${wrong.toFixed(2)}% of pixels wrong`)
}
// Close the terminals this test opened.
await page.evaluate((ids) => Promise.all(ids.map((id) => fetch(`/api/terminals/${id}`, { method: 'DELETE' }))), ids)
await browser.close()
console.log(failures ? `${failures} round(s) failed` : 'all rounds ok')
process.exit(failures ? 1 : 0)
