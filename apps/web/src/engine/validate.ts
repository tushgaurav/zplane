import { validateExpert } from './processSettings'
import { printerOf } from '../printers'
import { validateMachine } from './machine'
import { validateMaterial } from './materials'
import type { Settings } from './types'

export function validate(s: Settings) {
  function check(label: string, n: number, min: number, max: number) {
    if (!Number.isFinite(n) || n < min || n > max) {
      throw new Error(`${label} must be between ${min} and ${max}.`)
    }
  }
  if (!s || typeof s !== 'object') throw new Error('Missing print settings.')
  for (const key of ['brim', 'supports'] as const) {
    if (typeof s[key] !== 'boolean') throw new Error('Invalid print option: ' + key)
  }
  for (const key of ['skirt', 'ironing', 'spiral'] as const) {
    if (s[key] !== undefined && typeof s[key] !== 'boolean') throw new Error('Invalid print option: ' + key)
  }
  if (s.supportStyle !== undefined && !['grid', 'tree', 'organic'].includes(s.supportStyle))
    throw new Error('Invalid support style.')
  if (typeof s.material !== 'string' || !s.material.trim()) throw new Error('Choose a filament material.')
  validateMaterial(s)
  if (s.printer !== undefined && typeof s.printer !== 'string') throw new Error('Invalid printer name.')
  if (
    s.orcaProcess !== undefined &&
    (typeof s.orcaProcess !== 'string' ||
      !s.orcaProcess.trim() ||
      s.orcaProcess.length > 200 ||
      /[\x00-\x1F\x7F]/.test(s.orcaProcess))
  )
    throw new Error('Choose an OrcaSlicer process preset by its name.')
  validateMachine(s)
  const printer = printerOf(s)
  if (printer && (printer.output !== 'marlin' || printer.user) && !printer.nozzles.includes(s.nozzle))
    throw new Error('Choose a supported nozzle for this printer.')
  if (!Array.isArray(s.bed) || s.bed.length !== 3) throw new Error('Invalid bed dimensions.')
  for (const value of s.bed) check('Bed size (mm)', value, 10, 2000)
  check('Nozzle diameter (mm)', s.nozzle, 0.15, 1.2)
  if (s.expert !== undefined) validateExpert(s.expert, s.nozzle)
  check('Layer height (mm)', s.layerHeight, 0.04, Number((s.nozzle * 0.8).toFixed(3)))
  if (![s.walls, s.topLayers ?? 4, s.bottomLayers ?? 3].every(Number.isInteger)) {
    throw new Error('Layer and wall counts must be whole numbers.')
  }
  check('Infill (%)', s.infill, 0, 100)
  check('Wall count', s.walls, 1, 20)
  check('Top layers', s.topLayers ?? 4, 0, 50)
  check('Bottom layers', s.bottomLayers ?? 3, 0, 50)
  check('Print speed (mm/s)', s.speed, 1, 600)
  check('Travel speed (mm/s)', s.travelSpeed ?? 150, 1, 800)
  check('Nozzle temperature (°C)', s.nozzleTemp, 150, printer?.maxNozzle ?? 300)
  check('Bed temperature (°C)', s.bedTemp, 0, printer?.maxBed ?? 120)
  if (s.firstNozzleTemp !== undefined)
    check('First layer nozzle temperature (°C)', s.firstNozzleTemp, 150, printer?.maxNozzle ?? 300)
  if (s.firstBedTemp !== undefined)
    check('First layer bed temperature (°C)', s.firstBedTemp, 0, printer?.maxBed ?? 120)
  check('Fan (%)', s.fan ?? 100, 0, 100)
  check('Retraction (mm)', s.retraction ?? 0.8, 0, 15)
  check('Support angle (°)', s.supportAngle ?? 45, 0, 90)
  check('Brim width (mm)', s.brimWidth ?? 5, 0, 40)
  if (
    !['rectilinear', 'grid', 'triangles', 'gyroid', 'cubic', 'honeycomb', 'crosshatch'].includes(s.pattern)
  ) {
    throw new Error('Choose an available infill pattern.')
  }
}
