// For scripts/atlas-test.mjs: each Enter draws rows of random letters, every
// row in a colour not used before, which fills the GPU renderer's cache of
// drawn letters quickly. Then it sits still.
const below = (n) => Math.floor(Math.random() * n)
const { stdin, stdout } = process
stdin.setRawMode?.(true)
stdout.write('\x1b[?25l')
stdin.on('data', () => {
  let frames = 0
  const timer = setInterval(() => {
    let out = ''
    for (let i = 0; i < 3; i++) {
      out += `\x1b[${1 + below(stdout.rows)};1H\x1b[38;2;${below(256)};${below(256)};${below(256)}m`
      for (let x = 0; x < stdout.columns - 1; x++) out += String.fromCharCode(33 + below(94))
    }
    stdout.write(out)
    if (++frames >= 15) clearInterval(timer)
  }, 20)
})
