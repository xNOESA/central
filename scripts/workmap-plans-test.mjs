// Checks how plan files are read into plans and tasks: which headings are
// tasks, which backticked words on a Files line are paths, and that a plan
// held by two checkouts is one plan.
// usage: node scripts/workmap-plans-test.mjs
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileMatches, findPlans, parsePlanDoc, pathsIn, planSlug } from '../server/workmap-plans.ts'

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const PLAN = `# Example Feature Implementation Plan

**Goal:** something.

- [ ] not a step: before any task

## Review Focus

- a note

---

### Task 1: The first thing

**Files:**
- Create: \`server/a.ts\`
- Modify: \`server/b.ts\` (\`X = y()\`), \`web/src/c.tsx:10-40\`, \`<placeholder>/d.ts\`, \`~/e.json\`, \`/abs/f.ts\`
- Test: \`scripts/a-test.mjs\` (fake things in a temp dir, run with \`SOME_VAR\`)
- Write outside the repo: \`other/place.json\`

**Interfaces:**
- Produces: \`not/a/listed.ts\`

- [x] **Step 1: Write the failing test** for \`server/zzz.ts\`
- [ ] **Step 2: Run**

\`\`\`md
### Task 9: inside a fence
- [ ] counted, as the Plan tab counts it
\`\`\`

#### A note inside the task

- [ ] **Step 3: Commit.**

## Task 2 — The second thing

**Files:**
- Modify: \`README.md\`, \`Makefile\`, \`server/a.ts\`

- [ ] **Step 1**

### Task: Unnumbered

- [ ] **Step 1**

## Afterwards

- [ ] not a step: the tasks are over
`

const doc = parsePlanDoc('docs/superpowers/plans/2026-01-01-example-feature.md', PLAN)
is('title', doc.title, 'Example Feature Implementation Plan')
is('slug', doc.slug, 'example-feature')
is('three tasks', doc.tasks.map((t) => [t.id, t.n, t.title]), [['1', 1, 'The first thing'], ['2', 2, 'The second thing'], [doc.tasks[2].id, null, 'Unnumbered']])
is('a task without a number is named by its line', /^L\d+$/.test(doc.tasks[2].id) && doc.tasks[2].line === Number(doc.tasks[2].id.slice(1)), true)
is('created', doc.tasks[0].files.create, ['server/a.ts'])
is('modified: no code from notes, no line range, no placeholders or outside paths', doc.tasks[0].files.modify, ['server/b.ts', 'web/src/c.tsx'])
is('tested', doc.tasks[0].files.test, ['scripts/a-test.mjs'])
is('steps of task 1, fences included, sub-heading inside', doc.tasks[0].steps, { total: 4, checked: 1 })
is('a file name without a folder still counts when it has an extension', doc.tasks[1].files.modify, ['README.md', 'server/a.ts'])
is('steps end with the tasks', [doc.tasks[1].steps.total, doc.tasks[2].steps.total], [1, 1])
is('checkboxes but no task heading', parsePlanDoc('x.md', '# Ledger\n\n- [ ] one\n- [x] two\n'), null)
is('"Tasks" is not a task', parsePlanDoc('x.md', '## Tasks\n\n- [ ] one\n'), null)
is('slug without a date', planSlug('PLAN.md'), 'PLAN')
is('nested parentheses', pathsIn('`a/b.ts` (see `x.y` (and `z.w`)) and `c/d.ts`'), ['a/b.ts', 'c/d.ts'])
is('headings with dots and dashes', parsePlanDoc('x.md', '### Task 3. Third\n#### Task 4 - Fourth\n').tasks.map((t) => [t.n, t.title]), [[3, 'Third'], [4, 'Fourth']])

