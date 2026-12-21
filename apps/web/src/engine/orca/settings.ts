// Zplane settings -> the three OrcaSlicer settings files of one job: machine, process and filament.
//
// Each file starts from a base (the vendor's own OrcaSlicer preset for this printer, process or filament,
// when the installed OrcaSlicer has one), and Zplane writes every value its screen shows on top, so what is
// sliced matches what is shown. Whatever neither sets keeps OrcaSlicer's default.
//
// OrcaSlicer fails quietly on most mistakes in these files, so the format matters (all checked by
// orca.cli.test.ts against the real program):
// - Every value is a string, vectors are arrays of strings. A JSON number or boolean is ignored.
// - An unknown key is ignored, and an enum value it does not know is replaced by another.
// - Each file needs "type" and "from", and must not have "inherits".
import type { OrcaBase, OrcaConfig } from '@zplane/bridge'
import { automatic, expertDefaults, type ExpertSettings } from '../processSettings'
import { filamentOf } from '../materials'
import { printerOf } from '../../printers'
import type { MotionLimits, Settings } from '../types'
import { builtInGcode, orcaGcode } from './gcode'

export interface OrcaFiles {
  machine: OrcaConfig
  process: OrcaConfig
  filament: OrcaConfig
  /** The start or end block holds values to fill in from the finished G-code, see `fillMarkers`. */
  markers: boolean
  /** Thumbnail sizes the vendor preset asks for, as Zplane writes them, such as '96x96,300x300'. */
  thumbnails?: string
  /** What Zplane wrote itself, without the base: each of these values must reach OrcaSlicer. */
  own: { machine: OrcaConfig; process: OrcaConfig; filament: OrcaConfig }
}

// ---- Value formats ----

/** Numbers as OrcaSlicer writes them: no exponent, at most four decimals. */
const num = (n: number) => String(Number(n.toFixed(4)))
/** A value per extruder. Zplane has one. */
const one = (n: number | string) => [typeof n === 'number' ? num(n) : n]
/** Machine limits hold a value for normal and for silent mode. */
const both = (n: number) => [num(n), num(n)]
const percent = (n: number) => num(n) + '%'
const flag = (on: boolean) => (on ? '1' : '0')

// Preset bookkeeping. OrcaSlicer rejects a settings file that inherits, and the names would only mislabel
// the job's own files.
const bookkeeping = [
  'type',
  'name',
  'from',
  'inherits',
  'inherits_group',
  'version',
  'setting_id',
  'instantiation',
  'is_custom_defined',
  'base_id',
  'user_id',
  'updated_time',
  'renamed_from',
  'filament_id',
  'print_settings_id',
  'printer_settings_id',
  'filament_settings_id',
  'compatible_printers',
  'compatible_printers_condition',
  'compatible_prints',
  'compatible_prints_condition',
  'different_settings_to_system',
]

/** A base preset's settings without its bookkeeping, and only values OrcaSlicer can read. */
function settingsOf(config: OrcaConfig | undefined): OrcaConfig {
  const out: OrcaConfig = {}
  if (!config) return out
  for (const [key, value] of Object.entries(config)) {
    if (bookkeeping.includes(key)) continue
    if (typeof value === 'string' || (Array.isArray(value) && value.every((v) => typeof v === 'string')))
      out[key] = value
  }
  return out
}

const text = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)
// OrcaSlicer's own test, Print.cpp: an uppercase G92 E0 on a line of its own.
const g92 = /^[ \t]*G92[ \t]*E(?:0(?:\.0*)?|\.0+)[ \t]*(?:;.*)?$/m

// ---- The tables ----

/** Bed, nozzle, firmware, retraction and the start and end blocks. */
function machineValues(s: Settings, base: OrcaConfig, expert: ExpertSettings) {
  const [width, depth, height] = s.bed
  const printer = printerOf(s)
  const retraction = s.retraction ?? automatic(s).retraction
  // Below this height a Z-hop cannot reach past the top of the build volume. A vendor limit that is
  // lower wins. OrcaSlicer reads 0 as no limit.
  const vendorLift = Number(text(base.retract_lift_below)) || Infinity
  const liftBelow = Math.max(0, Math.min(vendorLift, height - expert.zHop - s.layerHeight))
  // A vendor's Marlin variant is kept. Without one, plain Marlin: its M204 S also works on Marlin 2.
  const flavor =
    printer?.output === 'klipper'
      ? 'klipper'
      : ['marlin', 'marlin2'].includes(text(base.gcode_flavor) ?? '')
        ? text(base.gcode_flavor)!
        : 'marlin'
  // Relative extrusion needs G92 E0 at each layer change or OrcaSlicer refuses to slice. Vendor presets
  // put it in either block.
  const before = text(base.before_layer_change_gcode) ?? ''
  const after = text(base.layer_change_gcode) ?? ''
  return {
    printable_area: ['0x0', `${num(width)}x0`, `${num(width)}x${num(depth)}`, `0x${num(depth)}`],
    printable_height: num(height),
    nozzle_diameter: one(s.nozzle),
    gcode_flavor: flavor,
    retraction_length: one(retraction),
    retraction_speed: one(expert.retractSpeed),
    deretraction_speed: one(expert.retractSpeed),
    z_hop: one(expert.zHop),
    retract_lift_below: one(Number(liftBelow.toFixed(2))),
    retraction_minimum_travel: one(expert.minTravel),
    // Zplane's layer actions (pause, filament change) retract with relative E moves.
    use_relative_e_distances: '1',
    ...(!g92.test(before) &&
      !g92.test(after) && { layer_change_gcode: [after, 'G92 E0'].filter(Boolean).join('\n') }),
  }
}

