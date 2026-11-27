// The always-loaded token budget: one calm bar, broken down by file.
import { useMemo, useState } from 'react'
import { tokens as fmtTokens } from '../../lib/format'
import type { ContextFile, Kind } from './shared'

const WINDOW = 200_000

interface Segment {
  key: string
  label: string
  sub: string
  tokens: number
  kind: Kind | 'global'
  fileId?: string
}

const DESC_LABEL: Partial<Record<Kind, string>> = {
  agents: 'Agent descriptions',
  commands: 'Command descriptions',
  skills: 'Skill descriptions',
}

/** Build segments: whole files for instructions, rules and memory; descriptions grouped by kind. */
function segments(files: ContextFile[], scopeLabel: (f: ContextFile) => string): Segment[] {
  const out: Segment[] = []
  const grouped = new Map<string, Segment>()
  for (const f of files) {
    if (!f.exists || f.alwaysTokens <= 0) continue
    if (f.loading === 'description') {
      const key = `${f.scope}:${f.kind}`
      const g = grouped.get(key) || { key, label: DESC_LABEL[f.kind] || f.kind, sub: scopeLabel(f), tokens: 0, kind: f.kind }
      g.tokens += f.alwaysTokens
      grouped.set(key, g)
      continue
    }
    const imports = f.imports.reduce((n, i) => n + i.tokens, 0)
    out.push({
      key: f.id,
      label: f.name,
      sub: [scopeLabel(f), imports ? `${fmtTokens(imports)} from imports` : ''].filter(Boolean).join(' · '),
      tokens: f.alwaysTokens,
      kind: f.kind,
      fileId: f.id,
    })
  }
  for (const g of grouped.values()) {
    const n = files.filter((f) => `${f.scope}:${f.kind}` === g.key && f.exists).length
    g.sub = [g.sub, `${n} ${n === 1 ? 'file' : 'files'}`].filter(Boolean).join(' · ')
    out.push(g)
  }
  return out.sort((a, b) => b.tokens - a.tokens)
}

export function Budget({
  files,
  onDemand,
  showScope,
  onSelect,
}: {
  files: ContextFile[]
  onDemand: number
  showScope: boolean
  onSelect: (id: string) => void
}) {
  const [hover, setHover] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const segs = useMemo(() => segments(files, (f) => (showScope ? (f.scope === 'global' ? 'Global' : 'Project') : '')), [files, showScope])
  const total = segs.reduce((n, s) => n + s.tokens, 0)
  const pct = (total / WINDOW) * 100
  const legend = expanded ? segs : segs.slice(0, 6)

  return (
    <section className="panel ctx-budget" aria-label="Always-loaded context">
      <div className="ctx-budget-head">
        <div>
          <div className="ctx-budget-total">
            <span className="num">{fmtTokens(total)}</span> <span className="ctx-budget-unit">tokens always loaded</span>
          </div>
          <div className="small muted">
            {total === 0
              ? 'Nothing is loaded up front yet. Add a CLAUDE.md to give Claude a head start.'
              : `About ${pct < 0.1 ? '<0.1' : pct.toFixed(pct < 10 ? 1 : 0)}% of a 200k context window, before you type anything.`}
          </div>
        </div>
        {onDemand > 0 && (
          <div className="ctx-budget-ondemand small" title="Bodies of agents, commands, skills, nested CLAUDE.md files and memory notes; read only when used.">
            <span className="ctx-swatch lazy" /> <span className="num">{fmtTokens(onDemand)}</span> more on demand
          </div>
        )}
      </div>

      {total > 0 && (
        <div className="ctx-bar" role="img" aria-label={`Always loaded: ${total} tokens across ${segs.length} sources`}>
          {segs.map((s) => (
            <span
              key={s.key}
              className={`ctx-seg k-${s.kind} ${hover && hover !== s.key ? 'dim' : ''} ${s.fileId ? 'link' : ''}`}
              style={{ flexGrow: s.tokens, flexBasis: 0 }}
              title={`${s.label}: ${fmtTokens(s.tokens)} tokens`}
              onMouseEnter={() => setHover(s.key)}
              onMouseLeave={() => setHover(null)}
              onClick={() => s.fileId && onSelect(s.fileId)}
            />
          ))}
        </div>
      )}

      {segs.length > 0 && (
        <div className="ctx-legend">
          {legend.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`ctx-legend-item ${hover === s.key ? 'on' : ''}`}
              onMouseEnter={() => setHover(s.key)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(s.key)}
              onBlur={() => setHover(null)}
              onClick={() => s.fileId && onSelect(s.fileId)}
              disabled={!s.fileId}
            >
              <span className={`ctx-swatch k-${s.kind}`} />
              <span className="truncate">
                {s.label}
                {s.sub && <span className="muted"> · {s.sub}</span>}
              </span>
              <span className="num muted">{fmtTokens(s.tokens)}</span>
            </button>
          ))}
          {segs.length > 6 && (
            <button type="button" className="ctx-legend-more xs" onClick={() => setExpanded((v) => !v)}>
              {expanded ? 'Show fewer' : `Show ${segs.length - 6} more`}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
