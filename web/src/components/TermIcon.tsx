import { Orbit, Play, SquareTerminal } from 'lucide-react'
import { useStore } from '../lib/store'
import type { TermInfo } from '../lib/types'
import { StateDot } from './ui'

/** A terminal's tab icon: its session's live state, or what kind it is. */
export function TermIcon({ t }: { t: TermInfo }) {
  const session = useStore((s) => s.status?.sessions.find((x) => x.terminalId === t.id || (t.sessionId && x.id === t.sessionId)))
  if (t.exited) return <span className="dot ended" />
  if (session && session.running) return <StateDot state={session.state} />
  if (t.kind === 'session') return <Orbit size={13} />
  if (t.kind === 'command') return <Play size={12} />
  return <SquareTerminal size={13} />
}
