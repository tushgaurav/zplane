import { printerFor, printers } from '../printers'
import type { MachineDefinition, MachineSettings, MotionLimits, Settings } from './types'

export const gcodeLimit = 16384
export const nameLimit = 56
export const nozzleChoices = [0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1] as const

// These are the blocks preparePrint() writes when a printer has no custom G-code.
// Lines that depend on the plate use placeholders. Without an override the engine
// still emits the built-in sequence, which also skips M190 for an unheated bed,
// the approach move when there is none and the end retraction when it is off.
export const defaultGcode = {
  marlin: {
    start: [
      'G21',
      'G90',
      'M83',
      'M107',
      'M140 S{bed_temperature}',
      'M104 S150',
      'M190 S{bed_temperature}',
      'G28',
      'G1 Z5 F300',
      'G0 X{start_x} Y{start_y} F3000',
      'M109 S{nozzle_temperature}',
    ].join('\n'),
    end: ['G1 E-0.8 F1500', 'G1 Z{park_z} F300', 'M104 S0', 'M140 S0', 'M107', 'M400', 'M84'].join('\n'),
  },
  klipper: {
    start: [
      'START_PRINT EXTRUDER_TEMP={nozzle_temperature} BED_TEMP={bed_temperature}',
      'G90',
      'M83',
      'G1 Z3 F300',
      'G0 X{start_x} Y{start_y} F3000',
    ].join('\n'),
    end: 'END_PRINT',
  },
}

export type GcodeContext = {
  nozzle_temperature: number
  bed_temperature: number
  bed_x: number
  bed_y: number
  bed_z: number
  nozzle_diameter: number
  layer_height: number
  first_layer_height: number
  material: string
  filament_diameter: number
  retraction: number
  start_x?: number
  start_y?: number
  park_z?: number
  max_layer_z?: number
  layer_count?: number
  initial_extruder: number
  first_layer_print_min?: [number, number]
  first_layer_print_max?: [number, number]
  printer_preset?: string
  // Derived from the values above in renderGcode.
  first_layer_print_size?: [number, number]
  print_bed_min?: [number, number]
  print_bed_max?: [number, number]
  print_bed_size?: [number, number]
  chamber_temperature?: number
}

// Documented Zplane names first, followed by the OrcaSlicer and PrusaSlicer spellings.
export const placeholders: { name: keyof GcodeContext; help: string; aliases: string[] }[] = [
  {
    name: 'nozzle_temperature',
    help: 'Nozzle temperature in °C',
    aliases: ['nozzle_temperature_initial_layer', 'first_layer_temperature', 'temperature'],
  },
  {
    name: 'bed_temperature',
    help: 'Bed temperature in °C',
    aliases: [
      'bed_temperature_initial_layer',
      'bed_temperature_initial_layer_single',
      'first_layer_bed_temperature',
    ],
  },
  { name: 'bed_x', help: 'Bed width (X) in mm', aliases: [] },
  { name: 'bed_y', help: 'Bed depth (Y) in mm', aliases: [] },
  { name: 'bed_z', help: 'Build height (Z) in mm', aliases: ['printable_height', 'max_print_height'] },
  { name: 'nozzle_diameter', help: 'Nozzle diameter in mm', aliases: [] },
  { name: 'layer_height', help: 'Layer height in mm', aliases: [] },
  {
    name: 'first_layer_height',
    help: 'First layer height in mm',
    aliases: ['initial_layer_print_height'],
  },
  { name: 'material', help: 'Filament type, such as PLA', aliases: ['filament_type'] },
  { name: 'filament_diameter', help: 'Filament diameter, 1.75 mm', aliases: [] },
  { name: 'retraction', help: 'Retraction length in mm', aliases: ['retraction_length'] },
  { name: 'start_x', help: 'X of the first move on layer 1', aliases: [] },
  { name: 'start_y', help: 'Y of the first move on layer 1', aliases: [] },
  { name: 'park_z', help: 'Safe Z for the end, 5 mm above the print', aliases: [] },
  { name: 'max_layer_z', help: 'Height of the last layer in mm', aliases: [] },
  { name: 'layer_count', help: 'Number of layers', aliases: ['total_layer_count'] },
  {
    name: 'initial_extruder',
    help: 'Always 0',
    aliases: ['initial_tool', 'current_extruder', 'initial_no_support_extruder'],
  },
  {
    name: 'first_layer_print_min',
    help: 'Front-left corner of layer 1 as [0] for X and [1] for Y',
    aliases: [],
  },
  {
    name: 'first_layer_print_max',
    help: 'Back-right corner of layer 1 as [0] for X and [1] for Y',
    aliases: [],
  },
  { name: 'first_layer_print_size', help: 'Size of layer 1 as [0] for X and [1] for Y', aliases: [] },
  { name: 'print_bed_min', help: 'Front-left bed corner, always 0 as [0] and [1]', aliases: [] },
  { name: 'print_bed_max', help: 'Back-right bed corner as [0] for X and [1] for Y', aliases: [] },
  { name: 'print_bed_size', help: 'Bed size as [0] for X and [1] for Y', aliases: [] },
  { name: 'printer_preset', help: 'Printer name', aliases: [] },
  {
    name: 'chamber_temperature',
    help: 'Always 0. Zplane does not heat a chamber',
    aliases: ['overall_chamber_temperature'],
  },
]
const lookup = new Map(placeholders.flatMap((p) => [p.name, ...p.aliases].map((a) => [a, p.name])))
const extruderIndex = [
  '0',
  'initial_extruder',
  'initial_tool',
  'current_extruder',
  'initial_no_support_extruder',
]

