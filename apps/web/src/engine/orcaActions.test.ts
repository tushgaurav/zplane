// What Zplane writes into G-code after slicing, on OrcaSlicer's own output: layer actions and thumbnails.
// Each plate is sliced by the real OrcaSlicer through the desktop slice path. Skips when OrcaSlicer is not
// installed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { BoxGeometry, CylinderGeometry } from 'three'
import type { OrcaBase } from '@zplane/bridge'
import { parseGcode } from '../io/gcode'
import { thumbnailSetting } from '../io/thumbnailExport'
import { readThumbnails, thumbnailBlock, withThumbnails } from '../io/thumbnails'
import type { Project } from '../project'
import { applyLayerActions, type LayerAction } from './layerActions'
import { cleanUp, nodeEnvironment, orcaInstalled, orcaTimeout, standInOrca } from './orca/orcaCli'
import { sliceWithOrca } from './orca/slice'
import type { Settings, SliceResult } from './types'

const skip = !orcaInstalled && 'OrcaSlicer is not installed'
const k1: OrcaBase = JSON.parse(readFileSync(new URL('./orca/fixtures/k1.json', import.meta.url), 'utf8'))
const orca = standInOrca({ machine: [k1.machine], process: [k1.process], filament: [k1.filament] })
const env = nodeEnvironment(orca.api)
after(async () => {
  await orca.close()
  await cleanUp()
})

const marlin: Settings = {
  bed: [220, 220, 250],
  printer: 'Custom Marlin',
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
  firstNozzleTemp: 215,
  bedTemp: 60,
}
const klipper: Settings = {
  ...marlin,
  printer: 'Creality K1',
  speed: 120,
  nozzleTemp: 210,
  expert: { pressureAdvance: 0.04 },
}
const vase: Settings = { ...marlin, spiral: true }

/** A 20 mm block 4 mm tall: 20 layers of 0.2 mm. */
const block = new BoxGeometry(20, 20, 4).translate(110, 110, 2).toNonIndexed().attributes.position
  .array as Float32Array
const cup = new CylinderGeometry(10, 10, 4, 48)
  .rotateX(Math.PI / 2)
  .translate(110, 110, 2)
  .toNonIndexed().attributes.position.array as Float32Array

const sliced = new Map<string, SliceResult>()
before(
  async () => {
    if (skip) return
    sliced.set('marlin', await sliceWithOrca(block, marlin, env))
    sliced.set('klipper', await sliceWithOrca(block, klipper, env))
    sliced.set('vase', await sliceWithOrca(cup, vase, env))
  },
  { timeout: 3 * orcaTimeout },
)

const lastExtrusion = (lines: string[]) =>
  lines.findLastIndex((line) => /^G[123] [^;]*[XY][^;]*E\d*\.?\d/.test(line))
const partFan = (line: string) => /^M10[67]\b/.test(line) && !/\sP\d/.test(line)

/** Applies the actions, and checks they only added one block of lines: returns where and what. */
function insert(result: SliceResult, actions: LayerAction[], s: Settings) {
  const input = result.gcode.split('\n')
  const output = applyLayerActions(result.gcode, result.layers, actions, s).split('\n')
  const at = input.findIndex((line, i) => line !== output[i])
  const block = output.slice(at, at + output.length - input.length)
  assert.deepEqual(output.slice(at + block.length), input.slice(at), 'only one block is added')
  return { input, output, at, block }
}

/** Where the nozzle ends up after `lines`. OrcaSlicer writes X, Y and Z absolute and E relative. */
function position(lines: string[]) {
  const at: Record<string, number> = { X: NaN, Y: NaN, Z: NaN, E: 0 }
  for (const line of lines) {
    if (!/^G[0-3] /.test(line)) continue
    for (const [, axis, value] of line.split(';', 1)[0].matchAll(/([XYZE])(-?\d*\.?\d+)/g))
      at[axis] = axis === 'E' ? at.E + Number(value) : Number(value)
  }
  return at
}

/** The `;LAYER_CHANGE` line that starts layer `index`, counted from 0. */
const markerOf = (lines: string[], index: number) =>
  lines.reduce<number[]>((found, line, i) => (line === ';LAYER_CHANGE' ? [...found, i] : found), [])[index]

