// Context: the files that shape what Claude knows, for you and per project.
// A budget of what is always loaded, every file grouped by kind, and an
// editor that saves carefully (backups, conflict checks).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FolderSearch, Layers, RefreshCw } from 'lucide-react'
import { api, q } from '../lib/api'
import { shortPath } from '../lib/format'
import { useRoute } from '../lib/router'
import { useStore } from '../lib/store'
import { Button, Confirm, Empty, Field, Modal, Spinner, Tabs } from '../components/ui'
import { FolderBrowser } from '../components/FolderBrowser'
import { Budget } from './context/Budget'
import { Review } from './context/Review'
import { FileList } from './context/FileList'
import { FileEditor, createFile } from './context/FileEditor'
import { type ContextFile, type ContextImport, type ContextScan, type Kind, baseOf, dirOf, newFileTemplate, storageGet, storageSet } from './context/shared'
import '../styles/context.css'

type Scope = 'global' | 'project'
interface ProjectOption {
  root: string
  name: string
}

const K_SCOPE = 'central.context.scope'
const K_ROOT = 'central.context.root'
const BROWSE = '__browse__'

const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)

export default function ContextView() {
  const route = useRoute()
  const deepRoot = route.view === 'context' ? route.query.get('root') : null
  const sessions = useStore((s) => s.status?.sessions)

  const [root, setRoot] = useState<string | null>(() => (deepRoot ? norm(deepRoot) : storageGet(K_ROOT)))
  const [scope, setScope] = useState<Scope>(() => (deepRoot ? 'project' : (storageGet(K_SCOPE) as Scope) || (storageGet(K_ROOT) ? 'project' : 'global')))
  const [apiProjects, setApiProjects] = useState<ProjectOption[]>([])
  const [globalScan, setGlobalScan] = useState<ContextScan | null>(null)
  const [projectScan, setProjectScan] = useState<ContextScan | null>(null)
  const [globalError, setGlobalError] = useState('')
  const [projectError, setProjectError] = useState('')
  const [loading, setLoading] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [importSel, setImportSel] = useState<{ imp: ContextImport; parent: ContextFile } | null>(null)
  const [browse, setBrowse] = useState(false)
  const [newKind, setNewKind] = useState<Kind | null>(null)
  const [pending, setPending] = useState<null | (() => void)>(null)
  const dirtyRef = useRef(false)
  const expectRef = useRef<string | null>(null)

  // Deep link: #/context?root=...
  useEffect(() => {
    if (deepRoot) {
      setScope('project')
      setRoot(norm(deepRoot))
    }
  }, [deepRoot])

  useEffect(() => storageSet(K_SCOPE, scope), [scope])
  useEffect(() => storageSet(K_ROOT, root), [root])

  useEffect(() => {
    api
      .get<any>('/api/projects')
      .then((r) => {
        const list: any[] = Array.isArray(r) ? r : Array.isArray(r?.projects) ? r.projects : []
        setApiProjects(list.filter((p) => p && typeof p.root === 'string').map((p) => ({ root: norm(p.root), name: String(p.name || baseOf(p.root)) })))
      })
      .catch(() => setApiProjects([]))
  }, [])

  const projects = useMemo(() => {
    const out: ProjectOption[] = [...apiProjects]
    const seen = new Set(out.map((p) => p.root))
    for (const s of sessions || []) {
      const r = s.projectRoot && norm(s.projectRoot)
      if (r && !seen.has(r)) {
        seen.add(r)
        out.push({ root: r, name: baseOf(r) })
      }
    }
    if (root && !seen.has(root)) out.unshift({ root, name: baseOf(root) })
    return out
  }, [apiProjects, sessions, root])

  const loadGlobal = useCallback(async () => {
    try {
      setGlobalScan(await api.get<ContextScan>('/api/context/scan'))
      setGlobalError('')
    } catch (e: any) {
      setGlobalError(e.message)
    }
  }, [])

  const loadProject = useCallback(async () => {
    if (!root) {
      setProjectScan(null)
      return
    }
    try {
      const s = await api.get<ContextScan>('/api/context/scan' + q({ root }))
      setProjectScan(s)
      setProjectError('')
    } catch (e: any) {
      setProjectScan(null)
      setProjectError(e.message)
    }
  }, [root])

  const refresh = useCallback(async () => {
    setLoading(true)
    await Promise.all([loadGlobal(), loadProject()])
    setLoading(false)
  }, [loadGlobal, loadProject])

  useEffect(() => {
    loadGlobal()
  }, [loadGlobal])
  useEffect(() => {
    setProjectScan(null)
    setProjectError('')
    loadProject()
  }, [loadProject])

  // Refresh when the window comes back into focus, quietly.
  useEffect(() => {
    const f = () => {
      if (!dirtyRef.current) {
        loadGlobal()
        loadProject()
      }
    }
    window.addEventListener('focus', f)
    return () => window.removeEventListener('focus', f)
  }, [loadGlobal, loadProject])

  // Unsaved changes survive nothing: warn before leaving.
  useEffect(() => {
    const f = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', f)
    return () => window.removeEventListener('beforeunload', f)
  }, [])

  const scan = scope === 'global' ? globalScan : projectScan
  const files = scan?.files || []
  const home = globalScan?.home || projectScan?.home || ''

  const selected: ContextFile | null = useMemo(() => {
    if (importSel && selectedId === `import:${importSel.imp.path}`) {
      const p = importSel.imp.path
      return {
        id: selectedId,
        path: p,
        display: importSel.imp.display,
        name: baseOf(p),
        kind: importSel.parent.kind,
        loading: 'always',
        exists: true,
        ghost: false,
        bytes: 0,
        tokens: importSel.imp.tokens,
        alwaysTokens: importSel.imp.tokens,
        mtime: null,
        language: p.endsWith('.json') ? 'json' : /\.(md|markdown)$/i.test(p) ? 'markdown' : 'text',
        editable: true,
        outside: false,
        imports: [],
        note: `Imported by ${importSel.parent.name}, so it is loaded with it.`,
        scope: importSel.parent.scope,
      }
    }
    return files.find((f) => f.id === selectedId) || null
  }, [files, selectedId, importSel])

  // Keep a sensible selection as scans change.
  useEffect(() => {
    if (!scan) return
    if (selected) {
      if (expectRef.current === selected.id) expectRef.current = null
      return
    }
    // A file we just created may not be in the scan yet; wait for it.
    if (selectedId && expectRef.current === selectedId) return
    const first = files.find((f) => f.loading === 'always' && f.exists && !f.outside) || files.find((f) => f.kind === 'instructions') || files[0]
    setSelectedId(first?.id || null)
  }, [scan, files, selected, selectedId])

  /** Run an action, asking first if the open file has unsaved changes. */
  const guard = (fn: () => void) => {
    if (dirtyRef.current) setPending(() => fn)
    else fn()
  }

  const select = (id: string) => {
    if (id === selectedId) return
    guard(() => {
      dirtyRef.current = false
      setSelectedId(id)
    })
  }

  const selectFromBudget = (id: string) => {
    if (!files.some((f) => f.id === id) && globalScan?.files.some((f) => f.id === id)) {
      guard(() => {
        dirtyRef.current = false
        setScope('global')
        setSelectedId(id)
      })
    } else select(id)
  }

  const changeScope = (s: Scope) =>
    guard(() => {
      dirtyRef.current = false
      setScope(s)
      setSelectedId(null)
    })

  const changeRoot = (r: string) =>
    guard(() => {
      dirtyRef.current = false
      setRoot(norm(r))
      setScope('project')
      setSelectedId(null)
    })

  const onDirty = useCallback((d: boolean) => {
    dirtyRef.current = d
  }, [])

  const afterWrite = useCallback(
    (_path: string) => {
      loadGlobal()
      loadProject()
    },
    [loadGlobal, loadProject],
  )

  const createGhost = async (f: ContextFile) => {
    guard(async () => {
      dirtyRef.current = false
      if (await createFile(f, f.scope === 'project' ? root : null)) {
        expectRef.current = f.id
        setSelectedId(f.id)
        afterWrite(f.path)
      }
    })
  }

  const budgetFiles = useMemo(() => {
    if (scope === 'global') return globalScan?.files || []
    return [...(globalScan?.files || []), ...(projectScan?.files || [])]
  }, [scope, globalScan, projectScan])
  const onDemand = (scope === 'project' ? projectScan?.totals.onDemand || 0 : 0) + (globalScan?.totals.onDemand || 0)

  const projectName = root ? projects.find((p) => p.root === root)?.name || baseOf(root) : ''
  const scanError = scope === 'global' ? globalError : projectError
  const needsRoot = scope === 'project' && !root

  return (
    <div className="view ctx-view">
      <div className="view-head">
        <div>
          <h1 className="view-title">Context</h1>
          <div className="view-sub">What Claude reads before you say a word, and what it costs.</div>
        </div>
        <div className="row ctx-controls">
          <Tabs<Scope>
            value={scope}
            onChange={changeScope}
            items={[
              { value: 'global', label: 'Global' },
              { value: 'project', label: 'Project' },
            ]}
          />
          {scope === 'project' && (
            <select
              className="select ctx-project-select"
              value={root || ''}
              onChange={(e) => {
                if (e.target.value === BROWSE) setBrowse(true)
                else if (e.target.value) changeRoot(e.target.value)
              }}
              aria-label="Project"
              title={root || undefined}
            >
              {!root && <option value="">Choose a project</option>}
              {projects.map((p) => (
                <option key={p.root} value={p.root}>
                  {p.name} · {shortPath(dirOf(p.root), home)}
                </option>
              ))}
              <option value={BROWSE}>Browse for a folder…</option>
            </select>
          )}
          <Button variant="quiet" iconOnly icon={<RefreshCw size={15} className={loading ? 'spin' : ''} />} onClick={() => guard(() => refresh())} aria-label="Refresh" title="Rescan files" />
        </div>
      </div>

      {needsRoot ? (
        <section className="panel ctx-pick">
          <Empty
            icon={<Layers size={28} strokeWidth={1.4} />}
            title="Choose a project"
            action={
              <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                {projects.slice(0, 6).map((p) => (
                  <Button key={p.root} size="sm" onClick={() => changeRoot(p.root)} title={p.root}>
                    {p.name}
                  </Button>
                ))}
                <Button size="sm" variant="primary" icon={<FolderSearch size={14} />} onClick={() => setBrowse(true)}>
                  Browse for a folder
                </Button>
              </div>
            }
          >
            See the CLAUDE.md files, rules, memory, agents and settings Claude loads for a project, and edit them in place.
          </Empty>
        </section>
      ) : (
        <>
          <Budget files={budgetFiles} onDemand={onDemand} showScope={scope === 'project'} onSelect={selectFromBudget} />
          <Review root={scope === 'project' ? root : null} cwd={(scope === 'project' && root) || globalScan?.claudeDir || home} onOpen={selectFromBudget} />
          <div className="ctx-panes">
            <aside className="panel ctx-side" aria-label={`${scope === 'global' ? 'Global' : projectName} context files`}>
              {!scan && !scanError && (
                <div className="empty">
                  <Spinner />
                </div>
              )}
              {scanError && (
                <Empty title="Couldn’t read this project" action={<Button size="sm" onClick={refresh}>Try again</Button>}>
                  {scanError}
                </Empty>
              )}
              {scan && (
                <FileList
                  files={files}
                  selected={selectedId}
                  onSelect={(id) => {
                    setImportSel(null)
                    select(id)
                  }}
                  onCreate={createGhost}
                  onOpenImport={(imp, parent) =>
                    guard(() => {
                      dirtyRef.current = false
                      setImportSel({ imp, parent })
                      setSelectedId(`import:${imp.path}`)
                    })
                  }
                  onNew={setNewKind}
                  scopeLabel={scope === 'global' ? 'Global' : 'Project'}
                />
              )}
            </aside>
            <section className="panel ctx-main">
              {selected ? (
                <FileEditor
                  key={`${selected.id}:${selected.ghost ? 'ghost' : 'file'}`}
                  file={selected}
                  root={scope === 'project' ? root : null}
                  home={home}
                  onSaved={afterWrite}
                  onDirty={onDirty}
                  onOpenRoot={changeRoot}
                />
              ) : (
                <Empty icon={<Layers size={28} strokeWidth={1.4} />} title="Pick a file">
                  Choose a file on the left to read or edit it.
                </Empty>
              )}
            </section>
          </div>
        </>
      )}

      {browse && (
        <Modal title="Open a project folder" sub="Any folder inside your home folder." onClose={() => setBrowse(false)}>
          <FolderBrowser
            start={root || '~'}
            onCancel={() => setBrowse(false)}
            onPick={(p) => {
              setBrowse(false)
              changeRoot(p)
            }}
          />
        </Modal>
      )}

      {newKind && (
        <NewFileModal
          kind={newKind}
          base={scope === 'project' && root ? `${root}/.claude` : globalScan?.claudeDir || ''}
          home={home}
          onClose={() => setNewKind(null)}
          onCreate={async (path, name) => {
            const f: ContextFile = {
              id: path,
              path,
              display: path,
              name: baseOf(path),
              kind: newKind,
              loading: 'description',
              exists: false,
              ghost: true,
              bytes: 0,
              tokens: 0,
              alwaysTokens: 0,
              mtime: null,
              language: 'markdown',
              editable: true,
              outside: false,
              imports: [],
              scope,
            }
            const ok = await createFile(f, scope === 'project' ? root : null, newFileTemplate(newKind, name))
            if (ok) {
              dirtyRef.current = false
              setNewKind(null)
              setImportSel(null)
              expectRef.current = path
              setSelectedId(path)
              afterWrite(path)
            }
          }}
        />
      )}

      {pending && (
        <Confirm
          title="Discard unsaved changes?"
          body="The file you’re editing has changes that haven’t been saved."
          confirm="Discard changes"
          danger
          onDone={(ok) => {
            const fn = pending
            setPending(null)
            if (ok) fn()
          }}
        />
      )}
    </div>
  )
}