function derive(c: GcodeContext): GcodeContext {
  const min = c.first_layer_print_min,
    max = c.first_layer_print_max
  return {
    ...c,
    ...(min && max && { first_layer_print_size: [max[0] - min[0], max[1] - min[1]] }),
    print_bed_min: [0, 0],
    print_bed_max: [c.bed_x, c.bed_y],
    print_bed_size: [c.bed_x, c.bed_y],
    chamber_temperature: 0,
  }
}

const sample: GcodeContext = {
  nozzle_temperature: 205,
  bed_temperature: 60,
  bed_x: 220,
  bed_y: 220,
  bed_z: 250,
  nozzle_diameter: 0.4,
  layer_height: 0.2,
  first_layer_height: 0.2,
  material: 'PLA',
  filament_diameter: 1.75,
  retraction: 5,
  start_x: 100,
  start_y: 100,
  park_z: 25,
  max_layer_z: 20,
  layer_count: 100,
  initial_extruder: 0,
  first_layer_print_min: [100, 100],
  first_layer_print_max: [120, 120],
  printer_preset: 'Printer',
}

export const format = (value: number | string) =>
  typeof value === 'number' ? String(Number(value.toFixed(3))) : value.replace(/[^a-zA-Z0-9 +._-]/g, '')

const tokens = /\{([^{}]*)\}|\[([A-Za-z_][A-Za-z0-9_]*(?:\[[A-Za-z0-9_]+\])?)\]/g

/** What a placeholder becomes, or why it cannot be written. */
export type Replacement = string | { problem: string }

/**
 * Finds each placeholder, in Zplane's or OrcaSlicer's spelling, and asks `resolve` what to write for it.
 * `literal` rewrites the text between placeholders. Returns every problem instead of writing anything
 * unexpanded: a placeholder that fails is left as it was and its line reported.
 */
export function mapPlaceholders(
  text: string,
  resolve: (key: keyof GcodeContext, index: string | undefined, token: string) => Replacement,
  literal: (text: string) => string = (t) => t,
) {
  const errors: string[] = []
  const output = text
    .split('\n')
    .map((line, i) => {
      const before = errors.length
      const problem = (message: string) => errors.push(`Line ${i + 1}: ${message}`)
      let next = '',
        at = 0,
        stray = false
      const plain = (part: string) => {
        if (/[{}]/.test(part)) stray = true
        next += literal(part)
      }
      for (const m of line.matchAll(tokens)) {
        plain(line.slice(at, m.index))
        at = m.index + m[0].length
        const token = m[0]
        const match = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[([A-Za-z0-9_]+)\])?$/.exec((m[1] ?? m[2]).trim())
        if (!match) {
          problem(`unsupported expression ${token.slice(0, 40)}`)
          next += token
          continue
        }
        let [, name, index] = match
        name = name.toLowerCase()
        // The legacy [name_0] spelling means [name][0].
        const legacy = /^(.+)_([01])$/.exec(name)
        if (!lookup.has(name) && legacy && !index) [, name, index] = legacy
        const key = lookup.get(name)
        if (!key) {
          problem(`unknown placeholder ${token}`)
          next += token
          continue
        }
        const value = resolve(key, index, token)
        if (typeof value === 'string') next += value
        else {
          problem(value.problem)
          next += token
        }
      }
      plain(line.slice(at))
      if (errors.length === before && stray) problem('unmatched { or }')
      return next
    })
    .join('\n')
  return { output, errors }
}

