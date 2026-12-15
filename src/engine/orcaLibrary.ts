// The OrcaSlicer process presets bundled with three-slicer. The table is 1.4 MB, so it loads on first use
// as its own chunk. The service worker precaches every build file, so it also works offline.
import type { ProcessData } from 'three-slicer/data/processes.js'
import { nozzlesOf, type Parents, type Values } from './orcaProcess'

export interface LibraryPreset {
  name: string
  /** Printer profiles the preset is made for, e.g. "Creality K1 (0.4 nozzle)". */
  printers: string[]
  nozzles: number[]
  vendor: string
}
export interface OrcaLibrary extends Parents {
  presets: LibraryPreset[]
  /** Profile names for a Zplane printer and nozzle, when the library has that machine. */
  profilesFor(printer: string | undefined, nozzle: number): Set<string>
}

// Zplane printers and the OrcaSlicer machine model each one corresponds to.
const models: Record<string, string> = {
  'Creality Ender-3 V2': 'Creality Ender-3 V2',
  'Creality Ender-3 Pro': 'Creality Ender-3 Pro',
  'Creality Ender-5 Pro': 'Creality Ender-5 Pro (2019)',
  'Creality K1': 'Creality K1',
  'Bambu Lab A1': 'Bambu Lab A1',
  'Bambu Lab A1 mini': 'Bambu Lab A1 mini',
}

export function buildLibrary(data: ProcessData): OrcaLibrary {
  const text = new Set(data.textKeys ?? [])
  const printers: string[][] = data.presets.map(() => [])
  for (const [printer, indices] of Object.entries(data.byPrinter))
    for (const i of indices) printers[i]?.push(printer)
  const byName = new Map(data.presets.map(([name, row], i) => [name, { row, i }]))
  const presets = data.presets.map(([name], i) => {
    const nozzles = nozzlesOf(printers[i])
    return {
      name,
      printers: printers[i],
      nozzles: nozzles.length ? nozzles : nozzlesOf([name]).length ? nozzlesOf([name]) : [0.4],
      vendor: printers[i][0]?.split(' ')[0] ?? '',
    }
  })
  return {
    presets,
    settingsFor(name) {
      const hit = byName.get(name)
      if (!hit) return
      const values = new Map<string, unknown>()
      data.sets[hit.row]?.forEach((v, k) => {
        if (v == null) return
        values.set(data.keys[k], text.has(data.keys[k]) ? data.text?.[v as number] : v)
      })
      return values as Values
    },
    nozzlesFor: (name) => presets[byName.get(name)?.i ?? -1]?.nozzles ?? [],
    profilesFor(printer, nozzle) {
      const model = printer && (models[printer] ?? printer)
      const names = [String(nozzle), nozzle.toFixed(1), nozzle.toFixed(2)].flatMap((n) => [
        `${model} ${n} nozzle`,
        `${model} (${n} nozzle)`,
      ])
      // A printer named exactly like an OrcaSlicer profile matches that profile.
      if (printer && Object.hasOwn(data.byPrinter, printer)) names.push(printer)
      return new Set(names.filter((n) => Object.hasOwn(data.byPrinter, n)))
    },
  }
}

let loading: Promise<OrcaLibrary> | undefined
export function orcaLibrary() {
  loading ??= import('three-slicer/data/processes.js').then(
    (m) => buildLibrary(m.default),
    (e) => {
      loading = undefined
      throw e
    },
  )
  return loading
}
