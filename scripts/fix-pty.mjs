// node-pty's prebuilt spawn-helper ships without its execute bit on macOS,
// which makes every spawn fail with "posix_spawnp failed".
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const dir = join('node_modules', 'node-pty', 'prebuilds')
if (existsSync(dir)) {
  for (const d of readdirSync(dir)) {
    const helper = join(dir, d, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}
