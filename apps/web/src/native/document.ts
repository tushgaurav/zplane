// The open project as a document on disk, in the desktop app.
//
// A project opened from or saved to a .zplane file remembers that file: Save writes back to it,
// the title bar shows it, and macOS marks the window while there are changes the file does not
// have. The working project is still stored in the browser's IndexedDB a moment after every
// change, with the file's path beside it. That copy is what the app reopens with, so quitting
// never loses work and needs no "save changes?" prompt; the file changes only when the user saves.
//
// The page replaces the whole project for Open, New Project, a sample or the library, and Undo
// can step back across that. So the file belongs to a line of project states rather than to the
// window: each state remembers the line it descends from, an edit continues its line, and a
// replacement starts a new one. Undoing past an Open brings back the previous file, never
// writes the new one's path over it.
import { useEffect, useReducer, useRef } from 'react'
import { desktop } from '../desktop'
import { autosave, saveProject, type SavedDocument } from '../io'
import { pack } from '../io/serialize'
import { platesOf } from '../plates'
import type { Project } from '../project'
import { projectFilters } from './files'
import { notify } from './notices'

type Line = { path?: string; saved?: Project }

const lines = new WeakMap<Project, Line>()

/** True when two project states hold the same document. Switching plates is navigation and
 * changes nothing on disk that matters, so the active plate is ignored. */
export function sameDocument(a: Project, b: Project) {
  if (a === b) return true
  const skip = new Set(['parts', 'actions', 'plates', 'active'])
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Project>
  for (const key of keys) if (!skip.has(key) && a[key] !== b[key]) return false
  const left = platesOf(a)
  const right = platesOf(b)
  return (
    left.length === right.length &&
    left.every(
      (plate, i) =>
        plate.id === right[i].id &&
        plate.name === right[i].name &&
        plate.parts === right[i].parts &&
        plate.actions === right[i].actions,
    )
  )
}

const fileName = (path: string) => path.split(/[/\\]/).pop() ?? path
const baseName = (path: string) => fileName(path).replace(/\.zplane$/i, '')

export function useDocument(
  project: Project,
  options: {
    /** The project as it is now, including changes made since the last render. */
    current: () => Project
    /** Renames the project, as an undoable change. */
    rename: (name: string) => void
    /** False until the stored project has been restored. Nothing is stored before that. */
    loaded: boolean
    fail: (error: unknown) => void
  },
) {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const previous = useRef<Line>({})
  const saving = useRef<Promise<boolean>>(undefined)
  const latest = useRef(options)
  latest.current = options

  /** The line `state` belongs to. A state the page has not shown yet continues the last line. */
  const lineOf = (state: Project) => {
    let line = lines.get(state)
    if (!line) {
      line = previous.current
      lines.set(state, line)
    }
    return line
  }
  const line = lineOf(project)
  previous.current = line
  const edited = !!line.path && (!line.saved || !sameDocument(project, line.saved))
  const stored: SavedDocument | undefined = line.path ? { path: line.path, edited } : undefined

  useEffect(() => {
    desktop?.app.setDocument({ title: project.name, path: line.path, edited })
  }, [project.name, line.path, edited])

  // Before the window closes, store the very last change: the regular store waits a moment.
  useEffect(
    () =>
      desktop?.app.onClose(async () => {
        if (!latest.current.loaded) return
        const state = latest.current.current()
        const path = lineOf(state).path
        await autosave({ ...pack(state), ...(path && { document: storedFor(state) }) })
      }),
    [],
  )

  function storedFor(state: Project): SavedDocument | undefined {
    const line = lineOf(state)
    if (!line.path) return undefined
    return { path: line.path, edited: !line.saved || !sameDocument(state, line.saved) }
  }

  /** Save writes the project's file, asking where only when it has none. Save As always asks.
   * Resolves to true once the file holds the project. */
  function save(as: boolean): Promise<boolean> {
    const run = write(as).catch((error) => {
      latest.current.fail(error)
      return false
    })
    saving.current = run
    void run.then(() => {
      if (saving.current === run) saving.current = undefined
    })
    return run
  }

  async function write(as: boolean): Promise<boolean> {
    if (!desktop) return false
    const { current, rename } = latest.current
    const line = lineOf(current())
    let path = as ? undefined : line.path
    if (!path) {
      path = await desktop.files.chooseSavePath({
        suggestedName: (line.path ? baseName(line.path) : current().name) + '.zplane',
        kind: 'project',
        filters: projectFilters,
        near: line.path,
      })
      if (!path) return false
      // The dialog asked about the project that was open then. If another one took its place
      // meanwhile, the answer is not about it.
      if (lineOf(current()) !== line) return false
      // The project takes the file's name, so the title, the file and the project agree.
      const name = baseName(path).trim().slice(0, 80)
      if (name && name !== current().name) rename(name)
    }
    const state = current()
    const result = await desktop.files.write(path, await saveProject(pack(state)).arrayBuffer())
    if (!result.ok) {
      notify({ text: result.error.message })
      return false
    }
    line.path = result.value.path
    line.saved = state
    redraw()
    notify({ text: `Saved ${result.value.name}.`, path: result.value.path })
    return true
  }

  /** True when another project may take this one's place. A project with changes its file
   * does not have asks first: save them, leave them out, or stay. A project without a file
   * never asks, here as on the website: Undo brings it back. */
  async function leave(): Promise<boolean> {
    if (!desktop) return true
    // A save that is still writing decides whether there is anything left to ask about.
    await saving.current
    const state = latest.current.current()
    if (!storedFor(state)?.edited) return true
    const answer = await desktop.app.askToSave(state.name)
    if (answer === 'save') return save(false)
    return answer === 'discard'
  }

  return {
    /** The file and its state, stored with the working project. */
    stored,
    save,
    leave,
    /** `state` replaced the project: a file opened from `path`, or a new project without one. */
    adopt(state: Project, path?: string) {
      lines.set(state, path ? { path, saved: state } : {})
    },
    /** `to` is `from` shown differently, such as on another plate, and keeps its file. */
    derived(from: Project, to: Project) {
      lines.set(to, lineOf(from))
      return to
    },
    /** `state` was restored from storage, with the file it had when it was stored. */
    restored(state: Project, document?: SavedDocument) {
      const path = typeof document?.path === 'string' ? document.path : undefined
      lines.set(state, path ? { path, saved: document?.edited ? undefined : state } : {})
    },
  }
}