/** Placeholders whose value is an X and Y pair. */
export const pairs: readonly (keyof GcodeContext)[] = [
  'first_layer_print_min',
  'first_layer_print_max',
  'first_layer_print_size',
  'print_bed_min',
  'print_bed_max',
  'print_bed_size',
]
export const isExtruderIndex = (index: string) => extruderIndex.includes(index)

/** Replaces placeholders. Returns every problem instead of writing anything unexpanded. */
export function renderGcode(text: string, base: GcodeContext = sample) {
  const context = derive(base)
  return mapPlaceholders(text, (key, index, token) => {
    const value = context[key]
    if (Array.isArray(value)) {
      if (index !== '0' && index !== '1') return { problem: `${token} needs [0] for X or [1] for Y` }
      return format(value[+index])
    }
    if (index !== undefined && !extruderIndex.includes(index))
      return { problem: `${token} has an unsupported index` }
    if (value === undefined) return { problem: `${token} is not available for this plate` }
    return format(value)
  })
}

export function expandGcode(text: string, context: GcodeContext, label: string) {
  const { output, errors } = renderGcode(text, context)
  if (errors.length) throw new Error(`${label} ${errors[0].replace(/^Line/, 'line')}. Edit it in Printer.`)
  return output.replace(/\s+$/, '')
}

function commands(text: string) {
  return text
    .split('\n')
    .map((line) => line.replace(/;.*/, '').trim().toUpperCase())
    .filter(Boolean)
}

// A macro such as START_PRINT or PRINT_START may home and heat on the printer itself.
const macro = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/

export function startWarnings(text: string) {
  const lines = commands(text)
  const warnings: string[] = []
  if (!lines.some((l) => /^G28\b/.test(l) || macro.test(l)))
    warnings.push('No homing command (G28). The printer would start from an unknown position.')
  if (!lines.some((l) => /^M10[49]\b/.test(l) || macro.test(l)))
    warnings.push('No nozzle heating command (M104 or M109). The first layer may start cold.')
  return warnings
}

