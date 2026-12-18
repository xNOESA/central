// A headless copy of a terminal, kept at the PTY's size, and the snapshot a
// view starts from. The rule that keeps views right: the snapshot followed by
// the output written after it must give the same screen as the mirror has.
// scripts/snapshot-test.mjs checks it.
import serializeAddon from '@xterm/addon-serialize'
import unicode11Addon from '@xterm/addon-unicode11'
import headless from '@xterm/headless'

const { Terminal } = headless
const { SerializeAddon } = serializeAddon
const { Unicode11Addon } = unicode11Addon

/** Lines of history a view gets when it attaches. */
const SCROLLBACK = 5000

export interface Mirror {
  term: InstanceType<typeof Terminal>
  addon: InstanceType<typeof SerializeAddon>
}

export function createMirror(cols: number, rows: number): Mirror {
  // Characters are measured as the views measure them (Unicode 11), or wide
  // characters would wrap at other columns here than on screen.
  const term = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true })
  const addon = new SerializeAddon()
  term.loadAddon(addon)
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  return { term, addon }
}

// xterm keeps these to itself; each is read defensively, so a release that
// moves them costs the refinement, not the terminal.
const core = (m: Mirror): any => (m.term as any)._core

/**
 * True between escape sequences and outside a frame being drawn. A snapshot
 * taken anywhere else loses what the parser was in the middle of: the rest of
 * the sequence then shows up in the view as text, and what follows is drawn
 * from the wrong place.
 */
export function atRest(m: Mirror): boolean {
  const state = core(m)?._inputHandler?._parser?.currentState
  return (state === undefined || state === 0) && !m.term.modes.synchronizedOutputMode
}

/** The screen and scrollback as text to write into a view of the same size. */
export function snapshot(m: Mirror): string {
  let d = m.addon.serialize()
  // What the serializer leaves out and a program may be relying on.
  const buf = core(m)?.buffer
  if (buf && Number.isInteger(buf.scrollTop) && Number.isInteger(buf.scrollBottom) && (buf.scrollTop !== 0 || buf.scrollBottom !== m.term.rows - 1)) {
    const b = m.term.buffer.active
    // Setting the scroll region moves the cursor home; put it back.
    d += `\x1b[${buf.scrollTop + 1};${buf.scrollBottom + 1}r\x1b[${b.cursorY + 1};${Math.min(b.cursorX, m.term.cols - 1) + 1}H`
  }
  if (core(m)?.coreService?.isCursorHidden) d += '\x1b[?25l'
  return d
}
