import type { FilamentData } from 'three-slicer/data/filaments.js'
import type { OrcaSettings } from './filamentLibrary'

/** One material in the browser. Upstream repeats a preset per printer and nozzle, such as
 * "Generic PLA @BBL X1C"; those are folded into one entry that keeps the vendor-neutral variant. */
export interface CatalogEntry {
  /** The upstream preset used when this entry is chosen. */
  preset: string
  /** The name without the printer suffix. */
  name: string
  type: string
  vendor: string
  variants: number
}

export interface Catalog {
  entries: CatalogEntry[]
  vendors: string[]
  types: string[]
  settingsFor(preset: string): OrcaSettings | null
}

export const baseName = (name: string) =>
  name
    .split('@')[0]
    .replace(/\s+\d(\.\d+)?\s*nozzle\s*$/i, '')
    .trim()

export function buildCatalog(data: FilamentData): Catalog {
  const groups = new Map<string, { entry: CatalogEntry; neutral: boolean }>()
  for (const [preset, , type, vendor] of data.presets) {
    const name = baseName(preset) || preset
    const key = name.toLowerCase()
    const neutral = !preset.includes('@') && name === preset
    const group = groups.get(key)
    if (!group)
      groups.set(key, { entry: { preset, name, type, vendor: vendor || 'Other', variants: 1 }, neutral })
    else {
      group.entry.variants++
      // Prefer the preset that names no printer, then the shortest name.
      if (
        (neutral && !group.neutral) ||
        (neutral === group.neutral && preset.length < group.entry.preset.length)
      ) {
        Object.assign(group.entry, { preset, type: type || group.entry.type })
        group.neutral = neutral
      }
    }
  }
  const rank = (e: CatalogEntry) => (e.vendor === 'Generic' ? (e.name.startsWith('Generic ') ? 0 : 1) : 2)
  const entries = [...groups.values()]
    .map((g) => g.entry)
    .sort((a, b) => rank(a) - rank(b) || a.vendor.localeCompare(b.vendor) || a.name.localeCompare(b.name))
  const index = new Map(data.presets.map(([name, set]) => [name, set]))
  const text = new Set(data.textKeys ?? [])
  return {
    entries,
    vendors: [...new Set(entries.map((e) => e.vendor))].sort((a, b) =>
      a === 'Generic' ? -1 : b === 'Generic' ? 1 : a.localeCompare(b),
    ),
    types: [...new Set(entries.map((e) => e.type).filter(Boolean))].sort(),
    settingsFor(preset) {
      const set = index.get(preset)
      if (set === undefined) return null
      const row = data.sets[set]
      const out: OrcaSettings = {}
      data.keys.forEach((key, i) => {
        if (row[i] === null || row[i] === undefined || text.has(key)) return
        out[key] = row[i]
      })
      return out
    },
  }
}

/** Every word must appear in the name, vendor or type. */
export function searchCatalog(entries: CatalogEntry[], query: string, vendor = '', type = '') {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return entries.filter((e) => {
    if ((vendor && e.vendor !== vendor) || (type && e.type !== type)) return false
    const text = (e.name + ' ' + e.vendor + ' ' + e.type).toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

let loading: Promise<Catalog> | undefined
/** Loads the 2.4 MB OrcaSlicer filament table on first use. The service worker keeps it for offline use. */
export function loadCatalog() {
  loading ??= import('three-slicer/data/filaments.js').then((m) => buildCatalog(m.default))
  loading.catch(() => (loading = undefined))
  return loading
}
