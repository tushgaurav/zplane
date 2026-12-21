import { useState, useEffect } from 'react'
import { Archive, ArrowUpRight, Download, Plus, Search, Trash2 } from 'lucide-react'
import { Dialog, IconButton } from './controls'
import { deleteEntry, listEntries, putEntry, readEntry, type Entry } from './io/library'
import { pack, unpack } from './io/serialize'
import { saveProject } from './io'
import { partId, type Project } from './project'
import { countParts } from './plates'
import './library.css'
import { desktop } from './desktop'
import { fromHere, here, toHere } from './place'

type Action = { kind: 'save' } | { kind: 'delete' | 'replace'; entry: Entry }
export function Library({
  project,
  capture,
  open,
  download,
  close,
}: {
  project: Project
  capture: () => string
  open: (project: Project) => void
  download: (blob: Blob, name: string) => void
  close: () => void
}) {
  const [items, setItems] = useState<Entry[]>([])
  const [action, setAction] = useState<Action>()
  const [name, setName] = useState(project.name)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await task()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not access local projects.')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void run(async () => setItems(await listEntries()))
  }, [])
  const filtered = items.filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()))
  const confirm = () =>
    run(async () => {
      if (!action) return
      if (action.kind === 'delete') {
        await deleteEntry(action.entry.id)
        setNotice('Removed from the library.')
      } else {
        const title = name.trim()
        if (!title) return
        const found = items.find((i) => i.name.toLowerCase() === title.toLowerCase())
        if (found && action.kind === 'save') {
          setAction({ kind: 'replace', entry: found })
          return
        }
        const id = action.kind === 'replace' ? action.entry.id : partId()
        await putEntry(
          {
            id,
            name: title,
            image: capture(),
            date: Date.now(),
            printer: project.settings.printer ?? '',
            count: countParts(project),
          },
          pack({ ...project, name: title }),
        )
        setNotice('Saved “' + title + '” ' + toHere + '.')
        setQuery('')
      }
      setAction(undefined)
      setItems(await listEntries())
    })
  return (
    <Dialog
      title="Project Library"
      wide
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="library">
        {action ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void confirm()
            }}
          >
            {action.kind === 'save' ? (
              <>
                <label>
                  Project name
                  <input
                    autoFocus
                    value={name}
                    onFocus={(e) => e.target.select()}
                    maxLength={120}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <p>
                  Save a copy of this project, with every plate and its settings, {here}. Future edits won’t
                  change this copy.
                </p>
              </>
            ) : (
              <p>
                {action.kind === 'delete'
                  ? 'Delete “' + action.entry.name + '” ' + fromHere + '? This can’t be undone.'
                  : 'Replace “' +
                    action.entry.name +
                    '” with the current project? The previous copy will be lost.'}
              </p>
            )}
            <div className="library-actions">
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() => setAction(undefined)}
              >
                Cancel
              </button>
              <button
                className={'primary ' + (action.kind === 'delete' ? 'destructive' : '')}
                disabled={busy || (!name.trim() && action.kind !== 'delete')}
              >
                {action.kind === 'delete'
                  ? 'Delete Copy'
                  : action.kind === 'replace'
                    ? 'Replace Copy'
                    : 'Save Copy'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="library-actions">
              <label className="library-search">
                <Search />
                <input
                  type="search"
                  aria-label="Search Projects"
                  placeholder="Search projects"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <button
                className="primary"
                disabled={busy}
                onClick={() => {
                  setName(project.name)
                  setAction({ kind: 'save' })
                  setNotice('')
                }}
              >
                <Plus />
                Save Current
              </button>
            </div>
            {!filtered.length && !busy && !error && (
              <div className="library-empty">
                <Archive />
                <h3>{items.length ? 'No Matching Projects' : 'Keep a Copy of Your Plate'}</h3>
                <p>
                  {items.length
                    ? 'Try another project name.'
                    : 'Save versions to reopen here. Your current workspace still autosaves separately.'}
                </p>
              </div>
            )}
            <div className="library-items">
              {filtered.map((entry) => (
                <article key={entry.id}>
                  <button
                    disabled={busy}
                    className="library-open"
                    aria-label={'Open ' + entry.name}
                    onClick={() => run(async () => open(unpack(await readEntry(entry.id))))}
                  >
                    {entry.image ? (
                      <img alt="" src={entry.image} />
                    ) : (
                      <div className="library-placeholder">
                        <Archive />
                      </div>
                    )}
                    <strong>{entry.name}</strong>
                    <ArrowUpRight />
                    <small>
                      {entry.count} {entry.count === 1 ? 'object' : 'objects'} · {entry.printer}
                    </small>
                  </button>
                  <footer>
                    <small>
                      {new Date(entry.date).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </small>
                    <IconButton
                      label={desktop ? `Save ${entry.name}…` : 'Download ' + entry.name}
                      icon={Download}
                      disabled={busy}
                      onClick={() =>
                        run(async () =>
                          download(saveProject(await readEntry(entry.id)), entry.name + '.zplane'),
                        )
                      }
                    />
                    <IconButton
                      label={'Delete ' + entry.name}
                      icon={Trash2}
                      disabled={busy}
                      onClick={() => {
                        setAction({ kind: 'delete', entry })
                        setNotice('')
                      }}
                    />
                  </footer>
                </article>
              ))}
            </div>
            {items.length > 0 && (
              <small>
                {desktop
                  ? 'Stored on this computer.'
                  : 'Stored in this browser. Download a copy before clearing site data.'}
              </small>
            )}
          </>
        )}
        {error && (
          <p className="red" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </div>
    </Dialog>
  )
}
