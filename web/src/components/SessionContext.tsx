// What fills a session's context now: one thin bar split by kind, the largest
// items, and when to compact or clear. Setup and Claude's output are measured;
// the rest is split by size so the parts add up to the real total.
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api } from '../lib/api'
import { tokens as fmtTokens } from '../lib/format'
import type { Session } from '../lib/types'
import { Button } from './ui'

type Category = 'setup' | 'tools' | 'claude' | 'edits' | 'added'
interface Data {
  total: number | null
  pct: number | null
  compactions: number
  turns: number
  thinking: number
  categories: { key: Category; label: string; tokens: number }[]
  top: { label: string; category: Category; count: number; tokens: number }[]
  advice: string[]
}

const HINT: Record<Category, string> = {
  setup: 'Claude Code’s prompt and tools, CLAUDE.md, memory, skills, and the summary after a compaction: what was there at the first reply',
  tools: 'What tools returned: files read, command output, search results',
  claude: 'Everything Claude wrote, tool calls and thinking included',
  edits: 'The text of edits and new files (part of what Claude wrote)',
  added: 'Your messages, hook output, reminders, notifications and skill text',
}

export function SessionContext({ s }: { s: Session }) {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [hover, setHover] = useState<Category | null>(null)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      setData(await api.get<Data>(`/api/sessions/${s.id}/context`))
      setError('')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }, [s.id])

  useEffect(() => {
    setData(null)
    load()
  }, [load])
  // Follow a running session as it works.
  useEffect(() => {
    if (!s.running) return
    const t = setInterval(load, 30_000)
    return () => clearInterval(t)
  }, [s.running, load])

  if (error) return null // nothing recorded yet; the conversation section says so
  const total = data?.total || 0
  const cats = (data?.categories || []).filter((c) => c.tokens > 0)
  const share = (n: number) => (total ? `${Math.round((n / total) * 100)}%` : '')

  return (
    <section className="sc" aria-label="What is in this session's context">
      <div className="section-title">
        <span>What’s in its context</span>
        {data?.total ? (
          <span className="muted small">
            {fmtTokens(total)} tokens{data.pct !== null ? ` · ${Math.round(data.pct)}% of the window` : ''}
            {data.compactions ? ' · since the last compaction' : ''}
          </span>
        ) : null}
        <span className="spacer" />
        <Button variant="quiet" iconOnly icon={<RefreshCw size={14} className={busy ? 'spin' : ''} />} onClick={load} aria-label="Read again" title="Read again" />
      </div>
      {data && total > 0 && (
        <>
          <div className="sc-bar" role="img" aria-label={cats.map((c) => `${c.label} ${fmtTokens(c.tokens)}`).join(', ')}>
            {cats.map((c) => (
              <span
                key={c.key}
                className={`sc-seg c-${c.key} ${hover && hover !== c.key ? 'dim' : ''}`}
                style={{ flexGrow: c.tokens, flexBasis: 0 }}
                title={`${c.label}: ${fmtTokens(c.tokens)} tokens (${share(c.tokens)})`}
                onMouseEnter={() => setHover(c.key)}
                onMouseLeave={() => setHover(null)}
              />
            ))}
          </div>
          <div className="sc-legend">
            {cats.map((c) => (
              <span
                key={c.key}
                className={`sc-legend-item ${hover === c.key ? 'on' : ''}`}
                title={HINT[c.key] + (c.key === 'claude' && data.thinking ? ` (${fmtTokens(data.thinking)} of it thinking)` : '')}
                onMouseEnter={() => setHover(c.key)}
                onMouseLeave={() => setHover(null)}
              >
                <span className={`sc-swatch c-${c.key}`} />
                {c.label}
                <span className="num muted">
                  {fmtTokens(c.tokens)} · {share(c.tokens)}
                </span>
              </span>
            ))}
          </div>
          {data.advice.length > 0 && (
            <ul className="sc-advice small">
              {data.advice.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          )}
          {data.top.length > 0 && (
            <div className="sc-top">
              <div className="xs muted">Largest items</div>
              {data.top.slice(0, 8).map((t) => (
                <div key={t.label} className="sc-top-row small">
                  <span className={`sc-swatch c-${t.category}`} />
                  <span className="truncate mono" title={t.label}>
                    {t.label}
                  </span>
                  <span className="muted num">
                    {t.count > 1 ? `${t.count}× · ` : ''}
                    {fmtTokens(t.tokens)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
