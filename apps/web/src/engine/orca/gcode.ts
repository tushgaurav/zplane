// Start and end G-code written in Zplane's editor, translated for OrcaSlicer's template language.
//
// A vendor block from an OrcaSlicer preset is already in that language and goes through untouched. A block
// from Zplane's editor uses Zplane's placeholders, which OrcaSlicer cannot expand: values known before
// slicing are written in as numbers, values OrcaSlicer knows are written as its own expressions, and the
// few only the finished file knows (the first move of layer 1, the top layer in a start block) are left as
// markers that `fillMarkers` replaces after slicing. Nothing unexpanded can reach a printer: a block that
// cannot be translated fails the slice, and a marker that cannot be filled fails it too.
import { automatic } from '../processSettings'
import { defaultGcode, format, isExtruderIndex, mapPlaceholders, pairs, type GcodeContext } from '../machine'
import { filamentOf } from '../materials'
import { printerOf } from '../../printers'
import type { Settings } from '../types'

/** Values only the finished G-code knows. The text passes through OrcaSlicer untouched. */
export const markers = {
  start_x: '@ZPLANE_START_X@',
  start_y: '@ZPLANE_START_Y@',
  max_layer_z: '@ZPLANE_MAX_LAYER_Z@',
  park_z: '@ZPLANE_PARK_Z@',
} as const
type Marked = keyof typeof markers

/** The plate values that are known before slicing, as `expandGcode` would write them. */
function known(s: Settings): Partial<GcodeContext> {
  return {
    // The start block heats for the first layer, as on the website.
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
    initial_extruder: 0,
    printer_preset: s.printer,
    print_bed_min: [0, 0],
    print_bed_max: [s.bed[0], s.bed[1]],
    print_bed_size: [s.bed[0], s.bed[1]],
    chamber_temperature: 0,
  }
}

// OrcaSlicer reads `[` as the start of a placeholder and stops with "Expecting a legacy variable expansion
// format" when the name after it is not one, as in Klipper's `POLYGON=[[1,2]]`. `{"["}` writes a plain `[`.
// A lone `]` is plain text to it.
const escape = (text: string) => text.replaceAll('[', '{"["}')

/**
 * One block from Zplane's editor in OrcaSlicer's language. `markers` says whether the result holds values
 * to fill in after slicing. Throws, like `expandGcode`, when a placeholder cannot be written.
 */
export function orcaGcode(text: string, kind: 'start' | 'end', s: Settings) {
  const values = known(s)
  let marked = false
  const later = (key: Marked) => {
    marked = true
    return markers[key]
  }
  const { output, errors } = mapPlaceholders(
    text,
    (key, index, token) => {
      if (pairs.includes(key)) {
        if (index !== '0' && index !== '1') return { problem: `${token} needs [0] for X or [1] for Y` }
        // OrcaSlicer fills in the extent of layer 1 before it writes the start block. Its extent reaches
        // about 2 mm past the lines Zplane's own engine would measure.
        if (key.startsWith('first_layer_print_')) return `{${key}[${index}]}`
        return format((values[key] as [number, number])[+index])
      }
      if (index !== undefined && !isExtruderIndex(index))
        return { problem: `${token} has an unsupported index` }
      if (key === 'layer_count') return '[total_layer_count]'
      // In the end block OrcaSlicer knows the top layer. It leaves max_layer_z at 0 in the start block.
      if (kind === 'end' && key === 'max_layer_z') return '{max_layer_z}'
      if (kind === 'end' && key === 'park_z') return `{min(${format(s.bed[2])}, max_layer_z + 5)}`
      if (key === 'start_x' || key === 'start_y' || key === 'max_layer_z' || key === 'park_z')
        return later(key)
      const value = values[key]
      if (value === undefined || Array.isArray(value))
        return { problem: `${token} is not available for this plate` }
      return format(value)
    },
    escape,
  )
  const label = kind === 'start' ? 'Start G-code' : 'End G-code'
  if (errors.length) throw new Error(`${label} ${errors[0].replace(/^Line/, 'line')}. Edit it in Printer.`)
  return { gcode: output.replace(/\s+$/, ''), markers: marked }
}

/** Zplane's built-in block for a printer without one of its own, with the same conditions as the website:
 * no bed wait for an unheated bed and no end retraction when retraction is off. */
export function builtInGcode(s: Settings, kind: 'start' | 'end') {
  const flavor = printerOf(s)?.output === 'klipper' ? 'klipper' : 'marlin'
  const lines = defaultGcode[flavor][kind].split('\n')
  const bed = Math.round(s.firstBedTemp ?? s.bedTemp)
  return lines
    .filter(
      (line) => !(line.startsWith('M190 ') && !bed) && !(line.startsWith('G1 E-') && s.retraction === 0),
    )
    .join('\n')
}

const number = (text: string | undefined) => {
  const n = Number(text)
  return text !== undefined && text !== '' && Number.isFinite(n) ? n : undefined
}

/**
 * Fills the markers `orcaGcode` left, from the finished file: the first XY move after the first layer
 * marker, and the top layer from OrcaSlicer's header. Joins slices of the original, which JavaScript
 * engines do without copying hundreds of megabytes until the text is next read. Throws when a marker cannot be filled.
 */
export function fillMarkers(gcode: string, bedZ: number) {
  if (!gcode.includes('@ZPLANE_')) return gcode
  const layer = gcode.search(/^;\s*(?:LAYER_CHANGE|CHANGE_LAYER)\s*$/m)
  const first =
    layer < 0
      ? null
      : /^G[01]\b[^;\n]*?\bX(-?\d*\.?\d+)[^;\n]*?\bY(-?\d*\.?\d+)/m.exec(gcode.slice(layer, layer + 65536))
  const top = number(/^; max_z_height: (-?[\d.]+)/m.exec(gcode.slice(0, 4096))?.[1])
  const values: Record<string, number | undefined> = {
    [markers.start_x]: number(first?.[1]),
    [markers.start_y]: number(first?.[2]),
    [markers.max_layer_z]: top,
    [markers.park_z]: top === undefined ? undefined : Math.min(bedZ, top + 5),
  }
  let out = '',
    at = 0
  for (let next = gcode.indexOf('@ZPLANE_'); next >= 0; next = gcode.indexOf('@ZPLANE_', at)) {
    const end = gcode.indexOf('@', next + 1)
    const marker = gcode.slice(next, end + 1)
    const value = end < 0 ? undefined : values[marker]
    if (value === undefined)
      throw new Error('The start or end G-code could not be completed for this plate. Check it in Printer.')
    out += gcode.slice(at, next) + format(value)
    at = end + 1
  }
  return out + gcode.slice(at)
}
