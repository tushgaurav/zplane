// OrcaSlicer process presets -> Zplane process presets. Pure and synchronous: the bundled library that
// resolves `inherits` is passed in, so this module never pulls the 1.4 MB preset table into the app bundle.
import { unzipSync } from 'fflate'
import { makePreset, presetName, type ProcessPreset } from './processPresets'
import {
  automatic,
  expertDefaults,
  expertLimits,
  expertNames,
  integers,
  nozzleBound,
  type ExpertSettings,
} from './processSettings'
import type { Settings } from './types'

/** One preset as read from a file or the bundled library: upstream keys to upstream values. */
export type Values = ReadonlyMap<string, unknown>
export interface OrcaSource {
  name: string
  values: Values
  inherits?: string
  /** Nozzle sizes named by the file's own compatible printers. */
  nozzles: number[]
}
/** The bundled presets a file can inherit from. */
export interface Parents {
  settingsFor(name: string): Values | undefined
  nozzlesFor(name: string): number[]
}

export interface Change {
  key: string
  label: string
  from: string
  to: string
  note?: string
  /** Not in the file or its parent: OrcaSlicer's default applies. */
  implied?: true
}
export interface Clamp {
  key: string
  label: string
  value: string
  to: string
}
export interface Group {
  group: string
  keys: string[]
}
export interface OrcaImport {
  name: string
  nozzle: number
  parent?: string
  missingParent?: string
  /** Settings that change, then mapped settings that already match. */
  changed: Change[]
  unchanged: Change[]
  clamped: Clamp[]
  /** Upstream settings without a Zplane equivalent, from the file itself and from its parent. */
  ignored: Group[]
  inherited: Group[]
  /** Settings Zplane maps whose value it could not read, left unchanged. */
  unreadable: string[]
  preset: ProcessPreset
}

export const fileLimit = 4 * 1024 * 1024
const entryLimit = 2 * 1024 * 1024
const keyLimit = 4000

// Preset bookkeeping rather than settings: never reported as ignored.
const envelope = new Set([
  'type',
  'name',
  'from',
  'version',
  'setting_id',
  'instantiation',
  'inherits',
  'inherits_group',
  'is_custom_defined',
  'print_settings_id',
  'filament_settings_id',
  'printer_settings_id',
  'filament_id',
  'base_id',
  'user_id',
  'updated_time',
  'renamed_from',
  'notes',
  'compatible_printers',
  'compatible_printers_condition',
  'compatible_prints',
  'compatible_prints_condition',
  'different_settings_to_system',
])

// ---- Reading upstream values. Files store strings ("15%", "1", ["120"]), the bundled table real types. ----

function first(value: unknown) {
  return Array.isArray(value) ? value.find((v) => v != null && v !== '') : value
}
function text(value: unknown) {
  const v = first(value)
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v === 'boolean') return v ? '1' : '0'
}
function quantity(value: unknown) {
  const t = text(value)
  const m = t && /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(%?)$/i.exec(t)
  if (!m || !Number.isFinite(+m[1])) return
  return { n: +m[1], percent: m[2] === '%' }
}
function bool(value: unknown) {
  const t = text(value)?.toLowerCase()
  if (t === '1' || t === 'true') return true
  if (t === '0' || t === 'false') return false
}

// ---- Files ----

