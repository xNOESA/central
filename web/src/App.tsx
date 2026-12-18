import { lazy, Suspense, useEffect, useState } from 'react'
import { CheckCircle2, Info, KeyRound, X, XCircle } from 'lucide-react'
import { DocFloat } from './components/DocViewer'
import { Drawer } from './components/Drawer'
import { NewSessionDialog } from './components/NewSession'
import { Palette } from './components/Palette'
import { NAV, Rail } from './components/Rail'
import { Spinner } from './components/ui'
import { api } from './lib/api'
import { navigate, useRoute } from './lib/router'
import { applyTheme, dismissToast, getState, native, setState, toast, useStore } from './lib/store'
import type { Settings, Status, TermInfo } from './lib/types'
import TodayView from './views/Today'

const viewModules = import.meta.glob<{ default: React.ComponentType }>(['./views/*.tsx', '!./views/Today.tsx'])
const NotReady = () => <div className="empty" style={{ flex: 1 }}>This view isn't available yet.</div>
const view = (name: string) => lazy(() => viewModules[`./views/${name}.tsx`]?.() ?? Promise.resolve({ default: NotReady }))
const SessionsView = view('Sessions')
const TerminalsView = view('Terminals')
const ProjectsView = view('Projects')
const ContextView = view('Context')
const McpView = view('Mcp')
const AccountsView = view('Accounts')
const SettingsView = view('Settings')

function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind || ''}`}>
          <span style={{ marginTop: 1, color: t.kind === 'error' ? 'var(--rose)' : t.kind === 'success' ? 'var(--accent)' : 'var(--lavender)' }}>
            {t.kind === 'error' ? <XCircle size={16} /> : t.kind === 'success' ? <CheckCircle2 size={16} /> : <Info size={16} />}
          </span>
          <div className="grow">
            <b>{t.title}</b>
            {t.body && <span className="muted" style={{ whiteSpace: 'pre-wrap' }}>{t.body}</span>}
            {t.action && (
              <div style={{ marginTop: 6 }}>
                <button
                  className="btn sm"
                  onClick={() => {
                    t.action!.run()
                    dismissToast(t.id)
                  }}
                >
                  {t.action.label}
                </button>
              </div>
            )}
          </div>
          <button className="btn quiet sm icon" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}

function Locked() {
  return (
    <div className="empty" style={{ height: '100%' }}>
      <KeyRound size={28} />
      <h3>Central is locked</h3>
      <p>
        For safety, Central only opens from its own link. Run <code>central</code> in a terminal, or open the Central app.
      </p>
    </div>
  )
}

function useShortcuts() {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) return
      if (e.key === 'k') {
        e.preventDefault()
        setState((s) => ({ paletteOpen: !s.paletteOpen }))
      } else if (e.key === '`' || e.key === 'j') {
        e.preventDefault()
        setState((s) => ({ drawerOpen: !s.drawerOpen }))
      } else if (e.metaKey && /^[1-7]$/.test(e.key)) {
        const n = NAV.find((x) => x.key === e.key)
        if (n) {
          e.preventDefault()
          navigate('/' + n.view)
        }
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])
}

export default function App() {
  const route = useRoute()
  const locked = useStore((s) => s.locked)
  const palette = useStore((s) => s.paletteOpen)
  const drawer = useStore((s) => s.drawerOpen)
  const newSession = useStore((s) => s.newSession)
  // The Markdown viewer floats when asked to, and anywhere but the terminals (where it docks).
  const docFloat = useStore((s) => s.docs.length > 0 && s.docMode === 'float')
  const docsOpen = useStore((s) => s.docs.length > 0)
  const status = useStore((s) => s.status)
  useShortcuts()
  useEffect(() => native({ theme: getState().theme }), [])

  useEffect(() => {
    api.get<Status>('/api/status').then((status) => setState({ status })).catch(() => {})
    api.get<TermInfo[]>('/api/terminals').then((terms) => setState({ terms })).catch(() => {})
    api
      .get<Settings>('/api/settings')
      .then((settings) => {
        setState({ settings })
        let local: string | null = null
        try {
          local = localStorage.getItem('central.theme')
        } catch {}
        if (!local) applyTheme(settings.theme)
      })
      .catch(() => {})
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      let local: string | null = null
      try {
        local = localStorage.getItem('central.theme')
      } catch {}
      if (!local && getState().settings?.theme !== 'light' && getState().settings?.theme !== 'dark') applyTheme('system')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // Title shows how many sessions are waiting.
  useEffect(() => {
    const n = status?.sessions.filter((s) => s.running && s.state === 'needs_you').length || 0
    document.title = n ? `(${n}) Central` : 'Central'
    native({ badge: n ? String(n) : '' })
  }, [status])

  if (locked) return <Locked />

  let page
  switch (route.view) {
    case 'sessions':
      page = <SessionsView />
      break
    case 'terminals':
      page = <TerminalsView />
      break
    case 'projects':
      page = <ProjectsView />
      break
    case 'context':
      page = <ContextView />
      break
    case 'mcp':
      page = <McpView />
      break
    case 'accounts':
      page = <AccountsView />
      break
    case 'settings':
      page = <SettingsView />
      break
    default:
      page = <TodayView />
  }

  return (
    <div className="app">
      <Rail />
      <main className="main">
        {status?.csProblem && (
          <div className="cs-banner" role="alert">
            <InlineCode text={status.csProblem} />
          </div>
        )}
        {status?.github?.state === 'error' && <GitHubBanner detail={status.github.detail} />}
        <Suspense
          fallback={
            <div className="empty" style={{ flex: 1 }}>
              <Spinner />
            </div>
          }
        >
          {page}
        </Suspense>
        {drawer && route.view !== 'terminals' && <Drawer />}
      </main>
      {(docFloat || (docsOpen && route.view !== 'terminals')) && <DocFloat />}
      {palette && <Palette />}
      {newSession && <NewSessionDialog initial={newSession} />}
      <Toasts />
    </div>
  )
}

/** GitHub refused the saved sign-in: sign in again from a terminal pane. */
function GitHubBanner({ detail }: { detail: string }) {
  const [busy, setBusy] = useState(false)
  const signIn = async () => {
    setBusy(true)
    try {
      const t = await api.post<TermInfo>('/api/github/login')
      navigate(`/terminals/${t.id}`)
    } catch (e: any) {
      toast({ title: 'Could not start the sign-in', body: e.message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cs-banner gh-banner" role="alert">
      <span>
        <InlineCode text="GitHub refused Central's saved sign-in, so `gh` in your sessions fails with 401." /> {detail && <span className="gh-detail">{detail}</span>}
      </span>
      <button className="btn sm" onClick={signIn} disabled={busy}>
        Sign in to GitHub
      </button>
    </div>
  )
}

/** Renders `backticked` spans as code. */
function InlineCode({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : <span key={i}>{part}</span>))}
    </>
  )
}
