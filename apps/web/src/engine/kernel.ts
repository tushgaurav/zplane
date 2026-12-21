import { automatic, expertDefaults, nozzleBound } from './processSettings'
import { filamentOf } from './materials'
import { printerOf } from '../printers'
import { expandGcode, type GcodeContext } from './machine'
import { validate } from './validate'
import { finishVase } from './vase'
import { chainFills, chainStats, savedSeconds } from './chain'
import { measureLayer, type Cursor } from './insights'
import { Planner, kernelLimits } from './motion'
import { createSlicer, type SliceLayer } from 'three-slicer'
import type { Layer, Settings, SliceResult } from './types'

// The WASM kernel takes binary STL with XY relative to the *center* of the bed.
// Preserve all placements and part-to-part offsets, even on rectangular plates.
export function toStl(points: Float32Array, [width, depth, height]: Settings['bed']) {
  const count = points.length / 9
  if (!Number.isInteger(count) || !count) throw new Error('Add a mesh before slicing.')
  if (count > 2_000_000) throw new Error('Simplify the plate to fewer than 2 million triangles.')
  const data = new DataView(new ArrayBuffer(84 + count * 50))
  data.setUint32(80, count, true)
  let minZ = Infinity,
    maxZ = -Infinity
  for (let i = 0, offset = 96; i < points.length; i += 3) {
    const x = points[i],
      y = points[i + 1],
      z = points[i + 2]
    if (!Number.isFinite(x + y + z)) throw new Error('The mesh has invalid coordinates.')
    if (
      x < -0.001 ||
      y < -0.001 ||
      x > width + 0.001 ||
      y > depth + 0.001 ||
      z < -0.001 ||
      z > height + 0.001
    ) {
      throw new Error('Move or scale the model to fit the build volume.')
    }
    minZ = Math.min(z, minZ)
    maxZ = Math.max(z, maxZ)
    data.setFloat32(offset, x - width / 2, true)
    data.setFloat32(offset + 4, y - depth / 2, true)
    data.setFloat32(offset + 8, z, true)
    offset += i % 9 === 6 ? 26 : 12
  }
  if (minZ > 0.001) throw new Error('Place the model on the bed before slicing.')
  return { stl: data.buffer, maxZ }
}

// Whether the fills of each layer are put in a shorter order, see chain.ts. A vase has none.
const chained = (s: Settings) => (s.expert?.orderInfill ?? true) && !s.spiral