/** The firmware limits a user printer carries, as OrcaSlicer's machine limits. */
function motionValues(m: MotionLimits): OrcaConfig {
  const out: OrcaConfig = {}
  const put = (keys: string[], n: number | undefined) => {
    if (n !== undefined) for (const key of keys) out[key] = both(n)
  }
  put(['machine_max_speed_x', 'machine_max_speed_y'], m.speedXY)
  put(['machine_max_speed_z'], m.speedZ)
  put(['machine_max_speed_e'], m.speedE)
  put(['machine_max_acceleration_x', 'machine_max_acceleration_y'], m.accelXY)
  put(['machine_max_acceleration_z'], m.accelZ)
  put(['machine_max_acceleration_e'], m.accelE)
  put(['machine_max_acceleration_extruding'], m.accelPrint)
  put(['machine_max_acceleration_travel'], m.accelTravel)
  put(['machine_max_acceleration_retracting'], m.accelRetract)
  put(['machine_max_jerk_x', 'machine_max_jerk_y'], m.jerkXY)
  put(['machine_max_jerk_z'], m.jerkZ)
  put(['machine_max_jerk_e'], m.jerkE)
  return out
}

/**
 * Without a vendor preset nothing says what this printer's firmware can take, so the job sends no limits or
 * accelerations of its own and the printer keeps its configured ones, as Zplane's website engine does. The
 * limits below only feed OrcaSlicer's time estimate: the website engine's model of 500 mm/s² for branded
 * Marlin printers and 1500 mm/s² otherwise, and 5 mm/s for Z.
 */
function unknownMachine(s: Settings): OrcaConfig {
  const printer = printerOf(s)
  const accel = printer?.brand && printer.output === 'marlin' ? 500 : 1500
  return {
    emit_machine_limits_to_gcode: '0',
    machine_max_acceleration_extruding: both(accel),
    machine_max_acceleration_travel: both(accel),
    machine_max_acceleration_x: both(accel),
    machine_max_acceleration_y: both(accel),
    machine_max_speed_z: both(5),
  }
}

