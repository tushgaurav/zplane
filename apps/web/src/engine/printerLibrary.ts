import { printerFor } from '../printers'
import { cleanMachine, plainObject, printerName, validateMachine } from './machine'
import type { MachineSettings, Settings } from './types'
import { here } from '../place'

/** A user printer, or start/end G-code overrides for a built-in one, saved in this browser. */
export interface SavedPrinter {
  format: 'zplane.printer'
  version: 1
  name: string
  /** User printers only. */
  bed?: Settings['bed']
  machine: MachineSettings
}

export const printerStorageKey = 'zplane.printers.v1'
export const printerFileLimit = 65536
const limit = 50

export function parseSavedPrinter(value: unknown): SavedPrinter {
  const message = 'Choose a Zplane printer JSON file.'
  const p = plainObject(value, ['format', 'version', 'name', 'bed', 'machine'], message)
  if (p.format !== 'zplane.printer' || p.version !== 1) throw new Error('Choose a version 1 Zplane printer.')
  if (typeof p.name !== 'string') throw new Error(message)
  const builtIn = printerFor(p.name)
  const name = builtIn ? builtIn.name : printerName(p.name)
  const machine = p.machine as MachineSettings
  validateMachine({ printer: name, machine })
  if (builtIn) {
    if (p.bed !== undefined || !Object.values(machine).some((v) => v !== undefined))
      throw new Error('A built-in printer file may only hold start and end G-code.')
    return { format: 'zplane.printer', version: 1, name, machine: cleanMachine(machine)! }
  }
  const bed = p.bed
  if (
    !Array.isArray(bed) ||
    bed.length !== 3 ||
    bed.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 10 || n > 2000)
  )
    throw new Error('Bed size must be between 10 and 2000 mm.')
  return {
    format: 'zplane.printer',
    version: 1,
    name,
    bed: [...bed] as Settings['bed'],
    machine: cleanMachine(machine)!,
  }
}

export function parsePrinterLibrary(value: unknown): SavedPrinter[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error(`Save up to ${limit} printers ${here}.`)
  const parsed = value.map(parseSavedPrinter)
  if (new Set(parsed.map((p) => p.name.toLowerCase())).size !== parsed.length)
    throw new Error('A printer with that name already exists.')
  return parsed
}

export function savedPrinter(library: SavedPrinter[], name?: string) {
  return library.find((p) => p.name === name)
}

/** The saved entry that describes the current settings, from the printer name. */
export function fromSettings(s: Settings): SavedPrinter | undefined {
  const machine = cleanMachine(s.machine)
  if (!machine || typeof s.printer !== 'string') return
  const builtIn = printerFor(s.printer)
  return {
    format: 'zplane.printer',
    version: 1,
    name: s.printer,
    ...(!builtIn && { bed: s.bed }),
    machine,
  }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>

export function loadPrinters(store: Store) {
  const raw = store.getItem(printerStorageKey)
  return { raw, printers: parsePrinterLibrary(JSON.parse(raw ?? '[]')) }
}

/** Writes the library unless another tab changed it since `raw` was read. Returns the new raw value. */
export function storePrinters(store: Store, printers: SavedPrinter[], raw: string | null) {
  const checked = parsePrinterLibrary(printers)
  if (store.getItem(printerStorageKey) !== raw)
    throw new Error('Saved printers changed in another tab. Reopen Printer before editing.')
  const json = JSON.stringify(checked)
  store.setItem(printerStorageKey, json)
  return json
}
