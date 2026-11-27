// The right pane: one context file, edited in place.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EditorView } from '@codemirror/view'
import { AtSign, FilePlus2, FolderOpen, RotateCcw, Save } from 'lucide-react'
import { api, q } from '../../lib/api'
import { ago, shortPath, tokens as fmtTokens } from '../../lib/format'
import { toast } from '../../lib/store'
import { Editor } from '../../components/Editor'
import { Button, Spinner, Tabs } from '../../components/ui'
import { ImportPicker } from './ImportPicker'
import { Permissions } from './Permissions'
import { type ContextFile, type FileData, LOADING_HINT, LOADING_LABEL, dirOf, renderMarkdown } from './shared'

type Mode = 'edit' | 'preview' | 'permissions' | 'json'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function FileEditor({
  file,
  root,
  home,
  onSaved,
  onDirty,
  onOpenRoot,
}: {
  file: ContextFile
  root: string | null
  home: string
  onSaved: (path: string) => void
  onDirty: (dirty: boolean) => void
  onOpenRoot: (dir: string) => void
}) {
  const isSettings = file.kind === 'settings' && file.language === 'json' && !file.path.endsWith('.mcp.json')
  const [data, setData] = useState<FileData | null>(null)
  const [error, setError] = useState('')
  const [buffer, setBuffer] = useState('')
  const [original, setOriginal] = useState('')
  const [mtime, setMtime] = useState<number | null>(null)
  const [conflict, setConflict] = useState<{ mtime: number | null; message: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [mode, setMode] = useState<Mode>(isSettings ? 'permissions' : 'edit')
  const [picker, setPicker] = useState(false)
  const [jsonError, setJsonError] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)

  const dirty = !!data && buffer !== original
  useEffect(() => onDirty(dirty), [dirty, onDirty])

  const load = useCallback(async () => {
    setError('')
    setConflict(null)
    setJsonError('')
    try {
      const d = await api.get<FileData>('/api/context/file' + q({ path: file.path, root: root || undefined }))
      setData(d)
      setBuffer(d.content)
      setOriginal(d.content)
      setMtime(d.mtime)
    } catch (e: any) {
      setError(e.message)
      setData(null)
    }
  }, [file.path, root])

  useEffect(() => {
    if (file.ghost || file.outside) return
    setData(null)
    load()
  }, [load, file.ghost, file.outside])

  // Validate JSON as you type, quietly.
  useEffect(() => {
    if (file.language !== 'json' || !data) return
    const t = setTimeout(() => {
      try {
        JSON.parse(buffer || '{}')
        setJsonError('')
      } catch (e: any) {
        setJsonError(e.message)
      }
    }, 250)
    return () => clearTimeout(t)
  }, [buffer, file.language, data])

  const save = async (overrideMtime?: number | null) => {
    if (!data || saving || !data.editable) return
    if (file.language === 'json') {
      try {
        JSON.parse(buffer)
      } catch (e: any) {
        setJsonError(e.message)
        toast({ title: 'Not saved', body: `This isn’t valid JSON: ${e.message}`, kind: 'error' })
        return
      }
    }
    setSaving(true)
    try {
      const res = await api.put<{ mtime: number; tokens: number }>('/api/context/file', {
        path: file.path,
        root: root || undefined,
        content: buffer,
        mtime: overrideMtime !== undefined ? overrideMtime : mtime,
      })
      setOriginal(buffer)
      setMtime(res.mtime)
      setConflict(null)
      setSavedAt(Date.now())
      onSaved(file.path)
    } catch (e: any) {
      if (/changed on disk|deleted on disk|already exists/.test(e.message)) {
        // Ask the server for the current mtime so "Save anyway" can overwrite.
        let current: number | null = null
        try {
          const d = await api.get<FileData>('/api/context/file' + q({ path: file.path, root: root || undefined }))
          current = d.mtime
        } catch {}
        setConflict({ mtime: current, message: e.message })
      } else {
        toast({ title: 'Couldn’t save', body: e.message, kind: 'error' })
      }
    } finally {
      setSaving(false)
    }
  }

  // Keep a stable ⌘S handler so the editor doesn't reconfigure on every keystroke.
  const saveRef = useRef(save)
  saveRef.current = save
  const onSave = useCallback(() => {
    saveRef.current()
  }, [])

  // ⌘S also works outside CodeMirror (permissions tab, preview).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && wrapRef.current?.contains(document.activeElement)) {
        if ((document.activeElement as HTMLElement)?.closest('.cm-editor')) return
        e.preventDefault()
        saveRef.current()
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  const view = () => {
    const el = wrapRef.current?.querySelector<HTMLElement>('.cm-editor')
    return el ? EditorView.findFromDOM(el) : null
  }

  const insertImport = (text: string, where: 'cursor' | 'end') => {
    const v = mode === 'edit' ? view() : null
    if (where === 'cursor' && v) {
      const { from, to } = v.state.selection.main
      const before = from > 0 ? v.state.doc.sliceString(from - 1, from) : '\n'
      const ins = (/\s/.test(before) ? '' : ' ') + text
      v.dispatch({ changes: { from, to, insert: ins }, selection: { anchor: from + ins.length } })
      v.focus()
      return
    }
    setBuffer((b) => {
      const trimmed = b.replace(/\s+$/, '')
      return (trimmed ? trimmed + '\n\n' : '') + text + '\n'
    })
  }

  const preview = useMemo(() => (mode === 'preview' ? renderMarkdown(buffer) : ''), [mode, buffer])
  const tokenCount = Math.round(buffer.length / 4)
  const importTokens = file.imports.reduce((n, i) => n + i.tokens, 0)
  const canImport = file.language === 'markdown' && (file.kind === 'instructions' || file.kind === 'rules' || file.kind === 'memory')

  const head = (
    <div className="ctx-ed-head">
      <div className="ctx-ed-title">
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <h2 className="truncate">{file.name}</h2>
          {dirty && <span className="ctx-dirty" title="Unsaved changes" aria-label="Unsaved changes" />}
        </div>
        <div className="xs muted truncate mono" title={file.path}>
          {shortPath(file.path, home)}
        </div>
      </div>
      <div className="row ctx-ed-actions">
        {file.exists && !file.outside && file.language === 'markdown' && (
          <Tabs<Mode>
            value={mode}
            onChange={setMode}
            items={[
              { value: 'edit', label: 'Write' },
              { value: 'preview', label: 'Preview' },
            ]}
          />
        )}
        {file.exists && !file.outside && isSettings && (
          <Tabs<Mode>
            value={mode}
            onChange={setMode}
            items={[
              { value: 'permissions', label: 'Permissions' },
              { value: 'json', label: 'JSON' },
            ]}
          />
        )}
        {canImport && data?.editable && (
          <Button size="sm" variant="quiet" icon={<AtSign size={14} />} onClick={() => setPicker(true)} title="Insert an @import">
            Import
          </Button>
        )}
        {data && (
          <Button size="sm" variant="quiet" iconOnly icon={<RotateCcw size={14} />} onClick={load} title="Reload from disk" aria-label="Reload from disk" />
        )}
        {data?.editable && (
          <Button size="sm" variant="primary" icon={<Save size={14} />} onClick={() => save()} busy={saving} disabled={!dirty || (file.language === 'json' && !!jsonError)} title={`Save (${isMac ? '⌘' : 'Ctrl+'}S)`}>
            Save
          </Button>
        )}
      </div>
    </div>
  )

  const meta = (
    <div className="ctx-ed-meta">
      {!file.ghost && <span className={`chip ${file.loading === 'always' ? 'accent' : file.loading === 'config' ? '' : 'lavender'}`} title={LOADING_HINT[file.loading]}>{LOADING_LABEL[file.loading]}</span>}
      {file.ghost && <span className="chip">Not created yet</span>}
      {file.scope === 'global' && <span className="chip">Global</span>}
      {file.loading !== 'config' && !file.ghost && (
        <span className="xs muted num">
          {fmtTokens(dirty ? tokenCount : file.tokens)} tokens
          {importTokens > 0 && ` + ${fmtTokens(importTokens)} imported`}
          {file.loading === 'description' && ` · ${fmtTokens(file.alwaysTokens)} up front`}
        </span>
      )}
      {file.note && <span className="xs muted">{file.note}</span>}
    </div>
  )

  // ----- ghosts: offer to create -----
  if (file.ghost) {
    return (
      <div className="ctx-ed" ref={wrapRef}>
        {head}
        {meta}
        <div className="ctx-ghost">
          <FilePlus2 size={26} strokeWidth={1.5} />
          <h3>{file.name} doesn’t exist yet</h3>
          <p>{ghostCopy(file)}</p>
          {file.template && <pre className="ctx-ghost-pre">{file.template}</pre>}
          <CreateButton file={file} root={root} onCreated={onSaved} />
        </div>
      </div>
    )
  }

  // ----- outside: ancestor CLAUDE.md files -----
  if (file.outside) {
    const dir = dirOf(file.path)
    const canOpen = dir !== home && dir.startsWith(home + '/')
    return (
      <div className="ctx-ed" ref={wrapRef}>
        {head}
        {meta}
        <div className="ctx-ghost">
          <FolderOpen size={26} strokeWidth={1.5} />
          <h3>This file lives above the project</h3>
          <p>
            Claude loads it in every session started in this project, adding about {fmtTokens(file.alwaysTokens)} tokens.
            {canOpen ? ` Open ${shortPath(dir, home)} as a project to edit it.` : ' Central can only edit files inside ~/.claude or a project folder.'}
          </p>
          {canOpen && (
            <Button variant="primary" icon={<FolderOpen size={15} />} onClick={() => onOpenRoot(dir)}>
              Open {shortPath(dir, home)}
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="ctx-ed" ref={wrapRef}>
      {head}
      {meta}
      {file.description && file.loading === 'description' && (
        <div className="ctx-desc small">
          <span className="muted">What Claude sees up front: </span>
          {file.description}
        </div>
      )}
      {conflict && (
        <div className="ctx-banner sand" role="alert">
          <div className="grow">
            <b>{conflict.message}</b>
            <div className="small">Reload to see the latest version, or save anyway to replace it with yours. A backup is kept either way.</div>
          </div>
          <Button size="sm" onClick={load}>
            Reload from disk
          </Button>
          <Button size="sm" variant="quiet" onClick={() => save(conflict.mtime)}>
            Save anyway
          </Button>
        </div>
      )}
      {error && (
        <div className="ctx-banner rose" role="alert">
          <div className="grow">
            <b>Couldn’t open this file.</b>
            <div className="small">{error}</div>
          </div>
          <Button size="sm" onClick={load}>
            Try again
          </Button>
        </div>
      )}
      {!data && !error && (
        <div className="empty grow">
          <Spinner />
        </div>
      )}
      {data && (
        <div className="ctx-ed-body">
          {mode === 'preview' && file.language === 'markdown' ? (
            buffer.trim() ? (
              <div className="ctx-preview">
                <div className="prose" dangerouslySetInnerHTML={{ __html: preview }} />
              </div>
            ) : (
              <div className="empty">
                <p>Nothing to preview yet.</p>
              </div>
            )
          ) : mode === 'permissions' && isSettings ? (
            <div className="ctx-preview">
              <Permissions text={buffer} onChange={setBuffer} readOnly={!data.editable} />
            </div>
          ) : (
            <Editor value={buffer} onChange={setBuffer} language={file.language} onSave={data.editable ? onSave : undefined} readOnly={!data.editable} />
          )}
        </div>
      )}
      {data && (
        <div className="ctx-ed-foot xs muted">
          {jsonError ? (
            <span style={{ color: 'var(--rose)' }}>Invalid JSON: {jsonError}</span>
          ) : dirty ? (
            <span>Unsaved changes</span>
          ) : savedAt ? (
            <span>Saved {ago(savedAt)}. A backup of the previous version is in ~/.central-cmd/backups.</span>
          ) : (
            <span>{mtime ? `Last changed ${ago(mtime)}` : ''}</span>
          )}
          <span className="spacer" />
          {data.editable ? (
            <span>
              <kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> <kbd>S</kbd> to save
            </span>
          ) : (
            <span>Read only</span>
          )}
        </div>
      )}
      {picker && (
        <ImportPicker
          root={file.scope === 'project' ? root : null}
          fileDir={dirOf(file.path)}
          home={home}
          canInsertAtCursor={mode === 'edit' && !!view()}
          onInsert={insertImport}
          onClose={() => setPicker(false)}
        />
      )}
    </div>
  )
}

function ghostCopy(f: ContextFile) {
  if (f.name === 'CLAUDE.local.md') return 'Personal instructions for this project that stay on your machine. Remember to add it to .gitignore.'
  if (f.name === 'CLAUDE.md' && f.scope === 'project') return 'Tell Claude how this project works: how to build and test it, and the conventions to follow. It is read at the start of every session.'
  if (f.name === 'CLAUDE.md') return 'Preferences Claude should follow in every project, on every session.'
  if (f.name === 'MEMORY.md') return 'Claude keeps its own notes about this project here and creates this index itself. You can start it now.'
  if (f.kind === 'settings') return 'Permissions and other Claude Code settings. Start with an empty permissions list and add rules as you go.'
  return 'Create it with a starting template you can edit right away.'
}

/** Create a missing file from its template. Resolves true on success. */
export async function createFile(file: ContextFile, root: string | null, content = file.template || '') {
  try {
    await api.put('/api/context/file', { path: file.path, root: root || undefined, content, mtime: null })
    toast({ title: `Created ${file.name}`, kind: 'success' })
    return true
  } catch (e: any) {
    toast({ title: `Couldn’t create ${file.name}`, body: e.message, kind: 'error' })
    return false
  }
}

export function CreateButton({ file, root, onCreated }: { file: ContextFile; root: string | null; onCreated: (path: string) => void }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      variant="primary"
      icon={<FilePlus2 size={15} />}
      busy={busy}
      onClick={async () => {
        setBusy(true)
        const ok = await createFile(file, root)
        setBusy(false)
        if (ok) onCreated(file.path)
      }}
    >
      Create {file.name}
    </Button>
  )
}
