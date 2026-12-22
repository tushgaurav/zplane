import { plainObject } from './machine'
import {
  builtInFilament,
  filamentLimits,
  filamentText,
  integerNumbers,
  materialType,
  requiredNumbers,
  validateFilament,
  type FilamentNumber,
} from './materials'
import type { FilamentSettings, Settings } from './types'
import { here } from '../place'

/** A filament saved in this browser or exported as JSON. Temperatures, fan and price are the values the
 * filament dialog writes into the project, so applying it never changes the printer or the process. */
export interface SavedFilament {
  format: 'zplane.filament'
  version: 1
  material: string
  nozzleTemp: number
  bedTemp: number
  firstNozzleTemp?: number
  firstBedTemp?: number
  fan: number
  /** USD per kilogram */
  price: number
  color?: string
  filament: FilamentSettings
}

export const filamentStorageKey = 'zplane.filaments.v1'
export const filamentFileLimit = 65536
const limit = 100

export const temperatureLimits = {
  nozzleTemp: { label: 'Nozzle temperature', min: 150, max: 450 },
  bedTemp: { label: 'Bed temperature', min: 0, max: 150 },
  firstNozzleTemp: { label: 'First layer nozzle temperature', min: 150, max: 450 },
  firstBedTemp: { label: 'First layer bed temperature', min: 0, max: 150 },
  fan: { label: 'Fan speed', min: 0, max: 100 },
  price: { label: 'Cost per kilogram', min: 0, max: 10000 },
} as const
type Top = keyof typeof temperatureLimits
const optionalTop: readonly Top[] = ['firstNozzleTemp', 'firstBedTemp']

function checkTop(key: Top, n: unknown) {
  const { label, min, max } = temperatureLimits[key]
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
    throw new Error(`${label} must be between ${min} and ${max}.`)
}

export function parseSavedFilament(value: unknown): SavedFilament {
  const message = 'Choose a Zplane filament JSON file.'
  const f = plainObject(
    value,
    ['format', 'version', 'material', 'filament', 'color', ...Object.keys(temperatureLimits)],
    message,
  )
  if (f.format !== 'zplane.filament' || f.version !== 1)
    throw new Error('Choose a version 1 Zplane filament.')
  if (['material', 'nozzleTemp', 'bedTemp', 'fan', 'price', 'filament'].some((k) => !Object.hasOwn(f, k)))
    throw new Error('This filament file is incomplete.')
  const material = materialType(f.material)
  for (const key of Object.keys(temperatureLimits) as Top[])
    if (f[key] !== undefined || !optionalTop.includes(key)) checkTop(key, f[key])
  if (f.color !== undefined && (typeof f.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(f.color)))
    throw new Error('Filament color must be a hex color such as #ff7138.')
  const filament = validateFilament(f.filament)
  return {
    format: 'zplane.filament',
    version: 1,
    material,
    nozzleTemp: f.nozzleTemp as number,
    bedTemp: f.bedTemp as number,
    ...(f.firstNozzleTemp !== undefined && { firstNozzleTemp: f.firstNozzleTemp as number }),
    ...(f.firstBedTemp !== undefined && { firstBedTemp: f.firstBedTemp as number }),
    fan: f.fan as number,
    price: f.price as number,
    ...(f.color !== undefined && { color: f.color as string }),
    filament: { ...filament, name: filamentText(filament.name, 'filament name') },
  }
}

export function parseFilamentLibrary(value: unknown): SavedFilament[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error(`Save up to ${limit} filaments ${here}.`)
  const parsed = value.map(parseSavedFilament)
  if (new Set(parsed.map((p) => p.filament.name.toLowerCase())).size !== parsed.length)
    throw new Error('A filament with that name already exists.')
  return parsed
}

type Store = Pick<Storage, 'getItem' | 'setItem'>

export function loadFilaments(store: Store) {
  const raw = store.getItem(filamentStorageKey)
  return { raw, filaments: parseFilamentLibrary(JSON.parse(raw ?? '[]')) }
}

/** Writes the library unless another tab changed it since `raw` was read. Returns the new raw value. */
export function storeFilaments(store: Store, filaments: SavedFilament[], raw: string | null) {
  const checked = parseFilamentLibrary(filaments)
  if (store.getItem(filamentStorageKey) !== raw)
    throw new Error('Saved filaments changed in another tab. Reopen Filament before editing.')
  const json = JSON.stringify(checked)
  store.setItem(filamentStorageKey, json)
  return json
}

