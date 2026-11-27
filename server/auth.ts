// Central can open shells, so its local server is locked down: it listens on
// loopback only, rejects foreign Host headers (DNS rebinding) and foreign
// Origins, and every API call needs a secret token held in a SameSite=Strict
// cookie. The token lives in ~/.central-cmd/token (mode 0600).
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import type { NextFunction, Request, Response } from 'express'
import { DATA_DIR, DEV, PORT } from './config.ts'

const TOKEN_FILE = join(DATA_DIR, 'token')

export function getToken(): string {
  if (existsSync(TOKEN_FILE)) {
    const t = readFileSync(TOKEN_FILE, 'utf8').trim()
    if (t.length >= 32) return t
  }
  const t = randomBytes(32).toString('hex')
  writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 })
  return t
}

const TOKEN = getToken()
const COOKIE = 'central_token'
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/

/** The only origins allowed to drive Central: its own page (and Vite in dev).
 *  Cookies are not separated by port, so other local ports must not count. */
const ORIGINS = new Set<string>()
for (const port of DEV ? [PORT, 5199] : [PORT]) {
  ORIGINS.add(`http://127.0.0.1:${port}`)
  ORIGINS.add(`http://localhost:${port}`)
}

function same(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function cookieToken(req: IncomingMessage): string {
  const raw = req.headers.cookie || ''
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === COOKIE) return decodeURIComponent(v.join('='))
  }
  return ''
}

/**
 * A request is allowed when it comes to a loopback Host, carries the token,
 * and, if it relies on the cookie, comes from Central's own origin. Clients
 * that send the token in the x-central-token header (the launcher, scripts)
 * may omit Origin: browsers can't set that header cross-origin without a
 * CORS preflight, which Central never answers.
 */
export function authorized(req: IncomingMessage, opts: { unsafe: boolean }) {
  if (!LOCAL_HOST.test(req.headers.host || '')) return false
  const origin = req.headers.origin
  if (origin !== undefined && !ORIGINS.has(origin)) return false
  const header = String(req.headers['x-central-token'] || '')
  if (header) return same(header, TOKEN)
  const cookie = cookieToken(req)
  if (!cookie || !same(cookie, TOKEN)) return false
  // Cookie-only requests that change things (and WebSockets) must say where they come from.
  if (opts.unsafe && origin === undefined) return false
  return true
}

function decodedPath(p: string) {
  try {
    return decodeURIComponent(p).toLowerCase()
  } catch {
    return p.toLowerCase()
  }
}

export function middleware(req: Request, res: Response, next: NextFunction) {
  if (!LOCAL_HOST.test(req.headers.host || '')) {
    res.status(421).send('Central only answers on localhost.')
    return
  }
  const path = decodedPath(req.path)
  if (path === '/auth' && req.method === 'GET') {
    const t = String(req.query.t || '')
    if (t && same(t, TOKEN)) {
      res.setHeader('Set-Cookie', `${COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`)
      const next = String(req.query.next || '')
      res.redirect(302, '/' + (/^#\/[\w\-/%?=&.]*$/.test(next) ? next : ''))
    } else {
      res.status(403).send('That link has expired. Open Central with the `central` command.')
    }
    return
  }
  // Deny by default: only plain page and asset loads go through without the token.
  const safe = req.method === 'GET' || req.method === 'HEAD'
  if (!safe || path.startsWith('/api') || path.startsWith('/ws')) {
    if (!authorized(req, { unsafe: !safe })) {
      res.status(401).json({ error: 'locked' })
      return
    }
  }
  next()
}
