// Checks how a session is tied to a plan and a task: which evidence wins,
// what counts as a guess, and how sessions that follow no plan are grouped.
// usage: node scripts/workmap-match-test.mjs
import { parsePlanDoc } from '../server/workmap-plans.ts'
import { groupUnplanned, matchSession, slugMatches, ticketIn, ticketOf } from '../server/workmap-match.ts'

let failures = 0
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const plan = (name, tasks) =>
  parsePlanDoc(
    `docs/superpowers/plans/${name}.md`,
    `# ${name}\n\n` + tasks.map((files, i) => `### Task ${i + 1}: T${i + 1}\n\n**Files:**\n- Modify: ${files.map((f) => '`' + f + '`').join(', ')}\n\n- [ ] step\n`).join('\n'),
  )
const A = plan('2026-01-01-example-sign-in', [['server/auth.ts', 'server/shared.ts'], ['web/Banner.tsx', 'server/shared.ts'], ['docs/auth.md']])
const B = plan('2026-01-02-example-ux-review-fixes', [['web/Reader.tsx'], ['web/Shelf.tsx']])
const C = plan('2026-01-03-example-android', [['android/App.kt']])
const plans = [A, B, C]
const none = { branch: '', named: [], changed: [], trailers: [] }
const named = (p, count = 1, lastAt = '2026-01-05T10:00:00Z') => ({ file: p.file, count, lastAt })
const trailer = (p, task, subject = 'Did it') => ({ plan: p.file.split('/').pop(), task, hash: 'abc1234def', subject, at: '2026-01-05T10:00:00Z' })
const changed = (...rels) => rels.map((rel) => ({ rel, at: null }))
const where = (l) => l && [l.plan.split('/').pop().replace('.md', '').slice(11), l.task, l.confidence, l.taskConfidence]
const kinds = (l) => l.evidence.map((e) => e.kind)

is('nothing known: not on a plan', matchSession(none, plans), null)

// Names.
is('ux-review-2-fixes is named like example-ux-review-fixes', slugMatches('ux-review-2-fixes', 'example-ux-review-fixes'), true)
is('android is named like example-android', slugMatches('android', 'example-android'), true)
is('with a prefix', slugMatches('feature/sign-in', 'example-sign-in'), true)
is('main, fix, a number and nothing are named like no plan', ['main', 'fix', 'fixes/2', '', 'master'].map((b) => slugMatches(b, 'example-main-fix')), [false, false, false, false, false])
is('a branch that says more than the plan', slugMatches('sign-in-redesign', 'example-sign-in'), false)
is('a branch named like a plan', where(matchSession({ ...none, branch: 'ux-review-2-fixes' }, plans)), ['example-ux-review-fixes', null, 'likely', null])
is('the branch main ties to nothing', matchSession({ ...none, branch: 'main' }, plans), null)
is('a branch named like two plans ties to neither', matchSession({ ...none, branch: 'example' }, plans), null)

// Files.
is('two files only one plan lists', where(matchSession({ ...none, changed: changed('web/Reader.tsx', 'web/Shelf.tsx', 'x', 'y', 'z', 'q', 'r') }, plans)), ['example-ux-review-fixes', 'T', 'likely', 'likely'].map((v, i) => (i === 1 ? '1' : v)))
is('one file among ten is not enough', matchSession({ ...none, changed: changed('web/Reader.tsx', ...'abcdefghi'.split('')) }, plans), null)
is('one file of three is', where(matchSession({ ...none, changed: changed('android/App.kt', 'a', 'b') }, plans)), ['example-android', '1', 'likely', 'likely'])
is('as many files of one plan as of another: neither', matchSession({ ...none, changed: changed('android/App.kt', 'web/Shelf.tsx') }, plans), null)
is("a finished task's files changing again is not the plan's work", matchSession({ ...none, changed: changed('web/Reader.tsx', 'web/Shelf.tsx') }, [A, { ...B, settled: ['1', '2'] }, C]), null)

