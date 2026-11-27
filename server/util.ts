import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { cleanEnv, DATA_DIR } from './config.ts'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

/** Run a program without a shell; never throws. */
export function run(
  bin: string,
  args: string[],
  opts: { cwd?: string; timeout?: number; env?: Record<string, string | undefined>; input?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = execFile(
      bin,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeout ?? 30_000,
        env: cleanEnv(opts.env),
        maxBuffer: 32 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : '')) })
      },
    )
    if (opts.input !== undefined) {
      child.stdin?.end(opts.input)
    }
  })
}

export function readJSON<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** Write atomically: temp file then rename. */
export function writeFileAtomic(path: string, content: string, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = join(dirname(path), `.${basename(path)}.central-${process.pid}-${Date.now()}`)
  writeFileSync(tmp, content, { mode })
  renameSync(tmp, path)
}

export function writeJSON(path: string, value: unknown, mode = 0o600) {
  writeFileAtomic(path, JSON.stringify(value, null, 2) + '\n', mode)
}

/** Keep a copy of a file before we change it. */
export function backup(path: string) {
  if (!existsSync(path)) return
  const dir = join(DATA_DIR, 'backups', new Date().toISOString().slice(0, 10))
  mkdirSync(dir, { recursive: true })
  const name = path.replace(/[\/\\]/g, '_').replace(/^_+/, '')
  copyFileSync(path, join(dir, `${Date.now()}-${name}`))
}

export function hash(s: string) {
  return createHash('sha1').update(s).digest('hex').slice(0, 12)
}

export function mtime(path: string): number | null {
  try {
    return statSync(path).mtimeMs
  } catch {
    return null
  }
}

/** Claude Code's directory name for a project under ~/.claude/projects. */
export function projectSlug(root: string) {
  return root.replace(/[^a-zA-Z0-9]/g, '-')
}

export function isAlive(pid: number | undefined | null) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

/** A tiny time-boxed cache for expensive reads. */
export function cached<T>(ms: number, fn: () => Promise<T>) {
  let at = 0
  let value: Promise<T> | null = null
  const get = (force = false) => {
    if (force || !value || Date.now() - at > ms) {
      at = Date.now()
      value = fn().catch((e) => {
        at = 0
        throw e
      })
    }
    return value
  }
  return get
}

export function estimateTokens(text: string) {
  return Math.round(text.length / 4)
}