function source(raw: unknown, fallback: string): OrcaSource | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const entries = Object.entries(raw)
  if (entries.length > keyLimit)
    throw new Error('This preset has too many settings to be an OrcaSlicer process.')
  const values = new Map<string, unknown>()
  for (const [key, value] of entries) {
    if (key.length > 80 || !/^[a-z0-9_]+$/i.test(key)) continue
    if (typeof value === 'string' && value.length > 65536) continue
    if (
      Array.isArray(value) &&
      (value.length > 256 || value.some((v) => v !== null && typeof v === 'object'))
    )
      continue
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) continue
    values.set(key, value)
  }
  const type = values.get('type')
  if (type !== undefined && type !== 'process') {
    if (type === 'machine' || type === 'filament')
      throw new Error(
        `This is an OrcaSlicer ${type === 'machine' ? 'printer' : 'filament'} preset. Choose a process preset.`,
      )
    return
  }
  // Exported user presets may omit `type`. Accept them when they carry process settings.
  if (type === undefined && !values.has('print_settings_id') && ![...values.keys()].some((k) => k in rules))
    return
  const name = values.get('name')
  const inherits = values.get('inherits')
  const printers = values.get('compatible_printers')
  return {
    name: typeof name === 'string' && name.trim() ? name.trim() : fallback,
    values,
    inherits: typeof inherits === 'string' && inherits.trim() ? inherits.trim() : undefined,
    nozzles: nozzlesOf(Array.isArray(printers) ? printers.filter((p) => typeof p === 'string') : []),
  }
}

/** Nozzle sizes named in printer profile names such as "Creality K1 (0.4 nozzle)". */
export function nozzlesOf(printers: readonly string[]) {
  const out = new Set<number>()
  for (const name of printers) {
    const m = /(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:HF\s*|High-Speed\s*)?nozzle/i.exec(name)
    if (m && +m[1] >= 0.1 && +m[1] <= 2) out.add(+m[1])
  }
  return [...out]
}

/**
 * Process presets in a file: a preset `.json` as OrcaSlicer saves or exports it, or a zip of them
 * (its "Process presets (.zip)" export, or the process folder of an `.orca_printer` bundle).
 */
export function readOrcaFile(fileName: string, bytes: Uint8Array): OrcaSource[] {
  if (bytes.length > fileLimit) throw new Error('Choose a preset file under 4 MB.')
  const base = fileName.replace(/\.[^.]*$/, '')
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let files: Record<string, Uint8Array>
    let count = 0
    try {
      files = unzipSync(bytes, {
        filter: (f) =>
          /\.json$/i.test(f.name) &&
          !/(^|\/)(__MACOSX|\.)/.test(f.name) &&
          f.originalSize <= entryLimit &&
          ++count <= 200,
      })
    } catch {
      throw new Error('This zip file could not be read.')
    }
    const out: OrcaSource[] = []
    for (const [path, data] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
      const fallback = path.replace(/^.*\//, '').replace(/\.json$/i, '')
      let raw: unknown
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
      } catch {
        continue
      }
      try {
        const found = source(raw, fallback)
        if (found) out.push(found)
      } catch {
        // Printer and filament presets in the same bundle are skipped.
      }
    }
    if (!out.length) throw new Error('This zip file contains no OrcaSlicer process presets.')
    return out
  }
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('This file contains invalid JSON.')
  }
  const found = source(raw, base)
  if (!found) throw new Error('Choose an OrcaSlicer process preset JSON file.')
  return [found]
}

// ---- Mapping ----

type Base = Pick<
  Settings,
  | 'layerHeight'
  | 'walls'
  | 'infill'
  | 'pattern'
  | 'supports'
  | 'brim'
  | 'speed'
  | 'topLayers'
  | 'bottomLayers'
  | 'supportAngle'
  | 'supportStyle'
  | 'brimWidth'
  | 'travelSpeed'
  | 'skirt'
  | 'ironing'
  | 'spiral'
>
type Field = keyof Base | `expert.${keyof ExpertSettings}`
interface Draft {
  base: Partial<Base>
  expert: Partial<ExpertSettings>
  /** Zplane fields set from an upstream key, with a note when the translation is not exact. */
  fields: Map<Field, { key: string; note?: string }>
  clamped: Clamp[]
  /** Upstream keys whose value could not be read. */
  unreadable: Set<string>
  nozzle: number
  values: Values
}

