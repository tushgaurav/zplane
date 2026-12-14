// OrcaSlicer's bundled machine profiles, mapped to Zplane user printers. This module pulls in
// three-slicer's 1.5 MB printer table, so the app only reaches it through a dynamic import.
// The table is imported directly: three-slicer/settings would also bundle its process and filament catalogs.
import data from 'three-slicer/data/printers.json' with { type: 'json' }
import type { PrinterData } from 'three-slicer/data'
import { printers } from '../printers'
import { definitionLimits, gcodeLimit, motionLimits, nameLimit, optionalLimits, renderGcode } from './machine'
import { parseSavedPrinter, type SavedPrinter } from './printerLibrary'
import type { MachineDefinition, MotionLimits } from './types'

type Profile = Record<string, unknown>
const table = data as PrinterData & { techByVendor?: Record<string, string> }
const printersByVendor = table.byVendor
const textKeys = new Set(table.textKeys ?? [])

// Rows are positional and multi-line values are stored once in `text`, as three-slicer documents.
function rowSettings(index: number): Profile {
  const row = table.sets[index] ?? [],
    out: Profile = {}
  table.keys.forEach((key, i) => {
    if (row[i] != null) out[key] = textKeys.has(key) ? table.text?.[row[i] as number] : row[i]
  })
  return out
}

/** A bundled profile, or an abstract parent profile, by name. */
export function printerSettings(name: string): Profile | null {
  for (const profiles of Object.values(printersByVendor))
    if (Object.hasOwn(profiles, name)) return rowSettings(profiles[name][1])
  const parent = table.parents && Object.hasOwn(table.parents, name) ? table.parents[name] : undefined
  return parent ? rowSettings(parent[1]) : null
}

export type LibraryModel = {
  id: string
  vendor: string
  /** Display name, also the name of the printer it creates. */
  name: string
  variants: { nozzle: number; profile: string }[]
  bed?: [number, number, number]
  /** Why Zplane cannot drive this machine. Unset when it can. */
  excluded?: string
  search: string
}

export type Conversion = {
  entry: SavedPrinter
  /** Profile names the printer was built from. */
  sources: string[]
  start: { imported: boolean; reason?: string }
  end: { imported: boolean; reason?: string }
  /** Further things the user should know, in plain sentences. */
  notes: string[]
}

const vendorNames: Record<string, string> = {
  BBL: 'Bambu Lab',
  Custom: 'Generic',
  AnycubicSLA: 'Anycubic',
  PrusaResearchSLA: 'Prusa',
}
// Vendors whose machines feed 2.85 mm filament or pellets. The machine profile does not say,
// only the filament profiles that list it as compatible.
const filament285 = /^(Lulzbot|UltiMaker|re3D)$/
const pellets = /^Ginger Additive$/
const multiTool = /\b(IDEX|IDRE|Dual|\dT|Tool ?Changer|COPY MODE|MIRROR MODE)\b|\((Left|Right)\)/i
const nozzleSuffix = /\s*\(?(?<![\d.])\d+(\.\d+)?\s*(mm\s*)?nozzle\)?\s*$/i

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v)
const num = (v: unknown) => {
  const x = first(v)
  return typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN
}
const text = (v: unknown) =>
  typeof v === 'string' ? v : Array.isArray(v) && v.every((l) => typeof l === 'string') ? v.join('\n') : ''

function bedOf(s: Profile) {
  const area = s.printable_area
  if (!Array.isArray(area) || area.length !== 4) return { reason: 'Round or irregular bed, such as a delta' }
  const points = area.map((p) => (Array.isArray(p) ? p.map(Number) : []))
  if (points.some((p) => p.length !== 2 || !p.every(Number.isFinite)))
    return { reason: 'Round or irregular bed, such as a delta' }
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const corners = points.every(([x, y]) => (x === x0 || x === x1) && (y === y0 || y === y1))
  if (!corners || new Set(points.map((p) => p.join())).size !== 4)
    return { reason: 'Round or irregular bed, such as a delta' }
  if (x0 !== 0 || y0 !== 0) return { reason: 'The bed origin is not at the front-left corner' }
  const z = num(s.printable_height)
  const bed: [number, number, number] = [x1, y1, z]
  if (!bed.every((n) => Number.isFinite(n) && n >= 10 && n <= 2000))
    return { reason: 'Build volume outside 10 to 2000 mm' }
  return { bed }
}

