// One xterm.js view attached to a server-side PTY. Several views may attach
// to the same terminal; the server replays scrollback on attach.
import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { RotateCcw, X } from 'lucide-react'
import { on, send } from '../lib/socket'
import { api } from '../lib/api'
import { openExternal } from '../lib/links'
import { getState, toast } from '../lib/store'
import { navigate } from '../lib/router'
import type { TermInfo } from '../lib/types'

const PALETTE = {
  foreground: '#cfd8df',
  cursor: '#9ccfc0',
  cursorAccent: '#0f171f',
  selectionBackground: 'rgba(125, 184, 167, 0.28)',
  black: '#1f2b37',
  red: '#e0928d',
  green: '#8cc5a8',
  yellow: '#dcc189',
  blue: '#8fb3e0',
  magenta: '#b3a6e0',
  cyan: '#7cc4c4',
  white: '#c9d3da',
  brightBlack: '#5d6e7e',
  brightRed: '#eeb0ab',
  brightGreen: '#a9d8c0',
  brightYellow: '#ead3a3',
  brightBlue: '#b0cbef',
  brightMagenta: '#cbc1ee',
  brightCyan: '#a1d9d9',
  brightWhite: '#eef3f6',
}

function termBg() {
  return getComputedStyle(document.documentElement).getPropertyValue('--term-bg').trim() || '#141d27'
}

export function TerminalView({ id, autoFocus = true, info }: { id: string; autoFocus?: boolean; info?: TermInfo }) {
  const host = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const [exited, setExited] = useState<{ code: number } | null>(null)
  const [gone, setGone] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!host.current) return
    setExited(null)
    setGone(false)
    const term = new Terminal({
      fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace",
      fontSize: 13,
      lineHeight: 1.25,
      letterSpacing: 0,
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorWidth: 2,
      allowProposedApi: true,
      scrollback: 10000,
      macOptionIsMeta: true,
      theme: { ...PALETTE, background: termBg() },
      // Hyperlinks a program prints (OSC 8, as Claude Code does): open them
      // directly. xterm's default asks with confirm() and then opens a blank
      // window, which Central.app refuses, so those links did nothing there.
      linkHandler: {
        activate: (_e, uri) => openExternal(uri),
        hover: (_e, uri) => {
          if (host.current) host.current.title = uri
        },
        leave: () => {
          if (host.current) host.current.title = ''
        },
      },
    })
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon((_e, uri) => openExternal(uri)))
    const uni = new Unicode11Addon()
    term.loadAddon(uni)
    term.unicode.activeVersion = '11'
    term.open(host.current)
    // GPU rendering is opt-in (Settings); the DOM renderer works everywhere.
    let useGl = false
    try {
      useGl = localStorage.getItem('central.renderer') === 'webgl'
    } catch {}
    if (useGl) import('@xterm/addon-webgl')
      .then(({ WebglAddon }) => {
        if (termRef.current !== term) return
        const gl = new WebglAddon()
        gl.onContextLoss(() => gl.dispose())
        term.loadAddon(gl)
      })
      .catch(() => {})

    // Let app shortcuts (⌘K, ⌘`, ⌘J, ⌘⇧↵ to zoom a pane) pass through the terminal.
    term.attachCustomKeyEventHandler((e) => {
      if (e.metaKey && ['k', '`', 'j', '1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(e.key)) return false
      if (e.metaKey && e.shiftKey && e.key === 'Enter') return false
      return true
    })

    let lastSize = ''
    const doFit = () => {
      try {
        fit.fit()
      } catch {
        return
      }
      const size = `${term.cols}x${term.rows}`
      if (size !== lastSize && term.cols > 0) {
        lastSize = size
        send({ t: 'term.resize', id, cols: term.cols, rows: term.rows })
      }
    }

    const offs = [
      on('term.replay', (m) => {
        if (m.id !== id) return
        term.reset()
        term.write(m.d)
        setExited(m.exited ? { code: m.exited.code } : null)
        requestAnimationFrame(doFit)
      }),
      on('term.out', (m) => m.id === id && term.write(m.d)),
      on('term.exit', (m) => m.id === id && setExited({ code: m.code })),
      on('term.gone', (m) => m.id === id && setGone(true)),
      on('open', () => send({ t: 'term.attach', id })),
    ]
    const dataSub = term.onData((d) => send({ t: 'term.in', id, d }))
    send({ t: 'term.attach', id })

    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(doFit)
    })
    ro.observe(host.current)
    const onFocus = () => {
      lastSize = ''
      doFit()
    }
    host.current.addEventListener('focusin', onFocus)
    if (autoFocus) setTimeout(() => term.focus(), 30)

    // Follow theme changes.
    const mo = new MutationObserver(() => {
      term.options.theme = { ...PALETTE, background: termBg() }
    })
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

    const el = host.current
    return () => {
      offs.forEach((o) => o())
      dataSub.dispose()
      ro.disconnect()
      mo.disconnect()
      el.removeEventListener('focusin', onFocus)
      send({ t: 'term.detach', id })
      termRef.current = null
      term.dispose()
    }
  }, [id, autoFocus])

  const close = async () => {
    await api.del(`/api/terminals/${id}`).catch((e) => toast({ title: 'Could not close the terminal', body: e.message, kind: 'error' }))
  }

  const resume = async () => {
    if (!info?.sessionId || busy) return
    setBusy(true)
    try {
      // The server reports a resume cs refuses at once, so this terminal
      // stays as it is and the reason shows.
      const t = await api.post<TermInfo>(`/api/sessions/${info.sessionId}/resume`, {})
      await api.del(`/api/terminals/${id}`).catch(() => {})
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ title: 'Could not resume the session', body: e.message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const restart = async () => {
    if (!info) return
    try {
      const t = await api.post<TermInfo>('/api/terminals', { cwd: info.cwd, title: info.title })
      await api.del(`/api/terminals/${id}`).catch(() => {})
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ title: 'Could not open a shell', body: e.message, kind: 'error' })
    }
  }

  return (
    <div className="term-shell" onMouseDown={() => termRef.current?.focus()}>
      <div className="term-host" ref={host} />
      {(exited || gone) && (
        // Its own clicks: the shell's mousedown handler would move focus into the terminal.
        <div className="term-overlay" onMouseDown={(e) => e.stopPropagation()}>
          <span>{gone ? 'This terminal has closed.' : `Finished${exited && exited.code !== 0 ? ` with code ${exited.code}` : ''}.`}</span>
          {!gone && info?.sessionId && (
            <button className="btn sm" onClick={resume} disabled={busy}>
              <RotateCcw size={13} className={busy ? 'spin' : ''} /> {busy ? 'Resuming…' : 'Resume session'}
            </button>
          )}
          {!gone && !info?.sessionId && info?.kind === 'shell' && (
            <button className="btn sm" onClick={restart}>
              <RotateCcw size={13} /> New shell here
            </button>
          )}
          <button className="btn sm" onClick={close}>
            <X size={13} /> Close
          </button>
        </div>
      )}
    </div>
  )
}
