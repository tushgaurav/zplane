import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry } from 'three'
import { parseGcode } from '../io/gcode'
import { runSlice } from './kernel'
import {
  actionProblem,
  applyLayerActions,
  checkActions,
  commandsFor,
  filamentColors,
  heightAt,
  maxActions,
  snapLayer,
  type LayerAction,
} from './layerActions'
import { validate } from './validate'
import type { Settings, SliceResult } from './types'

const ender: Settings = {
  bed: [220, 220, 250],
  printer: 'Creality Ender-3 V2',
  material: 'PLA',
  nozzle: 0.4,
  layerHeight: 0.2,
  walls: 2,
  infill: 15,
  pattern: 'grid',
  supports: false,
  brim: false,
  speed: 50,
  nozzleTemp: 205,
  bedTemp: 60,
}
const k1: Settings = { ...ender, printer: 'Creality K1', retraction: 0.8 }
const cube = (height = 4) =>
  new BoxGeometry(12, 12, height).translate(110, 110, height / 2).toNonIndexed().attributes.position
    .array as Float32Array
const slices = new Map<string, Promise<SliceResult>>()
const sliced = (s: Settings, height = 4) => {
  const key = JSON.stringify(s) + height
  if (!slices.has(key)) slices.set(key, runSlice(cube(height), s))
  return slices.get(key)!
}
let n = 0
const act = (kind: LayerAction['kind'], z: number, extra: Partial<LayerAction> = {}): LayerAction => ({
  id: 'a' + n++,
  z,
  kind,
  ...extra,
})
// Lines of the layer whose marker reports `z`, from its marker to the next one.
function layerLines(gcode: string, z: number) {
  const lines = gcode.split('\n')
  const start = lines.findIndex((l) => new RegExp(`^; (?:raft|LAYER) \\d+ Z${z.toFixed(3)}$`).test(l))
  assert.ok(start >= 0, 'marker for ' + z)
  const end = lines.findIndex((l, i) => i > start && /^; (?:raft|LAYER) |^; end$/.test(l))
  return lines.slice(start, end)
}
const firstDraw = (lines: string[]) =>
  lines.findIndex((l) => /^G[0-3] .*[XYE]/.test(l) || l.startsWith(';TYPE'))

test('heights snap to the first layer starting at or above them', () => {
  const layers = [0.2, 0.4, 0.6, 0.8].map((z) => ({ z }))
  assert.equal(snapLayer(0, layers), 0)
  assert.equal(snapLayer(0.2, layers), 1)
  assert.equal(snapLayer(0.25, layers), 2)
  assert.equal(snapLayer(0.6, layers), 3)
  assert.equal(snapLayer(0.61, layers), -1)
  assert.equal(heightAt(2, layers), 0.4)
  // A different layer height keeps the action at or above its height.
  const coarse = [0.3, 0.6, 0.9].map((z) => ({ z }))
  assert.equal(snapLayer(0.4, coarse), 2)
  // A different first layer height shifts every start.
  const tall = [0.3, 0.5, 0.7, 0.9].map((z) => ({ z }))
  assert.equal(snapLayer(0.4, tall), 2)
  assert.equal(heightAt(1, tall), 0.3)
  assert.deepEqual(filamentColors([act('filament', 0.4, { color: '#ec4252' })], layers, '#365efa'), [
    '#365efa',
    '#365efa',
    '#ec4252',
    '#ec4252',
  ])
})

test('Marlin pause parks, waits with M0 and returns before the first extrusion', async () => {
  const result = await sliced(ender)
  const out = applyLayerActions(result.gcode, result.layers, [act('pause', 1)], ender)
  const lines = layerLines(out, 1.2)
  const at = lines.indexOf(';ZPLANE_ACTION:Pause')
  assert.deepEqual(lines.slice(0, at), ['; LAYER 5 Z1.200', 'G1 Z1.200 F300'])
  // The kernel's previous layer ends at this point, extruding at F1200.
  const before = result.gcode.split('\n')
  const prior = before[before.indexOf('; LAYER 5 Z1.200') - 1]
  const [, x, y] = /X([\d.]+) Y([\d.]+)/.exec(prior)!
  assert.deepEqual(lines.slice(at, at + 11), [
    ';ZPLANE_ACTION:Pause',
    'G1 E-5 F1800',
    'G1 Z11.2 F300',
    'G0 X10 Y210 F6000',
    'M400',
    'M0',
    `G0 X${x} Y${y} F6000`,
    'G1 Z1.2 F300',
    'G1 E5 F1800',
    // The layer change move set the feed rate the kernel's next line relies on.
    'G1 F300',
    ';TYPE:Outer wall',
  ])
  assert.ok(firstDraw(lines) > at)
  // Nothing else changes, and the header still describes the file.
  assert.equal(out.replace(/;ZPLANE_ACTION:Pause\n(?:.*\n){9}/, ''), result.gcode)
  assert.match(out, new RegExp(`^;LAYER_COUNT:${result.layers.length}$`, 'm'))
  assert.match(out, new RegExp(`^;TIME:${result.seconds}$`, 'm'))
  assert.equal(out.split('\n').filter((l) => /^; (?:raft|LAYER) /.test(l)).length, result.layers.length)
})

