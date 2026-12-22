import { basename, dirname } from 'node:path'

/** Open Recent shows this many files, like most Mac apps. */
export const maxRecent = 10

/** Puts `path` first, once. */
export function addRecent(list: readonly string[], path: string, max = maxRecent): string[] {
  return [path, ...list.filter((item) => item !== path)].slice(0, max)
}

export function removeRecent(list: readonly string[], path: string): string[] {
  return list.filter((item) => item !== path)
}

/** Menu labels for recent files: the file name, followed by its folder when two files share a name. */
export function recentLabels(paths: readonly string[]): string[] {
  const names = paths.map((path) => basename(path))
  return paths.map((path, i) => {
    const name = names[i]
    if (names.filter((other) => other === name).length < 2) return name
    const folder = dirname(path)
    const short = basename(folder)
    // Two files can also share the folder name, as in two "Downloads" on different disks.
    const clash = paths.some((other, k) => k !== i && names[k] === name && basename(dirname(other)) === short)
    return `${name} — ${clash ? folder : short}`
  })
}

/** Recent files as stored, cleaned of anything a damaged settings file could hold. */
export function readRecent(value: unknown, max = maxRecent): string[] {
  if (!Array.isArray(value)) return []
  const paths = value.filter((item): item is string => typeof item === 'string' && item.length > 0)
  return [...new Set(paths)].slice(0, max)
}