export function parameters(s: Settings, maxZ: number) {
  const material = filamentOf(s)
  const expert = { ...expertDefaults(s), ...s.expert }
  const auto = automatic(s)
  const [bed_width, bed_depth, bed_height] = s.bed
  const printer = printerOf(s)
  const accel = printer?.brand && printer.output === 'marlin' ? 500 : 1500
  // A user printer may carry its firmware limits. Unset values keep the defaults above.
  const motion = s.machine?.definition?.motion ?? {}
  // Feature widths left unset follow line_width inside the kernel.
  const width = (key: (typeof nozzleBound)[number]) => s.expert?.[key] ?? 0
  // Unset, these follow the outer wall and first layer speeds inside the kernel, so they are only sent when set.
  const { gapFillSpeed, firstInfillSpeed } = s.expert ?? {}
  return {
    bed_width,
    bed_depth,
    bed_height,
    auto_center: false,
    nozzle_diameter: s.nozzle,
    line_width: expert.lineWidth,
    initial_layer_line_width: width('firstLineWidth'),
    outer_wall_line_width: width('outerLineWidth'),
    inner_wall_line_width: width('innerLineWidth'),
    top_surface_line_width: width('topLineWidth'),
    sparse_infill_line_width: width('sparseLineWidth'),
    internal_solid_infill_line_width: width('solidLineWidth'),
    support_line_width: width('supportLineWidth'),
    seam_position: expert.seam.toLowerCase(),
    seam_slope_type: expert.scarfSeam ? 'external' : 'none',
    scarf_length: expert.scarfLength,
    wall_sequence: expert.wallOrder === 'Outer first' ? 'outer wall/inner wall' : 'inner wall/outer wall',
    wall_generator: expert.wallGenerator.toLowerCase(),
    detect_thin_wall: expert.thinWalls,
    only_one_wall_first_layer: expert.oneWallFirstLayer,
    spiral_mode: !!s.spiral,
    infill_angle: expert.infillAngle,
    infill_wall_overlap: expert.infillOverlap,
    layer_height: s.layerHeight,
    first_layer_height: expert.firstLayerHeight,
    wall_loops: s.walls,
    top_shell_layers: s.topLayers ?? auto.topLayers,
    bottom_shell_layers: s.bottomLayers ?? auto.bottomLayers,
    infill_density: s.infill / 100,
    sparse_infill_pattern: s.pattern,
    // print_speed is the outer wall speed. Every other feature is pinned to the general speed.
    print_speed: expert.outerWallSpeed,
    inner_wall_speed: expert.innerWallSpeed,
    sparse_infill_speed: expert.sparseSpeed,
    internal_solid_infill_speed: expert.solidSpeed,
    support_speed: expert.supportSpeed,
    ...(gapFillSpeed !== undefined && { gap_infill_speed: [gapFillSpeed] }),
    ...(firstInfillSpeed !== undefined && { initial_layer_infill_speed: firstInfillSpeed }),
    first_layer_speed: expert.firstSpeed,
    bridge_speed: expert.bridgeSpeed,
    travel_speed: s.travelSpeed ?? auto.travelSpeed,
    machine_accel_print: motion.accelPrint ?? accel,
    machine_accel_travel: motion.accelTravel ?? accel,
    machine_max_accel_xy: motion.accelXY ?? accel,
    machine_max_speed_z: motion.speedZ ?? 5,
    ...(motion.speedXY && { machine_max_speed_xy: motion.speedXY }),
    ...(motion.speedE && { machine_max_speed_e: motion.speedE }),
    ...(motion.accelZ && { machine_max_accel_z: motion.accelZ }),
    ...(motion.accelE && { machine_max_accel_e: motion.accelE }),
    ...(motion.accelRetract && { machine_accel_retract: motion.accelRetract }),
    ...(motion.jerkXY !== undefined && { machine_jerk_xy: motion.jerkXY }),
    ...(motion.jerkZ !== undefined && { machine_jerk_z: motion.jerkZ }),
    ...(motion.jerkE !== undefined && { machine_jerk_e: motion.jerkE }),
    nozzle_temp: Math.round(s.nozzleTemp),
    bed_temp: Math.round(s.bedTemp),
    first_layer_nozzle_temp: s.firstNozzleTemp === undefined ? -1 : Math.round(s.firstNozzleTemp),
    first_layer_bed_temp: s.firstBedTemp === undefined ? -1 : Math.round(s.firstBedTemp),
    fan_speed: s.fan ?? auto.fan,
    close_fan_the_first_x_layers: expert.fanOffLayers,
    full_fan_speed_layer: expert.fullFanLayer,
    slow_down_layer_time: expert.minLayerTime,
    // The filament and process flow ratios multiply, as in OrcaSlicer.
    print_flow_ratio: expert.flowRatio,
    flow_ratio: material.flowRatio,
    bridge_flow: expert.bridgeFlow,
    enable_pressure_advance: expert.pressureAdvance > 0,
    pressure_advance: expert.pressureAdvance || 0.02,
    retract_length: s.retraction ?? auto.retraction,
    retract_speed: expert.retractSpeed,
    retraction_minimum_travel: expert.minTravel,
    reduce_crossing_wall: expert.avoidCrossing,
    // With fills reordered, that pass decides this itself: the kernel's rule lets travel cross holes.
    reduce_infill_retraction: expert.reduceInfillRetraction && !chained(s),
    z_hop: maxZ + s.layerHeight + expert.zHop <= bed_height ? expert.zHop : 0,
    filament_diameter: material.diameter,
    filament_max_volumetric_speed: [material.maxFlow],
    brim_width: s.brim ? (s.brimWidth ?? auto.brimWidth) : 0,
    brim_object_gap: expert.brimGap,
    skirt_loops: s.skirt ? expert.skirtLoops : 0,
    skirt_distance: expert.skirtDistance,
    skirt_height: expert.skirtHeight,
    // Vase mode has no raft: the floor comes from a second pass that would not match it.
    raft_layers: s.spiral ? 0 : expert.raftLayers,
    enable_support: s.supports,
    support_style: s.supportStyle === 'organic' ? 'tree' : s.supportStyle === 'tree' ? 'tree_lite' : 'grid',
    support_threshold_angle: s.supportAngle ?? auto.supportAngle,
    support_on_build_plate_only: expert.buildPlateOnly,
    support_top_z_distance: expert.supportTopGap,
    support_interface_top_layers: expert.interfaceLayers,
    support_xy_distance: expert.supportXY,
    support_base_pattern_spacing: expert.supportSpacing,
    support_interface_spacing: expert.interfaceSpacing,
    support_density: expert.treeDensity / 100,
    ironing_type: s.ironing ? 'top' : 'none',
    ironing_spacing: expert.ironingSpacing,
    ironing_flow: expert.ironingFlow,
    ironing_speed: expert.ironingSpeed,
    gcode_flavor: printer?.output === 'klipper' ? 'klipper' : 'marlin',
    gcode_role_tags: true,
    use_relative_e_distances: true,
  }
}

