import { isAbsolute, normalize } from 'node:path'

/** The paths the page may write to or reveal. The page never names a file on its own: each
 * one was picked in a dialog, opened with Zplane from outside, or is in Open Recent. */
export class Grants {
  private chosen = new Set<string>()

  /** `recent` is read on each check, so clearing Open Recent takes its files away too, except
   * those the user chose again since the app started. */
  constructor(private recent: () => readonly string[]) {}

  add(path: string) {
    const key = keyOf(path)
    if (key) this.chosen.add(key)
  }

  /** The path in a canonical form when the page may use it, otherwise undefined. */
  check(path: unknown): string | undefined {
    const key = keyOf(path)
    if (!key) return undefined
    if (this.chosen.has(key) || this.recent().some((item) => keyOf(item) === key)) return key
    return undefined
  }
}

function keyOf(path: unknown) {
  if (typeof path !== 'string' || !path || path.includes('\0') || !isAbsolute(path)) return undefined
  return normalize(path)
}
