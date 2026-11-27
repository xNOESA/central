// A visual editor for the permissions block of a Claude Code settings file.
// It edits the JSON text it is given and hands back new text, so every other
// key in the file is preserved and the raw JSON tab stays in sync.
import { useMemo, useState } from 'react'
import { X } from 'lucide-react'

type ListKey = 'allow' | 'ask' | 'deny'

const LISTS: { key: ListKey; label: string; hint: string; tone: string }[] = [
  { key: 'allow', label: 'Allow', hint: 'Claude may do these without asking.', tone: 'accent' },
  { key: 'ask', label: 'Ask', hint: 'Claude always asks first, even in permissive modes.', tone: 'sand' },
  { key: 'deny', label: 'Deny', hint: 'Claude may never do these. Deny wins over allow.', tone: 'rose' },
]

const MODES: { value: string; label: string }[] = [
  { value: '', label: 'Not set (inherit)' },
  { value: 'default', label: 'Default: ask before risky actions' },
  { value: 'acceptEdits', label: 'Accept edits: file changes without asking' },
  { value: 'plan', label: 'Plan: read and plan, no changes' },
  { value: 'auto', label: 'Auto: a classifier decides what needs you' },
  { value: 'dontAsk', label: 'Don’t ask: deny anything not allowed' },
  { value: 'bypassPermissions', label: 'Bypass: skip every permission prompt' },
]

const SUGGESTIONS = [
  'Bash(npm run test:*)',
  'Bash(npm run build)',
  'Bash(git status)',
  'Bash(git diff:*)',
  'Bash(git commit:*)',
  'Bash(git push:*)',
  'Bash(rm -rf:*)',
  'Read',
  'Read(./.env)',
  'Read(./secrets/**)',
  'Edit',
  'Edit(src/**)',
  'Write',
  'WebFetch',
  'WebFetch(domain:github.com)',
  'WebSearch',
  'mcp__server__tool',
]

type Parsed = { ok: true; obj: Record<string, any> } | { ok: false; error: string }

function parse(text: string): Parsed {
  try {
    const obj = JSON.parse(text || '{}')
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'The file should hold a JSON object.' }
    return { ok: true, obj }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
}

export function Permissions({ text, onChange, readOnly }: { text: string; onChange: (t: string) => void; readOnly?: boolean }) {
  const parsed = useMemo(() => parse(text), [text])
  const [drafts, setDrafts] = useState<Record<ListKey, string>>({ allow: '', ask: '', deny: '' })

  if (!parsed.ok) {
    return (
      <div className="ctx-perm">
        <div className="ctx-banner rose">
          <div className="grow">
            <b>This file isn’t valid JSON yet.</b>
            <div className="small">{parsed.error}. Fix it in the JSON tab, then come back.</div>
          </div>
        </div>
      </div>
    )
  }

  const obj = parsed.obj
  const perms: Record<string, any> = obj.permissions && typeof obj.permissions === 'object' && !Array.isArray(obj.permissions) ? obj.permissions : {}
  const other = Object.keys(obj).filter((k) => k !== 'permissions' && k !== '$schema')
  const otherPerm = Object.keys(perms).filter((k) => !['allow', 'ask', 'deny', 'defaultMode'].includes(k))

  const write = (mut: (p: Record<string, any>) => void) => {
    const next = JSON.parse(JSON.stringify(obj))
    const p = next.permissions && typeof next.permissions === 'object' && !Array.isArray(next.permissions) ? next.permissions : {}
    mut(p)
    if (Object.keys(p).length) next.permissions = p
    else delete next.permissions
    onChange(JSON.stringify(next, null, 2) + '\n')
  }

  const setList = (key: ListKey, list: string[]) =>
    write((p) => {
      if (list.length || Array.isArray(perms[key])) p[key] = list
      if (!list.length && !Array.isArray(perms[key])) delete p[key]
    })

  const add = (key: ListKey) => {
    const rules = drafts[key]
      .split(/\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!rules.length) return
    const cur = strings(perms[key])
    setList(key, [...cur, ...rules.filter((r) => !cur.includes(r))])
    setDrafts((d) => ({ ...d, [key]: '' }))
  }

  const mode = typeof perms.defaultMode === 'string' ? perms.defaultMode : ''
  const modes = MODES.some((m) => m.value === mode) ? MODES : [...MODES, { value: mode, label: mode }]

  return (
    <div className="ctx-perm">
      <div className="ctx-perm-section">
        <div className="ctx-perm-head">
          <div>
            <div className="ctx-perm-title">Default mode</div>
            <div className="xs muted">How Claude handles anything not listed below.</div>
          </div>
          <select
            className="select ctx-perm-mode"
            value={mode}
            disabled={readOnly}
            onChange={(e) =>
              write((p) => {
                if (e.target.value) p.defaultMode = e.target.value
                else delete p.defaultMode
              })
            }
            aria-label="Default permission mode"
          >
            {modes.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        {mode === 'bypassPermissions' && <div className="xs" style={{ color: 'var(--rose)' }}>Claude will act without asking. Use only in a sandbox.</div>}
      </div>

      {LISTS.map((l) => {
        const list = strings(perms[l.key])
        return (
          <div key={l.key} className="ctx-perm-section">
            <div className="ctx-perm-head">
              <div>
                <div className="ctx-perm-title">
                  {l.label} <span className="muted num">{list.length || ''}</span>
                </div>
                <div className="xs muted">{l.hint}</div>
              </div>
            </div>
            <div className="ctx-chips">
              {list.length === 0 && <span className="xs muted">No rules yet.</span>}
              {list.map((r) => (
                <span key={r} className={`chip ${l.tone} ctx-rule`}>
                  <span className="mono">{r}</span>
                  {!readOnly && (
                    <button type="button" className="ctx-chip-x" aria-label={`Remove ${r}`} onClick={() => setList(l.key, list.filter((x) => x !== r))}>
                      <X size={11} />
                    </button>
                  )}
                </span>
              ))}
            </div>
            {!readOnly && (
              <form
                className="row ctx-perm-add"
                onSubmit={(e) => {
                  e.preventDefault()
                  add(l.key)
                }}
              >
                <input
                  className="input mono"
                  list="ctx-perm-suggestions"
                  placeholder={l.key === 'deny' ? 'e.g. Read(./.env)' : l.key === 'ask' ? 'e.g. Bash(git push:*)' : 'e.g. Bash(npm run test:*)'}
                  value={drafts[l.key]}
                  onChange={(e) => setDrafts((d) => ({ ...d, [l.key]: e.target.value }))}
                  aria-label={`Add a rule to ${l.label}`}
                />
                <button type="submit" className="btn" disabled={!drafts[l.key].trim()}>
                  Add rule
                </button>
              </form>
            )}
          </div>
        )
      })}

      <datalist id="ctx-perm-suggestions">
        {SUGGESTIONS.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      {(other.length > 0 || otherPerm.length > 0) && (
        <div className="xs muted ctx-perm-foot">
          Everything else in this file stays as it is
          {other.length > 0 && (
            <>
              : <span className="mono">{other.join(', ')}</span>
            </>
          )}
          {otherPerm.length > 0 && (
            <>
              {' '}
              (and <span className="mono">permissions.{otherPerm.join(', permissions.')}</span>)
            </>
          )}
          .
        </div>
      )}
    </div>
  )
}