// Upstream emits travel, wall, sparse, solid, adhesion, support, raft, gap,
// thin wall, bridge, ironing and prime. Use a stable, smaller set in the UI.
const roles = [0, 1, 3, 4, 6, 5, 6, 4, 1, 4, 4, 6]
function preview({ paths, z, widths }: SliceLayer, [width, depth]: Settings['bed']): Layer {
  const segments = new Float32Array((paths.length / 8) * 5)
  for (let i = 0, j = 0; i < paths.length; i += 8, j += 5) {
    segments[j] = paths[i] + width / 2
    segments[j + 1] = paths[i + 1] + depth / 2
    segments[j + 2] = paths[i + 4] + width / 2
    segments[j + 3] = paths[i + 5] + depth / 2
    segments[j + 4] = roles[paths[i + 3] & 15] ?? 1
  }
  return { z: Number(z.toFixed(4)), segments, widths: widths.slice() }
}

function gcodeContext(s: Settings, layers: Layer[], first: string): GcodeContext {
  const approach = /^G0 X([\d.]+) Y([\d.]+) /m.exec(first)
  const min: [number, number] = [Infinity, Infinity],
    max: [number, number] = [-Infinity, -Infinity]
  const { segments } = layers[0]
  for (let i = 0; i < segments.length; i += 5) {
    if (!segments[i + 4]) continue
    for (const k of [0, 2]) {
      for (const axis of [0, 1]) {
        min[axis] = Math.min(min[axis], segments[i + k + axis])
        max[axis] = Math.max(max[axis], segments[i + k + axis])
      }
    }
  }
  const z = layers.at(-1)!.z
  return {
    // The start block heats for the first layer. The kernel switches to the regular values at layer 1.
    nozzle_temperature: Math.round(s.firstNozzleTemp ?? s.nozzleTemp),
    bed_temperature: Math.round(s.firstBedTemp ?? s.bedTemp),
    bed_x: s.bed[0],
    bed_y: s.bed[1],
    bed_z: s.bed[2],
    nozzle_diameter: s.nozzle,
    layer_height: s.layerHeight,
    first_layer_height: s.expert?.firstLayerHeight ?? s.layerHeight,
    material: s.material,
    filament_diameter: filamentOf(s).diameter,
    retraction: s.retraction ?? automatic(s).retraction,
    start_x: approach ? Number(approach[1]) : undefined,
    start_y: approach ? Number(approach[2]) : undefined,
    park_z: Math.min(s.bed[2], z + 5),
    max_layer_z: z,
    layer_count: layers.length,
    initial_extruder: 0,
    printer_preset: s.printer,
    ...(min[0] <= max[0] && { first_layer_print_min: min, first_layer_print_max: max }),
  }
}

