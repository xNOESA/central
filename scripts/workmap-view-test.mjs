// Checks a project's Overview end to end: plans with the sessions on their
// tasks, sessions on no plan, reasons, pins and the CLAUDE.md line. It runs
// against a preview whose home folder is made up, never the live server:
//   node scripts/workmap-view-test.mjs --fixture <dir>   # builds <dir>, prints how to start the preview
//   BASE=http://127.0.0.1:7488 FIXTURE=<dir> node scripts/workmap-view-test.mjs
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'
import { PLAN, PLAN_REL, asks, buildRepo, put, transcript, uses } from './workmap-fixture.mjs'

const LATER = '2026-01-02-example-later.md'

if (process.argv[2] === '--fixture') {
  const home = realpathSync((mkdirSync(process.argv[3], { recursive: true }), process.argv[3]))
  const { root, worktree } = buildRepo(join(home, 'src'))
  put(root, join('docs', 'superpowers', 'plans', LATER), '# Example Later Plan\n\n### Task 1: Something for later\n\n**Files:**\n- Create: \`later/x.ts\`\n\n- [ ] **Step 1**\n')
  const sessions = join(home, '.claude-sessions', 'state', 'sessions')
  mkdirSync(sessions, { recursive: true })
  const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
  const reads = (dir) => uses('Read', { file_path: join(dir, PLAN_REL) }, { cwd: dir, gitBranch: 'main' })
  const edits = (dir, rel, branch = 'main') => uses('Edit', { file_path: join(dir, rel) }, { cwd: dir, gitBranch: branch })
  // Process 1 is always there, so these sessions read as running; nothing is ever sent to it.
  const record = (id, name, cwd, text, over = {}) =>
    writeFileSync(
      join(sessions, `${id}.json`),
      JSON.stringify({
        ID: id,
        Name: name,
        Cwd: cwd,
        ProjectRoot: cwd,
        TranscriptPath: transcript(home, id, text),
        Profile: 'example-profile',
        Identity: { Email: 'alice@example.com' },
        Model: 'Example',
        State: 'working',
        Managed: true,
        WrapperPID: 1,
        StartedAt: iso(120),
        UpdatedAt: iso(1),
        ContextPct: 31,
        ...over,
      }),
    )
  record('build-the-view', 'Build the view', root, asks('build the view as the plan says') + reads(root) + edits(root, 'web/c.tsx'))
  record('first-module', 'First module', root, asks('start on the plan') + reads(root) + edits(root, 'server/a.ts'), { State: 'ended', WrapperPID: 0, UpdatedAt: iso(60) })
  record('scratch', 'Scratch', root, asks('what does this folder do?'))
  record('in-the-worktree', 'In the worktree', worktree, asks('wire it in') + edits(worktree, 'notes/loose.txt', 'feature-x'))
  mkdirSync(join(home, '.central-cmd'), { recursive: true })
  writeFileSync(join(home, '.central-cmd', 'settings.json'), JSON.stringify({ workspaceRoots: [join(home, 'src')] }))
  console.log(`build the web app (npm run build), then start the preview with\n  HOME=${home} CENTRAL_PORT=7488 node server/index.ts\nand run\n  BASE=http://127.0.0.1:7488 FIXTURE=${home} node scripts/workmap-view-test.mjs`)
  process.exit(0)
}

const home = process.env.FIXTURE
const base = process.env.BASE || 'http://127.0.0.1:7488'
const root = join(home, 'src', 'example-project')
const token = readFileSync(join(home, '.central-cmd', 'token'), 'utf8').trim()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 1100 })
page.on('pageerror', (e) => console.log('pageerror:', String(e)))
const project = `#/projects/${encodeURIComponent(root)}`
await page.goto(`${base}/auth?t=${token}&next=${encodeURIComponent(project)}`, { waitUntil: 'networkidle2' })
await page.waitForSelector('.wm [data-task]', { timeout: 20_000 })
// Transcripts are read in the background the first time.
await page.waitForFunction(() => !document.body.innerText.includes('Reading transcripts'), { timeout: 20_000 })

const text = (sel) => page.evaluate((s) => document.querySelector(s)?.innerText.replace(/\s+/g, ' ').trim() ?? null, sel)
const has = async (sel, words) => ((await text(sel)) || '').includes(words)
const task = (n) => `[data-plan="2026-01-01-example.md"] [data-task="${n}"]`
const row = (id) => `[data-session="${id}"]`
const settle = () => wait(400)

is('the plan, by its title', await has('[data-plan="2026-01-01-example.md"] .panel-title', 'Example Implementation Plan'), true)
is('how far along it is', await has('[data-plan="2026-01-01-example.md"] .panel-head', '2 of 3 tasks done or looking done'), true)
is('the session on task 3', await has(task(3), 'Build the view'), true)
is('task 3 is in progress', await page.$eval(`${task(3)} .wm-mark`, (e) => e.classList.contains('in_progress')), true)
is('a guess is marked as one', await text(`${task(3)} ${row('build-the-view')} .wm-tag.guess`), 'likely')
is('what it was last asked', await has(`${task(3)} ${row('build-the-view')}`, 'build the view as the plan says'), true)
is('what it last changed', await has(`${task(3)} ${row('build-the-view')}`, 'c.tsx'), true)
is('the ended session stays on its task, dimmed, with Resume', [await has(task(1), 'First module'), await page.$eval(row('first-module'), (e) => e.classList.contains('wm-ended')), await has(row('first-module'), 'Resume')], [true, true, true])
is('an ended session does not put its task in progress', await page.$eval(`${task(1)} .wm-mark`, (e) => e.className), 'wm-mark looks_done')
is('the worktree session: on the plan by its commit, on the task it last committed', [await has(task(2), 'In the worktree'), await has(row('in-the-worktree'), 'feature-x')], [true, true])
is('no plan signal: not on a plan, under its branch', await has('.wm-unplanned [data-group="main"]', 'Scratch'), true)
is('the old panel is gone', await page.evaluate(() => document.body.innerText.includes('Working here now')), false)
is('running sessions are counted', await has('.wm-head', '3 running'), true)

