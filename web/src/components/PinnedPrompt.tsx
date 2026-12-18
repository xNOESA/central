// The last message you sent in a session, kept in view above its terminal
// while the answer scrolls by. One line; click it to read the whole message,
// which opens over the terminal so the terminal keeps its size.
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { ago } from '../lib/format'
import type { LastPrompt } from '../lib/types'

export function PinnedPrompt({ prompt }: { prompt: LastPrompt }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // A new message starts closed.
  useEffect(() => setOpen(false), [prompt.text, prompt.at])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Escape would otherwise also reach the terminal and interrupt Claude.
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key, true)
    }
  }, [open])
  return (
    <div className="pinned-prompt" ref={box}>
      <button className="pinned-line" aria-expanded={open} title={open ? 'Show one line' : 'Show the whole message'} onClick={() => setOpen((o) => !o)}>
        <span className="pinned-who">You</span>
        <span className="pinned-text truncate">{prompt.text.replace(/\s+/g, ' ')}</span>
        {prompt.at && <span className="pinned-at">{ago(prompt.at)}</span>}
        {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
      {open && <div className="pinned-full">{prompt.text}</div>}
    </div>
  )
}