const baseLabels: Record<keyof Base, [string, string]> = {
  layerHeight: ['Layer height', 'mm'],
  walls: ['Wall loops', ''],
  infill: ['Infill density', '%'],
  pattern: ['Infill pattern', ''],
  supports: ['Supports', ''],
  brim: ['Brim', ''],
  speed: ['Print speed', 'mm/s'],
  topLayers: ['Top layers', ''],
  bottomLayers: ['Bottom layers', ''],
  supportAngle: ['Support angle', '°'],
  supportStyle: ['Support style', ''],
  brimWidth: ['Brim width', 'mm'],
  travelSpeed: ['Travel speed', 'mm/s'],
  skirt: ['Skirt', ''],
  ironing: ['Ironing', ''],
  spiral: ['Spiral vase', ''],
}
function baseRange(key: keyof Base, nozzle: number): [number, number, boolean] | undefined {
  return {
    layerHeight: [0.04, +(nozzle * 0.8).toFixed(3), false],
    walls: [1, 20, true],
    infill: [0, 100, false],
    topLayers: [0, 50, true],
    bottomLayers: [0, 50, true],
    speed: [1, 600, false],
    travelSpeed: [1, 800, false],
    supportAngle: [0, 90, false],
    brimWidth: [0, 40, false],
  }[key as string] as [number, number, boolean] | undefined
}

export function label(field: Field) {
  if (!field.startsWith('expert.')) return baseLabels[field as keyof Base][0]
  const key = field.slice(7) as keyof ExpertSettings
  return expertNames[key as keyof typeof expertNames] ?? expertLimits(0.4)[key as 'lineWidth'].label
}

function setNumber(d: Draft, field: Field, key: string, value: number, note?: string) {
  const expertKey = field.startsWith('expert.') ? (field.slice(7) as keyof ExpertSettings) : undefined
  let range: [number, number, boolean] | undefined
  if (expertKey) {
    const limit = expertLimits(d.nozzle)[expertKey as 'lineWidth']
    range = [limit.min, limit.max, (integers as readonly string[]).includes(expertKey)]
  } else range = baseRange(field as keyof Base, d.nozzle)
  let next = +value.toFixed(4)
  if (range) {
    const [min, max, whole] = range
    if (whole) next = Math.round(next)
    next = Math.min(max, Math.max(min, next))
    if (next !== +value.toFixed(4)) {
      const unit = expertKey
        ? expertLimits(d.nozzle)[expertKey as 'lineWidth'].unit
        : baseLabels[field as keyof Base][1]
      const show = (n: number) =>
        `${+n.toFixed(4)}${unit ? (unit === '%' || unit === '°' ? unit : ' ' + unit) : ''}`
      d.clamped.push({ key, label: label(field), value: show(value), to: show(next) })
    }
  }
  set(d, field, key, next, note)
}

function set(d: Draft, field: Field, key: string, value: unknown, note?: string) {
  if (field.startsWith('expert.')) (d.expert as Record<string, unknown>)[field.slice(7)] = value
  else (d.base as Record<string, unknown>)[field] = value
  d.fields.set(field, { key, note: note ?? d.fields.get(field)?.note })
}

/** Reads a number. A percent resolves against `of` when upstream defines it as a ratio of another value. */
function read(d: Draft, key: string, of?: number) {
  const q = quantity(d.values.get(key))
  if (!q) {
    if (d.values.has(key)) d.unreadable.add(key)
    return
  }
  if (q.percent && of !== undefined) return (q.n / 100) * of
  return q.n
}

