// Opening links from terminals and pages in the default browser.
import { api } from './api'

/** True inside Central.app, whose web view cannot open new windows itself. */
export const inApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('CentralApp')

/** The URL when uri is an http(s) link, else null. */
export function httpUrl(uri: string): string | null {
  try {
    const u = new URL(uri)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

/**
 * Opens an http(s) link in the default browser. In the app the server opens
 * it (macOS `open`); in a browser it opens a new tab. Other schemes are
 * ignored, so a terminal program can't make Central open a file or an app.
 */
export function openExternal(uri: string) {
  const url = httpUrl(uri)
  if (!url) return
  if (inApp) {
    api.post('/api/open', { url }).catch(() => {})
    return
  }
  window.open(url, '_blank', 'noopener')
}