test('Klipper pause and filament change use PAUSE and keep the printer state', async () => {
  const result = await sliced(k1)
  const out = applyLayerActions(
    result.gcode,
    result.layers,
    [act('filament', 2, { color: '#ec4252' }), act('pause', 0.4)],
    k1,
  )
  const pause = layerLines(out, 0.6)
  assert.deepEqual(
    pause.slice(pause.indexOf(';ZPLANE_ACTION:Pause'), pause.indexOf(';ZPLANE_ACTION:Pause') + 6),
    [';ZPLANE_ACTION:Pause', 'G1 E-0.8 F1800', 'G1 Z10.6 F300', 'G0 X10 Y210 F6000', 'M400', 'PAUSE'],
  )
  const change = layerLines(out, 2.2)
  const at = change.indexOf(';ZPLANE_ACTION:Filament #ec4252')
  assert.ok(at > 0 && at < firstDraw(change))
  assert.equal(change[at + 5], 'PAUSE')
  // The filament is retracted for the way to the park position. The change leaves the new
  // filament loaded and purged, so nothing is primed on the way back.
  const block = change.slice(at, change.indexOf(';TYPE:Outer wall'))
  assert.equal(block[1], 'G1 E-0.8 F1800')
  assert.ok(!block.slice(2).some((l) => /^G1 E/.test(l)), block.join(' | '))
  assert.doesNotMatch(out, /^M600$/m)
  // A custom command per printer replaces the default.
  const custom = { ...k1, machine: { filament: 'M600' } }
  validate(custom)
  assert.match(
    applyLayerActions(result.gcode, result.layers, [act('filament', 2, { color: '#ffffff' })], custom),
    /^M400\nM600$/m,
  )
  assert.deepEqual(commandsFor(ender), { pause: 'M0', filament: 'M600' })
})

test('temperature and fan changes hold until the next action and stay valid', async () => {
  const s = { ...ender, firstNozzleTemp: 215 }
  const result = await sliced(s)
  // The kernel switches from the first layer temperature at layer 1.
  assert.match(result.gcode, /^M104 S205 ; set nozzle temperature$/m)
  const actions = [
    act('temperature', 0, { value: 220 }),
    act('fan', 0.6, { value: 40 }),
    act('temperature', 1, { value: 200 }),
  ]
  const out = applyLayerActions(result.gcode, result.layers, actions, s)
  // The kernel's later change would undo the first action, so it is removed.
  assert.doesNotMatch(out, /^M104 S205/m)
  assert.deepEqual(out.match(/^M104 S\d+$/gm), ['M104 S150', 'M104 S220', 'M104 S200', 'M104 S0'])
  const first = layerLines(out, 0.2)
  assert.deepEqual(first.slice(0, 5), [
    '; LAYER 0 Z0.200',
    'M106 S0',
    'G1 Z0.200 F300',
    ';ZPLANE_ACTION:Temperature 220',
    'M104 S220',
  ])
  const fan = layerLines(out, 0.8)
  assert.ok(fan.indexOf('M106 S102') > 0 && fan.indexOf('M106 S102') < firstDraw(fan))
  // The kernel's fan ramp after the action is replaced by the chosen speed.
  assert.deepEqual(out.match(/^M10[67]\b.*$/gm), [
    'M107',
    'M106 S0',
    'M106 S85',
    'M106 S170',
    'M106 S102',
    'M107',
  ])
  // A temperature above the printer's limit is never written.
  const hot = applyLayerActions(result.gcode, result.layers, [act('temperature', 1, { value: 400 })], s)
  assert.equal(hot, result.gcode)
  assert.match(actionProblem(act('temperature', 1, { value: 400 }), result.layers, s), /300 °C limit/)
})

test('actions follow raft layers and a taller first layer', async () => {
  const s = { ...ender, expert: { raftLayers: 2, firstLayerHeight: 0.3 } }
  const result = await sliced(s)
  const markers = result.gcode.match(/^; (?:raft|LAYER) \d+ Z[\d.]+$/gm)!
  assert.equal(markers[0], '; raft 0 Z0.300')
  assert.equal(markers.length, result.layers.length)
  // At height 0 the action runs before the first raft layer, and the third preview layer
  // is the first object layer.
  const out = applyLayerActions(
    result.gcode,
    result.layers,
    [
      act('fan', 0, { value: 50 }),
      act('gcode', heightAt(2, result.layers), { gcode: 'M117 Object\nG4 P0  ' }),
    ],
    s,
  )
  const raft = layerLines(out, 0.3)
  assert.ok(raft.indexOf('M106 S128') > 0 && raft.indexOf('M106 S128') < firstDraw(raft))
  const object = layerLines(out, result.layers[2].z)
  assert.equal(object[0], markers[2])
  const at = object.indexOf(';ZPLANE_ACTION:G-code')
  assert.deepEqual(object.slice(at, at + 3), [';ZPLANE_ACTION:G-code', 'M117 Object', 'G4 P0'])
  assert.ok(at < firstDraw(object))
})

