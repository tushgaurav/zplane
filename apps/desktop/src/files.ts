import { BrowserWindow, dialog, shell, type IpcMainInvokeEvent } from 'electron'
import { stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import {
  fail,
  filesChannels,
  ok,
  type FileFilter,
  type OpenedFile,
  type Result,
  type SavedFile,
} from '@zplane/bridge'
import { handle, receive } from './ipc.ts'
import { inDialog } from './shell/commands.ts'
import { folderFor, grants, noteFile, rememberFolder } from './shell/documents.ts'
import { fileErrorMessage } from './shell/fileErrors.ts'
import { kindOf, typeOf } from './shell/fileTypes.ts'
import { filesReady, readFiles } from './shell/opener.ts'
import { writeWhole } from './shell/writer.ts'

export function registerFiles() {
  handle(filesChannels.open, (event, options: unknown) => open(event, options))
  handle(filesChannels.save, async (event, options: unknown) => {
    const path = await choose(event, options)
    if (!path) return ok(undefined)
    return write(path, (options as { data?: unknown } | undefined)?.data)
  })
  handle(filesChannels.chooseSavePath, (event, options: unknown) => choose(event, options))
  handle(filesChannels.write, (_event, path: unknown, data: unknown) => {
    const target = grants.check(path)
    if (!target) return fail('denied', 'Zplane can only replace files you chose. Use Save As instead.')
    return write(target, data)
  })
  receive(filesChannels.reveal, (_event, path: unknown) => {
    const target = grants.check(path)
    if (target) shell.showItemInFolder(target)
  })
  receive(filesChannels.ready, (event) => filesReady(event.sender))
}

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined

/** Filters as the page sent them, keeping only well-formed ones. */
function readFilters(value: unknown): FileFilter[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const name = text(item?.name, 80)
    const extensions = Array.isArray(item?.extensions)
      ? item.extensions.filter((e: unknown): e is string => typeof e === 'string' && /^[\w-]{1,16}$/.test(e))
      : []
    return name && extensions.length ? [{ name, extensions }] : []
  })
}

const parentOf = (event: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender) ?? undefined

async function open(event: IpcMainInvokeEvent, value: unknown): Promise<Result<OpenedFile[]>> {
  const options = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const kind = kindOf('', options.kind)
  const parent = parentOf(event)
  const settings: Electron.OpenDialogOptions = {
    title: text(options.title, 120),
    defaultPath: folderFor(kind),
    filters: readFilters(options.filters),
    properties: ['openFile', ...(options.multiple === true ? (['multiSelections'] as const) : [])],
  }
  const result = await inDialog(() =>
    parent ? dialog.showOpenDialog(parent, settings) : dialog.showOpenDialog(settings),
  )
  if (result.canceled || !result.filePaths.length) return ok([])
  rememberFolder(kind, result.filePaths[0])
  const { files, problems } = await readFiles(result.filePaths)
  // The files were chosen together, so they open together or not at all.
  if (problems.length) return fail('unreadable', problems.join(' '))
  for (const file of files) noteFile(file.path)
  return ok(files)
}

/** A name that every file system accepts, for the Save dialog to offer. */
function safeName(name: string) {
  const clean = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '-').trim()
  return clean.replace(/^\.+/, '').slice(0, 200) || 'Untitled'
}

/** Linux file dialogs leave the extension to the user, where macOS and Windows add it. Add the
 * filter's when it is missing, and ask before replacing a file the dialog did not ask about. */
async function withExtension(path: string, filters: FileFilter[], parent: BrowserWindow | undefined) {
  if (process.platform !== 'linux' || !filters.length) return path
  const extension = extname(path).slice(1).toLowerCase()
  if (filters.some((filter) => filter.extensions.some((e) => e.toLowerCase() === extension))) return path
  const full = `${path}.${filters[0].extensions[0]}`
  const exists = await stat(full).then(
    () => true,
    () => false,
  )
  if (!exists) return full
  const settings: Electron.MessageBoxOptions = {
    type: 'warning',
    message: `${basename(full)} already exists. Do you want to replace it?`,
    buttons: ['Replace', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  }
  const { response } = await inDialog(() =>
    parent ? dialog.showMessageBox(parent, settings) : dialog.showMessageBox(settings),
  )
  return response === 0 ? full : undefined
}

async function choose(event: IpcMainInvokeEvent, value: unknown): Promise<string | undefined> {
  const options = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const name = safeName(text(options.suggestedName, 240) ?? 'Untitled')
  const kind = kindOf(name, options.kind)
  // Save As starts beside the project's own file; everything else where that kind went last.
  const near =
    typeof options.near === 'string' && isAbsolute(options.near) ? dirname(options.near) : undefined
  const filters = readFilters(options.filters)
  const parent = parentOf(event)
  const settings: Electron.SaveDialogOptions = {
    title: text(options.title, 120),
    defaultPath: join(near ?? folderFor(kind), name),
    filters,
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  }
  const result = await inDialog(() =>
    parent ? dialog.showSaveDialog(parent, settings) : dialog.showSaveDialog(settings),
  )
  if (result.canceled || !result.filePath) return undefined
  const path = await withExtension(result.filePath, filters, parent)
  if (!path) return undefined
  rememberFolder(kind, path)
  grants.add(path)
  return path
}

async function write(path: string, data: unknown): Promise<Result<SavedFile>> {
  const name = basename(path)
  const bytes =
    typeof data === 'string' || data instanceof ArrayBuffer
      ? data
      : ArrayBuffer.isView(data)
        ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
        : undefined
  if (bytes === undefined) return fail('invalid', `${name} could not be saved.`)
  try {
    await writeWhole(path, bytes)
  } catch (error) {
    return fail('unwritable', fileErrorMessage(error, 'save', name))
  }
  // Projects join Open Recent. Exports are not documents to reopen, but the page may still
  // show them in Finder.
  if (typeOf(path) === 'project') noteFile(path)
  else grants.add(path)
  return ok({ path, name })
}
