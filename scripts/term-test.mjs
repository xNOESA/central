// Dev helper: open a shell terminal through the UI, type into it, screenshot.
// usage: node scripts/term-test.mjs <outdir>
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

const out = process.argv[2]
const base = process.env.BASE || 'http://127.0.0.1:5199'
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
await page.goto(`${base}/auth?t=${token}&next=%23/today`, { waitUntil: 'networkidle2' })
await page.evaluate((r) => { localStorage.setItem('central.theme', 'dark'); r ? localStorage.setItem('central.renderer', r) : localStorage.removeItem('central.renderer') }, process.argv[3] || '')
await page.reload({ waitUntil: 'networkidle2' })
const [btn] = await page.$$('xpath/.//button[contains(., "New terminal")]')
await btn.click()
await wait(2500)
await page.keyboard.type('echo "hello from Central"; printf "\\033[32mgreen\\033[0m \\033[35mmagenta\\033[0m\\n"; pwd\n', { delay: 8 })
await wait(1500)
console.log(await page.evaluate(() => JSON.stringify({ canvases: document.querySelectorAll('.term-host canvas').length, rows: document.querySelector('.xterm-rows')?.textContent?.slice(0, 160), host: document.querySelector('.term-host')?.getBoundingClientRect().height })))
await page.screenshot({ path: join(out, 'term-single.png') })
const [split] = await page.$$('button[title="Side by side"]')
await split.click()
await wait(1500)
await page.screenshot({ path: join(out, 'term-split.png') })
await page.goto(`${base}/#/today`)
await wait(800)
await page.keyboard.down('Meta')
await page.keyboard.press('j')
await page.keyboard.up('Meta')
await wait(1500)
await page.screenshot({ path: join(out, 'drawer.png') })
await page.keyboard.down('Meta')
await page.keyboard.press('k')
await page.keyboard.up('Meta')
await page.keyboard.type('the way', { delay: 20 })
await wait(600)
await page.screenshot({ path: join(out, 'palette.png') })
console.log(errors.length ? 'ERRORS ' + errors.join('\n') : 'no page errors')
await browser.close()
