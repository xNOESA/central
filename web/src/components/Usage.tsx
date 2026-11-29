// Account usage at a glance: a compact block at the foot of the rail (always
// visible, terminals included) and a chip in a session pane's header for the
// account that session runs under.
import { pct } from '../lib/format'
import { navigate } from '../lib/router'
import { useStore } from '../lib/store'
import type { Account, Session } from '../lib/types'
import { levelOf } from './NewSession'
import { Meter } from './ui'

/** Accounts signed in to the same login share limits: one row for each login. */
export function groupAccounts(accounts: Account[]) {
  const groups = new Map<string, { names: string[]; a: Account }>()
  for (const a of accounts) {
    const key = a.email ? `${a.email}|${a.org}` : a.name
    const g = groups.get(key)
    if (g) {
      g.names.push(a.name)
      g.a = { ...g.a, active: g.a.active + a.active }
    } else groups.set(key, { names: [a.name], a })
  }
  return [...groups.values()]
}

function windowOf(a: Account, bar: '5h' | '7d', text: string) {
  const b = a.bars.find((x) => x.label === bar)
  const p = b?.pct ?? pct(text)
  return { pct: p, level: b?.level ?? levelOf(p), detail: b?.detail || '' }
}

/** The account's weekly Fable limit, when its plan has one. */
function fableOf(a: Account | undefined) {
  const b = a?.bars.find((x) => x.label.toLowerCase() === 'fable')
  return b ? { pct: b.pct, level: b.level, detail: b.detail } : null
}

const show = (p: number | null) => (p === null ? '—' : `${Math.round(p)}%`)

/** 5-hour and weekly usage for every account, at the foot of the rail. */
export function RailUsage() {
  const accounts = useStore((s) => s.status?.accounts) || []
  if (!accounts.length) return null
  return (
    <div className="rail-usage" aria-label="Account usage">
      <button className="rail-usage-head" onClick={() => navigate('/accounts')} title="Accounts">
        Usage
      </button>
      {groupAccounts(accounts).map(({ names, a }) => {
        const five = windowOf(a, '5h', a.fiveHour)
        const week = windowOf(a, '7d', a.week)
        const fable = fableOf(a)
        const tip = [
          `${names.join(' · ')}${a.email ? ` (${a.email})` : ''}`,
          `5 hours: ${show(five.pct)}${five.detail ? `, ${five.detail}` : ''}`,
          `Week: ${show(week.pct)}${week.detail ? `, ${week.detail}` : ''}`,
          fable ? `Fable (week): ${show(fable.pct)}${fable.detail ? `, ${fable.detail}` : ''}` : '',
          a.active ? `${a.active} running` : '',
        ]
          .filter(Boolean)
          .join('\n')
        return (
          <button key={names.join()} className="rail-usage-row" onClick={() => navigate('/accounts')} title={tip}>
            <span className={`rail-usage-name ${a.active ? 'active' : ''}`}>{names.join(' · ')}</span>
            <span className="rail-usage-meters">
              <span className="k">5h</span>
              <Meter pct={five.pct} level={five.level} label={`${names[0]} 5 hours`} />
              <span className={`v l${five.level}`}>{show(five.pct)}</span>
              <span className="k">wk</span>
              <Meter pct={week.pct} level={week.level} label={`${names[0]} week`} />
              <span className={`v l${week.level}`}>{show(week.pct)}</span>
              {fable && (
                <>
                  <span className="k fable">Fable</span>
                  <Meter pct={fable.pct} level={fable.level} label={`${names[0]} Fable`} />
                  <span className={`v l${fable.level}`}>{show(fable.pct)}</span>
                </>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** The usage of the account a session runs under, for its pane header. */
export function PaneUsage({ session }: { session: Session }) {
  const accounts = useStore((s) => s.status?.accounts) || []
  const a = accounts.find((x) => x.name === session.profile)
  const five = a ? windowOf(a, '5h', a.fiveHour) : { pct: pct(session.fiveHour), level: session.fiveHourLevel, detail: '' }
  const week = a ? windowOf(a, '7d', a.week) : { pct: pct(session.week), level: session.weekLevel, detail: '' }
  const fable = fableOf(a)
  if (five.pct === null && week.pct === null && !fable) return null
  const tip = [
    `${session.profile}${a?.email ? ` (${a.email})` : ''}`,
    `5 hours: ${show(five.pct)}${five.detail ? `, ${five.detail}` : ''}`,
    `Week: ${show(week.pct)}${week.detail ? `, ${week.detail}` : ''}`,
    fable ? `Fable (week): ${show(fable.pct)}${fable.detail ? `, ${fable.detail}` : ''}` : '',
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <span className="pane-usage" title={tip}>
      <span className={`l${five.level}`}>5h {show(five.pct)}</span>
      <span className={`l${week.level}`}>wk {show(week.pct)}</span>
      {fable && <span className={`l${fable.level}`}>Fable {show(fable.pct)}</span>}
    </span>
  )
}