const patterns: Record<string, [Settings['pattern'], string?]> = {
  rectilinear: ['rectilinear'],
  grid: ['grid'],
  triangles: ['triangles'],
  gyroid: ['gyroid'],
  cubic: ['cubic'],
  honeycomb: ['honeycomb'],
  crosshatch: ['crosshatch'],
  'zig-zag': ['rectilinear', 'Zig-zag'],
  zigzag: ['rectilinear', 'Zig-zag'],
  alignedrectilinear: ['rectilinear', 'Aligned rectilinear'],
  line: ['rectilinear', 'Line'],
  crosszag: ['rectilinear', 'Cross zag'],
  lockedzag: ['rectilinear', 'Locked zag'],
  concentric: ['rectilinear', 'Concentric'],
  lightning: ['rectilinear', 'Lightning'],
  hilbertcurve: ['rectilinear', 'Hilbert curve'],
  archimedeanchords: ['rectilinear', 'Archimedean chords'],
  octagramspiral: ['rectilinear', 'Octagram spiral'],
  adaptivecubic: ['cubic', 'Adaptive cubic'],
  quartercubic: ['cubic', 'Quarter cubic'],
  supportcubic: ['cubic', 'Support cubic'],
  'tri-hexagon': ['triangles', 'Tri-hexagon'],
  '3dhoneycomb': ['honeycomb', '3D honeycomb'],
  'lateral-honeycomb': ['honeycomb', 'Lateral honeycomb'],
  'lateral-lattice': ['grid', 'Lateral lattice'],
  tpmsd: ['gyroid', 'TPMS-D'],
  tpmsfk: ['gyroid', 'TPMS-FK'],
}

type Rule = (d: Draft, key: string, value: unknown) => void
const speed =
  (field: Field): Rule =>
  (d, key) => {
    const n = read(d, key)
    if (n !== undefined && n > 0) setNumber(d, field, key, n)
    else if (n !== undefined) d.unreadable.add(key)
  }
const plain =
  (field: Field): Rule =>
  (d, key) => {
    const n = read(d, key)
    if (n !== undefined) setNumber(d, field, key, n)
  }
const toggle =
  (field: Field): Rule =>
  (d, key, value) => {
    const b = bool(value)
    if (b === undefined) d.unreadable.add(key)
    else set(d, field, key, b)
  }
// Line widths: millimetres, a percentage of the nozzle, or 0 for automatic (follow the line width).
const width =
  (field: `expert.${keyof ExpertSettings}`): Rule =>
  (d, key) => {
    const n = read(d, key, d.nozzle)
    if (n === undefined) return
    if (n <= 0) {
      delete (d.expert as Record<string, unknown>)[field.slice(7)]
      d.fields.set(field, { key })
    } else setNumber(d, field, key, n)
  }
const choice =
  (field: Field, table: Record<string, [unknown, string?]>): Rule =>
  (d, key, value) => {
    const t = text(value)
    const hit = t !== undefined && Object.hasOwn(table, t) ? table[t] : undefined
    if (!hit) d.unreadable.add(key)
    else set(d, field, key, hit[0], hit[1])
  }