/** Why a profile cannot become a Zplane printer, or undefined. */
export function exclusion(s: Profile, vendor: string, name: string): string | undefined {
  if (table.techByVendor?.[vendor] === 'SLA' || s.printer_technology === 'SLA') return 'Resin (SLA) printer'
  const model = typeof s.printer_model === 'string' ? s.printer_model : ''
  if (vendor === 'BBL' || vendor === 'OrcaArena' || /^Bambu Lab\b/.test(model) || /^Bambu Lab\b/.test(name))
    return 'Bambu Lab start sequences are proprietary. Use an A1 profile and the 3MF export instead'
  const flavor = s.gcode_flavor
  if (flavor !== 'marlin' && flavor !== 'marlin2' && flavor !== 'klipper')
    return `${typeof flavor === 'string' && flavor ? flavor : 'Unknown'} G-code flavor`
  const offsets = s.extruder_offset
  if (
    (Array.isArray(offsets) && offsets.length > 1) ||
    (Array.isArray(s.nozzle_diameter) && s.nozzle_diameter.length > 1) ||
    multiTool.test(name.replace(nozzleSuffix, '')) ||
    /^\s*T[1-9]\b/m.test(text(s.machine_start_gcode))
  )
    return 'More than one extruder or tool head'
  if (vendor === 'Co Print') return 'Multi-material changer'
  if (filament285.test(vendor)) return '2.85 mm filament'
  if (pellets.test(vendor)) return 'Pellet extruder'
  const bed = bedOf(s)
  if (bed.reason) return bed.reason
  const nozzle = num(s.nozzle_diameter)
  if (!(nozzle >= 0.15 && nozzle <= 1.2)) return 'Nozzle outside 0.15 to 1.2 mm'
}

let models: LibraryModel[] | undefined

/** Every bundled profile, one entry per model with its nozzle variants. */
export function libraryModels() {
  if (models) return models
  const byId = new Map<string, LibraryModel>()
  for (const [vendor, profiles] of Object.entries(printersByVendor)) {
    const label = vendorNames[vendor] ?? vendor
    for (const [profile, [nozzleText, , modelName]] of Object.entries(profiles)) {
      const s = printerSettings(profile) ?? {}
      const model = (modelName || profile).replace(nozzleSuffix, '').trim()
      const name = model.toLowerCase().startsWith(label.split(' ')[0].toLowerCase())
        ? model
        : `${label} ${model}`
      const id = vendor + '|' + model
      const reason = exclusion(s, vendor, profile)
      const nozzle = Number(nozzleText) || num(s.nozzle_diameter)
      let m = byId.get(id)
      if (!m) byId.set(id, (m = { id, vendor: label, name, variants: [], excluded: reason, search: '' }))
      // A model is offered when any variant works. Variants that do not are left out.
      if (!reason) {
        if (m.excluded) m.variants = []
        m.excluded = undefined
        m.bed ??= bedOf(s).bed
        m.variants.push({ nozzle, profile })
      } else if (m.excluded) m.variants.push({ nozzle, profile })
    }
  }
  models = [...byId.values()]
  for (const m of models) {
    m.variants.sort((a, b) => a.nozzle - b.nozzle)
    m.search = [m.vendor, m.name, ...m.variants.map((v) => v.nozzle + ' ' + v.nozzle + 'mm')]
      .join(' ')
      .toLowerCase()
  }
  return models.sort((a, b) => a.vendor.localeCompare(b.vendor) || a.name.localeCompare(b.name))
}

/** Models matching every word of the query, by vendor, model and nozzle size. */
export function searchModels(query: string, list = libraryModels()) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)
  return list.filter((m) => words.every((w) => m.search.includes(w.replace(/mm$/, ''))))
}

