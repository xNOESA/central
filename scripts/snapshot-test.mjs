// Checks the rule a terminal view depends on: a snapshot of the server's
// mirror, followed by the output written after it, must leave a view in the
// same state as the mirror itself. Snapshots are taken at many points of a
// stream drawn the way Claude Code draws (true colour, changed rows rewritten
// in place, saved cursor, synchronized output), cut into 1024-byte reads.
// usage: node scripts/snapshot-test.mjs
import { atRest, createMirror, snapshot } from '../server/mirror.ts'

const COLS = 100
const ROWS = 30

/** One write per frame. Only some rows change in a frame, so a row drawn wrong stays wrong. */
function frames() {
  const out = []
  const rgb = (i) => `\x1b[38;2;${(i * 37) % 256};${(i * 91) % 256};${(i * 53) % 256}m`
  const FR = 12
  const row = (n, r) => {
    let line = ''
    for (let c = 0; c < 70; c++) line += rgb(n + r + c) + String.fromCharCode(97 + ((n + r + c) % 26))
    return `\r\x1b[2K${line}\x1b[0m`
  }
  let first = ''
  for (let i = 0; i < 40; i++) first += `history line ${i}\r\n`
  for (let r = 0; r < FR; r++) first += row(0, r) + '\r\n'
  out.push(first)
  for (let n = 1; n < 60; n++) {
    let f = '\x1b[?2026h'
    if (n % 9 === 0) {
      // A line of history goes in above the frame, which is drawn again whole.
      f += `\x1b[${FR}A\r\x1b[J${rgb(n)}⏺ log entry ${n}\x1b[0m\r\n`
      for (let r = 0; r < FR; r++) f += row(n, r) + '\r\n'
    } else {
      // Otherwise only the rows that changed are written, by moving to them.
      for (let r = 0; r < FR; r++) if ((n + r) % 3 === 0) f += `\x1b[${FR - r}A${row(n, r)}\x1b[${FR - r}B\r`
      // A status written elsewhere and the cursor put back, as TUIs do.
      f += `\x1b7\x1b[1;1H\x1b[7m status ${n} \x1b[0m\x1b8`
    }
    out.push(f + '\x1b[?2026l')
  }
  return out
}

const write = (term, data) => new Promise((done) => term.write(data, done))
const state = (term) => {
  const b = term.buffer.active
  const lines = []
  for (let y = 0; y < b.length; y++) lines.push(b.getLine(y)?.translateToString(true) ?? '')
  return JSON.stringify({ x: b.cursorX, y: b.cursorY, base: b.baseY, lines })
}
const make = () => createMirror(COLS, ROWS)

// The PTY hands a write over in reads of 1024 bytes.
const chunks = []
for (const f of frames()) for (let i = 0; i < f.length; i += 1024) chunks.push(f.slice(i, i + 1024))

/** Snapshots after chunk k when `allow` says so; returns how many views ended up differing. */
async function run(label, allow, expected = false) {
  let tried = 0
  let wrong = 0
  for (let k = 5; k < chunks.length - 1; k++) {
    const mirror = make()
    await write(mirror.term, chunks.slice(0, k + 1).join(''))
    if (!allow(mirror)) continue
    tried++
    const view = make()
    await write(view.term, snapshot(mirror))
    const rest = chunks.slice(k + 1).join('')
    await write(mirror.term, rest)
    await write(view.term, rest)
    if (state(mirror.term) !== state(view.term)) wrong++
    mirror.term.dispose()
    view.term.dispose()
  }
  console.log(`${expected ? 'note' : wrong ? 'FAIL' : 'ok  '}  ${label}: ${wrong} of ${tried} views differ from the mirror`)
  return wrong
}

// For comparison: why the server waits. Some of these are expected to differ.
await run('snapshot at any read', () => true, true)
const bad = await run('snapshot only where the server now takes one', (m) => atRest(m))
process.exit(bad ? 1 : 0)
