import { automatic, expertDefaults } from './processSettings'
import { filamentDiameter, properties } from './materials'
import { printerOf } from '../printers'
import { expandGcode, type GcodeContext } from './machine'
import { validate } from './validate'
import { createSlicer, type SliceLayer } from 'three-slicer'
import type { Layer, Settings, SliceResult } from './types'

// The WASM kernel takes binary STL with XY relative to the *center* of the bed.
// Preserve all placements and part-to-part offsets, even on rectangular plates.
function toStl(points: Float32Array, [width, depth, height]: Settings['bed']) {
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

function parameters(s: Settings, maxZ: number) {
  const material = properties(s.material)
  const expert = { ...expertDefaults(s), ...s.expert }
  const auto = automatic(s)
  const [bed_width, bed_depth, bed_height] = s.bed
  const printer = printerOf(s)
  const accel = printer?.brand && printer.output === 'marlin' ? 500 : 1500
  return {
    bed_width,
    bed_depth,
    bed_height,
    auto_center: false,
    nozzle_diameter: s.nozzle,
    line_width: expert.lineWidth,
    seam_position: expert.seam.toLowerCase(),
    wall_sequence: expert.wallOrder === 'Outer first' ? 'outer wall/inner wall' : 'inner wall/outer wall',
    infill_angle: expert.infillAngle,
    layer_height: s.layerHeight,
    first_layer_height: s.layerHeight,
    wall_loops: s.walls,
    top_shell_layers: s.topLayers ?? auto.topLayers,
    bottom_shell_layers: s.bottomLayers ?? auto.bottomLayers,
    infill_density: s.infill / 100,
    sparse_infill_pattern: s.pattern,
    print_speed: s.speed,
    first_layer_speed: expert.firstSpeed,
    bridge_speed: expert.bridgeSpeed,
    travel_speed: s.travelSpeed ?? auto.travelSpeed,
    machine_accel_print: accel,
    machine_accel_travel: accel,
    machine_max_accel_xy: accel,
    machine_max_speed_z: 5,
    nozzle_temp: Math.round(s.nozzleTemp),
    bed_temp: Math.round(s.bedTemp),
    fan_speed: s.fan ?? auto.fan,
    retract_length: s.retraction ?? auto.retraction,
    retract_speed: expert.retractSpeed,
    z_hop: maxZ + s.layerHeight + expert.zHop <= bed_height ? expert.zHop : 0,
    filament_diameter: filamentDiameter,
    filament_max_volumetric_speed: [material.flow],
    brim_width: s.brim ? (s.brimWidth ?? auto.brimWidth) : 0,
    skirt_loops: s.skirt ? expert.skirtLoops : 0,
    skirt_distance: expert.skirtDistance,
    enable_support: s.supports,
    support_style: s.supportStyle === 'tree' ? 'tree_lite' : 'grid',
    support_threshold_angle: s.supportAngle ?? auto.supportAngle,
    ironing_type: s.ironing ? 'top' : 'none',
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
    nozzle_temperature: Math.round(s.nozzleTemp),
    bed_temperature: Math.round(s.bedTemp),
    bed_x: s.bed[0],
    bed_y: s.bed[1],
    bed_z: s.bed[2],
    nozzle_diameter: s.nozzle,
    layer_height: s.layerHeight,
    first_layer_height: s.layerHeight,
    material: s.material,
    filament_diameter: filamentDiameter,
    retraction: s.retraction ?? automatic(s).retraction,
    start_x: approach ? Number(approach[1]) : undefined,
    start_y: approach ? Number(approach[2]) : undefined,
    park_z: Math.min(s.bed[2], z + 5),
    max_layer_z: z,
    layer_count: layers.length,
    initial_extruder: 0,
    ...(min[0] <= max[0] && { first_layer_print_min: min, first_layer_print_max: max }),
  }
}

// Replace the kernel's reference preamble (which deliberately skips homing)
// and finish above the last layer without exceeding the selected build height.
function preparePrint(chunks: string[], s: Settings, layers: Layer[], seconds: number, meters: number) {
  const start = chunks[0].indexOf('; LAYER 0 ')
  const last = chunks.length - 1
  const end = chunks[last].lastIndexOf('; end')
  if (start < 0 || end < 0) throw new Error('No complete printable toolpath was produced.')
  const nozzle = Math.round(s.nozzleTemp),
    bed = Math.round(s.bedTemp)
  const klipper = printerOf(s)?.output === 'klipper'
  const first = chunks[0].slice(start)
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
  const slicer = await createSlicer()
  const layers: Layer[] = [],
    chunks: string[] = []
  let lastProgress = 0,
    totalSegments = 0
  try {
    const result = slicer.slice(stl, parameters(settings, maxZ), {
      onProgress(done, total) {
        const percent = Math.floor(5 + (92 * done) / total)
        if (percent > lastProgress) report((lastProgress = percent) / 100)
      },
      onLayer(layer) {
        // The final callback contains the footer only.
        // The kernel uses XY travel feed even for vertical moves. Set a
        // separate 5 mm/s ceiling on pure Z moves for lead-screw machines.
        if (exportCode) chunks.push(layer.gcode.replace(/^(G1 Z[\d.]+) F[\d.]+$/gm, '$1 F300'))
        if (layer.idx < 0 || !layer.paths.length) return
        totalSegments += layer.paths.length / 8
        if (totalSegments > 5_000_000)
          throw new Error('Too many moves for this preview. Increase the layer height or reduce infill.')
        if (!estimatesOnly) layers.push(preview(layer, settings.bed))
      },
    })
    if (result.error) throw new Error(result.error)
    const { stats } = result
    if (stats.over_bed || stats.over_bed_model) {
      throw new Error(
        'Toolpaths exceed the build volume. Move the part inward, reduce its size or disable the brim.',
      )
    }
    if (!totalSegments || !(stats.filament_mm > 0) || !(stats.time_estimate > 0)) {
      throw new Error('No printable layers found. Check the mesh and layer height.')
    }
    const meters = stats.filament_mm / 1000
    const grams = meters * Math.PI * (filamentDiameter / 2) ** 2 * properties(settings.material).density
    const seconds = Math.round(stats.time_estimate)
    const gcode = exportCode ? preparePrint(chunks, settings, layers, seconds, meters) : ''
    report(1)
    return {
      gcode,
      layers,
      seconds,
      grams,
      meters,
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
