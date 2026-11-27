import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'
const token = readFileSync(join(homedir(), '.central-cmd', 'token'), 'utf8').trim()
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
await page.setViewport({ width: 1200, height: 800 })
page.on('console', (m) => console.log('console:', m.type(), m.text()))
page.on('pageerror', (e) => console.log('pageerror:', String(e)))
await page.goto(`http://127.0.0.1:5199/auth?t=${token}&next=%23/terminals`, { waitUntil: 'networkidle2' })
await new Promise((r) => setTimeout(r, 6000))
console.log(await page.evaluate(() => {
  const host = document.querySelector('.term-host')
  const r = host?.getBoundingClientRect()
  return JSON.stringify({
    host: r && [r.width, r.height],
    body: document.querySelector(".main")?.innerText.slice(0,300), canvases: document.querySelectorAll('.term-host canvas').length,
    rows: document.querySelector('.xterm-rows')?.textContent?.slice(0, 200),
    screen: document.querySelector('.xterm-screen')?.getBoundingClientRect().height,
  })
}))
await browser.close()