/** The project's current filament as a saved entry. Built-in generics get their fixed values. */
export function fromProject(s: Settings, price: number, color?: string): SavedFilament {
  return {
    format: 'zplane.filament',
    version: 1,
    material: s.material,
    nozzleTemp: s.nozzleTemp,
    bedTemp: s.bedTemp,
    ...(s.firstNozzleTemp !== undefined && { firstNozzleTemp: s.firstNozzleTemp }),
    ...(s.firstBedTemp !== undefined && { firstBedTemp: s.firstBedTemp }),
    fan: s.fan ?? 100,
    price,
    ...(color && { color }),
    filament: s.filament ?? builtInFilament(s.material),
  }
}

export function sameFilament(a: SavedFilament, b: SavedFilament) {
  const strip = ({ color: _, ...rest }: SavedFilament) => JSON.stringify(sorted(rest))
  return strip(a) === strip(b)
}
function sorted(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, sorted(v)]),
  )
}

// --- OrcaSlicer ---------------------------------------------------------------

/** An OrcaSlicer settings map: values are scalars, strings or one-entry-per-extruder arrays. */
export type OrcaSettings = Record<string, unknown>

function first(map: OrcaSettings, key: string): number | string | boolean | undefined {
  let v = map[key]
  if (Array.isArray(v)) v = v[0]
  if (v === null || v === undefined || v === 'nil' || v === '') return undefined
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v !== 'string') return undefined
  if (v === 'true' || v === 'false') return v === 'true'
  return /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v.trim()) ? Number(v) : v.slice(0, 200)
}
const num = (map: OrcaSettings, key: string) => {
  const v = first(map, key)
  return typeof v === 'number' ? v : undefined
}

// Plate keys in the order a printer without a plate choice is most likely to match.
const plates = [
  'hot_plate_temp',
  'textured_plate_temp',
  'eng_plate_temp',
  'cool_plate_temp',
  'supertack_plate_temp',
]

const orcaNumbers: [FilamentNumber, string][] = [
  ['diameter', 'filament_diameter'],
  ['density', 'filament_density'],
  ['maxFlow', 'filament_max_volumetric_speed'],
  ['flowRatio', 'filament_flow_ratio'],
  ['fanOffLayers', 'close_fan_the_first_x_layers'],
  ['fullFanLayer', 'full_fan_speed_layer'],
  ['minLayerTime', 'slow_down_layer_time'],
  ['retraction', 'filament_retraction_length'],
  ['retractSpeed', 'filament_retraction_speed'],
  ['zHop', 'filament_z_hop'],
  ['minTravel', 'filament_retraction_minimum_travel'],
]

const round = (n: number, decimals: number) => Number(n.toFixed(Math.max(decimals, 3)))

/** Maps OrcaSlicer filament settings to a Zplane filament. Values outside Zplane's ranges are clamped when
 * the field is required and dropped when it is optional. Every change is listed in `notes`. */
