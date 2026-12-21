import { printerOf } from '../printers'
import { gcodeText } from './machine'
import { automatic, expertDefaults } from './processSettings'
import type { Layer, Settings } from './types'

export type ActionKind = 'pause' | 'filament' | 'temperature' | 'fan' | 'gcode' | 'advance'
/** Something to do at a height in the print. Stored by height, not layer number, so it
 * survives a change of layer height. It runs before the first layer that starts at or
 * above `z`, after the layer change move and before any extrusion. */
export type LayerAction = {
  id: string
  /** Height in mm where the target layer starts: 0 is the first layer. */
  z: number
  kind: ActionKind
  /** Filament color shown in the preview, for 'filament'. */
  color?: string
  /** °C for 'temperature', percent for 'fan', the value at height 0 for 'advance'. */
  value?: number
  /** Rise per mm of height for 'advance'. */
  step?: number
  /** Commands for 'gcode', written as they are. */
  gcode?: string
}

export const maxActions = 100
export const actionGcodeLimit = 4096
export const kinds: ActionKind[] = ['pause', 'filament', 'temperature', 'fan', 'gcode', 'advance']
export const actionTitles: Record<ActionKind, string> = {
  pause: 'Pause',
  filament: 'Change Filament',
  temperature: 'Set Nozzle Temperature',
  fan: 'Set Fan Speed',
  gcode: 'Custom G-Code',
  advance: 'Pressure Advance Ramp',
}
const fields: Record<ActionKind, string[]> = {
  pause: [],
  filament: ['color'],
  temperature: ['value'],
  fan: ['value'],
  gcode: ['gcode'],
  advance: ['value', 'step'],
}
export const ranges = {
  temperature: { min: 150, max: 450 },
  fan: { min: 0, max: 100 },
  advance: { min: 0, max: 2 },
  step: { min: 0, max: 0.1 },
}

/** Pause and filament change commands per flavor. Marlin's M0 waits for a click on the
 * printer screen; M600 needs ADVANCED_PAUSE_FEATURE. Klipper's PAUSE needs [pause_resume]. */
export const defaultCommands = {
  marlin: { pause: 'M0', filament: 'M600' },
  klipper: { pause: 'PAUSE', filament: 'PAUSE' },
}

/** Rejects text the export would write wrongly: too long, control characters or placeholders. */
export function actionGcode(value: unknown, label: string, limit = actionGcodeLimit) {
  const text = gcodeText(value, label)
  if (text.length > limit) throw new Error(`${label} must be shorter than ${limit / 1024} KB.`)
  if (/[{}]/.test(text)) throw new Error(`${label} cannot use placeholders in braces.`)
  return text
}

const finite = (n: unknown, min: number, max: number) =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max

