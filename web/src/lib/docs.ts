// The Markdown viewer's state: which files are open, which is shown, and
// whether it sits next to the terminals or floats above everything.
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { api, q } from './api'
import './markdown' // its sanitizer hooks (links, images) apply here too
import { getState, setState, subscribe, toast } from './store'

export interface DocData {
  path: string
  name: string
  dir: string
  display: string
  content: string
  mtime: number
  size: number
}
export interface DocEntry {
  path: string
  rel: string
  mtime: number
  size: number
}
export interface Recent {
  root: string
  display: string
  files: DocEntry[]
  plans: DocEntry[]
}

const MAX_OPEN = 8

// The open files survive a reload (and a Central restart).
let saved = ''
subscribe(() => {
  const { docs, docActive } = getState()
  const next = JSON.stringify({ docs, active: docActive })
  if (next === saved) return
  saved = next
  try {
    localStorage.setItem('central.docs', next)
  } catch {}
})

/** A Markdown file names this way, in terminal output or a document. */
export const DOC_PATH = /\.(md|markdown|mdx)$/i

/**
 * Open a file in the viewer. raw may be absolute, ~/…, file://… or relative
 * to base (the terminal's folder, or the document that links to it).
 */
export async function openDoc(raw: string, base?: string) {
  try {
    const d = await api.get<DocData>(`/api/docs/file${q({ path: raw, base })}`)
    setState((s) => ({
      docs: s.docs.some((x) => x.path === d.path) ? s.docs : [...s.docs, { path: d.path, name: d.name }].slice(-MAX_OPEN),
      docActive: d.path,
    }))
  } catch (e: any) {
    toast({ title: 'Could not open that file', body: e.message, kind: 'error' })
  }
}

export function closeDoc(path: string) {
  setState((s) => {
    const at = s.docs.findIndex((d) => d.path === path)
    const docs = s.docs.filter((d) => d.path !== path)
    const active = s.docActive === path ? (docs[Math.min(at, docs.length - 1)]?.path ?? null) : s.docActive
    return { docs, docActive: active }
  })
}

export function closeAllDocs() {
  setState({ docs: [], docActive: null })
}

export function setDocMode(mode: 'dock' | 'float') {
  try {
    localStorage.setItem('central.doc.mode', mode)
  } catch {}
  setState({ docMode: mode })
}

export const docsOpen = () => getState().docs.length > 0

const asset = (src: string, dir: string) => `/api/docs/asset${q({ path: src, base: dir })}`
const isRelative = (u: string) => !!u && !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//') && !u.startsWith('#')

/**
 * A document's HTML: the same sanitizing as everywhere else in Central, with
 * its own images (relative paths, or files under the home folder) served by
 * Central. Remote images stay blocked.
 */
export function renderDoc(text: string, dir: string): string {
  const raw = marked.parse(text, { async: false }) as string
  const doc = new DOMParser().parseFromString(`<body>${raw}</body>`, 'text/html')
  // Task lists: the sanitizer drops inputs, so show the state as a character.
  for (const box of Array.from(doc.querySelectorAll('input[type="checkbox"]'))) {
    box.replaceWith(doc.createTextNode((box as HTMLInputElement).hasAttribute('checked') ? '☑\u00a0' : '☐\u00a0'))
  }
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src') || ''
    if (isRelative(src) || src.startsWith('file://')) img.setAttribute('src', asset(src, dir))
  }
  return DOMPurify.sanitize(doc.body.innerHTML, {
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'],
    FORBID_ATTR: ['style', 'class', 'id'],
  })
}

/** What a click on a link inside a document should do. */
export function linkTarget(href: string): { kind: 'external' | 'doc' | 'anchor' | 'other'; value: string } {
  if (!href) return { kind: 'other', value: '' }
  if (href.startsWith('#')) return { kind: 'anchor', value: decodeURIComponent(href.slice(1)) }
  if (/^https?:/i.test(href)) return { kind: 'external', value: href }
  const path = href.replace(/[#?].*$/, '')
  if ((isRelative(href) || href.startsWith('file://')) && DOC_PATH.test(path)) return { kind: 'doc', value: decodeURIComponent(path) }
  return { kind: 'other', value: href }
}

/** GitHub-style heading slug, to follow #anchors. */
export const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