// The task.
is('the newest file that one task alone lists', where(matchSession({ ...none, named: [named(A)], changed: changed('server/shared.ts', 'web/Banner.tsx', 'server/auth.ts') }, plans)), ['example-sign-in', '2', 'confident', 'likely'])
is('a file two tasks list decides nothing', where(matchSession({ ...none, named: [named(A)], changed: changed('server/shared.ts') }, plans)), ['example-sign-in', null, 'confident', null])
is('an unfinished task before a finished one', where(matchSession({ ...none, named: [named(A)], changed: changed('web/Banner.tsx', 'server/auth.ts') }, [{ ...A, settled: ['2'] }, B, C])), ['example-sign-in', '1', 'confident', 'likely'])
is('a finished task when nothing else fits', where(matchSession({ ...none, named: [named(A)], changed: changed('web/Banner.tsx') }, [{ ...A, settled: ['1', '2', '3'] }, B, C])), ['example-sign-in', '2', 'confident', 'likely'])
is('no telling file: the task it last committed', where(matchSession({ ...none, trailers: [trailer(A, '2')], changed: changed('server/shared.ts') }, plans)), ['example-sign-in', '2', 'exact', 'likely'])
const timed = (rel, at) => [{ rel, at }]
is('an edit older than its last commit: the commit says more', where(matchSession({ ...none, trailers: [trailer(A, '3')], changed: timed('server/auth.ts', '2026-01-05T09:00:00Z') }, plans)), ['example-sign-in', '3', 'exact', 'likely'])
is('an edit since its last commit: the edit says more', where(matchSession({ ...none, trailers: [trailer(A, '3')], changed: timed('server/auth.ts', '2026-01-05T11:00:00Z') }, plans)), ['example-sign-in', '1', 'exact', 'likely'])
is('said so in words', /Last committed Task 2/.test(matchSession({ ...none, trailers: [trailer(A, '2')] }, plans).evidence.at(-1).text), true)

// Which evidence wins.
is('a commit that names a task beats a plan it named', where(matchSession({ ...none, trailers: [trailer(B, '1')], named: [named(A, 9)] }, plans)), ['example-ux-review-fixes', '1', 'exact', 'likely'])
is('of two named plans, the one named last', where(matchSession({ ...none, named: [named(C, 1), named(A, 20)] }, plans)), ['example-android', null, 'confident', null])
is('a named plan beats the branch name', where(matchSession({ ...none, branch: 'android', named: [named(A)] }, plans)), ['example-sign-in', null, 'confident', null])
is('a plan it named that is not among the plans', matchSession({ ...none, named: [{ file: 'docs/superpowers/plans/gone.md', count: 3, lastAt: '' }] }, plans), null)
const agree = matchSession({ branch: 'sign-in', named: [named(A, 16)], changed: changed('server/auth.ts', 'docs/auth.md'), trailers: [trailer(A, '1')] }, plans)
is('every reason that agrees is kept', kinds(agree), ['trailer', 'named', 'branch', 'files', 'files'])
is('in words', agree.evidence.map((e) => e.text), ['Its branch has a commit that names Task 1: Did it', 'Named the plan file 16 times in its tool calls', 'Branch sign-in is named like the plan', 'Changed 2 files only this plan lists: auth.ts, auth.md', 'Changed server/auth.ts, which only Task 1 lists'])
is('reasons for another plan are dropped', kinds(matchSession({ ...none, branch: 'android', named: [named(A)] }, plans)), ['named'])

// Pins.
is('a pin beats everything', where(matchSession({ ...none, pin: { plan: C.file, task: '1' }, trailers: [trailer(A, '1')], named: [named(B)] }, plans)), ['example-android', '1', 'exact', 'exact'])
is('a pin to a plan alone leaves the task open', where(matchSession({ ...none, pin: { plan: A.file, task: null }, changed: changed('server/auth.ts') }, plans)), ['example-sign-in', null, 'exact', null])
is('a pin to "not on a plan"', matchSession({ ...none, pin: { plan: null, task: null }, named: [named(A)] }, plans), null)
is('a pin to a plan that is gone is ignored', where(matchSession({ ...none, pin: { plan: 'docs/superpowers/plans/gone.md', task: '1' }, named: [named(A)] }, plans)), ['example-sign-in', null, 'confident', null])