const rules: Record<string, Rule> = {
  layer_height: plain('layerHeight'),
  initial_layer_print_height: plain('expert.firstLayerHeight'),
  wall_loops: plain('walls'),
  top_shell_layers: plain('topLayers'),
  bottom_shell_layers: plain('bottomLayers'),
  sparse_infill_density: plain('infill'),
  sparse_infill_pattern: (d, key, value) => {
    const t = text(value)
    const hit = t !== undefined && Object.hasOwn(patterns, t) ? patterns[t] : undefined
    if (!hit) return d.unreadable.add(key) && undefined
    const [pattern, from] = hit
    set(
      d,
      'pattern',
      key,
      pattern,
      from && `${from} is not available. ${pattern[0].toUpperCase() + pattern.slice(1)} is used instead.`,
    )
  },
  infill_direction: (d, key) => {
    const n = read(d, key)
    // Line directions repeat every 180°.
    if (n !== undefined) setNumber(d, 'expert.infillAngle', key, n > 180 && n <= 360 ? n - 180 : n)
  },
  infill_wall_overlap: plain('expert.infillOverlap'),
  spiral_mode: toggle('spiral'),
  wall_generator: choice('expert.wallGenerator', { classic: ['Classic'], arachne: ['Arachne'] }),
  wall_sequence: choice('expert.wallOrder', {
    'inner wall/outer wall': ['Inner first'],
    'outer wall/inner wall': ['Outer first'],
    'inner-outer-inner wall': ['Inner first', 'Inner-outer-inner is not available. Inner walls print first.'],
  }),
  detect_thin_wall: toggle('expert.thinWalls'),
  only_one_wall_first_layer: toggle('expert.oneWallFirstLayer'),
  seam_position: choice('expert.seam', {
    nearest: ['Nearest'],
    aligned: ['Aligned'],
    back: ['Back'],
    random: ['Random'],
    aligned_back: ['Back', 'Aligned back is not available. The seam goes to the back.'],
  }),
  seam_slope_type: choice('expert.scarfSeam', {
    none: [false],
    external: [true],
    all: [true, 'Scarf seams on inner walls are not available. Only the outer wall gets one.'],
  }),
  ironing_type: choice('ironing', {
    'no ironing': [false],
    top: [true],
    topmost: [true, 'Topmost-only ironing is not available. Every top surface is ironed.'],
    solid: [true, 'Ironing all solid layers is not available. Every top surface is ironed.'],
  }),
  ironing_spacing: plain('expert.ironingSpacing'),
  ironing_flow: plain('expert.ironingFlow'),
  ironing_speed: speed('expert.ironingSpeed'),
  line_width: (d, key) => {
    const n = read(d, key, d.nozzle)
    if (n === undefined) return
    if (n <= 0) {
      delete d.expert.lineWidth
      d.fields.set('expert.lineWidth', { key, note: 'Automatic line width: Zplane uses 105% of the nozzle.' })
    } else setNumber(d, 'expert.lineWidth', key, n)
  },
  initial_layer_line_width: width('expert.firstLineWidth'),
  outer_wall_line_width: width('expert.outerLineWidth'),
  inner_wall_line_width: width('expert.innerLineWidth'),
  top_surface_line_width: width('expert.topLineWidth'),
  sparse_infill_line_width: width('expert.sparseLineWidth'),
  internal_solid_infill_line_width: width('expert.solidLineWidth'),
  support_line_width: width('expert.supportLineWidth'),
  // The inner wall speed is Zplane's general speed. Every other feature has its own override.
  inner_wall_speed: speed('speed'),
  outer_wall_speed: speed('expert.outerWallSpeed'),
  sparse_infill_speed: speed('expert.sparseSpeed'),
  internal_solid_infill_speed: speed('expert.solidSpeed'),
  support_speed: speed('expert.supportSpeed'),
  gap_infill_speed: (d, key) => {
    const n = read(d, key)
    if (n === 0) d.fields.set('expert.gapFillSpeed', { key, note: 'Turning gap fill off is not available.' })
    else if (n !== undefined) setNumber(d, 'expert.gapFillSpeed', key, n)
  },
  initial_layer_speed: speed('expert.firstSpeed'),
  initial_layer_infill_speed: speed('expert.firstInfillSpeed'),
  bridge_speed: speed('expert.bridgeSpeed'),
  travel_speed: speed('travelSpeed'),
  bridge_flow: plain('expert.bridgeFlow'),
  print_flow_ratio: plain('expert.flowRatio'),
  reduce_crossing_wall: toggle('expert.avoidCrossing'),
  reduce_infill_retraction: toggle('expert.reduceInfillRetraction'),
  enable_support: toggle('supports'),
  support_type: () => {},
  support_style: () => {},
  support_threshold_angle: plain('supportAngle'),
  support_on_build_plate_only: toggle('expert.buildPlateOnly'),
  support_top_z_distance: plain('expert.supportTopGap'),
  support_object_xy_distance: (d, key) => {
    // A coFloat upstream. Older vendor files hold a percentage, which OrcaSlicer cannot read either.
    const q = quantity(d.values.get(key))
    if (!q || q.percent) d.unreadable.add(key)
    else setNumber(d, 'expert.supportXY', key, q.n)
  },
  support_interface_top_layers: plain('expert.interfaceLayers'),
  support_base_pattern_spacing: plain('expert.supportSpacing'),
  support_interface_spacing: plain('expert.interfaceSpacing'),
  brim_type: () => {},
  brim_width: () => {},
  brim_object_gap: plain('expert.brimGap'),
  skirt_loops: (d, key) => {
    const n = read(d, key)
    if (n === undefined) return
    set(d, 'skirt', key, n > 0)
    if (n > 0) setNumber(d, 'expert.skirtLoops', key, n)
  },
  skirt_distance: plain('expert.skirtDistance'),
  skirt_height: plain('expert.skirtHeight'),
  raft_layers: plain('expert.raftLayers'),
}

