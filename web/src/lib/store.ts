// A small global store: one object, subscribe with useStore(selector).
import { useRef, useSyncExternalStore } from 'react'
import type { Settings, Status, TermInfo } from './types'

export interface Toast {
  id: number
  title: string
  body?: string
  kind?: 'info' | 'error' | 'success'
  action?: { label: string; run: () => void }
}

export interface AppState {
  status: Status | null
  terms: TermInfo[]
  settings: Settings | null
  connected: boolean
  locked: boolean
  toasts: Toast[]
  drawerOpen: boolean
  drawerTerm: string | null
  paletteOpen: boolean
  newSession: null | { cwd?: string; name?: string; prompt?: string }
  theme: 'light' | 'dark'
}

const systemDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches

let state: AppState = {
  status: null,
  terms: [],
  settings: null,
  connected: false,
  locked: false,
  toasts: [],
  drawerOpen: false,
  drawerTerm: null,
  paletteOpen: false,
  newSession: null,
  theme: systemDark() ? 'dark' : 'light',
}

const listeners = new Set<() => void>()

export function getState() {
  return state
}

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch
  state = { ...state, ...p }
  for (const l of listeners) l()
}

export function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Subscribe to a slice. The selection is recomputed only when the state
 *  changes, so selectors may derive new arrays or objects safely. */
export function useStore<T>(sel: (s: AppState) => T): T {
  const cache = useRef<{ state: AppState | null; value: T }>({ state: null, value: undefined as T })
  return useSyncExternalStore(subscribe, () => {
    if (cache.current.state !== state) cache.current = { state, value: sel(state) }
    return cache.current.value
  })
}

let toastSeq = 0
export function toast(t: Omit<Toast, 'id'>, ms = 5000) {
  const id = ++toastSeq
  setState((s) => ({ toasts: [...s.toasts, { ...t, id }] }))
  if (ms > 0) setTimeout(() => dismissToast(id), ms)
  return id
}
export function dismissToast(id: number) {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}

export function applyTheme(pref: Settings['theme'] | undefined) {
  const t = pref === 'light' || pref === 'dark' ? pref : systemDark() ? 'dark' : 'light'
  document.documentElement.dataset.theme = t
  setState({ theme: t })
  native({ theme: t })
}

/** Talk to the macOS app shell, when running inside it. */
export function native(msg: Record<string, unknown>) {
  try {
    ;(window as any).webkit?.messageHandlers?.central?.postMessage(msg)
  } catch {}
}
