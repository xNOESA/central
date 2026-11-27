export function ago(t: string | number | null | undefined) {
  if (!t) return ''
  const ms = Date.now() - (typeof t === 'number' ? t : Date.parse(t))
  if (!isFinite(ms)) return ''
  const s = Math.round(ms / 1000)
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 36) return `${h}h ago`
  const d = Math.round(h / 24)
  if (d < 14) return `${d}d ago`
  return new Date(typeof t === 'number' ? t : Date.parse(t)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function duration(from: string | number | null | undefined) {
  if (!from) return ''
  const ms = Date.now() - (typeof from === 'number' ? from : Date.parse(from))
  const m = Math.floor(ms / 60000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

export function money(v: number | null | undefined) {
  if (v === null || v === undefined) return ''
  if (v > 0 && v < 0.01) return '<$0.01'
  return `$${v.toFixed(2)}`
}

export function bytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function shortPath(p: string, home?: string) {
  if (!p) return ''
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p.replace(/^\/Users\/[^/]+/, '~')
}

export function tokens(n: number) {
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`
  return String(n)
}

export function pct(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)%/.exec(text || '')
  return m ? Number(m[1]) : null
}

export function plural(n: number, one: string, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`
}
