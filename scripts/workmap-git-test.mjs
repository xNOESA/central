// Checks what the work map reads from git: checkouts, what a branch has
// changed, commits that name a plan task, and whether a task looks done.
// usage: node scripts/workmap-git-test.mjs
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePlanDoc } from '../server/workmap-plans.ts'
import { aheadOf, changedIn, checkouts, defaultBranch, looksDone, taskEvidence, trailers, trailersIn } from '../server/workmap-git.ts'
import { PLAN, PLAN_REL, buildRepo, git, put } from './workmap-fixture.mjs'

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

// macOS's temp folder is a link; git reports where it leads.
const base = realpathSync(mkdtempSync(join(tmpdir(), 'central-workmap-git-')))
const { root, worktree } = buildRepo(base)

const cos = await checkouts(root)
is('both checkouts, the main one first', cos.map((c) => [c.path, c.branch, c.main]), [[root, 'main', true], [worktree, 'feature-x', false]])
is('asked from the worktree, the same', (await checkouts(worktree)).map((c) => c.path), [root, worktree])
is('each has its commit', cos.every((c) => /^[0-9a-f]{40}$/.test(c.head)), true)
is('the default branch', await defaultBranch(root), 'main')

const sorted = (list) => list.map((c) => `${c.how} ${c.rel}`).sort()
is("the worktree: its commits and what isn't committed", sorted(await changedIn(cos[1], 'main')), ['committed server/b.ts', 'uncommitted notes/loose.txt'])
is('the main checkout: its working tree only (plans are kept out of git)', sorted(await changedIn(cos[0], 'main')), [])
put(root, 'server/new.ts')
put(root, 'README.md', 'changed\n')
is('the main checkout, with changes', sorted(await changedIn(cos[0], 'main')), ['uncommitted README.md', 'uncommitted server/new.ts'])
is('commits the branch has that main lacks', (await aheadOf(cos[1], 'main')).size, 1)
is('none on main itself', (await aheadOf(cos[0], 'main')).size, 0)

is('a trailer', trailersIn('Subject\n\nPlan: docs/superpowers/plans/2026-01-01-example.md Task 2\n'), [{ plan: '2026-01-01-example.md', task: '2' }])
is('a trailer with a lettered task', trailersIn('S\n\nPlan: fixes.md Task B2.\nCo-Authored-By: x'), [{ plan: 'fixes.md', task: 'B2' }])
is('words about a plan are not a trailer', trailersIn('The Plan: nothing\nPlan: later'), [])
const all = await trailers(root)
is('trailers in the repository', all.map((t) => [t.plan, t.task, t.subject]), [['2026-01-01-example.md', '2', 'Wire it in']])

const plan = parsePlanDoc(PLAN_REL, PLAN)
const refs = ['main', 'feature-x']
const [e1, e2, e3] = await Promise.all(plan.tasks.map((t) => taskEvidence(root, refs, t, PLAN_REL, all)))
is('task 1: its files are there, on main', [e1.exists, e1.missing, e1.on], [['server/a.ts', 'scripts/a-test.mjs'], [], 'main'])
is('task 1: the commit that added them', e1.commits.map((c) => c.subject), ['Add the first module'])
is('task 1 looks done, though the plan was written after the commit', looksDone(e1, plan.tasks[0]), true)
is('task 2 only modifies: done by the commit that names it', [e2.trailer?.task, looksDone(e2, plan.tasks[1])], ['2', true])
is('task 3: its file is not there', [e3.missing, e3.on, looksDone(e3, plan.tasks[2])], [['web/c.tsx'], '', false])
is('a task that only modifies, with no commit naming it', looksDone({ ...e2, trailer: null }, plan.tasks[1]), false)

// A file named without its folder, and a task whose files are on the branch only.
put(worktree, 'web/c.tsx')
git(worktree, 'add', 'web/c.tsx')
git(worktree, 'commit', '-q', '-m', 'The view')
const e3b = await taskEvidence(root, refs, plan.tasks[2], PLAN_REL, all)
is('task 3, once committed on the branch', [e3b.on, looksDone(e3b, plan.tasks[2])], ['feature-x', true])
const bare = { ...plan.tasks[0], files: { create: ['a.ts'], modify: [], test: [] } }
is('a file named without its folder', (await taskEvidence(root, refs, bare, PLAN_REL, [])).exists, ['a.ts'])

// Repositories that give git little to say.
const empty = join(base, 'empty')
mkdirSync(empty)
git(empty, 'init', '-q', '-b', 'main')
const ec = await checkouts(empty)
is('no commits: one checkout, no head', ec.map((c) => [c.branch, c.head]), [['main', '']])
is('no commits: no default branch, nothing changed, no trailers', [await defaultBranch(empty), await changedIn(ec[0], ''), await trailers(empty)], ['', [], []])
is('no commits: no evidence', (await taskEvidence(empty, ['main'], plan.tasks[0], PLAN_REL, [])).exists, [])

const detached = join(base, 'detached')
git(root, 'worktree', 'add', '-q', '--detach', detached, 'main')
const dc = (await checkouts(root)).find((c) => c.path === detached)
is('a detached head has no branch', dc.branch, '')
is('a detached head: nothing changed since main', await changedIn(dc, 'main'), [])

const orphanCommit = git(root, 'commit-tree', git(root, 'hash-object', '-t', 'tree', '/dev/null'), '-m', 'Unrelated')
git(root, 'branch', 'orphan', orphanCommit)
const orphan = join(base, 'orphan')
git(root, 'worktree', 'add', '-q', orphan, 'orphan')
const oc = (await checkouts(root)).find((c) => c.path === orphan)
is('a branch with no history in common', await changedIn(oc, 'main'), [])
is('not a repository', [await checkouts(join(base, 'nowhere')), await checkouts(base)], [[], []])

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
