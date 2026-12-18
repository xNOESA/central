// The terminal workspace: tabs across the top, one to four panes below.
import { useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, Columns2, FileText, GitBranch, Grid2x2, Info, Maximize2, Minimize2, Pencil, Plus, Square, SquareTerminal, X } from 'lucide-react'
import '../styles/terminals.css'
import { DocPicker, DocViewer } from '../components/DocViewer'
import { GitPanel } from '../components/GitPanel'
import { openShell } from '../components/Palette'
import { PinnedPrompt } from '../components/PinnedPrompt'
import { SwitchDialog } from '../components/SwitchDialog'
import { TermIcon } from '../components/TermIcon'
import { TerminalView } from '../components/TerminalView'
import { PaneUsage } from '../components/Usage'
import { Button, Empty } from '../components/ui'
import { api } from '../lib/api'
import { shortPath } from '../lib/format'
import { navigate, useRoute } from '../lib/router'
import { setState, toast, useStore } from '../lib/store'
import type { Session, TermInfo } from '../lib/types'

type Layout = 1 | 2 | 4

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v ? (JSON.parse(v) as T) : fallback
  } catch {
    return fallback
  }
}
function save(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v))
  } catch {}
}

interface Zoom {
  zoomed: boolean
  toggle: () => void
}

interface GitToggle {
  open: boolean
  toggle: () => void
}