export function gcodeText(value: unknown, label: string) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`)
  if (value.length > gcodeLimit) throw new Error(`${label} must be shorter than 16 KB.`)
  if (/[\x00-\x08\x0B-\x1F\x7F]/.test(value))
    throw new Error(`${label} contains control characters. Only new lines and tabs are allowed.`)
  return value
}

export function printerName(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > nameLimit || /[\x00-\x1F\x7F]/.test(value))
    throw new Error(`Enter a printer name between 1 and ${nameLimit} characters.`)
  const name = value.trim().normalize('NFC')
  if (printers.some((p) => p.name.toLowerCase() === name.toLowerCase()))
    throw new Error('That name belongs to a built-in printer. Choose another name.')
  return name
}

export function plainObject(value: unknown, allowed: readonly string[], message: string) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw new Error(message)
  return value as Record<string, unknown>
}

export const definitionLimits = {
  retraction: { label: 'Retraction', min: 0, max: 15 },
  maxNozzle: { label: 'Maximum nozzle temperature', min: 150, max: 450 },
  maxBed: { label: 'Maximum bed temperature', min: 0, max: 150 },
}

// Ranges cover every bundled OrcaSlicer profile that passes the library checks.
export const optionalLimits = {
  retractSpeed: { label: 'Retraction speed', min: 1, max: 120 },
  zHop: { label: 'Z-hop', min: 0, max: 5 },
}
export const motionLimits: Record<keyof MotionLimits, { label: string; min: number; max: number }> = {
  speedXY: { label: 'Maximum XY speed', min: 10, max: 2000 },
  speedZ: { label: 'Maximum Z speed', min: 0.5, max: 200 },
  speedE: { label: 'Maximum extruder speed', min: 1, max: 500 },
  accelXY: { label: 'Maximum XY acceleration', min: 50, max: 100000 },
  accelZ: { label: 'Maximum Z acceleration', min: 5, max: 50000 },
  accelE: { label: 'Maximum extruder acceleration', min: 50, max: 100000 },
  accelPrint: { label: 'Print acceleration', min: 50, max: 100000 },
  accelTravel: { label: 'Travel acceleration', min: 50, max: 100000 },
  accelRetract: { label: 'Retraction acceleration', min: 50, max: 100000 },
  jerkXY: { label: 'XY jerk', min: 0, max: 100 },
  jerkZ: { label: 'Z jerk', min: 0, max: 50 },
  jerkE: { label: 'Extruder jerk', min: 0, max: 100 },
}

function inRange(n: unknown, { label, min, max }: { label: string; min: number; max: number }) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
    throw new Error(`${label} must be between ${min} and ${max}.`)
}

export function validateMotion(value: unknown): MotionLimits {
  const m = plainObject(value, Object.keys(motionLimits), 'Invalid motion limits.')
  for (const [key, limit] of Object.entries(motionLimits)) if (m[key] !== undefined) inRange(m[key], limit)
  return m as MotionLimits
}

export function validateDefinition(value: unknown): MachineDefinition {
  const keys = ['flavor', 'nozzles', 'retraction', 'maxNozzle', 'maxBed']
  const d = plainObject(value, [...keys, 'retractSpeed', 'zHop', 'motion'], 'Invalid printer definition.')
  if (keys.some((k) => !Object.hasOwn(d, k))) throw new Error('This printer definition is incomplete.')
  if (d.flavor !== 'marlin' && d.flavor !== 'klipper') throw new Error('Choose Marlin or Klipper G-code.')
  const { nozzles } = d
  if (
    !Array.isArray(nozzles) ||
    !nozzles.length ||
    nozzles.length > 12 ||
    new Set(nozzles).size !== nozzles.length ||
    nozzles.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0.15 || n > 1.2)
  )
    throw new Error('Choose between 1 and 12 nozzle sizes from 0.15 to 1.2 mm.')
  for (const [key, limit] of Object.entries(definitionLimits)) inRange(d[key], limit)
  for (const [key, limit] of Object.entries(optionalLimits)) if (d[key] !== undefined) inRange(d[key], limit)
  if (d.motion !== undefined) validateMotion(d.motion)
  return d as unknown as MachineDefinition
}

export function validateMachine(s: Pick<Settings, 'printer' | 'machine'>) {
  if (s.machine === undefined) return
  const m = plainObject(
    s.machine,
    ['definition', 'start', 'end', 'pause', 'filament'],
    'Invalid printer settings.',
  )
  if (m.start !== undefined) gcodeText(m.start, 'Start G-code')
  if (m.end !== undefined) gcodeText(m.end, 'End G-code')
  for (const [key, label] of [
    ['pause', 'Pause G-code'],
    ['filament', 'Filament change G-code'],
  ] as const)
    if (m[key] !== undefined && (gcodeText(m[key], label).length > 4096 || /[{}]/.test(m[key] as string)))
      throw new Error(`${label} must be shorter than 4 KB, without placeholders.`)
  const builtIn = printerFor(s.printer)
  if (builtIn) {
    if (m.definition !== undefined || builtIn.output === '3mf')
      throw new Error('This printer does not accept custom machine settings.')
  } else {
    printerName(s.printer)
    validateDefinition(m.definition)
  }
}

/** Machine settings that differ from the built-in defaults, or undefined. */
export function cleanMachine(m: MachineSettings | undefined): MachineSettings | undefined {
  if (!m) return
  const next: MachineSettings = {}
  if (m.definition) next.definition = m.definition
  if (m.start !== undefined) next.start = m.start
  if (m.end !== undefined) next.end = m.end
  if (m.pause !== undefined) next.pause = m.pause
  if (m.filament !== undefined) next.filament = m.filament
  return Object.keys(next).length ? next : undefined
}

export function sameMachine(a?: MachineSettings, b?: MachineSettings) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}
function canonical(m?: MachineSettings) {
  const d = m?.definition
  return [
    d && [
      d.flavor,
      [...d.nozzles].sort(),
      d.retraction,
      d.maxNozzle,
      d.maxBed,
      d.retractSpeed ?? null,
      d.zHop ?? null,
      d.motion ? Object.entries(d.motion).sort() : null,
    ],
    m?.start ?? null,
    m?.end ?? null,
    m?.pause ?? null,
    m?.filament ?? null,
  ]
}
