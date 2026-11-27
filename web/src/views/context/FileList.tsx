// The left pane: every context file, grouped by kind.
import { type KeyboardEvent, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, CornerDownRight, Plus, Search, Settings2 } from 'lucide-react'
import { tokens as fmtTokens } from '../../lib/format'
import { type ContextFile, type ContextImport, type Kind, KINDS, LOADING_LABEL } from './shared'

const CREATABLE: Kind[] = ['rules', 'agents', 'commands', 'skills']
const SINGULAR: Partial<Record<Kind, string>> = { rules: 'rule', agents: 'agent', commands: 'command', skills: 'skill' }

function LoadMark({ f }: { f: ContextFile }) {
  if (f.loading === 'config') return <Settings2 size={13} className="ctx-mark-icon" aria-hidden />
  return <span className={`ctx-mark ${f.loading}`} aria-hidden />
}

export function FileList({
  files,
  selected,
  onSelect,
  onCreate,
  onOpenImport,
  onNew,
  scopeLabel,
}: {
  files: ContextFile[]
  selected: string | null
  onSelect: (id: string) => void
  onCreate: (f: ContextFile) => void
  onOpenImport: (imp: ContextImport, parent: ContextFile) => void
  onNew: (kind: Kind) => void
  scopeLabel: string
}) {
  const [filter, setFilter] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const listRef = useRef<HTMLDivElement>(null)

  const groups = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return KINDS.map((k) => {
      const all = files.filter((x) => x.kind === k.kind)
      const items = f ? all.filter((x) => `${x.name} ${x.display} ${x.description || ''}`.toLowerCase().includes(f)) : all
      const always = all.reduce((n, x) => n + (x.exists ? x.alwaysTokens : 0), 0)
      return { ...k, items, total: all.filter((x) => x.exists).length, always }
    })
  }, [files, filter])

  const isCollapsed = (kind: Kind, count: number) => (filter ? false : collapsed[kind] ?? count > 8)

  // Arrow keys move between rows; Home/End jump.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-nav]') || [])]
    if (!items.length) return
    const i = items.indexOf(document.activeElement as HTMLElement)
    let next = i
    if (e.key === 'ArrowDown') next = i < 0 ? 0 : Math.min(items.length - 1, i + 1)
    if (e.key === 'ArrowUp') next = i < 0 ? 0 : Math.max(0, i - 1)
    if (e.key === 'Home') next = 0
    if (e.key === 'End') next = items.length - 1
    e.preventDefault()
    items[next]?.focus()
  }

  return (
    <div className="ctx-list-wrap">
      <div className="ctx-filter">
        <Search size={14} aria-hidden />
        <input
          className="ctx-filter-input"
          placeholder={`Filter ${scopeLabel.toLowerCase()} files`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setFilter('')
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              listRef.current?.querySelector<HTMLElement>('[data-nav]')?.focus()
            }
          }}
          aria-label="Filter files"
        />
      </div>
      <div className="ctx-list" ref={listRef} onKeyDown={onKey}>
        {groups.map((g) => {
          if (filter && g.items.length === 0) return null
          const closed = isCollapsed(g.kind, g.items.length)
          const creatable = CREATABLE.includes(g.kind)
          return (
            <div key={g.kind} className="ctx-group">
              <div className="ctx-group-head">
                <button
                  type="button"
                  className="ctx-group-toggle"
                  aria-expanded={!closed}
                  onClick={() => setCollapsed((c) => ({ ...c, [g.kind]: !closed }))}
                  title={g.hint}
                  data-nav
                >
                  {closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  <span>{g.label}</span>
                  {g.total > 0 && <span className="ctx-count num">{g.total}</span>}
                </button>
                {g.always > 0 && (
                  <span className="xs muted num" title="Always loaded">
                    {fmtTokens(g.always)}
                  </span>
                )}
                {creatable && (
                  <button type="button" className="ctx-add" onClick={() => onNew(g.kind)} aria-label={`New ${SINGULAR[g.kind]}`} title={`New ${SINGULAR[g.kind]}`}>
                    <Plus size={13} />
                  </button>
                )}
              </div>
              {!closed && (
                <div className="ctx-group-body">
                  {g.items.length === 0 && (
                    <div className="ctx-none xs">
                      {creatable ? (
                        <button type="button" className="ctx-linkish" onClick={() => onNew(g.kind)}>
                          {g.kind === 'agents' ? 'Add an agent' : `Add a ${SINGULAR[g.kind]}`}
                        </button>
                      ) : (
                        <span className="muted">{g.kind === 'memory' ? 'Memory is kept per project.' : 'Nothing here yet.'}</span>
                      )}
                    </div>
                  )}
                  {g.items.map((f) => (
                    <div key={f.id}>
                      <div className={`ctx-item ${f.ghost ? 'ghost' : ''}`} aria-selected={selected === f.id}>
                        <button
                          type="button"
                          className="ctx-item-main"
                          onClick={() => onSelect(f.id)}
                          data-nav
                          title={`${f.display}\n${f.ghost ? 'Not created yet' : LOADING_LABEL[f.loading]}`}
                        >
                          <LoadMark f={f} />
                          <span className="ctx-item-text">
                            <span className="ctx-item-name truncate">{f.name}</span>
                            <span className="ctx-item-sub truncate">
                              {f.ghost ? 'Not created yet' : f.description || f.display}
                            </span>
                          </span>
                          {!f.ghost && f.loading !== 'config' && (
                            <span className="ctx-item-tokens num" title={f.loading === 'always' ? 'Always-loaded tokens, imports included' : 'Tokens when read'}>
                              {fmtTokens(f.loading === 'always' || f.loading === 'description' ? f.alwaysTokens : f.tokens)}
                            </span>
                          )}
                        </button>
                        {f.ghost && f.editable && (
                          <button type="button" className="btn sm ctx-create" onClick={() => onCreate(f)}>
                            Create
                          </button>
                        )}
                      </div>
                      {f.imports.map((imp) => (
                        <button
                          key={imp.raw + imp.depth}
                          type="button"
                          className={`ctx-import ${imp.outside || !imp.exists ? 'off' : ''} ${!imp.exists ? 'missing' : ''}`}
                          style={{ paddingLeft: 26 + imp.depth * 12 }}
                          onClick={() => !imp.outside && imp.exists && onOpenImport(imp, f)}
                          aria-selected={selected === `import:${imp.path}`}
                          disabled={imp.outside || !imp.exists}
                          data-nav={imp.outside || !imp.exists ? undefined : true}
                          title={imp.error ? `${imp.display}: ${imp.error}` : imp.display}
                        >
                          <CornerDownRight size={12} aria-hidden />
                          <span className="truncate mono">@{imp.raw}</span>
                          <span className="ctx-item-tokens num">{imp.exists ? fmtTokens(imp.tokens) : 'missing'}</span>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
        {filter && groups.every((g) => g.items.length === 0) && <div className="empty small">No files match “{filter}”.</div>}
      </div>
      <div className="ctx-key xs muted">
        <span>
          <span className="ctx-mark always" /> Always loaded
        </span>
        <span>
          <span className="ctx-mark description" /> Description only
        </span>
        <span>
          <span className="ctx-mark lazy" /> On demand
        </span>
      </div>
    </div>
  )
}
