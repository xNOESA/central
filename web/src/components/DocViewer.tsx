// Read Markdown next to the terminals, or in a window floating over Central.
// The file is read again every two seconds (cheaply: the server answers
// "unchanged" by mtime), so a plan Claude is still writing stays current.
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Code2, Copy, ExternalLink, FileText, FolderOpen, PanelRight, PictureInPicture2, X } from 'lucide-react'
import { api, q } from '../lib/api'
import { closeDoc, type DocData, type DocEntry, linkTarget, openDoc, type Recent, renderDoc, setDocMode, slug } from '../lib/docs'
import { ago } from '../lib/format'
import { openExternal } from '../lib/links'
import { setState, toast, useStore } from '../lib/store'
import { Spinner } from './ui'
import '../styles/docs.css'

export function DocViewer({ mode, onHeadPointerDown }: { mode: 'dock' | 'float'; onHeadPointerDown?: (e: ReactPointerEvent) => void }) {
  const docs = useStore((s) => s.docs)
  const active = useStore((s) => s.docActive)
  const [data, setData] = useState<DocData | null>(null)
  const [error, setError] = useState('')
  const [source, setSource] = useState(false)
  const [updated, setUpdated] = useState(false)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!active) return
    let stop = false
    let mtime: number | null = null
    let timer: ReturnType<typeof setTimeout>
    let flash: ReturnType<typeof setTimeout>
    setData(null)
    setError('')
    const tick = async () => {
      try {
        const r = await api.get<DocData & { unchanged?: boolean }>(`/api/docs/file${q({ path: active, since: mtime ?? undefined })}`)
        if (stop) return
        setError('')
        if (!r.unchanged) {
          const changed = mtime !== null
          mtime = r.mtime
          setData(r)
          if (changed) {
            setUpdated(true)
            clearTimeout(flash)
            flash = setTimeout(() => setUpdated(false), 1800)
          }
        }
      } catch (e: any) {
        if (!stop) setError(e.message) // keep the last text; the file may come back
      }
      if (!stop) timer = setTimeout(tick, document.hidden ? 8000 : 2000)
    }
    tick()
    return () => {
      stop = true
      clearTimeout(timer)
      clearTimeout(flash)
    }
  }, [active])

  const html = useMemo(() => (data && !source ? renderDoc(data.content, data.dir) : ''), [data, source])

  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a || !data) return
    e.preventDefault()
    const t = linkTarget(a.getAttribute('href') || '')
    if (t.kind === 'external') openExternal(t.value)
    else if (t.kind === 'doc') openDoc(t.value, data.dir)
    else if (t.kind === 'anchor') {
      const h = Array.from(body.current?.querySelectorAll('h1,h2,h3,h4,h5,h6') || []).find((x) => slug(x.textContent || '') === t.value)
      h?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else if (t.value) toast({ title: 'Central opens Markdown files here', body: t.value })
  }

  const copy = async () => {
    if (!data) return
    try {
      await navigator.clipboard.writeText(data.path)
      toast({ title: 'Path copied', body: data.display, kind: 'success' }, 2000)
    } catch {}
  }
  const open = (reveal: boolean) => data && api.post('/api/docs/open', { path: data.path, reveal }).catch((e) => toast({ title: 'Could not open', body: e.message, kind: 'error' }))

  if (!active) return null
  const current = docs.find((d) => d.path === active)
  return (
    <section className={`doc ${mode}`} aria-label={`Markdown: ${current?.name || ''}`}>
      <header className="doc-head" onPointerDown={onHeadPointerDown}>
        <FileText size={14} className="doc-icon" />
        <div className="doc-title">
          <span className="doc-name truncate">{current?.name}</span>
          {data && (
            <span className="doc-path truncate" title={data.path}>
              {data.display.replace(/\/[^/]+$/, '/')}
            </span>
          )}
        </div>
        {updated && <span className="doc-updated">Updated</span>}
        <span className="spacer" />
        <button
          className={`doc-btn ${source ? 'on' : ''}`}
          aria-pressed={source}
          title={source ? 'Show it rendered' : 'Show the Markdown source'}
          onClick={() => setSource(!source)}
        >
          <Code2 size={14} />
        </button>
        <button className="doc-btn" title="Copy the path" onClick={copy}>
          <Copy size={13} />
        </button>
        <button className="doc-btn" title="Open in its default app" onClick={() => open(false)}>
          <ExternalLink size={13} />
        </button>
        <button className="doc-btn" title="Show in Finder" onClick={() => open(true)}>
          <FolderOpen size={13} />
        </button>
        <button
          className="doc-btn"
          title={mode === 'dock' ? 'Float it in a window' : 'Put it next to the terminals'}
          onClick={() => setDocMode(mode === 'dock' ? 'float' : 'dock')}
        >
          {mode === 'dock' ? <PictureInPicture2 size={14} /> : <PanelRight size={14} />}
        </button>
        <button className="doc-btn" title={docs.length > 1 ? 'Close this file' : 'Close'} onClick={() => closeDoc(active)}>
          <X size={14} />
        </button>
      </header>
      {docs.length > 1 && (
        <nav className="doc-tabs" aria-label="Open files">
          {docs.map((d) => (
            <span key={d.path} className={`doc-tab ${d.path === active ? 'on' : ''}`} title={d.path}>
              <button onClick={() => setState({ docActive: d.path })}>{d.name}</button>
              <button className="x" aria-label={`Close ${d.name}`} onClick={() => closeDoc(d.path)}>
                <X size={11} />
              </button>
            </span>
          ))}
        </nav>
      )}
      {error && <div className="doc-error">{error}</div>}
      <div className="doc-body" ref={body} onClick={onClick}>
        {!data && !error && (
          <div className="doc-loading">
            <Spinner />
          </div>
        )}
        {data && (source ? <pre className="doc-source">{data.content}</pre> : <article className="prose doc-prose" dangerouslySetInnerHTML={{ __html: html }} />)}
      </div>
    </section>
  )
}