/** Validates a stored action list. Everything comes from a file or browser storage. */
export function checkActions(value: unknown): LayerAction[] | undefined {
  if (value === undefined) return
  if (!Array.isArray(value) || value.length > maxActions) throw new Error('Invalid layer actions.')
  const ids = new Set<string>()
  for (const a of value) {
    const kind = a?.kind as ActionKind
    if (
      !a ||
      typeof a !== 'object' ||
      !kinds.includes(kind) ||
      Object.keys(a).some((k) => !['id', 'z', 'kind', ...fields[kind]].includes(k)) ||
      fields[kind].some((k) => !Object.hasOwn(a, k)) ||
      typeof a.id !== 'string' ||
      !/^[\w-]{1,64}$/.test(a.id) ||
      ids.has(a.id) ||
      !finite(a.z, 0, 10000)
    )
      throw new Error('Invalid layer actions.')
    ids.add(a.id)
    const bad =
      (kind === 'filament' && !(typeof a.color === 'string' && /^#[0-9a-f]{6}$/i.test(a.color))) ||
      (kind === 'temperature' && !(Number.isInteger(a.value) && finite(a.value, 150, 450))) ||
      (kind === 'fan' && !(Number.isInteger(a.value) && finite(a.value, 0, 100))) ||
      (kind === 'advance' && !(finite(a.value, 0, 2) && finite(a.step, 0, 0.1)))
    if (bad) throw new Error('Invalid layer actions.')
    if (kind === 'gcode') actionGcode(a.gcode, 'Layer action G-code')
  }
  return value.length ? sortActions(value) : undefined
}

export const sortActions = (list: LayerAction[]) =>
  list
    .map((a, i) => [a, i] as const)
    .sort(([a, i], [b, j]) => a.z - b.z || i - j)
    .map(([a]) => a)

const round = (n: number, d = 4) => Number(n.toFixed(d))
/** Height where each layer starts: the previous layer's top, 0 for the first. */
export const layerStarts = (layers: Pick<Layer, 'z'>[]) => layers.map((_, i) => (i ? layers[i - 1].z : 0))
/** The index of the first layer starting at or above `z`, or -1 above the top of the print. */
export function snapLayer(z: number, layers: Pick<Layer, 'z'>[]) {
  const starts = layerStarts(layers)
  return starts.findIndex((start) => start >= z - 1e-4)
}
/** The stored height for an action added at layer `index`. */
export const heightAt = (index: number, layers: Pick<Layer, 'z'>[]) => round(layerStarts(layers)[index] ?? 0)

/** Why an action cannot run for this slice, or an empty string. */
export function actionProblem(a: LayerAction, layers: Pick<Layer, 'z'>[] | undefined, s: Settings) {
  if (!layers) return 'Slice this plate to place this action.'
  if (snapLayer(a.z, layers) < 0) return 'Above the top of the print. It will not run.'
  const max = printerOf(s)?.maxNozzle ?? 300
  if (a.kind === 'temperature' && a.value! > max)
    return `Above this printer’s ${max} °C limit. It will not be written.`
  return ''
}

type Flavor = 'marlin' | 'klipper'
export const flavorOf = (s: Settings): Flavor | undefined => {
  const output = printerOf(s)?.output
  return output === 'marlin' || output === 'klipper' ? output : undefined
}
export function commandsFor(s: Settings) {
  const flavor = flavorOf(s) ?? 'marlin'
  return {
    pause: s.machine?.pause ?? defaultCommands[flavor].pause,
    filament: s.machine?.filament ?? defaultCommands[flavor].filament,
  }
}

const fixed = (n: number) => String(round(n, 3))
const isMove = (line: string) => /^G[0-3](?:\s|$)/.test(line)
const draws = (line: string) => isMove(line) && /[XYE]/.test(line.split(';', 1)[0])

/** Value of a pressure advance ramp for a layer whose top is at `top` mm. */
export const advanceAt = (a: LayerAction, top: number) => round(a.value! + a.step! * top)

// The kernel marks raft layers '; raft n Zz' and the rest '; LAYER n Zz'. Match them by
// height so a marker without preview paths cannot shift the count.
function websiteMarkers(lines: string[], layers: Pick<Layer, 'z'>[]) {
  const markers: number[] = []
  let next = 0
  for (let i = 0; i < lines.length && next < layers.length; i++) {
    const m = /^; (?:raft|LAYER) \d+ Z(-?[\d.]+)/.exec(lines[i])
    if (m && Math.abs(Number(m[1]) - layers[next].z) < 1e-3) {
      markers.push(i)
      next++
    }
  }
  return markers
}

/** An XY move that lays down filament, with relative or absolute E. */
const extrudes = (line: string) => {
  if (!/^G[123] /.test(line)) return false
  const code = line.split(';', 1)[0]
  return /[XY]/.test(code) && Number(/E(-?\d*\.?\d+)/.exec(code)?.[1]) > 0
}

// OrcaSlicer starts each layer with ';LAYER_CHANGE', or '; CHANGE_LAYER' for Bambu Lab printers. The
// preview has a layer for each one with extrusion, in order: a vase's first extrusion is below the height
// its marker names, so heights cannot be compared.
function orcaMarkers(lines: string[]) {
  const markers: number[] = []
  let open = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line === ';LAYER_CHANGE' || line === '; CHANGE_LAYER') open = i
    else if (open >= 0 && extrudes(line)) {
      markers.push(open)
      open = -1
    }
  }
  return markers
}

function lastExtrusion(lines: string[]) {
  for (let i = lines.length - 1; i >= 0; i--) if (extrudes(lines[i])) return i
  return lines.length - 1
}

