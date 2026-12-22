import { fileTypes, type FileFilter, type FileKind, type OpenedFile } from '@zplane/bridge'
import { desktop } from '../desktop'
import { notify } from './notices'

/** What an Open dialog offers: everything the app opens, models to add, or G-code to inspect. */
export type OpenKind = 'any' | 'model' | 'gcode'

const models: FileFilter = { name: 'Models', extensions: [...fileTypes.model] }
const projects: FileFilter = { name: 'Zplane Projects', extensions: [...fileTypes.project] }
const gcode: FileFilter = { name: 'G-Code', extensions: [...fileTypes.gcode] }
const openFilters: Record<OpenKind, FileFilter[]> = {
  any: [
    {
      name: 'Models, Projects and G-Code',
      extensions: [...models.extensions, ...projects.extensions, ...gcode.extensions],
    },
    models,
    projects,
    gcode,
  ],
  model: [models],
  gcode: [gcode],
}

/** Where each opened file is on disk. A File the user dropped or picked in the browser has none. */
const paths = new WeakMap<File, string>()
export const pathOf = (file: File) => paths.get(file)

/** Files from the desktop app as browser File objects, so they take the same path as a drop. */
export function toFiles(opened: readonly OpenedFile[]) {
  return opened.map((item) => {
    const file = new File([item.data], item.name)
    paths.set(file, item.path)
    return file
  })
}

/** Shows the native Open dialog. Resolves with no files when canceled; rejects with a message
 * for the user when a file cannot be read. */
export async function pickFiles(kind: OpenKind): Promise<File[]> {
  if (!desktop) return []
  const result = await desktop.files.open({
    filters: openFilters[kind],
    multiple: kind !== 'gcode',
    kind: kind === 'any' ? 'project' : kind,
  })
  if (!result.ok) throw new Error(result.error.message)
  return toFiles(result.value)
}

/** Characters no file system accepts in a name. */
export const cleanName = (name: string) => name.replace(/[/\\:*?"<>|]/g, '-')

const extensionOf = (name: string) => name.split('.').pop()?.toLowerCase() ?? ''

const saveTypes: Record<string, { kind: FileKind; label: string }> = {
  zplane: { kind: 'project', label: 'Zplane Project' },
  gcode: { kind: 'gcode', label: 'G-Code' },
  stl: { kind: 'model', label: 'STL Model' },
  '3mf': { kind: 'model', label: '3MF Model' },
  zip: { kind: 'archive', label: 'ZIP Archive' },
  json: { kind: 'settings', label: 'Zplane Settings' },
}

export const projectFilters: FileFilter[] = [{ name: 'Zplane Project', extensions: ['zplane'] }]

/** Saves a file the app made. The website downloads it; the desktop app asks where with the
 * native Save dialog, starting where that kind of file went last, and confirms with a toast. */
export async function saveFile(blob: Blob, name: string): Promise<void> {
  const fileName = cleanName(name)
  if (!desktop) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = fileName
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30000)
    return
  }
  const extension = extensionOf(fileName)
  const type = saveTypes[extension]
  try {
    const result = await desktop.files.save({
      suggestedName: fileName,
      kind: type?.kind,
      filters: type ? [{ name: type.label, extensions: [extension] }] : [],
      data: await blob.arrayBuffer(),
    })
    if (!result.ok) notify({ text: result.error.message })
    else if (result.value) notify({ text: `Saved ${result.value.name}.`, path: result.value.path })
  } catch {
    notify({ text: `${fileName} could not be saved.` })
  }
}
