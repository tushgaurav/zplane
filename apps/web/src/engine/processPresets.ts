import type { Settings } from './types'
import { validate } from './validate'
import { automatic, expertDefaults } from './processSettings'
import { here } from '../place'

// Process files cannot change the machine, filament, heater settings or startup routine.
const required = ['layerHeight', 'walls', 'infill', 'pattern', 'supports', 'brim', 'speed'] as const
const optional = [
  'topLayers',
  'bottomLayers',
  'supportAngle',
  'fan',
  'retraction',
  'supportStyle',
  'brimWidth',
  'travelSpeed',
  'skirt',
  'ironing',
  'spiral',
  'expert',
  // Desktop app: the OrcaSlicer preset that supplies what Zplane has no setting for.
  'orcaProcess',
] as const
const keys = [...required, ...optional]
type Process = Pick<Settings, (typeof keys)[number]>

export interface ProcessPreset {
  format: 'zplane.process'
  version: 1
  name: string
  nozzle: number
  settings: Process
}

export const storageKey = 'zplane.processes.v1'
export const fileLimit = 16384
const limit = 100

function object(value: unknown, allowed: readonly string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  ) {
    throw new Error('Choose a Zplane process preset JSON file.')
  }
}

export function presetName(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 56 || /[\x00-\x1F\x7F]/.test(value)) {
    throw new Error('Enter a preset name between 1 and 56 characters.')
  }
  return value.trim().normalize('NFC')
}

export function parsePreset(value: unknown): ProcessPreset {
  object(value, ['format', 'version', 'name', 'nozzle', 'settings'])
  const { format, version, nozzle, settings } = value
  if (format !== 'zplane.process' || version !== 1 || typeof nozzle !== 'number')
    throw new Error('Choose a version 1 Zplane process preset.')
  const name = presetName(value.name)
  object(settings, keys)
  if (
    required.some((key) => !Object.hasOwn(settings, key)) ||
    Object.values(settings).some((v) => v == null)
  ) {
    throw new Error('This preset has missing or empty settings.')
  }
  // Validate independently of the active machine. Nozzle compatibility is checked on apply.
  const process = settings as Process
  validate({ ...process, bed: [220, 220, 250], nozzle, material: 'PLA', bedTemp: 60, nozzleTemp: 205 })
  return { format, version, name, nozzle, settings: process }
}

export function makePreset(name: string, s: Settings): ProcessPreset {
  const settings = Object.fromEntries(keys.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]))
  return parsePreset({ format: 'zplane.process', version: 1, name, nozzle: s.nozzle, settings })
}

export function applyProcess(s: Settings, preset: ProcessPreset): Settings {
  if (s.nozzle !== preset.nozzle) throw new Error(`Choose a ${preset.nozzle} mm nozzle to use this preset.`)
  const next = { ...s }
  // Missing optional fields revert to automatic values rather than leaking previous overrides.
  for (const key of optional) delete next[key]
  Object.assign(next, preset.settings)
  validate(next)
  return next
}

export function matchesProcess(s: Settings, preset: ProcessPreset) {
  // Unset and explicitly default values print the same, so they count as a match.
  const auto: Partial<Process> = {
    ...automatic(s),
    skirt: false,
    ironing: false,
    spiral: false,
    supportStyle: 'grid',
  }
  if (
    s.nozzle !== preset.nozzle ||
    !keys.every((k) => k === 'expert' || (preset.settings[k] ?? auto[k]) === (s[k] ?? auto[k]))
  )
    return false
  const defaults = expertDefaults(s)
  const a = { ...defaults, ...s.expert }
  const b = { ...defaults, ...preset.settings.expert }
  return (Object.keys(a) as (keyof typeof a)[]).every((k) => a[k] === b[k])
}

export function parseLibrary(value: unknown): ProcessPreset[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error(`Save up to ${limit} presets ${here}.`)
  const parsed = value.map(parsePreset)
  if (new Set(parsed.map((p) => p.name.toLowerCase())).size !== parsed.length)
    throw new Error('A preset with that name already exists.')
  return parsed
}
