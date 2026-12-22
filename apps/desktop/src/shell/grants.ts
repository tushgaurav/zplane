import { isAbsolute, normalize } from 'node:path'

/** What the page may do with files. It never names a file on its own, and each kind of use
 * needs its own reason:
 *
 * - Replace: a path picked in a Save dialog, or a project opened as the window's document.
 * - Show in Finder: those, and any file opened with Zplane or listed in Open Recent.
 *
 * A model or G-code file the user opened is read once and never written, so it gets no
 * permission to be replaced. */
export class Grants {
  private writable = new Set<string>()
  private shown = new Set<string>()

  /** Both lists are read on each check. `projects` are the project files of earlier runs, so
   * the project the app reopens with can still be saved. Clearing Open Recent takes its files
   * away, except those the user chose again since the app started. */
  constructor(
    private projects: () => readonly string[],
    private recent: () => readonly string[],
  ) {}

  allowWrite(path: string) {
    const key = keyOf(path)
    if (key) this.writable.add(key)
  }

  allowReveal(path: string) {
    const key = keyOf(path)
    if (key) this.shown.add(key)
  }

  /** The path in a canonical form when the page may replace the file, otherwise undefined. */
  write(path: unknown): string | undefined {
    const key = keyOf(path)
    if (!key) return undefined
    return this.writable.has(key) || has(this.projects(), key) ? key : undefined
  }

  /** The path in a canonical form when the page may show the file, otherwise undefined. */
  reveal(path: unknown): string | undefined {
    const key = keyOf(path)
    if (!key) return undefined
    if (this.writable.has(key) || this.shown.has(key)) return key
    return has(this.projects(), key) || has(this.recent(), key) ? key : undefined
  }
}

const has = (list: readonly string[], key: string) => list.some((item) => keyOf(item) === key)

function keyOf(path: unknown) {
  if (typeof path !== 'string' || !path || path.includes('\0') || !isAbsolute(path)) return undefined
  return normalize(path)
}
