// Central's local server: REST under /api, one WebSocket at /ws, and the
// built web app. Listens on loopback only.
import { existsSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import express from 'express'
import { WebSocketServer } from 'ws'
import { authorized, getToken, middleware } from './auth.ts'
import { DATA_DIR, DEV, PORT } from './config.ts'
import { hub } from './hub.ts'
import * as context from './context.ts'
import * as coord from './coord.ts'
import * as docs from './docs.ts'
import * as git from './git.ts'
import * as githubAuth from './github-auth.ts'
import * as history from './history.ts'
import * as mcp from './mcp.ts'
import * as projects from './projects.ts'
import * as review from './review.ts'
import * as sessionContext from './session-context.ts'
import * as sessions from './sessions.ts'
import * as settings from './settings.ts'
import * as terminals from './terminals.ts'
import * as workmap from './workmap-api.ts'
import * as workspace from './workspace.ts'

const app = express()
app.disable('x-powered-by')
app.set('case sensitive routing', true)
app.set('strict routing', true)
app.use(middleware)
app.use(express.json({ limit: '8mb' }))

for (const m of [settings, terminals, sessions, history, workspace, context, review, sessionContext, mcp, projects, coord, docs, git, githubAuth, workmap]) m.register(app)

app.get('/api/ping', (_req, res) => {
  res.json({ ok: true, pid: process.pid })
})

app.post('/api/shutdown', (_req, res) => {
  res.json({ ok: true })
  setTimeout(() => shutdown(), 200)
})

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

const dist = join(import.meta.dirname, '..', 'dist')
if (existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: '1h' }))
  app.get(/^\/(?!api|ws).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(join(dist, 'index.html'))
  })
} else {
  app.get('/', (_req, res) => {
    res.send('Central is running, but the web app is not built. Run `npm run build`, or `npm run dev` and open port 5199.')
  })
}

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err)
  res.status(500).json({ error: String(err?.message || err) })
})

const server = createServer(app)
const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })
server.on('upgrade', (req, socket, head) => {
  if (!req.url?.startsWith('/ws') || !authorized(req, { unsafe: true })) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => hub.add(ws, { app: /CentralApp/.test(req.headers['user-agent'] || '') }))
})

const PID_FILE = join(DATA_DIR, 'server.json')

function shutdown() {
  terminals.killAll()
  try {
    rmSync(PID_FILE)
  } catch {}
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

server.on('error', (e: any) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is in use; is Central already running? Set CENTRAL_PORT to use another.`)
    process.exit(2)
  }
  throw e
})

server.listen(PORT, '127.0.0.1', () => {
  // The sign-in link carries the token, so only print it in dev; `central url` prints it on demand.
  const url = DEV ? `http://127.0.0.1:5199/auth?t=${getToken()}` : 'run `central url` for the sign-in link'
  writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, port: PORT, startedAt: Date.now() }) + '\n', { mode: 0o600 })
  console.log(`Central is listening on 127.0.0.1:${PORT}`)
  console.log(`Open: ${url}`)
})