const GEOMETRY = 'central.doc.float'
interface Geometry {
  x: number
  y: number
  w: number
  h: number
}
function loadGeometry(): Geometry {
  const w = Math.min(640, window.innerWidth - 48)
  const fallback = { w, h: Math.min(760, Math.round(window.innerHeight * 0.78)), x: window.innerWidth - w - 24, y: 64 }
  try {
    const g = JSON.parse(localStorage.getItem(GEOMETRY) || 'null')
    if (g && [g.x, g.y, g.w, g.h].every((n) => typeof n === 'number')) return g
  } catch {}
  return fallback
}
const clampTo = (g: Geometry): Geometry => {
  const w = Math.max(320, Math.min(g.w, window.innerWidth - 16))
  const h = Math.max(220, Math.min(g.h, window.innerHeight - 16))
  return { w, h, x: Math.max(8, Math.min(g.x, window.innerWidth - w - 8)), y: Math.max(8, Math.min(g.y, window.innerHeight - h - 8)) }
}

/** The viewer as a window over Central: drag it by its header, resize from the corner. */
export function DocFloat() {
  const [g, setG] = useState<Geometry>(() => clampTo(loadGeometry()))
  const box = useRef<HTMLDivElement>(null)
  const save = (next: Geometry) => {
    try {
      localStorage.setItem(GEOMETRY, JSON.stringify(next))
    } catch {}
  }
  useEffect(() => {
    const onResize = () => setG((cur) => clampTo(cur))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // The corner handle is CSS resize; keep the size it leaves.
  useEffect(() => {
    if (!box.current) return
    let t: ReturnType<typeof setTimeout>
    const ro = new ResizeObserver(() => {
      clearTimeout(t)
      t = setTimeout(() => {
        const el = box.current
        if (!el) return
        setG((cur) => {
          const next = { ...cur, w: el.offsetWidth, h: el.offsetHeight }
          save(next)
          return next
        })
      }, 150)
    })
    ro.observe(box.current)
    return () => {
      ro.disconnect()
      clearTimeout(t)
    }
  }, [])

  const drag = (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest('button') || e.button !== 0) return
    e.preventDefault()
    const sx = e.clientX
    const sy = e.clientY
    const start = g
    let last = g
    const move = (ev: PointerEvent) => {
      last = clampTo({ ...start, x: start.x + ev.clientX - sx, y: start.y + ev.clientY - sy })
      setG(last)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('dragging-doc')
      save(last)
    }
    document.body.classList.add('dragging-doc')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="doc-float" ref={box} style={{ left: g.x, top: g.y, width: g.w, height: g.h }}>
      <DocViewer mode="float" onHeadPointerDown={drag} />
    </div>
  )
}

/** Recent Markdown in a terminal's project (and recent plans), to open one. */
export function DocPicker({ cwd, anchor, onClose }: { cwd: string; anchor: DOMRect; onClose: () => void }) {
  const [data, setData] = useState<Recent | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api
      .get<Recent>(`/api/docs/recent${q({ cwd })}`)
      .then(setData)
      .catch((e) => setError(e.message))
  }, [cwd])
  useEffect(() => {
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    setTimeout(() => window.addEventListener('mousedown', down))
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key)
    }
  }, [onClose])

  const f = filter.trim().toLowerCase()
  const match = (e: DocEntry) => !f || e.rel.toLowerCase().includes(f)
  const files = (data?.files || []).filter(match)
  const plans = (data?.plans || []).filter(match)
  const pick = (path: string) => {
    openDoc(path, cwd)
    onClose()
  }
  const submit = () => {
    const first = plans[0] || files[0]
    if (filter.trim() && (filter.includes('/') || /\.(md|markdown|mdx)$/i.test(filter.trim())) && !first) pick(filter.trim())
    else if (first) pick(first.path)
  }
  const left = Math.max(8, Math.min(anchor.right - 380, window.innerWidth - 388))
  const Row = ({ e }: { e: DocEntry }) => (
    <button className="dp-row" onClick={() => pick(e.path)} title={e.path}>
      <FileText size={13} />
      <span className="truncate">{e.rel}</span>
      <span className="muted xs num">{ago(e.mtime)}</span>
    </button>
  )
  return (
    <div className="doc-picker" ref={ref} style={{ left, top: anchor.bottom + 6 }} role="dialog" aria-label="Open a Markdown file">
      <input
        autoFocus
        placeholder="Filter, or type a path to a .md file"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <div className="dp-list">
        {!data && !error && (
          <div className="dp-empty">
            <Spinner />
          </div>
        )}
        {error && <div className="dp-empty">{error}</div>}
        {plans.length > 0 && <div className="dp-group">Plans</div>}
        {plans.map((e) => (
          <Row key={e.path} e={e} />
        ))}
        {data && <div className="dp-group">Recently changed in {data.display}</div>}
        {files.map((e) => (
          <Row key={e.path} e={e} />
        ))}
        {data && !files.length && !plans.length && <div className="dp-empty">{f ? 'No match. Press ↵ to open it as a path.' : 'No Markdown files here.'}</div>}
      </div>
    </div>
  )
}