// Replace the kernel's reference preamble (which deliberately skips homing)
// and finish above the last layer without exceeding the selected build height.
function preparePrint(chunks: string[], s: Settings, layers: Layer[], seconds: number, meters: number) {
  // A raft comes before layer 0 and has its own markers.
  const start = chunks[0].search(/^; (?:raft|LAYER) 0 /m)
  const last = chunks.length - 1
  const end = chunks[last].lastIndexOf('; end')
  if (start < 0 || end < 0) throw new Error('No complete printable toolpath was produced.')
  // Heat to the first layer temperatures. The kernel switches to the regular ones at layer 1.
  const nozzle = Math.round(s.firstNozzleTemp ?? s.nozzleTemp),
    bed = Math.round(s.firstBedTemp ?? s.bedTemp)
  const klipper = printerOf(s)?.output === 'klipper'
  const first = chunks[0].slice(start)
  // M900 for Marlin, SET_PRESSURE_ADVANCE for Klipper. The kernel puts it in the preamble replaced here.
  const advance = chunks[0].slice(0, start).match(/^(?:M900|SET_PRESSURE_ADVANCE) .*$/gm) ?? []
  const approach = /^G0 (X[\d.]+ Y[\d.]+) /m.exec(first)
  const parkZ = Math.min(s.bed[2], layers.at(-1)!.z + 5).toFixed(3)
  const custom = s.machine ?? {}
  const context =
    custom.start !== undefined || custom.end !== undefined ? gcodeContext(s, layers, first) : undefined
  const label = (value: string) => value.replace(/[^a-zA-Z0-9 +._-]/g, '').slice(0, 80)
  chunks[0] = [
    '; Generated by Zplane with three-slicer',
    klipper ? ';FLAVOR:Klipper' : ';FLAVOR:Marlin',
    `;TIME:${seconds}`,
    `;Filament used: ${meters.toFixed(4)}m`,
    `;Layer height: ${s.layerHeight}`,
    `;LAYER_COUNT:${layers.length}`,
    `; ${label(s.printer || 'Marlin')} | ${s.nozzle} mm | ${label(s.material)} | ${s.layerHeight} mm layers`,
    ...chunks[0]
      .slice(0, start)
      .split('\n')
      .filter((line) => line.startsWith('; ') && !line.includes('no G28')),
    // Ends the summary. Thumbnails go here at export, ahead of the start G-code and its label.
    '',
    ...(custom.start !== undefined
      ? // The toolpaths need absolute XY and relative E whatever the custom block did.
        [
          '; Custom start G-code',
          expandGcode(custom.start, context!, 'Start G-code'),
          '; Zplane: absolute XY, relative extrusion',
          'G90',
          'M83',
        ]
      : klipper
        ? [
            `START_PRINT EXTRUDER_TEMP=${nozzle} BED_TEMP=${bed}`,
            'G90',
            'M83',
            'G1 Z3 F300',
            ...(approach ? [`G0 ${approach[1]} F3000`] : []),
          ]
        : [
            'G21',
            'G90',
            'M83',
            'M107',
            `M140 S${bed}`,
            'M104 S150',
            ...(bed ? [`M190 S${bed}`] : []),
            'G28',
            'G1 Z5 F300',
            ...(approach ? [`G0 ${approach[1]} F3000`] : []),
            `M109 S${nozzle}`,
          ]),
    ...advance,
    'G92 E0',
    first,
  ].join('\n')
  chunks[last] = [
    chunks[last].slice(0, end),
    '; end',
    ...(custom.end !== undefined
      ? [expandGcode(custom.end, context!, 'End G-code')]
      : klipper
        ? ['END_PRINT']
        : [
            ...(s.retraction === 0 ? [] : ['G1 E-0.8 F1500']),
            `G1 Z${parkZ} F300`,
            'M104 S0',
            'M140 S0',
            'M107',
            'M400',
            'M84',
          ]),
    '',
  ].join('\n')
  return chunks.join('')
}

/** Seconds for each chunk of G-code, timed in order with the kernel's machine limits. */
function chunkSeconds(chunks: string[], limits: object) {
  const planner = new Planner(kernelLimits(limits as Record<string, number>))
  const cursor: Cursor = { x: 0, y: 0, z: 0, f: 0 }
  const empty = new Float32Array(0)
  return chunks.map((gcode) =>
    measureLayer(gcode, empty, planner, cursor, 1).roleTime.reduce((a, t) => a + t, 0),
  )
}

