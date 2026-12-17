// Mimics an inline TUI (as Claude Code draws): a frame redrawn in place with
// relative cursor moves, a log line pushed above it now and then.
const FR = Number(process.env.SIM_FR || 5)
let n = 0
let drawn = false
const frame = () => {
  const w = process.stdout.columns
  const rows = ['╭' + '─'.repeat(w - 2) + '╮']
  for (let i = 0; i < FR - 2; i++) rows.push('│' + ` frame ${n} line ${i} w=${w}`.padEnd(w - 2) + '│')
  rows.push('╰' + '─'.repeat(w - 2) + '╯')
  return rows.map((l) => '\r\x1b[2K' + l + '\n').join('')
}
const draw = (log) => {
  let out = drawn ? `\x1b[${FR}A\r\x1b[J` : ''
  if (log) out += log + '\n'
  out += frame()
  drawn = true
  process.stdout.write(out)
}
for (let i = 0; i < 150; i++) process.stdout.write(`history line ${i} ${'x'.repeat(20)}\n`)
// SIM_BULK: megabytes of redraws at once, to overflow a scrollback buffer.
for (let i = 0, per = Buffer.byteLength(frame()); i < (Number(process.env.SIM_BULK || 0) * 1e6) / per; i++) {
  n++
  draw(n % 10 === 0 ? `log entry at frame ${n} ${"y".repeat(20)}` : "")
}
draw()
// SIM_IDLE: draw only after a resize, then sit still (a session waiting for input).
if (process.env.SIM_IDLE) setInterval(() => {}, 1e6)
else setInterval(() => {
  n++
  draw(n % 10 === 0 ? `log entry at frame ${n} ${'y'.repeat(20)}` : '')
}, Number(process.env.SIM_MS || 100))
// On a resize, clear everything and draw again, as Claude Code does.
process.stdout.on('resize', () => {
  if (process.env.SIM_CLEAR !== '0') {
    process.stdout.write('\x1b[2J\x1b[3J\x1b[H')
    drawn = false
  }
  draw()
  if (process.env.SIM_IDLE) for (let i = 0; i < 12; i++) (n++, draw(i % 4 === 0 ? `log entry at frame ${n} ${"y".repeat(20)}` : ""))
})