/** OrcaSlicer's defaults for the keys above, from its option schema (checked by a unit test). */
export const upstreamDefaults: Record<string, unknown> = {
  bottom_shell_layers: 3,
  bridge_flow: 1,
  bridge_speed: [25],
  brim_object_gap: 0,
  brim_type: 'auto_brim',
  brim_width: 0,
  detect_thin_wall: false,
  enable_support: false,
  gap_infill_speed: [30],
  infill_direction: 45,
  infill_wall_overlap: 15,
  initial_layer_infill_speed: [60],
  initial_layer_line_width: '0',
  initial_layer_print_height: 0.2,
  initial_layer_speed: [30],
  inner_wall_line_width: '0',
  inner_wall_speed: [60],
  internal_solid_infill_line_width: '0',
  internal_solid_infill_speed: [100],
  ironing_flow: 10,
  ironing_spacing: 0.1,
  ironing_speed: 20,
  ironing_type: 'no ironing',
  layer_height: 0.2,
  line_width: '0',
  only_one_wall_first_layer: false,
  outer_wall_line_width: '0',
  outer_wall_speed: [60],
  print_flow_ratio: 1,
  raft_layers: 0,
  reduce_crossing_wall: false,
  reduce_infill_retraction: false,
  seam_position: 'aligned',
  seam_slope_type: 'none',
  skirt_distance: 2,
  skirt_height: 1,
  skirt_loops: 1,
  sparse_infill_density: 20,
  sparse_infill_line_width: '0',
  sparse_infill_pattern: 'crosshatch',
  sparse_infill_speed: [100],
  spiral_mode: false,
  support_base_pattern_spacing: 2.5,
  support_interface_spacing: 0.5,
  support_interface_top_layers: 3,
  support_line_width: '0',
  support_object_xy_distance: 0.35,
  support_on_build_plate_only: false,
  support_speed: [80],
  support_style: 'default',
  support_threshold_angle: 30,
  support_top_z_distance: 0.2,
  support_type: 'normal(auto)',
  top_shell_layers: 4,
  top_surface_line_width: '0',
  travel_speed: [120],
  wall_generator: 'arachne',
  wall_loops: 2,
  wall_sequence: 'inner wall/outer wall',
}

/** Upstream process keys Zplane reads. */
export const mappedKeys = Object.keys(rules).sort()

// Support and brim read several keys at once.
function supportsAndBrim(d: Draft) {
  const { values } = d
  if (values.has('support_type') || values.has('support_style')) {
    const type = text(values.get('support_type')) ?? 'normal(auto)'
    const style = text(values.get('support_style')) ?? 'default'
    const key = values.has('support_style') ? 'support_style' : 'support_type'
    const tree = /tree|organic/.test(style) || (style === 'default' && type.startsWith('tree'))
    const notes = [
      /^tree_(slim|strong|hybrid)$/.test(style) && 'Slim, strong and hybrid trees print as organic trees.',
      style === 'snug' && 'Snug supports print as grid supports.',
      /manual/.test(type) &&
        'Manual supports need painted enforcers, which Zplane does not have. Supports are automatic.',
    ].filter(Boolean)
    if (!['default', 'grid', 'snug', 'organic', 'tree_slim', 'tree_strong', 'tree_hybrid'].includes(style))
      d.unreadable.add('support_style')
    else set(d, 'supportStyle', key, tree ? 'organic' : 'grid', notes.join(' ') || undefined)
  }
  if (values.has('brim_type') || values.has('brim_width')) {
    const type = text(values.get('brim_type')) ?? 'auto_brim'
    const width = read(d, 'brim_width')
    const key = values.has('brim_type') ? 'brim_type' : 'brim_width'
    if (width !== undefined && width > 0) setNumber(d, 'brimWidth', 'brim_width', width)
    const on = type !== 'no_brim' && type !== 'auto_brim' && (width ?? 5) > 0
    const note = {
      auto_brim: 'Automatic brim is not available, so the brim is off. Turn it on for small or tall parts.',
      brim_ears: 'Brim ears are not available. A full brim is used.',
      painted: 'Painted brims are not available. A full brim is used.',
      inner_only: 'Inner-only brims are not available. An outer brim is used.',
    }[type]
    if (
      ![
        'auto_brim',
        'brim_ears',
        'painted',
        'outer_only',
        'inner_only',
        'outer_and_inner',
        'no_brim',
      ].includes(type)
    )
      d.unreadable.add('brim_type')
    else set(d, 'brim', key, on, note)
  }
}