test('actions above the print, on a 3MF printer or with no slice change nothing', async () => {
  const result = await sliced(ender)
  const top = act('pause', 50)
  assert.equal(applyLayerActions(result.gcode, result.layers, [top], ender), result.gcode)
  assert.match(actionProblem(top, result.layers, ender), /Above the top/)
  assert.match(actionProblem(top, undefined, ender), /Slice this plate/)
  const bambu = { ...ender, printer: 'Bambu Lab A1 mini', bed: [180, 180, 180] as Settings['bed'] }
  assert.equal(applyLayerActions('x', result.layers, [act('pause', 1)], bambu), 'x')
  assert.equal(applyLayerActions(result.gcode, result.layers, undefined, ender), result.gcode)
  assert.throws(
    () => applyLayerActions(result.gcode, [{ z: 9.9 }], [act('pause', 0)], ender),
    /Slice the plate again/,
  )
})

test('the G-code viewer reads the export with its actions at the right layers', async () => {
  const result = await sliced(ender)
  const out = applyLayerActions(
    result.gcode,
    result.layers,
    [act('pause', 1), act('filament', 2, { color: '#15a49a' }), act('temperature', 0, { value: 210 })],
    ender,
  )
  const view = parseGcode(out, 'cube.gcode', ender.bed)
  const plain = parseGcode(result.gcode, 'cube.gcode', ender.bed)
  assert.equal(view.layers.length, result.layers.length)
  assert.equal(view.seconds, result.seconds)
  assert.deepEqual(view.bounds, plain.bounds)
  assert.ok(Math.abs(view.meters - plain.meters) < 1e-9)
  assert.deepEqual(view.actions, [
    { layer: 1, label: 'Temperature 210' },
    { layer: 6, label: 'Pause' },
    { layer: 11, label: 'Filament #15a49a' },
  ])
  // Extrusion per layer is unchanged: the park moves only travel.
  view.layers.forEach((l, i) =>
    assert.equal(
      l.segments.filter((_, k) => k % 5 === 4 && _ > 0).length,
      plain.layers[i].segments.filter((_, k) => k % 5 === 4 && _ > 0).length,
    ),
  )
  const orca = parseGcode(
    '; LAYER 0\nG1 X1 Y1 E1\n; LAYER 1\n;PAUSE_PRINT\nM400 U1\nG1 Z0.4\nG1 X2 Y2 E2\n',
    'o.gcode',
    ender.bed,
  )
  assert.deepEqual(orca.actions, [{ layer: 2, label: 'Pause' }])
})

test('stored actions are validated for type, range, size, count and unknown keys', () => {
  const good = [act('fan', 2, { value: 50 }), act('pause', 1), act('gcode', 1, { gcode: 'M117 Hi' })]
  assert.deepEqual(
    checkActions(good)!.map((a) => a.kind),
    ['pause', 'gcode', 'fan'],
  )
  assert.equal(checkActions(undefined), undefined)
  assert.equal(checkActions([]), undefined)
  const bad: unknown[] = [
    'pause',
    [null],
    [{ ...act('pause', 1), extra: 1 }],
    [{ id: 'x', z: 1 }],
    [{ ...act('pause', -1) }],
    [{ ...act('pause', Infinity) }],
    [{ ...act('pause', 1), id: '<script>' }],
    [act('pause', 1, { id: 'same' }), act('pause', 2, { id: 'same' })],
    [act('filament', 1, { color: 'red' })],
    [act('filament', 1)],
    [act('temperature', 1, { value: 1000 })],
    [act('temperature', 1, { value: 200.5 })],
    [act('fan', 1, { value: 101 })],
    [act('fan', 1, { value: '50' as unknown as number })],
    [act('advance', 1, { value: 0, step: 5 })],
    [act('gcode', 1, { gcode: 'M117 {layer_z}' })],
    [act('gcode', 1, { gcode: 'M117 \u0007' })],
    [act('gcode', 1, { gcode: 'M117 x\n'.repeat(700) })],
    [act('gcode', 1, { gcode: 5 as unknown as string })],
    Array.from({ length: maxActions + 1 }, (_, i) => act('pause', i)),
  ]
  for (const value of bad)
    assert.throws(() => checkActions(value), /layer action/i, JSON.stringify(value).slice(0, 80))
  // Printer commands are validated with the machine settings.
  assert.throws(() => validate({ ...ender, machine: { pause: 'M0 {x}' } }), /Pause G-code/)
  assert.throws(() => validate({ ...ender, machine: { filament: 'M600\u0000' } }), /control characters/)
  assert.throws(() => validate({ ...ender, machine: { pause: 7 as unknown as string } }), /must be text/)
})