export function fromOrca(map: OrcaSettings, name: string, vendor?: string) {
  const notes: string[] = []
  const typeValue = first(map, 'filament_type')
  let material = 'PLA'
  try {
    material = materialType(typeof typeValue === 'string' ? typeValue : 'PLA')
  } catch {
    notes.push('Unknown material type. PLA is assumed.')
  }
  const fallback = builtInFilament(material)
  const filament: FilamentSettings = { ...fallback, name: filamentText(name.slice(0, 80), 'filament name') }
  const vendorName = vendor ?? first(map, 'filament_vendor')
  if (typeof vendorName === 'string' && vendorName.trim()) filament.vendor = vendorName.trim().slice(0, 40)
  for (const [key, orca] of orcaNumbers) {
    const n = num(map, orca)
    if (n === undefined) continue
    const { label, min, max, decimals } = filamentLimits[key]
    const value = integerNumbers.includes(key) ? Math.round(n) : round(n, decimals)
    const required = (requiredNumbers as readonly string[]).includes(key)
    // OrcaSlicer uses 0 for "no limit" on volumetric speed.
    if (key === 'maxFlow' && value <= 0) continue
    if (value >= min && value <= max) filament[key] = value
    else if (required) {
      filament[key] = Math.min(max, Math.max(min, value))
      notes.push(`${label} ${value} is outside ${min} to ${max} and was set to ${filament[key]}.`)
    } else notes.push(`${label} ${value} is outside ${min} to ${max} and was left at the default.`)
  }
  const advance = num(map, 'pressure_advance')
  if (
    [true, 1].includes(first(map, 'enable_pressure_advance') as number) &&
    advance !== undefined &&
    advance > 0
  ) {
    if (advance <= filamentLimits.pressureAdvance.max) filament.pressureAdvance = round(advance, 3)
    else notes.push(`Pressure advance ${advance} is above 2 and was left off.`)
  }
  const temp = (key: Top, n: number | undefined, fallbackValue: number) => {
    const { label, min, max } = temperatureLimits[key]
    if (n === undefined) return fallbackValue
    const value = key === 'price' ? Math.round(n * 100) / 100 : Math.round(n)
    if (value >= min && value <= max) return value
    notes.push(`${label} ${value} is outside ${min} to ${max}.`)
    return Math.min(max, Math.max(min, value))
  }
  const plate =
    plates.find((k) => (num(map, k) ?? 0) > 0) ?? plates.find((k) => num(map, k) !== undefined) ?? ''
  const nozzleTemp = temp('nozzleTemp', num(map, 'nozzle_temperature'), 210)
  const bedTemp = temp('bedTemp', num(map, plate), 60)
  const firstNozzle = num(map, 'nozzle_temperature_initial_layer')
  const firstBed = plate ? num(map, plate + '_initial_layer') : undefined
  const entry: SavedFilament = {
    format: 'zplane.filament',
    version: 1,
    material,
    nozzleTemp,
    bedTemp,
    fan: temp('fan', num(map, 'fan_max_speed'), 100),
    price: temp('price', num(map, 'filament_cost'), 20),
    filament,
  }
  if (firstNozzle !== undefined && Math.round(firstNozzle) !== nozzleTemp)
    entry.firstNozzleTemp = temp('firstNozzleTemp', firstNozzle, nozzleTemp)
  if (firstBed !== undefined && Math.round(firstBed) !== bedTemp)
    entry.firstBedTemp = temp('firstBedTemp', firstBed, bedTemp)
  const colour = first(map, 'default_filament_colour') ?? first(map, 'filament_colour')
  if (typeof colour === 'string' && /^#[0-9a-f]{6}$/i.test(colour)) entry.color = colour.toLowerCase()
  return { entry: parseSavedFilament(entry), notes }
}

/** Reads a filament preset JSON exported from OrcaSlicer. A user preset only holds its differences from
 * `inherits`, so the parent comes from the bundled library when it is there. */
export function readOrcaFilament(
  value: unknown,
  resolveParent: (name: string) => OrcaSettings | null,
): { entry: SavedFilament; notes: string[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Choose an OrcaSlicer filament preset JSON file.')
  const raw = value as OrcaSettings
  if (raw.type !== undefined && raw.type !== 'filament')
    throw new Error('This is an OrcaSlicer ' + String(raw.type).slice(0, 20) + ' preset, not a filament.')
  if (raw.type === undefined && raw.filament_type === undefined && raw.inherits === undefined)
    throw new Error('Choose an OrcaSlicer filament preset JSON file.')
  if (Object.keys(raw).length > 2000) throw new Error('This preset has too many settings.')
  const name = first(raw, 'name') ?? first(raw, 'filament_settings_id')
  const notes: string[] = []
  let parent: OrcaSettings = {}
  const inherits = typeof raw.inherits === 'string' ? raw.inherits.slice(0, 200) : ''
  if (inherits) {
    // OrcaSlicer names its own library presets "Generic PLA @System".
    const found = resolveParent(inherits) ?? resolveParent(inherits.replace(/\s*@System$/, ''))
    if (found) parent = found
    else
      notes.push(`The parent preset ${inherits} is not in the bundled library. Missing values use defaults.`)
  }
  const result = fromOrca(
    { ...parent, ...raw },
    typeof name === 'string' && name.trim() ? name : 'Imported filament',
  )
  return { entry: result.entry, notes: [...notes, ...result.notes] }
}

/** Clamps temperatures to the printer and says what changed. */
export function fitPrinter(entry: SavedFilament, maxNozzle: number, maxBed: number) {
  const notes: string[] = []
  const fit = (value: number | undefined, max: number, label: string) => {
    if (value === undefined || value <= max) return value
    notes.push(`${label} lowered from ${value} to ${max} °C, the maximum for this printer.`)
    return max
  }
  return {
    entry: {
      ...entry,
      nozzleTemp: fit(entry.nozzleTemp, maxNozzle, 'Nozzle temperature')!,
      bedTemp: fit(entry.bedTemp, maxBed, 'Bed temperature')!,
      firstNozzleTemp: fit(entry.firstNozzleTemp, maxNozzle, 'First layer nozzle temperature'),
      firstBedTemp: fit(entry.firstBedTemp, maxBed, 'First layer bed temperature'),
    },
    notes,
  }
}