// The kernel's per-layer times do not line up with its layers one to one, and its
// per-role split is empty, so time every move with the same machine limits and
// scale the model to the kernel's total. The scale stays within a few percent.
function attachMotion(
  chunks: { gcode: string; layer?: Layer }[],
  limits: object,
  total: number,
  diameter: number,
) {
  const planner = new Planner(kernelLimits(limits as Record<string, number>))
  const cursor: Cursor = { x: 0, y: 0, z: 0, f: 0 }
  const section = Math.PI * (diameter / 2) ** 2
  const empty = new Float32Array(0)
  let modeled = 0,
    unmatched = 0
  const measured = chunks.map(({ gcode, layer }) => {
    const motion = measureLayer(gcode, layer?.segments ?? empty, planner, cursor, section)
    modeled += motion.roleTime.reduce((sum, t) => sum + t, 0)
    return { motion, layer }
  })
  const scale = modeled > 0 && total > 0 ? total / modeled : 1
  // Startup and the footer belong to the nearest layer so the layer times add up to the total.
  let carry = new Float32Array(8)
  let last: Layer | undefined
  for (const { motion, layer } of measured) {
    if (!layer) {
      motion.roleTime.forEach((t, i) => ((last?.roleTime ?? carry)[i] += t * scale))
      continue
    }
    const roleTime = motion.roleTime.map((t, i) => t * scale + carry[i])
    carry = new Float32Array(8)
    layer.speeds = motion.speeds
    layer.flows = motion.flows
    layer.roleFilament = motion.roleFilament
    layer.roleTime = roleTime
    unmatched += motion.unmatched
    last = layer
  }
  for (const { layer } of measured) if (layer) layer.seconds = layer.roleTime!.reduce((sum, t) => sum + t, 0)
  return { modeled, unmatched }
}

/** Rewrites the kernel's layer changes, one chunk at a time and in order. The kernel moves Z
 * at the XY travel feed, so cap pure Z moves at `zFeed`. It also does not count that feed as
 * the current one, and can start the next layer's first wall without a feed of its own when
 * no travel comes first. That wall would print at the Z feed, so give it the feed the kernel
 * meant, which is the one it timed. */
export function zMoves(zFeed: number) {
  let feed: string | undefined,
    after = false
  return (text: string) =>
    text.replace(/^G[01] [^\n;]*/gm, (line) => {
      if (/^G1 Z[\d.]+ F[\d.]+$/.test(line)) {
        after = true
        return line.replace(/F[\d.]+$/, 'F' + zFeed)
      }
      const f = / F([\d.]+)/.exec(line)
      if (f) feed = f[1]
      else if (after && feed && / [XYE]/.test(line)) line += ' F' + feed
      after = false
      return line
    })
}

