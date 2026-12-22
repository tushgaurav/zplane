import { fileTypes, type FileKind } from '@zplane/bridge'
import { extname } from 'node:path'

const MB = 1024 * 1024

/** The largest file of each type the page accepts. Larger files are refused here, before
 * they are read into memory and copied to the page. */
const limits = { project: 256 * MB, model: 128 * MB, gcode: 64 * MB }

export type OpenType = keyof typeof fileTypes

export function typeOf(path: string): OpenType | undefined {
  const extension = extname(path).slice(1).toLowerCase()
  for (const type of Object.keys(fileTypes) as OpenType[]) {
    if ((fileTypes[type] as readonly string[]).includes(extension)) return type
  }
  return undefined
}

/** Says why a file of `size` bytes cannot be opened, or nothing when it can. */
export function sizeProblem(name: string, size: number) {
  const type = typeOf(name)
  if (!type) return `${name} is not a model, G-code file or Zplane project.`
  if (size === 0) return `${name} is empty.`
  const limit = limits[type]
  if (size > limit) return `${name} is larger than ${limit / MB} MB, the limit for this kind of file.`
  return undefined
}

const kinds: Record<string, FileKind> = {
  zplane: 'project',
  stl: 'model',
  obj: 'model',
  '3mf': 'model',
  gcode: 'gcode',
  gco: 'gcode',
  g: 'gcode',
  zip: 'archive',
  json: 'settings',
}

/** The folder memory a file belongs to, from its kind when the page gave one, else its name. */
export function kindOf(name: string, kind?: unknown): FileKind | 'other' {
  if (typeof kind === 'string' && Object.values(kinds).includes(kind as FileKind)) return kind as FileKind
  return kinds[extname(name).slice(1).toLowerCase()] ?? 'other'
}