/** Layers, walls, infill, speeds, supports, adhesion and ironing. */
function processValues(s: Settings, expert: ExpertSettings) {
  const auto = automatic(s)
  const style = s.supportStyle ?? 'grid'
  return {
    // Quality
    layer_height: num(s.layerHeight),
    initial_layer_print_height: num(expert.firstLayerHeight),
    line_width: num(expert.lineWidth),
    initial_layer_line_width: num(expert.firstLineWidth),
    outer_wall_line_width: num(expert.outerLineWidth),
    inner_wall_line_width: num(expert.innerLineWidth),
    top_surface_line_width: num(expert.topLineWidth),
    sparse_infill_line_width: num(expert.sparseLineWidth),
    internal_solid_infill_line_width: num(expert.solidLineWidth),
    support_line_width: num(expert.supportLineWidth),
    seam_position: expert.seam.toLowerCase(),
    seam_slope_type: expert.scarfSeam ? 'external' : 'none',
    // OrcaSlicer calls this "Scarf length".
    seam_slope_min_length: num(expert.scarfLength),
    // Walls
    wall_loops: num(s.walls),
    wall_sequence: expert.wallOrder === 'Outer first' ? 'outer wall/inner wall' : 'inner wall/outer wall',
    wall_generator: expert.wallGenerator.toLowerCase(),
    detect_thin_wall: flag(expert.thinWalls),
    only_one_wall_first_layer: flag(expert.oneWallFirstLayer),
    // Shells are counted in layers. A thickness would add layers the screen does not show.
    top_shell_layers: num(s.topLayers ?? auto.topLayers),
    bottom_shell_layers: num(s.bottomLayers ?? auto.bottomLayers),
    top_shell_thickness: '0',
    bottom_shell_thickness: '0',
    // Infill. OrcaSlicer orders infill itself, so "Shorten infill travel" has nothing to do here.
    sparse_infill_density: percent(s.infill),
    sparse_infill_pattern: s.pattern,
    infill_direction: num(expert.infillAngle),
    solid_infill_direction: num(expert.infillAngle),
    infill_wall_overlap: percent(expert.infillOverlap),
    // Speeds. The general speed is the inner wall speed, and every feature without its own follows it.
    outer_wall_speed: one(expert.outerWallSpeed),
    inner_wall_speed: one(expert.innerWallSpeed),
    sparse_infill_speed: one(expert.sparseSpeed),
    internal_solid_infill_speed: one(expert.solidSpeed),
    top_surface_speed: one(expert.solidSpeed),
    support_speed: one(expert.supportSpeed),
    support_interface_speed: one(expert.supportSpeed),
    gap_infill_speed: one(expert.gapFillSpeed),
    initial_layer_speed: one(expert.firstSpeed),
    initial_layer_infill_speed: one(expert.firstInfillSpeed),
    bridge_speed: one(expert.bridgeSpeed),
    travel_speed: one(s.travelSpeed ?? auto.travelSpeed),
    // Travel
    reduce_crossing_wall: flag(expert.avoidCrossing),
    reduce_infill_retraction: flag(expert.reduceInfillRetraction),
    // Extrusion. The filament's flow ratio multiplies this one, as on the website.
    print_flow_ratio: num(expert.flowRatio),
    bridge_flow: num(expert.bridgeFlow),
    // Supports. Zplane's light tree is OrcaSlicer's slim tree, its organic tree OrcaSlicer's organic one.
    enable_support: flag(s.supports),
    support_type: style === 'grid' ? 'normal(auto)' : 'tree(auto)',
    support_style: style === 'grid' ? 'grid' : style === 'tree' ? 'tree_slim' : 'organic',
    support_threshold_angle: num(s.supportAngle ?? auto.supportAngle),
    support_on_build_plate_only: flag(expert.buildPlateOnly),
    support_top_z_distance: num(expert.supportTopGap),
    support_interface_top_layers: num(expert.interfaceLayers),
    support_object_xy_distance: num(expert.supportXY),
    support_base_pattern_spacing: num(expert.supportSpacing),
    support_interface_spacing: num(expert.interfaceSpacing),
    // Adhesion
    brim_type: s.brim ? 'outer_only' : 'no_brim',
    brim_width: num(s.brim ? (s.brimWidth ?? auto.brimWidth) : 0),
    brim_object_gap: num(expert.brimGap),
    skirt_loops: num(s.skirt ? expert.skirtLoops : 0),
    skirt_distance: num(expert.skirtDistance),
    skirt_height: num(expert.skirtHeight),
    raft_layers: num(expert.raftLayers),
    // Ironing
    ironing_type: s.ironing ? 'top' : 'no ironing',
    ironing_spacing: num(expert.ironingSpacing),
    ironing_flow: percent(expert.ironingFlow),
    ironing_speed: num(expert.ironingSpeed),
    spiral_mode: flag(!!s.spiral),
  }
}

// OrcaSlicer refuses a vase unless these hold ("spiral mode params" error). It finishes the vase itself, so
// Zplane's own vase pass is not used. A raft is left out as on the website.
const vase = {
  wall_loops: '1',
  top_shell_layers: '0',
  sparse_infill_density: '0%',
  enable_support: '0',
  enforce_support_layers: '0',
  raft_layers: '0',
  ironing_type: 'no ironing',
}

/** Without a vendor process, no per-feature accelerations: the printer's own settings apply. */
const unknownProcess = {
  default_acceleration: ['0'],
  outer_wall_acceleration: ['0'],
  inner_wall_acceleration: ['0'],
  top_surface_acceleration: ['0'],
  initial_layer_acceleration: ['0'],
  travel_acceleration: ['0'],
}

// Bed temperature per plate type. OrcaSlicer heats for the plate the printer has, so all of them are set.
const plates = ['cool', 'textured_cool', 'eng', 'hot', 'textured', 'supertack']

