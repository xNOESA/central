// Browse the project and insert an @import into the current file.
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, File, FileText, Folder } from 'lucide-react'
import { api, q } from '../../lib/api'
import { bytes } from '../../lib/format'
import { Button, Modal, Spinner } from '../../components/ui'
import { importText } from './shared'

interface Tree {
  base: string
  dir: string
  parent: string | null
  truncated: boolean
  entries: { name: string; rel: string; dir: boolean; size?: number }[]
}

export function ImportPicker({
  root,
  fileDir,
  home,
  canInsertAtCursor,
  onInsert,
  onClose,
}: {
  /** project root; null browses ~/.claude */
  root: string | null
  /** directory of the file being edited, for relative imports */
  fileDir: string
  home: string
  canInsertAtCursor: boolean
  onInsert: (text: string, where: 'cursor' | 'end') => void
  onClose: () => void
}) {
  const [dir, setDir] = useState('')
  const [tree, setTree] = useState<Tree | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setError('')
    setTree(null)
    api
      .get<Tree>('/api/context/tree' + q({ root: root || undefined, dir }))
      .then((t) => {
        setTree(t)
        setFilter('')
      })
      .catch((e) => setError(e.message))
  }, [root, dir])

  const entries = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return (tree?.entries || []).filter((e) => !f || e.name.toLowerCase().includes(f))
  }, [tree, filter])

  const target = picked && tree ? `${tree.base}/${picked}` : null
  const text = target ? importText(fileDir, target, home) : ''
  const crumbs = dir ? dir.split('/') : []

  const insert = (where: 'cursor' | 'end') => {
    if (!text) return
    onInsert(text, where)
    onClose()
  }

  // Portal out of the editor panel: its backdrop-filter would trap the fixed scrim.
  return createPortal(
    <Modal
      title="Insert an import"
      sub="Claude reads imported files into context along with this one. Pick a file to reference."
      onClose={onClose}
      wide
      footer={
        <>
          <span className="grow small mono truncate" style={{ alignSelf: 'center', color: text ? 'var(--accent-ink)' : 'var(--ink-3)' }}>
            {text || 'No file chosen'}
          </span>
          <Button variant="quiet" onClick={() => insert('end')} disabled={!text}>
            Append to end
          </Button>
          <Button variant="primary" onClick={() => insert(canInsertAtCursor ? 'cursor' : 'end')} disabled={!text}>
            {canInsertAtCursor ? 'Insert at cursor' : 'Insert'}
          </Button>
        </>
      }
    >
      <div className="ctx-picker">
        <div className="ctx-picker-bar">
          <Button size="sm" variant="quiet" iconOnly icon={<ChevronLeft size={15} />} disabled={tree?.parent === null || !tree} onClick={() => tree?.parent !== null && tree && setDir(tree.parent!)} aria-label="Up one folder" />
          <div className="ctx-crumbs small truncate">
            <button type="button" className="ctx-linkish" onClick={() => setDir('')}>
              {root ? root.split('/').pop() : '.claude'}
            </button>
            {crumbs.map((c, i) => (
              <span key={i}>
                <span className="muted"> / </span>
                <button type="button" className="ctx-linkish" onClick={() => setDir(crumbs.slice(0, i + 1).join('/'))}>
                  {c}
                </button>
              </span>
            ))}
          </div>
          <input
            className="input ctx-picker-filter"
            placeholder="Filter this folder"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                listRef.current?.querySelector<HTMLElement>('button')?.focus()
              }
            }}
            aria-label="Filter this folder"
          />
        </div>
        <div
          className="ctx-picker-list"
          ref={listRef}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
            const items = [...(listRef.current?.querySelectorAll<HTMLElement>('button') || [])]
            const i = items.indexOf(document.activeElement as HTMLElement)
            e.preventDefault()
            items[e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1)]?.focus()
          }}
        >
          {!tree && !error && (
            <div className="empty">
              <Spinner />
            </div>
          )}
          {error && <div className="empty small">{error}</div>}
          {tree && entries.length === 0 && <div className="empty small">{filter ? 'Nothing matches.' : 'This folder is empty.'}</div>}
          {entries.map((e) => (
            <button
              key={e.rel}
              type="button"
              className="ctx-picker-item"
              aria-selected={picked === e.rel}
              onClick={() => (e.dir ? setDir(e.rel) : setPicked(e.rel))}
              onDoubleClick={() => {
                if (!e.dir) {
                  setPicked(e.rel)
                  const t = importText(fileDir, `${tree!.base}/${e.rel}`, home)
                  onInsert(t, canInsertAtCursor ? 'cursor' : 'end')
                  onClose()
                }
              }}
            >
              {e.dir ? <Folder size={15} /> : /\.(md|txt|markdown)$/i.test(e.name) ? <FileText size={15} /> : <File size={15} />}
              <span className="truncate grow">{e.name}</span>
              {!e.dir && e.size !== undefined && <span className="xs muted num">{bytes(e.size)}</span>}
            </button>
          ))}
          {tree?.truncated && <div className="xs muted" style={{ padding: '8px 12px' }}>Showing the first 1,000 entries.</div>}
        </div>
      </div>
    </Modal>,
    document.body,
  )
}