const groups: [string, RegExp][] = [
  ['Speed and acceleration', /speed|accel|jerk/],
  [
    'Walls and surfaces',
    /wall|seam|perimeter|overhang|bridge|top_|bottom_|ironing|width|resolution|fuzzy|gap|slope|scarf|hole|polyhole|contour|elephant|xy_/,
  ],
  ['Infill', /infill|fill|lattice|skin|sparse|solid/],
  ['Supports and raft', /support|raft|tree/],
  ['Skirt and brim', /brim|skirt/],
  ['Cooling and flow', /flow|fan|cool|slow_down|ratio/],
  ['Multi-material', /prime|wipe|wiping|flush|filament|extruder|ooze|standby|tool/],
  ['Output and other', /./],
]
function grouped(keys: Iterable<string>): Group[] {
  const out = groups.map(([group]) => ({ group, keys: [] as string[] }))
  for (const key of keys) out[groups.findIndex(([, re]) => re.test(key))].keys.push(key)
  for (const g of out) g.keys.sort()
  return out.filter((g) => g.keys.length)
}

function show(field: Field, s: Settings, value: unknown) {
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  if (typeof value === 'string')
    return field === 'supportStyle'
      ? { grid: 'Grid', tree: 'Tree', organic: 'Organic' }[value]!
      : value[0].toUpperCase() + value.slice(1)
  if (typeof value !== 'number') return 'Auto'
  const unit = field.startsWith('expert.')
    ? expertLimits(s.nozzle)[field.slice(7) as 'lineWidth'].unit
    : baseLabels[field as keyof Base][1]
  return `${+value.toFixed(4)}${!unit ? '' : unit === '%' || unit === '°' ? unit : ' ' + unit}`
}
function current(field: Field, s: Settings) {
  if (field.startsWith('expert.')) {
    const key = field.slice(7) as keyof ExpertSettings
    return { ...expertDefaults(s), ...s.expert }[key]
  }
  const key = field as keyof Base
  const auto: Partial<Base> = {
    ...automatic(s),
    skirt: false,
    ironing: false,
    spiral: false,
    supportStyle: 'grid',
  }
  return s[key] ?? auto[key]
}

/** Names a preset can carry: OrcaSlicer allows longer ones than Zplane. */
export function importName(name: string) {
  const clean = name
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  try {
    return presetName(clean.length > 56 ? clean.slice(0, 55).trimEnd() + '…' : clean)
  } catch {
    return 'OrcaSlicer process'
  }
}

/**
 * Maps one upstream preset onto the current settings. Values the preset does not set, and everything
 * outside a process (printer, filament, temperatures, retraction, cooling), stay as they are.
 */