const NEW_COPY: Partial<Record<Kind, { title: string; sub: string; placeholder: string }>> = {
  rules: { title: 'New rule', sub: 'A focused instruction file, loaded like CLAUDE.md.', placeholder: 'testing' },
  agents: { title: 'New agent', sub: 'A subagent Claude can hand work to.', placeholder: 'code-reviewer' },
  commands: { title: 'New command', sub: 'A slash command you can run in any session here.', placeholder: 'release' },
  skills: { title: 'New skill', sub: 'Know-how Claude loads when a task calls for it.', placeholder: 'release-notes' },
}

function NewFileModal({
  kind,
  base,
  home,
  onClose,
  onCreate,
}: {
  kind: Kind
  base: string
  home: string
  onClose: () => void
  onCreate: (path: string, name: string) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const copy = NEW_COPY[kind]!
  const clean = name.trim().replace(/\.md$/i, '')
  const valid = kind === 'commands' ? /^[A-Za-z0-9][\w-]*(\/[A-Za-z0-9][\w-]*)?$/.test(clean) : /^[A-Za-z0-9][\w-]*$/.test(clean)
  const path = kind === 'skills' ? `${base}/skills/${clean}/SKILL.md` : `${base}/${kind}/${clean}.md`

  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    await onCreate(path, clean)
    setBusy(false)
  }

  return (
    <Modal
      title={copy.title}
      sub={copy.sub}
      onClose={onClose}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={!valid} busy={busy}>
            Create {kind === 'skills' ? 'skill' : kind.slice(0, -1)}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Field label="Name" hint={clean ? <span className="mono">{shortPath(path, home)}</span> : 'Letters, numbers, dashes and underscores.'}>
          <input className="input" value={name} placeholder={copy.placeholder} onChange={(e) => setName(e.target.value)} aria-invalid={!!clean && !valid} />
        </Field>
      </form>
    </Modal>
  )
}
