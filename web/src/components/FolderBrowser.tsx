import { useEffect, useState } from 'react'
import { ChevronLeft, Folder, Home } from 'lucide-react'
import { api, q } from '../lib/api'
import { Button, Spinner } from './ui'

interface Listing {
  path: string
  parent: string | null
  dirs: string[]
  home: string
}

/** Browse folders on this Mac and pick one. */
export function FolderBrowser({ start, onPick, onCancel }: { start?: string; onPick: (path: string) => void; onCancel?: () => void }) {
  const [path, setPath] = useState(start || '~')
  const [data, setData] = useState<Listing | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setError('')
    api
      .get<Listing>('/api/fs/dirs' + q({ path }))
      .then(setData)
      .catch((e) => setError(e.message))
  }, [path])

  return (
    <div className="panel" style={{ background: 'var(--raised)', overflow: 'hidden' }}>
      <div className="row" style={{ padding: '8px 10px', borderBottom: '1px solid var(--line)' }}>
        <Button size="sm" variant="quiet" iconOnly icon={<ChevronLeft size={15} />} disabled={!data?.parent} onClick={() => data?.parent && setPath(data.parent)} aria-label="Up one folder" />
        <Button size="sm" variant="quiet" iconOnly icon={<Home size={14} />} onClick={() => setPath('~')} aria-label="Home folder" />
        <span className="truncate small mono grow" title={data?.path}>
          {data ? data.path.replace(data.home, '~') : path}
        </span>
      </div>
      <div style={{ maxHeight: 240, overflow: 'auto' }}>
        {!data && !error && (
          <div className="empty">
            <Spinner />
          </div>
        )}
        {error && <div className="empty small">{error}</div>}
        {data?.dirs.length === 0 && <div className="empty small">No folders inside.</div>}
        {data?.dirs.map((d) => (
          <div key={d} className="list-item" style={{ padding: '7px 12px' }} onClick={() => setPath(`${data.path}/${d}`.replace('//', '/'))}>
            <Folder size={15} style={{ color: 'var(--ink-3)' }} />
            <span className="truncate small">{d}</span>
          </div>
        ))}
      </div>
      <div className="row" style={{ padding: '8px 10px', borderTop: '1px solid var(--line)', justifyContent: 'flex-end' }}>
        {onCancel && (
          <Button size="sm" variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button size="sm" variant="primary" disabled={!data} onClick={() => data && onPick(data.path)}>
          Use this folder
        </Button>
      </div>
    </div>
  )
}