/** Temperatures, cooling and the filament itself. */
function filamentValues(s: Settings, expert: ExpertSettings) {
  const f = filamentOf(s)
  const fan = s.fan ?? automatic(s).fan
  const bed = one(Math.round(s.bedTemp)),
    firstBed = one(Math.round(s.firstBedTemp ?? s.bedTemp))
  return {
    filament_type: one(s.material),
    ...(f.vendor && { filament_vendor: one(f.vendor) }),
    filament_diameter: one(f.diameter),
    filament_density: one(f.density),
    filament_max_volumetric_speed: one(f.maxFlow),
    filament_flow_ratio: one(f.flowRatio),
    nozzle_temperature: one(Math.round(s.nozzleTemp)),
    nozzle_temperature_initial_layer: one(Math.round(s.firstNozzleTemp ?? s.nozzleTemp)),
    ...Object.fromEntries(
      plates.flatMap((plate) => [
        [`${plate}_plate_temp`, bed],
        [`${plate}_plate_temp_initial_layer`, firstBed],
      ]),
    ),
    // One fan speed, as the screen shows: OrcaSlicer moves between these two by layer time.
    fan_min_speed: one(fan),
    fan_max_speed: one(fan),
    close_fan_the_first_x_layers: one(expert.fanOffLayers),
    full_fan_speed_layer: one(expert.fullFanLayer),
    slow_down_layer_time: one(expert.minLayerTime),
    slow_down_for_layer_cooling: one(flag(expert.minLayerTime > 0)),
    enable_pressure_advance: one(flag(expert.pressureAdvance > 0)),
    ...(expert.pressureAdvance > 0 && { pressure_advance: one(expert.pressureAdvance) }),
    // A filament preset can replace the printer's retraction and ironing. "nil" means it does not, so the
    // values written into the machine and process files above are the ones used.
    filament_retraction_length: ['nil'],
    filament_retraction_speed: ['nil'],
    filament_deretraction_speed: ['nil'],
    filament_retraction_minimum_travel: ['nil'],
    filament_z_hop: ['nil'],
    filament_ironing_flow: ['nil'],
    filament_ironing_spacing: ['nil'],
    filament_ironing_speed: ['nil'],
  }
}

/** Without a vendor filament, the screen's single fan speed holds on overhangs and bridges too. */
const unknownFilament = { enable_overhang_bridge_fan: ['0'] }

/** OrcaSlicer's "96x96/PNG, 300x300/PNG" as Zplane's "96x96,300x300", PNG sizes Zplane can write only. */
function thumbnailsOf(base: OrcaConfig) {
  const sizes = (text(base.thumbnails) ?? '')
    .split(',')
    .map((t) => /^\s*(\d{2,3})x(\d{2,3})(?:\/PNG)?\s*$/i.exec(t))
    .filter((m) => m && +m[1] >= 16 && +m[2] >= 16 && +m[1] <= 512 && +m[2] <= 512)
    .slice(0, 4)
    .map((m) => `${+m![1]}x${+m![2]}`)
  return sizes.length ? sizes.join(',') : undefined
}

/**
 * The three settings files for one job: OrcaSlicer's defaults, then `base`, then Zplane's values.
 * `parts` is the number of parts on the plate. Throws when the start or end G-code cannot be translated.
 */
export function orcaFiles(s: Settings, base: OrcaBase = {}, { parts = 1 } = {}): OrcaFiles {
  const expert = { ...expertDefaults(s), ...s.expert }
  const machineBase = settingsOf(base.machine?.config),
    processBase = settingsOf(base.process?.config),
    filamentBase = settingsOf(base.filament?.config)
  // A block from Zplane's editor is translated. Without one, the vendor's own block passes through, and
  // without a vendor preset Zplane's built-in block is used, as on the website.
  const block = (kind: 'start' | 'end') => {
    const own = s.machine?.[kind]
    const vendor = text(machineBase[`machine_${kind}_gcode`])
    if (own === undefined && vendor !== undefined && base.machine) return { gcode: vendor, markers: false }
    return orcaGcode(own ?? builtInGcode(s, kind), kind, s)
  }
  const start = block('start'),
    end = block('end')
  const motion = s.machine?.definition?.motion
  const own = {
    machine: {
      ...(!base.machine && unknownMachine(s)),
      ...machineValues(s, machineBase, expert),
      ...(motion && motionValues(motion)),
      machine_start_gcode: start.gcode,
      machine_end_gcode: end.gcode,
    } as OrcaConfig,
    process: {
      ...(!base.process && unknownProcess),
      ...processValues(s, expert),
      ...(s.spiral && vase),
      // A vase prints its parts one after another.
      ...(s.spiral && parts > 1 && { print_sequence: 'by object' }),
    } as OrcaConfig,
    filament: { ...(!base.filament && unknownFilament), ...filamentValues(s, expert) } as OrcaConfig,
  }
  const thumbnails = thumbnailsOf(machineBase)
  return {
    machine: {
      ...machineBase,
      ...own.machine,
      type: 'machine',
      from: 'User',
      name: s.printer || 'Zplane printer',
    },
    process: { ...processBase, ...own.process, type: 'process', from: 'User', name: 'Zplane process' },
    filament: { ...filamentBase, ...own.filament, type: 'filament', from: 'User', name: filamentOf(s).name },
    markers: start.markers || end.markers,
    ...(thumbnails && { thumbnails }),
    own,
  }
}
