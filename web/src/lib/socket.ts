// The one live connection: status pushes, terminal streams, notifications.
import { native, setState, toast } from './store'
import { navigate } from './router'

type Listener = (msg: any) => void
const listeners = new Map<string, Set<Listener>>()
let ws: WebSocket | null = null
let backoff = 500
const queue: string[] = []

export function on(type: string, l: Listener) {
  if (!listeners.has(type)) listeners.set(type, new Set())
  listeners.get(type)!.add(l)
  return () => listeners.get(type)!.delete(l)
}

export function send(msg: object) {
  const s = JSON.stringify(msg)
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(s)
  else queue.push(s)
}

function emit(msg: any) {
  for (const l of listeners.get(msg.t) || []) l(msg)
}

export function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  ws = new WebSocket(`${proto}://${location.host}/ws`)
  ws.onopen = () => {
    backoff = 500
    setState({ connected: true, locked: false })
    ws!.send(JSON.stringify({ t: 'hello' }))
    while (queue.length) ws!.send(queue.shift()!)
    emit({ t: 'open' })
  }
  ws.onmessage = (e) => {
    let msg: any
    try {
      msg = JSON.parse(e.data)
    } catch {
      return
    }
    if (msg.t === 'status') setState({ status: msg.status })
    else if (msg.t === 'term.list') setState({ terms: msg.terms })
    else if (msg.t === 'notify') {
      if (msg.desktop) native({ notify: { id: msg.sessionId || '', title: msg.title, body: msg.body } })
      toast(
        {
          title: msg.title,
          body: msg.body,
          action: msg.sessionId ? { label: 'Open', run: () => navigate(`/sessions/${msg.sessionId}`) } : undefined,
        },
        9000,
      )
    }
    emit(msg)
  }
  ws.onclose = () => {
    setState({ connected: false })
    setTimeout(connect, backoff)
    backoff = Math.min(backoff * 2, 8000)
  }
}