test('a pause on Marlin runs between layers and comes back to where the nozzle was', { skip }, () => {
  const result = sliced.get('marlin')!
  const pause: LayerAction = { id: 'p', z: 1, kind: 'pause' }
  const { input, output, at, block } = insert(result, [pause], marlin)
  // The layer that starts at 1 mm is the sixth, whose top is 1.2 mm.
  const marker = markerOf(input, 5)
  assert.equal(input[marker + 1], ';Z:1.2')
  assert.ok(marker < at, 'after the layer change')
  assert.equal(lastExtrusion(input.slice(0, at)), lastExtrusion(input.slice(0, marker)), 'before extrusion')
  assert.equal(block[0], ';ZPLANE_ACTION:Pause')
  assert.ok(block.includes('M0'))
  const stopped = position(input.slice(0, at)),
    resumed = position([...input.slice(0, at), ...block])
  assert.deepEqual([resumed.X, resumed.Y, resumed.Z], [stopped.X, stopped.Y, stopped.Z])
  assert.ok(Math.abs(resumed.E - stopped.E) < 1e-9, 'retracts and primes the same length')
  // The preview reads the pause on that layer.
  const view = parseGcode(output.join('\n'), 'plate.gcode', marlin.bed)
  assert.equal(view.layers.length, result.layers.length)
  assert.deepEqual(view.actions, [{ layer: 6, label: 'Pause' }])
})

test('a filament change on the K1 uses PAUSE and leaves the new filament loaded', { skip }, () => {
  const result = sliced.get('klipper')!
  const change: LayerAction = { id: 'c', z: 2, kind: 'filament', color: '#ec4252' }
  const { input, output, at, block } = insert(result, [change], klipper)
  assert.ok(markerOf(input, 10) < at && at < markerOf(input, 11))
  assert.equal(block[0], ';ZPLANE_ACTION:Filament #ec4252')
  assert.ok(block.includes('PAUSE'))
  const stopped = position(input.slice(0, at)),
    resumed = position([...input.slice(0, at), ...block])
  assert.deepEqual([resumed.X, resumed.Y, resumed.Z], [stopped.X, stopped.Y, stopped.Z])
  // Retracts before parking and does not prime: the change purges the new filament.
  assert.ok(resumed.E < stopped.E)
  const view = parseGcode(output.join('\n'), 'plate.gcode', klipper.bed)
  assert.deepEqual(view.actions, [{ layer: 11, label: 'Filament #ec4252' }])
})

test('a fan action holds the part fan and leaves the K1’s other fans to OrcaSlicer', { skip }, () => {
  const result = sliced.get('klipper')!
  const fan: LayerAction = { id: 'f', z: 0.2, kind: 'fan', value: 40 }
  const input = result.gcode.split('\n')
  const output = applyLayerActions(result.gcode, result.layers, [fan], klipper).split('\n')
  const from = output.indexOf(';ZPLANE_ACTION:Fan 40')
  assert.equal(output[from + 1], 'M106 S102')
  const end = lastExtrusion(output)
  // OrcaSlicer raises the part fan later on, and those lines go.
  assert.ok(input.slice(markerOf(input, 1), lastExtrusion(input)).some(partFan))
  assert.equal(output.slice(from + 2, end).filter(partFan).length, 0)
  // Its auxiliary fan lines (M106 P2) and everything from the end of the moves on stay as they are.
  const aux = (lines: string[]) => lines.filter((line) => /^M106 P2 /.test(line))
  assert.deepEqual(aux(output), aux(input))
  assert.deepEqual(output.slice(end), input.slice(lastExtrusion(input)))
  assert.ok(output.slice(end).includes('M106 S0'))
  assert.ok(output.slice(end).includes('END_PRINT'))
})

test('a temperature action replaces OrcaSlicer’s own change after the first layer', { skip }, () => {
  const result = sliced.get('marlin')!
  const input = result.gcode.split('\n')
  // OrcaSlicer moves from the first layer temperature to the normal one at the second layer.
  const own = input.findIndex((line) => /^M104 S205\b/.test(line))
  assert.ok(own > markerOf(input, 1))
  const temperature: LayerAction = { id: 't', z: 0, kind: 'temperature', value: 220 }
  const output = applyLayerActions(result.gcode, result.layers, [temperature], marlin).split('\n')
  assert.equal(output.filter((line) => /^M104 S205\b/.test(line)).length, 0)
  const set = output.indexOf('M104 S220')
  assert.ok(markerOf(output, 0) < set && set < markerOf(output, 1))
  // The start G-code, which heats to 215 °C, is untouched.
  assert.deepEqual(output.slice(0, markerOf(output, 0)), input.slice(0, markerOf(input, 0)))
})

test('custom G-code goes in as written', { skip }, () => {
  const result = sliced.get('marlin')!
  const gcode: LayerAction = { id: 'g', z: 3, kind: 'gcode', gcode: 'M117 Three millimetres\nM400\n' }
  const { input, at, block } = insert(result, [gcode], marlin)
  assert.deepEqual(block, [';ZPLANE_ACTION:G-code', 'M117 Three millimetres', 'M400'])
  assert.ok(markerOf(input, 15) < at && at < markerOf(input, 16))
})