// Lettered tasks and sections.
const areas = parsePlanDoc('docs/superpowers/plans/2026-01-04-example-areas.md', '# Areas\n\n## Area A (`site/**`)\n\n### Task A1: One\n- [ ] s\n\n### Task A2: Two\n- [ ] s\n')
is("a section's files tie a session to the plan, not to a task", where(matchSession({ ...none, changed: changed('site/a.ts', 'site/b/c.ts') }, [...plans, areas])), ['example-areas', null, 'likely', null])
is('a commit names a lettered task', where(matchSession({ ...none, trailers: [{ ...trailer(areas, 'a2') }] }, [...plans, areas])), ['example-areas', 'A2', 'exact', 'likely'])

// Not on a plan.
is('ticket ids', [ticketIn('EX-005 move the fetcher (DOC-0439)'), ticketIn('phase-2/ex-005-x'), ticketIn('see ABC-12.'), ticketIn('UTF-8x'), ticketIn('nothing')], ['EX-005', null, 'ABC-12', null, null])
is('a ticket in a branch name', [ticketOf('phase-2/ex-050-notices', []), ticketOf('phase-2/ab-1-x', ['AB-1 budgets']), ticketOf('ux-review-2-fixes', []), ticketOf('main', [])], ['EX-050', 'AB-1', null, null])
is('the branch before the notes; the newest note before older ones', [ticketOf('phase-2/ex-050-notices', ['AB-001 older work']), ticketOf('main', ['AB-002 newest', 'AB-001 older'])], ['EX-050', 'AB-002'])
const groups = groupUnplanned([
  { id: 's1', branch: 'phase-2/thing', notes: ['ABC-12 move the fetcher'], lastPrompt: 'go on' },
  { id: 's2', branch: 'other', notes: ['cleanup', 'also ABC-12 tests'], lastPrompt: 'run them' },
  { id: 's3', branch: 'story-outfits', notes: [], lastPrompt: 'make the hats\n  bigger' },
  { id: 's4', branch: 'story-outfits', notes: ['outfits for the second story'], lastPrompt: 'x' },
  { id: 's5', branch: '', notes: [], lastPrompt: 'what does this do' },
  { id: 's6', branch: 'main', notes: [], lastPrompt: 'tidy' },
])
is('by ticket, then by branch, then the rest', groups.map((g) => [g.kind, g.title, g.sessions]), [['ticket', 'ABC-12', ['s1', 's2']], ['branch', 'story-outfits', ['s3', 's4']], ['branch', 'main', ['s6']], ['none', '', ['s5']]])
is('a ticket is labelled by a note; a branch only when one session is on it', groups.map((g) => g.label), ['ABC-12 move the fetcher', '', '', ''])
is('one session on a branch, with a note', groupUnplanned([{ id: 's', branch: 'outfits', notes: ['hats'], lastPrompt: 'x' }])[0].label, 'hats')
const shared = groupUnplanned([
  { id: 'a', branch: 'phase-1/abc-021-route', own: false, notes: [], lastPrompt: 'update the tracker' },
  { id: 'b', branch: 'phase-1/abc-021-route', own: false, notes: ['ABC-30 the gateway'], lastPrompt: 'go' },
  { id: 'c', branch: 'phase-1/abc-021-route', own: true, notes: [], lastPrompt: 'go' },
])
is("a shared checkout's branch names nobody's ticket", shared.map((g) => [g.kind, g.title, g.sessions]), [['ticket', 'ABC-021', ['c']], ['ticket', 'ABC-30', ['b']], ['branch', 'phase-1/abc-021-route', ['a']]])

console.log(failures ? `\n${failures} failed` : '\nall ok')
process.exit(failures ? 1 : 0)
