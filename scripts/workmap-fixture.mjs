// A small repository for the work map's tests: a main checkout and one
// worktree on a branch, a plan file, and commits that fit the plan's tasks.
// Everything is made up; nothing here is read from the machine's own
// projects.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const WHO = ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main']

export function git(cwd, ...args) {
  return execFileSync('git', [...WHO, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim()
}

export function put(root, rel, text = rel + '\n') {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}

export const PLAN_REL = join('docs', 'superpowers', 'plans', '2026-01-01-example.md')

export const PLAN = `# Example Implementation Plan

### Task 1: The first module

**Files:**
- Create: \`server/a.ts\`
- Test: \`scripts/a-test.mjs\`

- [ ] **Step 1: Write the failing test**
- [ ] **Step 2: Commit.**

### Task 2: Wire it in

**Files:**
- Modify: \`server/b.ts\`

- [ ] **Step 1: Implement**

### Task 3: The view

**Files:**
- Create: \`web/c.tsx\`
- Modify: \`server/b.ts\`, \`web/d.css\`

- [ ] **Step 1: Implement**
`

/**
 * dir/example-project: main, with Task 1's files committed before the plan
 * file was written. dir/example-project-feature: a worktree on feature-x
 * with a commit that names Task 2, and one file not yet committed.
 */
export function buildRepo(dir) {
  const root = join(dir, 'example-project')
  const worktree = join(dir, 'example-project-feature')
  mkdirSync(root, { recursive: true })
  git(root, 'init', '-q', '-b', 'main')
  put(root, 'README.md')
  put(root, 'server/b.ts')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'Start')
  put(root, 'server/a.ts')
  put(root, 'scripts/a-test.mjs')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'Add the first module')
  git(root, 'worktree', 'add', '-q', '-b', 'feature-x', worktree)
  put(worktree, 'server/b.ts', 'wired\n')
  git(worktree, 'add', '.')
  git(worktree, 'commit', '-q', '-m', 'Wire it in\n\nPlan: 2026-01-01-example.md Task 2')
  put(worktree, 'notes/loose.txt')
  // Local notes, as in a repository that keeps its plans out of git.
  writeFileSync(join(root, '.git', 'info', 'exclude'), '/docs/superpowers/\n')
  put(root, PLAN_REL, PLAN)
  return { root, worktree }
}

// ---------- sessions ----------

// Timed a minute ago: what a session did days ago is not what it is doing now.
const record = (r) => JSON.stringify({ timestamp: new Date(Date.now() - 60_000).toISOString(), ...r }) + '\n'

/** A transcript line: Claude calling a tool. */
export function uses(name, input, extra = {}) {
  return record({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name, input }] }, ...extra })
}

/** A transcript line: a person asking for something. */
export function asks(text, extra = {}) {
  return record({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra })
}

/** Writes a transcript and returns its path. */
export function transcript(dir, id, text) {
  const p = join(dir, 'transcripts', `${id}.jsonl`)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text)
  return p
}

/** A session as the work map takes it. */
export function session(id, cwd, transcriptPath, over = {}) {
  return { id, name: id, running: true, cwd, projectRoot: cwd, startedAt: new Date(Date.now() - 3600_000).toISOString(), updatedAt: new Date().toISOString(), transcriptPath, background: [], ...over }
}