test('a pressure advance ramp sets each layer after the filament’s own value', { skip }, () => {
  const result = sliced.get('klipper')!
  const input = result.gcode.split('\n')
  const pa = (lines: string[]) => lines.filter((line) => /^SET_PRESSURE_ADVANCE\b/.test(line))
  // The filament’s own value, which OrcaSlicer sets once before the first layer.
  assert.ok(pa(input).some((line) => line.includes('ADVANCE=0.04')))
  const ramp: LayerAction = { id: 'a', z: 0.4, kind: 'advance', value: 0.02, step: 0.01 }
  const output = applyLayerActions(result.gcode, result.layers, [ramp], klipper).split('\n')
  const from = output.indexOf(';ZPLANE_ACTION:Advance 0.026')
  assert.ok(markerOf(output, 2) < from && from < markerOf(output, 3))
  // One value per layer from the third, rising with the height of the layer's top.
  const values = pa(output.slice(from)).map((line) => Number(line.split('=')[1]))
  assert.equal(values.length, result.layers.length - 2)
  assert.deepEqual(
    values,
    result.layers.slice(2).map((l) => Number((0.02 + 0.01 * l.z).toFixed(3))),
  )
  assert.deepEqual(pa(output.slice(0, from)), pa(input.slice(0, markerOf(input, 2))))
})

test('a pause in a vase comes back to the exact point on the spiral', { skip }, () => {
  const result = sliced.get('vase')!
  const pause: LayerAction = { id: 'p', z: 2, kind: 'pause' }
  const { input, output, at, block } = insert(result, [pause], vase)
  assert.ok(input.slice(0, at).includes(';LAYER_CHANGE'))
  const stopped = position(input.slice(0, at)),
    resumed = position([...input.slice(0, at), ...block])
  assert.deepEqual([resumed.X, resumed.Y, resumed.Z], [stopped.X, stopped.Y, stopped.Z])
  // Parked clear of the print: up 10 mm, then the back left corner.
  assert.ok(block.includes(`G1 Z${Number((stopped.Z + 10).toFixed(3))} F300`))
  const view = parseGcode(output.join('\n'), 'plate.gcode', vase.bed)
  assert.equal(view.layers.length, result.layers.length)
  assert.equal(view.actions?.length, 1)
})

test(
  'thumbnails go in a thumbnail block after OrcaSlicer’s header, as OrcaSlicer writes them',
  { skip },
  () => {
    const result = sliced.get('klipper')!
    // The K1's printer preset asks for its screen's sizes.
    assert.equal(result.thumbnails, '96x96,300x300')
    const project = { settings: klipper } as Project
    assert.equal(thumbnailSetting({ project }, result.thumbnails), '96x96,300x300')
    assert.equal(thumbnailSetting({ project: { ...project, thumbnails: '' } }, result.thumbnails), '')
    const small = new Uint8Array(300).map((_, i) => i),
      large = new Uint8Array(4000).map((_, i) => i * 7)
    const gcode = withThumbnails(result.gcode, [
      thumbnailBlock(small, [96, 96]),
      thumbnailBlock(large, [300, 300]),
    ])
    assert.match(
      gcode,
      /^; HEADER_BLOCK_START\n[^]*?; HEADER_BLOCK_END\n\n; THUMBNAIL_BLOCK_START\n;\n; thumbnail begin 96x96 /,
    )
    assert.match(gcode, /; thumbnail end\n;\n; THUMBNAIL_BLOCK_END\n\n; external perimeters extrusion width/)
    assert.deepEqual(
      readThumbnails(gcode).map((t) => [t.width, t.height, t.png]),
      [
        [96, 96, small],
        [300, 300, large],
      ],
    )
    // The file still reads the same.
    const view = parseGcode(gcode, 'plate.gcode', klipper.bed),
      plain = parseGcode(result.gcode, 'plate.gcode', klipper.bed)
    assert.equal(view.layers.length, plain.layers.length)
    assert.equal(view.seconds, plain.seconds)
    assert.equal(
      gcode.length - result.gcode.length,
      gcode.indexOf('; external') - result.gcode.indexOf('; external'),
    )
  },
)

test('nothing to do leaves OrcaSlicer’s G-code exactly as it was', { skip }, () => {
  const result = sliced.get('marlin')!
  assert.equal(applyLayerActions(result.gcode, result.layers, [], marlin), result.gcode)
  // An action above the top of the print does not run.
  const high: LayerAction = { id: 'h', z: 50, kind: 'pause' }
  assert.equal(applyLayerActions(result.gcode, result.layers, [high], marlin), result.gcode)
})
