import { app } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** What the app remembers between runs. Every field is optional: a missing or damaged
 * file just means defaults. */
export interface Stored {
  window?: { x?: number; y?: number; width: number; height: number; maximized?: boolean }
  /** Page zoom chosen with View → Zoom In and Zoom Out, as a Chromium zoom level. */
  zoom?: number
  /** Path to OrcaSlicer when the user chose one by hand. */
  orcaPath?: string
  /** Most recent first. */
  recentFiles?: string[]
  /** Project files the user opened or saved, most recent first. The page may save over these. */
  projects?: string[]
  /** The folder the Open or Save dialog was last used in, for each kind of file. */
  folders?: Record<string, string>
  /** The page's theme at the end of the last run, so the next window opens in its colors. */
  theme?: { scheme: 'light' | 'dark' | 'system'; background: string }
}

const file = () => join(app.getPath('userData'), 'settings.json')
let cache: Stored | undefined

export function stored(): Stored {
  if (cache) return cache
  try {
    const value = JSON.parse(readFileSync(file(), 'utf8'))
    cache = value && typeof value === 'object' && !Array.isArray(value) ? (value as Stored) : {}
  } catch {
    cache = {}
  }
  return cache
}

/** Merges `change` into the stored settings and writes them. A crash mid-write leaves the old file. */
export function remember(change: Partial<Stored>) {
  cache = { ...stored(), ...change }
  try {
    const path = file()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path + '.tmp', JSON.stringify(cache, null, 2))
    renameSync(path + '.tmp', path)
  } catch (error) {
    console.warn('Could not save settings', error)
  }
}