// Reasons, on keyboard focus.
await page.focus(`${row('build-the-view')} .wm-why`)
is('why a session is where it is', [await page.$eval(`${row('build-the-view')} .wm-pop`, (e) => getComputedStyle(e).display), await has(`${row('build-the-view')} .wm-pop`, 'Named the plan file once in its tool calls'), await has(`${row('build-the-view')} .wm-pop`, 'Changed web/c.tsx, which only Task 3 lists')], ['flex', true, true])
await page.focus(`${task(1)} .wm-task-head .wm-why`)
is('why a task looks done', [await has(`${task(1)} .wm-task-head .wm-pop`, 'Looks done'), await has(`${task(1)} .wm-task-head .wm-pop`, 'Add the first module')], [true, true])

// Other plans.
is('plans nobody is on are collapsed', [await has('.wm-others', 'Other plans 1'), await has('.wm-others', 'Example Later Plan')], [true, false])
await page.click('.wm-others-head')
await page.click('.wm-other-head')
is('and open to their tasks', await has('.wm-others', 'Something for later'), true)

// A pin.
const pin = async (id, plan, taskId) => {
  await page.click(`${row(id)} button[aria-label^="Say what"]`)
  await page.waitForSelector('.modal select[aria-label="Plan"]')
  await page.select('.modal select[aria-label="Plan"]', plan)
  if (plan) await page.select('.modal select[aria-label="Task"]', taskId)
  await page.evaluate(() => [...document.querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Pin').click())
  await page.waitForFunction(() => !document.querySelector('.modal'))
  await settle()
}
await pin('scratch', PLAN_REL, '2')
is('pinned to a task: it moves there, and says so', [await has(task(2), 'Scratch'), await has(`${task(2)} ${row('scratch')}`, 'pinned')], [true, true])
await page.reload({ waitUntil: 'networkidle2' })
await page.waitForSelector('.wm [data-task]')
is('a pin is kept', await has(task(2), 'Scratch'), true)
await pin('build-the-view', '', '')
is('pinned as not on a plan', [await has('.wm-unplanned', 'Build the view'), await has(task(3), 'Build the view')], [true, false])
for (const id of ['scratch', 'build-the-view']) {
  await page.click(`${row(id)} button[aria-label^="Say what"]`)
  await page.waitForSelector('.modal')
  await page.evaluate(() => [...document.querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Stop pinning').click())
  await page.waitForFunction(() => !document.querySelector('.modal'))
  await settle()
}
is('without the pins, back where they were', [await has('.wm-unplanned', 'Scratch'), await has(task(3), 'Build the view')], [true, true])
const refused = await page.evaluate(async (r) => (await fetch('/api/projects/workmap/pin', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: r, sessionId: 'scratch', plan: 'docs/superpowers/plans/2026-01-01-example.md', task: '9' }) })).status, root)
is('a task the plan lacks is refused', refused, 400)

// The line for CLAUDE.md.
is('the commit line is offered while links are guesses', await has('.wm-nudge', 'Add to CLAUDE.md'), true)
await page.evaluate(() => [...document.querySelectorAll('.wm-nudge button')][0].click())
await page.waitForFunction(() => !document.querySelector('.wm-nudge'), { timeout: 10_000 })
const claude = readFileSync(join(root, 'CLAUDE.md'), 'utf8')
is('it is in CLAUDE.md, once', claude.split('Plan: <file> Task').length - 1, 1)
is('asking again is refused', await page.evaluate(async (r) => (await fetch('/api/projects/workmap/nudge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: r }) })).status, root), 409)
is('the plan file was not written', readFileSync(join(root, PLAN_REL), 'utf8') === PLAN, true)

// A server that has no work map yet.
const old = await browser.newPage()
await old.setViewport({ width: 1440, height: 900 })
await old.setRequestInterception(true)
old.on('request', (r) => (r.url().includes('/api/projects/workmap') ? r.respond({ status: 404, contentType: 'application/json', body: '{"error":"Not found"}' }) : r.continue()))
await old.goto(`${base}/${project}`, { waitUntil: 'networkidle2' })
await old.waitForSelector('.wm-classic .list-item', { timeout: 15_000 })
is('without the route: the plain list of sessions', await old.evaluate(() => [...document.querySelectorAll('.wm-classic .list-item')].some((e) => e.innerText.includes('Build the view'))), true)

if (process.env.SHOT) {
  await page.reload({ waitUntil: 'networkidle2' })
  await page.waitForSelector('.wm [data-task]')
  await settle()
  await page.screenshot({ path: process.env.SHOT, fullPage: false })
}
await browser.close()
console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
