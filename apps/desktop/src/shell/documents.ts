// The files the user has worked with: Open Recent, the paths the page may write to, and the
// folder each kind of file was last opened from or saved to.
import { app } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { FileKind } from '@zplane/bridge'
import { remember, stored } from '../store.ts'
import { typeOf } from './fileTypes.ts'
import { Grants } from './grants.ts'
import { addRecent, readRecent, removeRecent } from './recent.ts'

export const recentFiles = () => readRecent(stored().recentFiles)

let current: string | undefined
/** The file of the project in the window, when it has one the user chose. */
export const currentDocument = () => current
export function setCurrentDocument(path: string | undefined) {
  current = path
}

/** Projects keep their permission to be saved for far longer than Open Recent lists them. The
 * app reopens with the project it closed with, and Save must still work on it however many
 * models and G-code files were opened since. */
const maxProjects = 200
const projectFiles = () => readRecent(stored().projects, maxProjects)

export const grants = new Grants(projectFiles, recentFiles)

const listeners = new Set<() => void>()
/** Calls `listener` whenever Open Recent changes. */
export function onRecentChange(listener: () => void) {
  listeners.add(listener)
}

function setRecent(list: string[]) {
  remember({ recentFiles: list })
  for (const listener of listeners) listener()
}

/** A file the user opened or saved: it joins Open Recent, here and in the OS's own lists
 * (the Dock menu on a Mac, the jump list on Windows). A project is a document, which the page
 * may now save over. Anything else was only read, and the page may show where it is. */
export function noteFile(path: string) {
  if (typeOf(path) === 'project') {
    grants.allowWrite(path)
    const projects = projectFiles()
    if (projects[0] !== path) remember({ projects: addRecent(projects, path, maxProjects) })
  } else grants.allowReveal(path)
  const list = recentFiles()
  if (list[0] !== path) setRecent(addRecent(list, path))
  if (process.platform !== 'linux') app.addRecentDocument(path)
}

export function forgetFile(path: string) {
  const list = recentFiles()
  if (list.includes(path)) setRecent(removeRecent(list, path))
}

export function clearRecent() {
  // Clear Menu forgets where the user's files are. Only the open project's file stays known,
  // so it can still be saved.
  remember({ projects: current ? [current] : [] })
  setRecent([])
  if (process.platform !== 'linux') app.clearRecentDocuments()
}

/** The folder the dialogs should start in for `kind`: where it was last used, if that still exists. */
export function folderFor(kind: FileKind | 'other') {
  const folder = stored().folders?.[kind]
  if (typeof folder === 'string' && folder && isFolder(folder)) return folder
  return app.getPath('documents')
}

export function rememberFolder(kind: FileKind | 'other', path: string) {
  remember({ folders: { ...stored().folders, [kind]: dirname(path) } })
}

function isFolder(path: string) {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}
