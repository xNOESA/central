// Hash routing: #/view/param
import { useSyncExternalStore } from 'react'

function current() {
  const h = location.hash.replace(/^#/, '') || '/today'
  const [path, query = ''] = h.split('?')
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent)
  return { path, parts, view: parts[0] || 'today', param: parts[1], rest: parts.slice(2), query: new URLSearchParams(query) }
}

let snapshot = current()
const subs = new Set<() => void>()
window.addEventListener('hashchange', () => {
  snapshot = current()
  for (const s of subs) s()
})

export function useRoute() {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    () => snapshot,
  )
}

export function navigate(path: string) {
  location.hash = path
}

export const enc = encodeURIComponent
