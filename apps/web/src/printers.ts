import type { Settings } from './engine/types'

export type Printer = {
  name: string
  brand?: 'Creality' | 'Bambu Lab'
  bed: Settings['bed']
  output: 'marlin' | 'klipper' | '3mf'
  frame: 'ender' | 'box' | 'enclosed' | 'a1' | 'mini' | 'custom'
  retraction: number
  maxNozzle: number
  maxBed: number
  nozzles: readonly number[]
  /** Defined by the user rather than built in. */
  user?: true
}

const marlin = {
  brand: 'Creality',
  frame: 'ender',
  output: 'marlin',
  retraction: 5,
  maxNozzle: 300,
  maxBed: 120,
  nozzles: [0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1],
} as const
const bambu = {
  brand: 'Bambu Lab',
  output: '3mf',
  retraction: 0.8,
  maxNozzle: 300,
  nozzles: [0.2, 0.4, 0.6, 0.8],
} as const

// Names are persisted in .zplane files. Keep the manufacturer in the identifier.
export const printers: Printer[] = [
  { ...marlin, name: 'Creality Ender-3 V2', bed: [220, 220, 250] },
  { ...marlin, name: 'Creality Ender-3 Pro', bed: [220, 220, 250] },
  { ...marlin, name: 'Creality Ender-3 Max', bed: [300, 300, 340] },
  {
    ...marlin,
    name: 'Creality Ender-5 Pro',
    bed: [220, 220, 300],
    frame: 'box',
    maxNozzle: 260,
    maxBed: 110,
  },
  { ...marlin, name: 'Creality CR-10', bed: [300, 300, 400] },
  {
    ...marlin,
    name: 'Creality K1',
    bed: [220, 220, 250],
    frame: 'enclosed',
    output: 'klipper',
    retraction: 0.8,
    maxBed: 100,
    nozzles: [0.4, 0.6, 0.8],
  },
  { ...bambu, name: 'Bambu Lab A1', bed: [256, 256, 256], frame: 'a1', maxBed: 100 },
  { ...bambu, name: 'Bambu Lab A1 mini', bed: [180, 180, 180], frame: 'mini', maxBed: 80 },
  { ...marlin, name: 'Custom Marlin', bed: [220, 220, 250], frame: 'custom', brand: undefined },
]

export function printerFor(name?: string) {
  return printers.find((p) => p.name === name)
}

// Built-in printers come from the list above. A user printer is defined by the
// settings themselves so a project opens the same way in any browser.
export function printerOf(s: Pick<Settings, 'printer' | 'machine'> & { bed?: Settings['bed'] }) {
  const builtIn = printerFor(s.printer)
  const d = s.machine?.definition
  if (builtIn || !d || typeof s.printer !== 'string') return builtIn
  const printer: Printer = {
    name: s.printer,
    bed: s.bed ?? [220, 220, 250],
    output: d.flavor,
    frame: 'custom',
    retraction: d.retraction,
    maxNozzle: d.maxNozzle,
    maxBed: d.maxBed,
    nozzles: d.nozzles,
    user: true,
  }
  return printer
}