// Expressions, conditions and multi-tool values have no meaning in Zplane's expander.
function gcodeProblem(errors: string[]) {
  const all = errors.join('\n')
  if (/\{(if|else|elsif|endif)\b|unknown placeholder \{(else|endif)/.test(all))
    return 'it uses OrcaSlicer conditions ({if} blocks)'
  if (/unsupported expression/.test(all)) return 'it uses OrcaSlicer arithmetic or functions'
  if (/unsupported index|needs \[0\]/.test(all)) return 'it refers to more than one extruder'
  const unknown = /unknown placeholder (\S+)/.exec(all)
  if (unknown) return `it uses ${unknown[1].slice(0, 40)}, which Zplane cannot fill in`
  return 'it has unmatched braces'
}

const command = (code: string) => new RegExp(`^\\s*${code}(?![0-9])`, 'im')

/**
 * The profile's own block when Zplane can expand all of it, otherwise undefined and the reason.
 * OrcaSlicer heats the bed and nozzle around a start block that does not, so that is written out.
 */
export function convertGcode(value: unknown, kind: 'start' | 'end') {
  const raw = text(value).replace(/\r\n?/g, '\n')
  if (!raw.trim()) return { reason: `The profile has no ${kind} G-code.` }
  if (/[\x00-\x08\x0B-\x1F\x7F]/.test(raw)) return { reason: 'it contains control characters' }
  const { errors } = renderGcode(raw)
  if (errors.length) return { reason: gcodeProblem(errors) }
  let gcode = raw.replace(/\s+$/, '')
  if (kind === 'start') {
    const nozzle = command('M10[49]').test(gcode),
      bed = command('M1[49]0').test(gcode)
    gcode = [
      ...(bed ? [] : ['M190 S{bed_temperature} ; added: OrcaSlicer heats the bed first']),
      ...(nozzle ? [] : ['M104 S{nozzle_temperature} ; added: OrcaSlicer starts heating the nozzle']),
      gcode,
      ...(nozzle ? [] : ['M109 S{nozzle_temperature} ; added: OrcaSlicer waits for the nozzle']),
    ].join('\n')
  }
  if (gcode.length > gcodeLimit) return { reason: 'it is longer than 16 KB' }
  return { gcode }
}

function within(n: number, { min, max }: { min: number; max: number }) {
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined
}

function motionOf(s: Profile): MotionLimits | undefined {
  const pair = (a: string, b: string) => Math.min(num(s[a]), num(s[b]))
  const values: Record<keyof MotionLimits, number> = {
    speedXY: pair('machine_max_speed_x', 'machine_max_speed_y'),
    speedZ: num(s.machine_max_speed_z),
    speedE: num(s.machine_max_speed_e),
    accelXY: pair('machine_max_acceleration_x', 'machine_max_acceleration_y'),
    accelZ: num(s.machine_max_acceleration_z),
    accelE: num(s.machine_max_acceleration_e),
    accelPrint: num(s.machine_max_acceleration_extruding),
    accelTravel: num(s.machine_max_acceleration_travel),
    accelRetract: num(s.machine_max_acceleration_retracting),
    jerkXY: pair('machine_max_jerk_x', 'machine_max_jerk_y'),
    jerkZ: num(s.machine_max_jerk_z),
    jerkE: num(s.machine_max_jerk_e),
  }
  const motion: MotionLimits = {}
  for (const key of Object.keys(motionLimits) as (keyof MotionLimits)[]) {
    const n = within(values[key], motionLimits[key])
    if (n !== undefined) motion[key] = n
  }
  return Object.keys(motion).length ? motion : undefined
}

const layerGcode = (s: Profile) =>
  [s.before_layer_change_gcode, s.layer_change_gcode]
    .map(text)
    .join('\n')
    .split('\n')
    .map((l) => l.replace(/;.*/, '').trim())
    .some((l) => l && !/^G92 E0$/i.test(l))

/** A unique Zplane printer name for a vendor model. */
export function printerNameFor(model: string) {
  let name = model.replace(/[\x00-\x1F\x7F]/g, '').trim() || 'Imported printer'
  if (name.length > nameLimit - 13) name = name.slice(0, nameLimit - 13).trim()
  if (printers.some((p) => p.name.toLowerCase() === name.toLowerCase())) name += ' (OrcaSlicer)'
  return name
}

/** Maps one profile, with the nozzle sizes of its sibling variants, to a saved Zplane printer. */
export function convertProfile(s: Profile, name: string, nozzles: number[], sources: string[]): Conversion {
  const notes: string[] = []
  const { bed } = bedOf(s)
  if (!bed) throw new Error('This printer has no rectangular build volume.')
  const flavor: MachineDefinition['flavor'] = s.gcode_flavor === 'klipper' ? 'klipper' : 'marlin'
  const sizes = [...new Set(nozzles.map((n) => Math.round(n * 1000) / 1000))]
    .filter((n) => n >= 0.15 && n <= 1.2)
    .sort((a, b) => a - b)
    .slice(0, 12)
  if (!sizes.length) throw new Error('This printer has no nozzle size Zplane supports.')
  let retraction = within(num(s.retraction_length), definitionLimits.retraction)
  if (retraction === undefined) {
    retraction = 0.8
    notes.push('The profile has no usable retraction length, so 0.8 mm is used.')
  }
  const retractSpeed = within(num(s.retraction_speed), optionalLimits.retractSpeed)
  const zHop = within(num(s.z_hop), optionalLimits.zHop)
  const motion = motionOf(s)
  const definition: MachineDefinition = {
    flavor,
    nozzles: sizes,
    retraction,
    maxNozzle: 300,
    maxBed: 120,
    ...(retractSpeed !== undefined && { retractSpeed }),
    ...(zHop !== undefined && { zHop }),
    ...(motion && { motion }),
  }
  const start = convertGcode(s.machine_start_gcode, 'start'),
    end = convertGcode(s.machine_end_gcode, 'end')
  if (layerGcode(s)) notes.push('Its layer change G-code is not used. Zplane has no layer change hooks.')
  if (!motion) notes.push('The profile has no machine limits, so the time estimate uses Zplane defaults.')
  const entry = parseSavedPrinter({
    format: 'zplane.printer',
    version: 1,
    name,
    bed,
    machine: {
      definition,
      ...(start.gcode !== undefined && { start: start.gcode }),
      ...(end.gcode !== undefined && { end: end.gcode }),
    },
  })
  const status = (r: { gcode?: string; reason?: string }) =>
    r.gcode !== undefined ? { imported: true } : { imported: false, reason: r.reason }
  return { entry, sources, start: status(start), end: status(end), notes }
}

/** The printer for a library model, built from the variant with the preferred nozzle. */
export function convertModel(model: LibraryModel, nozzle = 0.4) {
  if (model.excluded) throw new Error(`${model.name} is not supported: ${model.excluded}.`)
  const base = model.variants.find((v) => v.nozzle === nozzle) ?? model.variants[0]
  const s = printerSettings(base.profile)
  if (!s) throw new Error('This printer profile is missing.')
  const result = convertProfile(
    s,
    printerNameFor(model.name),
    model.variants.map((v) => v.nozzle),
    model.variants.map((v) => v.profile),
  )
  if (model.variants.length > 1)
    result.notes.push(
      `Retraction, limits and G-code come from the ${base.nozzle} mm profile. Other nozzle sizes may differ in OrcaSlicer.`,
    )
  return result
}

// Fields an OrcaSlicer preset file carries besides settings.
const envelope = ['type', 'name', 'inherits', 'from', 'version', 'setting_id', 'instantiation']
// OrcaSlicer writes every value as text: vectors as arrays and points as "XxY".
function coerce(v: unknown): unknown {
  if (Array.isArray(v))
    return v.length === 1 && typeof v[0] === 'string' && v[0].includes(',') ? coerce(v[0]) : v.map(coerce)
  if (typeof v !== 'string') return v
  if (/^-?[\d.]+x-?[\d.]+(,-?[\d.]+x-?[\d.]+)+$/.test(v)) return v.split(',').map(coerce)
  return /^-?[\d.]+x-?[\d.]+$/.test(v) ? v.split('x').map(Number) : v
}
const machineHints = ['printer_settings_id', 'printable_area', 'machine_start_gcode', 'printer_model']

/** An OrcaSlicer machine preset .json, already parsed, through the same mapping and checks. */
export function importOrcaPrinter(raw: unknown): Conversion {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Choose an OrcaSlicer printer preset JSON file.')
  const file = raw as Record<string, unknown>
  const keys = Object.keys(file)
  if (keys.length > 1000) throw new Error('This preset has too many settings.')
  for (const key of keys) {
    const v = file[key]
    const ok =
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      (Array.isArray(v) && v.length <= 1000 && v.every((x) => typeof x === 'string' || typeof x === 'number'))
    if (!ok || key.length > 200) throw new Error('This file is not an OrcaSlicer preset.')
  }
  if (file.type !== undefined && file.type !== 'machine')
    throw new Error(
      file.type === 'process' || file.type === 'filament'
        ? `This is an OrcaSlicer ${file.type} preset. Choose a printer (machine) preset.`
        : 'This file is not an OrcaSlicer preset.',
    )
  if (file.type === undefined && !machineHints.some((k) => k in file))
    throw new Error('This file is not an OrcaSlicer printer preset.')
  // The file is a diff on top of the profile it inherits from.
  const parent = typeof file.inherits === 'string' ? file.inherits : ''
  const inherited = parent ? printerSettings(parent) : null
  const own: Profile = {}
  for (const [key, value] of Object.entries(file))
    if (!envelope.includes(key)) own[key] = key.endsWith('_gcode') ? value : coerce(value)
  const s: Profile = { ...inherited, ...own }
  const name = typeof file.name === 'string' ? file.name : ''
  const vendor = Object.entries(printersByVendor).find(([, p]) => Object.hasOwn(p, parent))?.[0] ?? ''
  const reason = exclusion(s, vendor, `${parent} ${name}`)
  if (reason) throw new Error(`Zplane cannot use this printer: ${reason}.`)
  const base = name.replace(nozzleSuffix, '').trim() || parent.replace(nozzleSuffix, '').trim()
  const result = convertProfile(s, printerNameFor(base), [num(s.nozzle_diameter)], [name || parent])
  if (parent && !inherited)
    result.notes.unshift(
      `It inherits from ${parent.slice(0, 60)}, which Zplane does not have, so only the file's own values were used.`,
    )
  return result
}

/** Counts for the README and tests. */
export function libraryStats() {
  let profiles = 0,
    supported = 0
  const reasons = new Map<string, number>()
  for (const [vendor, list] of Object.entries(printersByVendor))
    for (const profile of Object.keys(list)) {
      profiles++
      const reason = exclusion(printerSettings(profile) ?? {}, vendor, profile)
      if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
      else supported++
    }
  return { profiles, supported, reasons }
}
