import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import init from 'manifold-3d'
import { Box3 } from 'three'
import { runSlice } from '../engine/kernel'
import { applyLayerActions, snapLayer } from '../engine/layerActions'
import type { Settings } from '../engine/types'
import { repairMesh } from './edit'
import {
  advanceActions,
  advanceTower,
  temperatureTower,
  towerActions,
  towerHeight,
  towerSteps,
} from './calibration'
import type { Typeface } from './text'

const api = init().then((m) => {
  m.setup()
  return m
})
const font: Typeface = JSON.parse(
  readFileSync(new URL('./fonts/helvetiker-bold.typeface.json', import.meta.url), 'utf8'),
)
// The smallest bundled printer.
const mini: Settings = {
  bed: [180, 180, 180],
  printer: 'Bambu Lab A1 mini',
  material: 'PLA',
  nozzle: 0.4,
  layerHeight: 0.2,
  walls: 2,
  infill: 15,
  pattern: 'grid',
  supports: false,
  brim: false,
  speed: 50,
  nozzleTemp: 220,
  bedTemp: 60,
}
const ender: Settings = { ...mini, printer: 'Creality Ender-3 V2', bed: [220, 220, 250] }
function closed(points: Float32Array) {
  const { report } = repairMesh(points.slice())
  assert.equal(report!.boundary, 0, 'open edges')
  assert.equal(report!.nonManifold, 0, 'non-manifold edges')
  assert.equal(report!.reoriented, 0, 'inverted faces')
}
// Centered on the plate, grounded.
const onBed = (points: Float32Array, bed: Settings['bed']) => {
  const out = points.slice()
  for (let i = 0; i < out.length; i += 3) {
    out[i] += bed[0] / 2
    out[i + 1] += bed[1] / 2
  }
  return out
}
let n = 0
const id = () => 'c' + n++

test('temperature steps run from start to end and reject bad ranges', () => {
  assert.deepEqual(
    towerSteps({ start: 230, end: 190, step: 5 }),
    [230, 225, 220, 215, 210, 205, 200, 195, 190],
  )
  assert.deepEqual(towerSteps({ start: 200, end: 212, step: 5 }), [200, 205, 210])
  for (const bad of [
    { start: 230, end: 230, step: 5 },
    { start: 230, end: 100, step: 5 },
    { start: 300, end: 200, step: 1 },
    { start: 230, end: 190, step: 0 },
    { start: 230.5, end: 190, step: 5 },
  ])
    assert.throws(() => towerSteps(bad))
})

test('the temperature tower is watertight, fits the smallest printer and sets each step', async () => {
  const t = { kind: 'temperature', start: 230, end: 190, step: 5 } as const
  const points = temperatureTower(await api, font, t)
  closed(points)
  const box = new Box3().setFromArray(points)
  assert.ok(Math.abs(box.min.z) < 1e-6 && Math.abs(box.max.z - towerHeight(9)) < 1e-4)
  assert.ok(box.max.x - box.min.x <= 34.001 && box.max.y - box.min.y <= 14.001)
  const steps = towerSteps(t)
  const actions = towerActions(steps, id)
  assert.deepEqual(
    actions.map((a) => [a.z, a.value]),
    steps.map((v, i) => [1 + i * 10, v]),
  )
  const result = await runSlice(onBed(points, mini.bed), mini)
  assert.deepEqual(result.warnings, [])
  assert.equal(result.layers.at(-1)!.z, 91)
  // The same model on a G-code printer gets each temperature where its block starts.
  const sliced = await runSlice(onBed(points, ender.bed), ender)
  const gcode = applyLayerActions(sliced.gcode, sliced.layers, actions, ender)
  for (const a of actions) {
    const index = snapLayer(a.z, sliced.layers)
    const start = gcode.indexOf(`; LAYER ${index} Z${sliced.layers[index].z.toFixed(3)}`)
    const next = gcode.indexOf('; LAYER ', start + 1)
    const layer = gcode.slice(start, next)
    assert.match(layer, new RegExp(`^M104 S${a.value}$`, 'm'))
    assert.ok(layer.indexOf('M104 S' + a.value) < layer.search(/^;TYPE|^G1 X/m))
  }
  assert.equal(gcode.match(/^M104 S(?!0\b)\d+$/gm)!.length, steps.length + 1)
})

test('the pressure advance tower is a watertight hollow tube with a rising value per flavor', async () => {
  const t = { kind: 'advance', start: 0, step: 0.002, height: 40 } as const
  const points = advanceTower(await api, font, t)
  closed(points)
  const box = new Box3().setFromArray(points)
  assert.ok(Math.abs(box.max.z - 40) < 1e-4)
  assert.throws(() => advanceTower(api as never, font, { ...t, height: 500 }), /between 10 and 200/)
  const result = await runSlice(onBed(points, mini.bed), mini)
  assert.deepEqual(result.warnings, [])
  // Hollow: the middle of the tower has no paths above the floor.
  const mid = result.layers[100].segments
  for (let i = 0; i < mid.length; i += 5) {
    if (!mid[i + 4]) continue
    assert.ok(Math.abs(mid[i] - 90) > 12 || Math.abs(mid[i + 1] - 90) > 12)
  }
  const actions = advanceActions(t, id)
  const marlin = await runSlice(onBed(points, ender.bed), ender)
  const out = applyLayerActions(marlin.gcode, marlin.layers, actions, ender)
  const values = out.match(/^M900 K[\d.]+$/gm)!
  assert.equal(values.length, marlin.layers.length)
  assert.equal(values[0], 'M900 K0')
  assert.equal(values.at(-1), 'M900 K0.08')
  assert.match(out, /^; LAYER 99 Z20\.000\n(?:.*\n){0,3};ZPLANE_ACTION:Advance 0\.04\nM900 K0\.04$/m)
  const k1 = { ...ender, printer: 'Creality K1', retraction: 0.8 }
  const klipper = await runSlice(onBed(points, k1.bed), k1)
  const kout = applyLayerActions(klipper.gcode, klipper.layers, actions, k1)
  assert.match(kout, /^SET_PRESSURE_ADVANCE ADVANCE=0\.04$/m)
  assert.doesNotMatch(kout, /^M900/m)
})