// Tasks named by letter and number, under sections that name their files.
const AREAS = `# Fixes

## Area A: The website (\`site/page/**\`, \`site/test/*.ts\`)

Words.

### Task A1: Progress
- [ ] one

### Task A2: Errors
- [ ] one

## Area B: No files named

### Task B1: Reader

**Files:** Create \`Sources/Streak.swift\`; modify \`Models.swift\`, \`Store.swift\`; test \`Tests/StreakTests.swift\`.

- [ ] one
`
const areas = parsePlanDoc('fixes.md', AREAS)
is('tasks named by letter and number', areas.tasks.map((t) => [t.id, t.n, t.title]), [['A1', null, 'Progress'], ['A2', null, 'Errors'], ['B1', null, 'Reader']])
is("a section's paths belong to its tasks", areas.tasks.map((t) => t.area), [['site/page/**', 'site/test/*.ts'], ['site/page/**', 'site/test/*.ts'], []])
is('files on one line', areas.tasks[2].files, { create: ['Sources/Streak.swift'], modify: ['Models.swift', 'Store.swift'], test: ['Tests/StreakTests.swift'] })
is('a whole path, or the end of one', [fileMatches('server/a.ts', 'server/a.ts'), fileMatches('server/a.ts', 'web/server/a.ts'), fileMatches('server/a.ts', 'webserver/a.ts')], [true, true, false])
is('a name alone', [fileMatches('Models.swift', 'Sources/Data/Models.swift'), fileMatches('Models.swift', 'Sources/OtherModels.swift')], [true, false])
is('a folder', [fileMatches('server/', 'server/x/a.ts'), fileMatches('server/', 'web/server.ts')], [true, false])
is('a folder without its slash', [fileMatches('App/Assets.xcassets', 'App/Assets.xcassets/icon.png'), fileMatches('Assets.xcassets', 'App/Assets.xcassets/icon.png'), fileMatches('Assets', 'App/Assets.xcassets/icon.png')], [true, true, false])
is('**', [fileMatches('site/page/**', 'site/page/a/b.ts'), fileMatches('site/page/**', 'site/pages/a.ts'), fileMatches('src/**/*.test.ts', 'src/a.test.ts')], [true, false, true])
is('*', [fileMatches('site/test/*.ts', 'site/test/a.ts'), fileMatches('site/test/*.ts', 'site/test/deep/a.ts'), fileMatches('App/Audio/*', 'App/Audio/Mic.swift')], [true, false, true])

// Two checkouts holding the same plan.
const dir = mkdtempSync(join(tmpdir(), 'central-workmap-plans-'))
const a = join(dir, 'main')
const b = join(dir, 'worktree')
for (const d of [a, b]) mkdirSync(join(d, 'docs', 'superpowers', 'plans'), { recursive: true })
const rel = join('docs', 'superpowers', 'plans', '2026-01-01-example-feature.md')
writeFileSync(join(a, rel), PLAN)
writeFileSync(join(b, rel), PLAN + '\n### Task 7: Added in the worktree\n')
writeFileSync(join(a, 'docs', 'superpowers', 'plans', '2026-01-01-example-feature-ledger.md'), '# Ledger\n- [x] done\n')
writeFileSync(join(a, 'docs', 'superpowers', 'plans', 'notes.txt'), '### Task 1: not markdown\n')
writeFileSync(join(a, 'TODO.md'), '## Task 1: From the configured file\n- [ ] a\n')
const old = new Date(Date.now() - 3600_000)
utimesSync(join(a, rel), old, old)

const found = findPlans([a, b])
is('one plan for two copies; the ledger and the text file are not plans', [...found.keys()], [rel])
is('newest copy first', found.get(rel).map((c) => c.worktree), [b, a])
is('each copy has its own tasks', found.get(rel).map((c) => c.doc.tasks.length), [4, 3])
is('the configured plan file', [...findPlans([a, b], 'TODO.md').keys()].sort(), ['TODO.md', rel].sort())
is('the configured plan file, by absolute path', [...findPlans([a], join(a, 'TODO.md')).keys()].sort(), ['TODO.md', rel].sort())
is('no plans folder', findPlans([join(dir, 'nowhere')]).size, 0)

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
