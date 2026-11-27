// One WebSocket per browser tab carries everything live: status pushes and
// terminal streams. Messages are JSON objects with a `t` (type) field.
import type { WebSocket } from 'ws'

export type Client = WebSocket & { subs?: Set<string> }
type Handler = (client: Client, msg: any) => void

const clients = new Set<Client>()
const handlers = new Map<string, Handler>()
const closeHooks: ((c: Client) => void)[] = []

export const hub = {
  add(ws: Client) {
    clients.add(ws)
    ws.on('message', (raw) => {
      let msg: any
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      handlers.get(msg?.t)?.(ws, msg)
    })
    ws.on('close', () => {
      clients.delete(ws)
      for (const h of closeHooks) h(ws)
    })
  },
  on(type: string, h: Handler) {
    handlers.set(type, h)
  },
  onClose(h: (c: Client) => void) {
    closeHooks.push(h)
  },
  send(ws: Client, msg: object) {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg))
  },
  broadcast(msg: object) {
    const s = JSON.stringify(msg)
    for (const c of clients) if (c.readyState === 1) c.send(s)
  },
  get size() {
    return clients.size
  },
}
