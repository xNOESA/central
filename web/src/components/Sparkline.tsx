// A small line over time, with the value of the point under the pointer.
import { useState } from 'react'

export interface Point {
  at: number
  value: number
}

export function Sparkline({ points, format, label, width = 120, height = 26 }: { points: Point[]; format: (v: number) => string; label: string; width?: number; height?: number }) {
  const [hover, setHover] = useState<number | null>(null)
  if (points.length < 2) return null
  const pad = 4
  const min = Math.min(...points.map((p) => p.value))
  const max = Math.max(...points.map((p) => p.value))
  const span = max - min || 1
  const x = (i: number) => pad + (i / (points.length - 1)) * (width - pad * 2)
  const y = (v: number) => height - pad - ((v - min) / span) * (height - pad * 2)
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const at = hover ?? points.length - 1
  const first = points[0]
  const last = points[points.length - 1]
  return (
    <span className="spark" aria-label={`${label}: from ${format(first.value)} on ${day(first.at)} to ${format(last.value)} on ${day(last.at)}`} role="img">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          const i = Math.round(((e.clientX - r.left - pad) / (r.width - pad * 2)) * (points.length - 1))
          setHover(Math.max(0, Math.min(points.length - 1, i)))
        }}
        onMouseLeave={() => setHover(null)}
      >
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hover !== null && <line x1={x(at)} x2={x(at)} y1={pad / 2} y2={height - pad / 2} stroke="var(--line-strong, var(--ink-4))" strokeWidth={1} />}
        <circle cx={x(at)} cy={y(points[at].value)} r={4} fill="var(--accent)" stroke="var(--raised)" strokeWidth={2} />
      </svg>
      {hover !== null && (
        <span className="spark-tip" style={{ left: x(at) }}>
          {day(points[at].at)} · {format(points[at].value)}
        </span>
      )}
    </span>
  )
}