/** Writes the actions into sliced G-code. Unchanged when there is nothing to do. */
export function applyLayerActions(
  gcode: string,
  layers: Pick<Layer, 'z'>[],
  actions: LayerAction[] | undefined,
  s: Settings,
): string {
  const flavor = flavorOf(s)
  if (!actions?.length || !flavor || !gcode) return gcode
  const lines = gcode.split('\n')
  // Zplane's website engine marks layers itself and ends the moves with '; end'. Anything else is
  // read as OrcaSlicer's G-code, chosen by what the file holds rather than by where it came from.
  const website = lines.some((line) => /^; (?:raft|LAYER) \d+ Z/.test(line))
  const markers = website ? websiteMarkers(lines, layers) : orcaMarkers(lines)
  if (markers.length !== layers.length)
    throw new Error('The layer markers in this G-code do not match the preview. Slice the plate again.')
  // Where the moves end and the end G-code begins. OrcaSlicer turns the fan off and runs its end block
  // after the last extrusion, and those lines stay as they are.
  const end = website ? lines.lastIndexOf('; end') : lastExtrusion(lines) + 1
  // Insert after the layer change move and the kernel's fan and temperature commands,
  // before the first feature or extruding move.
  const insertion = (marker: number) => {
    let i = marker + 1
    while (i < lines.length && !lines[i].startsWith(';TYPE') && !draws(lines[i]) && i !== end) i++
    return i
  }
  const max = printerOf(s)?.maxNozzle ?? 300
  const retract = s.retraction ?? automatic(s).retraction
  const retractFeed = Math.round(({ ...expertDefaults(s), ...s.expert }.retractSpeed || 30) * 60)
  const commands = commandsFor(s)
  const blocks = new Map<number, string[]>()
  let temperatureFrom = Infinity,
    fanFrom = Infinity,
    advanceFrom = Infinity
  for (const a of actions) {
    const index = snapLayer(a.z, layers)
    if (index < 0 || (a.kind === 'temperature' && a.value! > max)) continue
    if (a.kind === 'advance') {
      advanceFrom = Math.min(advanceFrom, markers[index])
      // One command per layer from here up.
      for (let k = index; k < layers.length; k++) {
        const v = fixed(advanceAt(a, layers[k].z))
        const at = insertion(markers[k])
        blocks.set(at, [
          ...(blocks.get(at) ?? []),
          ';ZPLANE_ACTION:Advance ' + v,
          flavor === 'klipper' ? 'SET_PRESSURE_ADVANCE ADVANCE=' + v : 'M900 K' + v,
        ])
      }
      continue
    }
    const at = insertion(markers[index])
    const block = blocks.get(at) ?? []
    blocks.set(at, block)
    if (a.kind === 'temperature') {
      temperatureFrom = Math.min(temperatureFrom, markers[index])
      block.push(';ZPLANE_ACTION:Temperature ' + a.value, 'M104 S' + a.value)
    } else if (a.kind === 'fan') {
      fanFrom = Math.min(fanFrom, markers[index])
      const pwm = Math.round((a.value! * 255) / 100)
      block.push(';ZPLANE_ACTION:Fan ' + a.value, pwm ? 'M106 S' + pwm : 'M107')
    } else if (a.kind === 'gcode') {
      block.push(';ZPLANE_ACTION:G-code', ...a.gcode!.replace(/\s+$/, '').split('\n'))
    } else {
      // Park clear of the print, wait, then come back exactly where the layer starts.
      let x: string | undefined, y: string | undefined, feed: string | undefined, height: string | undefined
      for (let k = at - 1; k >= 0 && !(x && feed && height); k--) {
        if (!isMove(lines[k])) continue
        const code = lines[k].split(';', 1)[0]
        feed ??= /F([\d.]+)/.exec(code)?.[1]
        height ??= /Z([\d.]+)/.exec(code)?.[1]
        if (!x) {
          const mx = /X([\d.]+)/.exec(code),
            my = /Y([\d.]+)/.exec(code)
          if (mx && my) [x, y] = [mx[1], my[1]]
        }
      }
      // Where the nozzle is. A vase is still climbing to the height the layer is named for.
      const z = height ? Number(height) : layers[index].z
      const park = Math.max(z, Math.min(s.bed[2], z + 10))
      block.push(
        ';ZPLANE_ACTION:' + (a.kind === 'pause' ? 'Pause' : 'Filament ' + a.color),
        ...(retract > 0 ? [`G1 E-${fixed(retract)} F${retractFeed}`] : []),
        `G1 Z${fixed(park)} F300`,
        `G0 X10 Y${fixed(s.bed[1] - 10)} F6000`,
        'M400',
        ...(a.kind === 'pause' ? commands.pause : commands.filament).replace(/\s+$/, '').split('\n'),
        ...(x ? [`G0 X${x} Y${y} F6000`] : []),
        `G1 Z${fixed(z)} F300`,
        // A filament change ends with the new filament loaded and purged, so only a pause primes.
        ...(retract > 0 && a.kind === 'pause' ? [`G1 E${fixed(retract)} F${retractFeed}`] : []),
        ...(feed ? ['G1 F' + feed] : []),
      )
    }
  }
  if (!blocks.size) return gcode
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const block = blocks.get(i)
    if (block) out.push(...block)
    const line = lines[i]
    // A user setting holds until the next action: drop the slicer's later changes. Only the part
    // cooling fan: OrcaSlicer drives a printer's other fans with M106 P2 or P3.
    if (i < end || end < 0) {
      if (i >= temperatureFrom && /^M104 S[1-9]/.test(line)) continue
      if (i >= fanFrom && /^M10[67]\b/.test(line) && !/\sP[1-9]/.test(line)) continue
      if (i >= advanceFrom && /^(?:M900 K|SET_PRESSURE_ADVANCE\b)/.test(line)) continue
    }
    out.push(line)
  }
  return out.join('\n')
}

/** Filament color per layer for the preview: the project color, then each change. */
export function filamentColors(actions: LayerAction[] | undefined, layers: Pick<Layer, 'z'>[], base: string) {
  const changes = (actions ?? [])
    .filter((a) => a.kind === 'filament')
    .map((a) => [snapLayer(a.z, layers), a.color!] as const)
    .filter(([i]) => i >= 0)
    .sort((a, b) => a[0] - b[0])
  const out: string[] = []
  let color = base
  for (let i = 0, c = 0; i < layers.length; i++) {
    while (c < changes.length && changes[c][0] <= i) color = changes[c++][1]
    out.push(color)
  }
  return out
}