export function mapOrcaProcess(
  file: OrcaSource,
  s: Settings,
  parents?: Parents,
  siblings: readonly OrcaSource[] = [],
): OrcaImport {
  // Resolve `inherits`, first among presets from the same file, then the bundled library.
  const chain: Values[] = [file.values]
  let parent: string | undefined, missingParent: string | undefined
  let nozzles = file.nozzles
  const seen = new Set([file.name])
  for (let next = file.inherits, depth = 0; next && depth < 8; depth++) {
    const sibling = siblings.find((p) => p.name === next && !seen.has(p.name))
    const library = sibling ? undefined : parents?.settingsFor(next)
    if (!sibling && !library) {
      missingParent = next
      break
    }
    parent ??= next
    seen.add(next)
    if (!nozzles.length) nozzles = sibling ? sibling.nozzles : parents!.nozzlesFor(next)
    if (sibling) {
      chain.push(sibling.values)
      next = sibling.inherits
    } else {
      chain.push(library!)
      break
    }
  }
  const values = new Map<string, unknown>()
  for (const layer of chain.reverse()) for (const [k, v] of layer) values.set(k, v)
  // A preset stores what differs from OrcaSlicer's defaults, so a complete chain leaves the rest at those.
  // Without the parent the missing values are unknown, and the current settings stay instead.
  const implied = new Set<string>()
  if (!missingParent)
    for (const [k, v] of Object.entries(upstreamDefaults))
      if (!values.has(k)) {
        values.set(k, v)
        implied.add(k)
      }
  if (!nozzles.length) nozzles = nozzlesOf([file.name])
  const nozzle = nozzles.includes(s.nozzle)
    ? s.nozzle
    : (nozzles.find((n) => n >= 0.15 && n <= 1.2) ?? s.nozzle)

  const d: Draft = {
    base: {},
    expert: { ...s.expert },
    fields: new Map(),
    clamped: [],
    unreadable: new Set(),
    nozzle,
    values,
  }
  // Widths and the first layer height that only fit the old nozzle are dropped, as on a nozzle change.
  if (nozzle !== s.nozzle) for (const key of nozzleBound) delete d.expert[key]
  for (const [key, value] of values) if (Object.hasOwn(rules, key)) rules[key](d, key, value)
  supportsAndBrim(d)

  const next: Settings = { ...s, ...d.base, nozzle, expert: d.expert }
  // Overrides equal to their defaults are dropped, as the Expert Settings dialog does.
  const defaults = expertDefaults(next)
  for (const key of Object.keys(d.expert) as (keyof ExpertSettings)[])
    if (d.expert[key] === defaults[key]) delete d.expert[key]
  next.expert = Object.keys(d.expert).length ? d.expert : undefined

  const name = importName(file.name)
  const preset = makePreset(name, next)
  const changed: Change[] = [],
    unchanged: Change[] = []
  for (const [field, { key, note }] of d.fields) {
    const before = show(field, s, current(field, s))
    const after = show(field, next, current(field, next))
    ;(before === after && !note ? unchanged : changed).push({
      key,
      label: label(field),
      from: before,
      to: after,
      ...(note && { note }),
      ...(implied.has(key) && { implied: true }),
    })
  }
  // Most important first: the order of the rules, then the support and brim settings.
  const order = (c: Change) => (Object.keys(rules).indexOf(c.key) + 1 || 99) - (c.note ? 100 : 0)
  changed.sort((a, b) => order(a) - order(b))
  unchanged.sort((a, b) => order(a) - order(b))
  const own = new Set(file.values.keys())
  const used = new Set([...d.fields.values()].map((f) => f.key))
  const skip = (k: string) => envelope.has(k) || Object.hasOwn(rules, k)
  const ignored = [...values.keys()].filter((k) => !skip(k) && !used.has(k) && !d.unreadable.has(k))
  return {
    name,
    nozzle,
    parent,
    missingParent,
    changed,
    unchanged,
    clamped: d.clamped,
    ignored: grouped(ignored.filter((k) => own.has(k))),
    inherited: grouped(ignored.filter((k) => !own.has(k))),
    unreadable: [...d.unreadable].sort(),
    preset,
  }
}
