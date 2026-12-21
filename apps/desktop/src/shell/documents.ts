// The files the user has worked with: Open Recent, the paths the page may write to, and the
// folder each kind of file was last opened from or saved to.
import { app } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { FileKind } from '@zplane/bridge'
import { remember, stored } from '../store.ts'
import { Grants } from './grants.ts'
import { addRecent, readRecent, removeRecent } from './recent.ts'

export const recentFiles = () => readRecent(stored().recentFiles)

let current: string | undefined
/** The file of the project in the window, when it has one the user chose. */
export const currentDocument = () => current
export function setCurrentDocument(path: string | undefined) {
  current = path
}

export const grants = new Grants(recentFiles)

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
 * (the Dock menu on a Mac, the jump list on Windows), and the page may now save over it. */
export function noteFile(path: string) {
  grants.add(path)
  const list = recentFiles()
  if (list[0] !== path) setRecent(addRecent(list, path))
  if (process.platform !== 'linux') app.addRecentDocument(path)
}

export function forgetFile(path: string) {
  const list = recentFiles()
  if (list.includes(path)) setRecent(removeRecent(list, path))
}

export function clearRecent() {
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