export async function runSlice(
  points: Float32Array,
  settings: Settings,
  report = (_progress: number) => {},
  estimatesOnly = false,
): Promise<SliceResult> {
  validate(settings)
  report(0.01)
  const { stl, maxZ } = toStl(points, settings.bed)
  if (maxZ < settings.layerHeight / 2) throw new Error('The model is too thin for this layer height.')
  if (maxZ / settings.layerHeight > 5000)
    throw new Error('Choose a taller layer height to stay below 5,000 layers.')
  // A1 profiles use the local toolpaths for preview only. Bambu Studio handles machine routines.
  const exportCode = !estimatesOnly && printerOf(settings)?.output !== '3mf'
  const zFeed = Math.round(Math.min(settings.machine?.definition?.motion?.speedZ ?? 5, 50) * 60)
  const slicer = await createSlicer()
  const layers: Layer[] = [],
    chunks: string[] = []
  // Vase mode needs the toolpath text for its floor and estimates even when no file is written.
  const keepCode = exportCode || !!settings.spiral
  const code = zMoves(zFeed)
  const params = parameters(settings, maxZ)
  // The kernel prints the lines of a fill in one direction with a travel back before each.
  // Reorder them, unless this is switched off or it is a vase, which has no fills.
  const chain = chained(settings) ? chainStats() : undefined
  const chainOptions = {
    center: [settings.bed[0] / 2, settings.bed[1] / 2] as [number, number],
    minTravel: params.retraction_minimum_travel,
    inside: settings.expert?.reduceInfillRetraction ?? expertDefaults(settings).reduceInfillRetraction,
    travelSpeed: params.travel_speed,
    accel: Math.min(params.machine_accel_travel, params.machine_max_accel_xy),
    jerk: params.machine_jerk_xy ?? 9,
    retract: (2 * params.retract_length) / params.retract_speed + (params.z_hop ? 0.2 : 0),
    minLayerTime: params.slow_down_layer_time,
  }
  let lastProgress = 0,
    totalSegments = 0,
    passes = settings.spiral ? 2 : 1,
    pass = 0
  const onProgress = (done: number, total: number) => {
    const percent = Math.floor(5 + (92 * (pass + done / total)) / passes)
    if (percent > lastProgress) report((lastProgress = percent) / 100)
  }
  const outside =
    'Toolpaths exceed the build volume. Move the part inward, reduce its size or disable the brim.'
  // Timing needs the limits the kernel applied, which arrive with the stats. Keep each
  // layer's G-code until then and time it afterwards.
  let timing: { gcode: string; layer?: Layer }[] = []
  try {
    const result = slicer.slice(stl, params, {
      onProgress,
      onLayer(layer) {
        // The final callback contains the footer only.
        const moves = layer.idx >= 0 && layer.paths.length > 0
        // This also puts the layer's path records in the new order, for the preview.
        const text = code(chain && moves ? chainFills(layer, chainOptions, chain) : layer.gcode)
        if (keepCode) chunks.push(text)
        const timed = !estimatesOnly && timing[timing.push({ gcode: text }) - 1]
        if (!moves) return
        totalSegments += layer.paths.length / 8
        if (totalSegments > 5_000_000)
          throw new Error('Too many moves for this preview. Increase the layer height or reduce infill.')
        if (timed) layers.push((timed.layer = preview(layer, settings.bed)))
      },
    })
    if (result.error) throw new Error(result.error)
    const { stats } = result
    if (stats.over_bed || stats.over_bed_model) throw new Error(outside)
    if (!totalSegments || !(stats.filament_mm > 0) || !(stats.time_estimate > 0)) {
      throw new Error('No printable layers found. Check the mesh and layer height.')
    }
    let filament = stats.filament_mm,
      time = stats.time_estimate - (chain ? savedSeconds(chain, chain, stats, params.z_hop) : 0)
    if (settings.spiral) {
      // The kernel's spiral starts on the bare bed. Print the floor as the first
      // layers of a regular one-wall pass, which also brings the skirt and brim.
      const floor: string[] = [],
        floorLayers: Layer[] = []
      const count = Math.min(params.bottom_shell_layers, stats.model_layers)
      pass = 1
      if (count > 0) {
        const baseCode = zMoves(zFeed)
        const base = slicer.slice(
          stl,
          {
            ...params,
            spiral_mode: false,
            wall_loops: 1,
            infill_density: 0,
            top_shell_layers: 0,
            enable_support: false,
            ironing_type: 'none',
          },
          {
            onProgress,
            onLayer(layer) {
              const text = baseCode(layer.gcode)
              if (layer.idx < 0 || layer.idx >= count || !layer.paths.length) return
              floor.push(text)
              if (!estimatesOnly) floorLayers.push(preview(layer, settings.bed))
            },
          },
        )
        if (base.error) throw new Error(base.error)
        if (base.stats.over_bed || base.stats.over_bed_model) throw new Error(outside)
      }
      const vase = finishVase(chunks, floor, {
        height: settings.layerHeight,
        retract: params.retract_length,
        retractFeed: params.retract_speed * 60,
        travelFeed: params.travel_speed * 60,
        zFeed,
        hop: params.z_hop,
      })
      chunks.splice(0, chunks.length, ...vase.chunks)
      layers.splice(0, floorLayers.length, ...floorLayers)
      // The floor replaces the first spiral layers one for one, as in the layer list.
      timing = chunks.map((gcode, i) => ({ gcode, layer: layers[i] }))
      filament = vase.filament
      // The kernel's spiral estimate runs well short of the wall speed the file prints at, and
      // its per-layer times do not line up with the floor's layers. Time the finished file
      // with the same motion model the preview uses, which follows the kernel's planner.
      time = chunkSeconds(chunks, stats.machine_limits).reduce((sum, t) => sum + t, 0)
    }
    const meters = filament / 1000
    const { diameter, density } = filamentOf(settings)
    const grams = meters * Math.PI * (diameter / 2) ** 2 * density
    const seconds = Math.round(time)
    const gcode = exportCode ? preparePrint(chunks, settings, layers, seconds, meters) : ''
    const motion = estimatesOnly ? undefined : attachMotion(timing, stats.machine_limits, time, diameter)
    report(1)
    return {
      gcode,
      layers,
      seconds,
      grams,
      meters,
      ...(motion && { modelSeconds: motion.modeled }),
      warnings: (result.warnings ?? []).map((reason) =>
        reason === 'sparse_infill_pattern_unsupported'
          ? 'This infill pattern was unavailable. Rectilinear infill was used.'
          : reason,
      ),
    }
  } finally {
    slicer.dispose()
  }
}