function PaneHead({ t, session, focused, zoom, git, onClose }: { t: TermInfo; session?: Session; focused: boolean; zoom?: Zoom; git: GitToggle; onClose: () => void }) {
  const [switching, setSwitching] = useState(false)
  const [picking, setPicking] = useState<DOMRect | null>(null)
  const rename = async () => {
    const title = prompt('Rename terminal', t.title)
    if (title && title.trim()) await api.patch(`/api/terminals/${t.id}`, { title }).catch(() => {})
  }
  return (
    <div
      className={`pane-head ${focused ? 'focused' : ''}`}
      onDoubleClick={(e) => {
        if (zoom && !(e.target as HTMLElement).closest('button')) zoom.toggle()
      }}
    >
      <TermIcon t={t} />
      <span className="pane-title truncate">{t.title}</span>
      <span className="pane-sub truncate">{session ? `${session.stateLabel} · ${session.profile}${session.model ? ` · ${session.model}` : ''}` : shortPath(t.cwd)}</span>
      <span className="spacer" />
      {session && <PaneUsage session={session} />}
      {session?.running && session.managed && (
        <button className="pane-btn" title="Move to another account" onClick={() => setSwitching(true)}>
          <ArrowRightLeft size={13} />
        </button>
      )}
      {session && (
        <button className="pane-btn" title="Session details" onClick={() => navigate(`/sessions/${session.id}`)}>
          <Info size={13} />
        </button>
      )}
      <button
        className={`pane-btn ${picking ? 'on' : ''}`}
        title="Read a Markdown file from this project"
        onClick={(e) => setPicking(picking ? null : e.currentTarget.getBoundingClientRect())}
      >
        <FileText size={13} />
      </button>
      <button className={`pane-btn ${git.open ? 'on' : ''}`} title={git.open ? 'Hide Git' : 'Show Git beside this terminal'} aria-pressed={git.open} onClick={git.toggle}>
        <GitBranch size={13} />
      </button>
      <button className="pane-btn" title="Rename" onClick={rename}>
        <Pencil size={12} />
      </button>
      {zoom && (
        <button
          className={`pane-btn ${zoom.zoomed ? 'on' : ''}`}
          title={zoom.zoomed ? 'Back to the grid (⌘⇧↵)' : 'Fill the whole area for now (⌘⇧↵)'}
          aria-pressed={zoom.zoomed}
          onClick={zoom.toggle}
        >
          {zoom.zoomed ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      )}
      <button className="pane-btn" title="Remove from this pane" onClick={onClose}>
        <X size={14} />
      </button>
      {switching && session && <SwitchDialog session={session} onClose={() => setSwitching(false)} />}
      {picking && <DocPicker cwd={session?.cwd || t.cwd} anchor={picking} onClose={() => setPicking(null)} />}
    </div>
  )
}

export default function TerminalsView() {
  const route = useRoute()
  const terms = useStore((s) => s.terms)
  const sessions = useStore((s) => s.status?.sessions) || []
  const [layout, setLayout] = useState<Layout>(() => load('central.term.layout', 1))
  const [panes, setPanes] = useState<(string | null)[]>(() => load('central.term.panes', [null, null, null, null]))
  const [focus, setFocus] = useState(0)
  // One pane can take the whole area for a while (reading, deciding) and go
  // back. The others stay mounted at their own size underneath, so their
  // terminals aren't resized; only the zoomed one is.
  const [zoom, setZoom] = useState(false)
  const zoomed = zoom && layout > 1 && !!panes[focus]
  // A Markdown file can sit to the right of the panes.
  const docOpen = useStore((s) => s.docs.length > 0 && s.docMode === 'dock')
  const [dockW, setDockW] = useState<number>(() => load('central.doc.dockWidth', 520))
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => save('central.doc.dockWidth', dockW), [dockW])
  const resizeDock = (e: React.PointerEvent) => {
    e.preventDefault()
    const right = body.current?.getBoundingClientRect().right ?? window.innerWidth
    const width = body.current?.getBoundingClientRect().width ?? window.innerWidth
    const move = (ev: PointerEvent) => setDockW(Math.round(Math.max(320, Math.min(width - 360, right - ev.clientX - 5))))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('dragging-doc')
    }
    document.body.classList.add('dragging-doc')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // Each terminal can have a Git panel on its right; which ones do is remembered.
  const [gitOpen, setGitOpen] = useState<Record<string, boolean>>(() => load('central.term.git', {}))
  useEffect(() => save('central.term.git', gitOpen), [gitOpen])
  useEffect(() => {
    if (!terms.length) return // not loaded yet
    setGitOpen((g) => {
      const kept = Object.fromEntries(Object.entries(g).filter(([id, on]) => on && terms.some((t) => t.id === id)))
      return Object.keys(kept).length === Object.keys(g).length ? g : kept
    })
  }, [terms])

  useEffect(() => save('central.term.layout', layout), [layout])
  useEffect(() => save('central.term.panes', panes), [panes])
  // A new layout, or the zoomed pane emptied, ends the zoom.
  useEffect(() => setZoom(false), [layout])
  useEffect(() => {
    if (!panes[focus]) setZoom(false)
  }, [panes, focus])

  // ⌘⇧↵ zooms the focused pane, or goes back to the grid.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key === 'Enter' && layout > 1) {
        e.preventDefault()
        setZoom((z) => !z)
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [layout])

  // Drop panes whose terminals are gone; fill empty panes with unused
  // terminals that are still running. (Filling with an ended one made closing
  // a finished terminal look like nothing happened: the next finished one
  // took its place.) Ended terminals stay one click away in the tabs.
  useEffect(() => {
    setPanes((p) => {
      const ids = new Set(terms.map((t) => t.id))
      const next = p.map((x) => (x && ids.has(x) ? x : null))
      for (let i = 0; i < layout; i++) {
        if (!next[i]) {
          const free = [...terms].reverse().find((t) => !t.exited && !next.includes(t.id))
          if (free) next[i] = free.id
        }
      }
      return JSON.stringify(next) === JSON.stringify(p) ? p : next
    })
  }, [terms, layout])

  // A route like #/terminals/<id> shows that terminal in the focused pane.
  useEffect(() => {
    const id = route.param
    if (!id) return
    setPanes((p) => {
      const at = p.slice(0, layout).indexOf(id)
      if (at >= 0) {
        setFocus(at)
        return p
      }
      const next = [...p]
      next[focus] = id
      return next
    })
  }, [route.param]) // eslint-disable-line react-hooks/exhaustive-deps

  const show = (id: string) => {
    const at = panes.slice(0, layout).indexOf(id)
    if (at >= 0) setFocus(at)
    else
      setPanes((p) => {
        const next = [...p]
        next[focus] = id
        return next
      })
  }

  const closeTerm = async (t: TermInfo) => {
    if (!t.exited && t.kind === 'session') {
      if (!confirm(`“${t.title}” is a running Claude session. Closing ends it (you can resume it later). Close it?`)) return
    }
    await api.del(`/api/terminals/${t.id}`).catch((e) => toast({ title: 'Could not close', body: e.message, kind: 'error' }))
  }

  const sessionFor = (t: TermInfo) => sessions.find((s) => s.terminalId === t.id) || (t.sessionId ? sessions.find((s) => s.id === t.sessionId) : undefined)

  if (terms.length === 0)
    return (
      <div className="view">
        <Empty
          icon={<SquareTerminal size={28} />}
          title="No terminals open"
          action={
            <div className="row">
              <Button variant="primary" icon={<Plus size={15} />} onClick={() => setState({ newSession: {} })}>
                New session
              </Button>
              <Button icon={<SquareTerminal size={15} />} onClick={() => openShell()}>
                New terminal
              </Button>
            </div>
          }
        >
          Terminals keep running when you close the window. Sessions started here can be moved between accounts from the pane header.
        </Empty>
      </div>
    )

  return (
    <div className="terms-view">
      <div className="terms-bar">
        <div className="terms-tabs">
          {terms.map((t) => {
            const visible = panes.slice(0, layout).includes(t.id)
            return (
              <button key={t.id} className={`term-tab ${visible ? 'visible' : ''}`} aria-selected={panes[focus] === t.id} onClick={() => show(t.id)} title={t.command}>
                <TermIcon t={t} />
                <span className="truncate">{t.title}</span>
                <span
                  className="x"
                  role="button"
                  aria-label={`Close ${t.title}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    closeTerm(t)
                  }}
                >
                  <X size={12} />
                </span>
              </button>
            )
          })}
          <button className="term-tab" onClick={() => openShell(undefined)} title="New terminal">
            <Plus size={14} />
          </button>
        </div>
        <div className="row" style={{ gap: 2 }}>
          {([1, 2, 4] as Layout[]).map((l) => (
            <button key={l} className="term-tab" aria-selected={layout === l} onClick={() => setLayout(l)} title={l === 1 ? 'One pane' : l === 2 ? 'Side by side' : 'Grid'}>
              {l === 1 ? <Square size={13} /> : l === 2 ? <Columns2 size={14} /> : <Grid2x2 size={14} />}
            </button>
          ))}
          <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => setState({ newSession: {} })} style={{ marginLeft: 8 }}>
            New session
          </Button>
        </div>
      </div>
      <div className="terms-body" ref={body}>
        <div className={`panes l${layout} ${zoomed ? 'zoomed' : ''}`}>
          {panes.slice(0, layout).map((id, i) => {
            const t = terms.find((x) => x.id === id)
            const covered = zoomed && focus !== i
            const prompt = t && sessionFor(t)?.lastPrompt
            return (
              <div
                key={i}
                className={`pane ${focus === i && layout > 1 ? 'focused' : ''} ${zoomed && focus === i ? 'zoom' : ''}`}
                aria-hidden={covered || undefined}
                onMouseDown={() => setFocus(i)}
              >
                {t ? (
                  <>
                    <PaneHead
                      t={t}
                      session={sessionFor(t)}
                      focused={focus === i}
                      zoom={
                        layout > 1
                          ? {
                              zoomed: zoomed && focus === i,
                              toggle: () => {
                                setFocus(i)
                                setZoom(!(zoomed && focus === i))
                              },
                            }
                          : undefined
                      }
                      git={{ open: !!gitOpen[t.id], toggle: () => setGitOpen((g) => ({ ...g, [t.id]: !g[t.id] })) }}
                      onClose={() =>
                        setPanes((p) => {
                          const n = [...p]
                          n[i] = null
                          return n
                        })
                      }
                    />
                    {prompt && <PinnedPrompt key={`prompt-${t.id}`} prompt={prompt} />}
                    <div className="pane-body">
                      <TerminalView key={t.id} id={t.id} info={t} autoFocus={focus === i} />
                      {gitOpen[t.id] && <GitPanel key={`git-${t.id}`} cwd={sessionFor(t)?.cwd || t.cwd} paused={covered} />}
                    </div>
                  </>
                ) : (
                  <div className="pane-empty">
                    <p>Pick a tab above, or</p>
                    <button className="btn sm" onClick={() => openShell()}>
                      <Plus size={13} /> New terminal
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {docOpen && (
          <>
            <div className="doc-split" role="separator" aria-orientation="vertical" aria-label="Resize the Markdown panel" onPointerDown={resizeDock} />
            <div className="doc-dock" style={{ width: dockW }}>
              <DocViewer mode="dock" />
            </div>
          </>
        )}
      </div>
    </div>
  )
}
