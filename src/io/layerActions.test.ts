import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BoxGeometry } from 'three'
import type { LayerAction } from '../engine/layerActions'
import {
  activeIndex,
  addPlate,
  duplicatePlate,
  platesOf,
  removePlate,
  reorderPlate,
  switchPlate,
} from '../plates'
import { demo, initial, newPart, type Project } from '../project'
import { exportGcode } from './exportGcode'
import { loadProject, saveProject } from './project'
import { pack, unpack } from './serialize'

const pause: LayerAction = { id: 'p1', z: 1, kind: 'pause' }
const color: LayerAction = { id: 'c1', z: 2.4, kind: 'filament', color: '#ec4252' }
const fan: LayerAction = { id: 'f1', z: 0.6, kind: 'fan', value: 40 }
const roundTrip = async (p: ReturnType<typeof demo>) => unpack(await loadProject(saveProject(pack(p))))

test('one plate keeps its actions in a version 1 project, sorted by height', async () => {
  const input = { ...demo(), actions: [color, pause] }
  const data = pack(input)
  const state = data.state as { version: number; actions: LayerAction[] }
  assert.equal(state.version, 1)
  const output = await roundTrip(input)
  assert.deepEqual(output.actions, [pause, color])
  assert.equal(output.plates, undefined)
  // A project without actions is stored exactly as before.
  assert.equal(Object.hasOwn(pack(demo()).state as object, 'actions'), false)
  assert.equal((await roundTrip(demo())).actions, undefined)
})

test('each plate keeps its own actions in a version 2 project', async () => {
  let p: Project = { ...demo(), actions: [pause] }
  p = addPlate(p, [newPart('Cube', new BoxGeometry(10, 10, 10))])
  p = { ...p, actions: [fan, color] }
  assert.deepEqual(
    platesOf(p).map((q) => q.actions),
    [[pause], [fan, color]],
  )
  const output = await roundTrip(switchPlate(p, 0))
  assert.equal((pack(p).state as { version: number }).version, 2)
  assert.equal(activeIndex(output), 0)
  assert.deepEqual(output.actions, [pause])
  assert.deepEqual(switchPlate(output, 1).actions, [fan, color])
})

test('switching, duplicating, reordering and deleting plates carry actions', () => {
  let p = addPlate({ ...initial(), parts: [], actions: [pause] })
  assert.equal(p.actions, undefined)
  p = { ...p, actions: [color] }
  p = switchPlate(p, 0)
  assert.deepEqual(p.actions, [pause])
  p = duplicatePlate(p, 0)
  assert.equal(activeIndex(p), 1)
  assert.equal(p.actions![0].kind, 'pause')
  assert.notEqual(p.actions![0].id, pause.id, 'copies get their own ids')
  p = reorderPlate(p, 2, 0)
  assert.deepEqual(
    platesOf(p).map((q) => q.actions?.[0].kind),
    ['filament', 'pause', 'pause'],
  )
  p = removePlate(p, 0)
  assert.deepEqual(
    platesOf(p).map((q) => q.actions?.[0].kind),
    ['pause', 'pause'],
  )
  // Clearing the last plate clears its actions too.
  const single = removePlate({ ...demo(), actions: [pause] }, 0)
  assert.equal(single.actions, undefined)
})

test('unpack rejects malformed or oversized actions in either version', () => {
  const one = pack({ ...demo(), actions: [pause] })
  const bad = [
    [{ ...pause, kind: 'explode' }],
    [{ ...pause, z: 'high' }],
    [{ ...color, color: 'javascript:' }],
    [{ id: 'g', z: 1, kind: 'gcode', gcode: 'M117 x'.repeat(1000) }],
    Array.from({ length: 101 }, (_, i) => ({ ...pause, id: 'p' + i })),
    { length: 1 },
  ]
  for (const actions of bad) {
    assert.throws(
      () => unpack({ ...one, state: { ...Object(one.state), actions } }),
      /layer actions|must be/i,
    )
    const two = pack(addPlate(demo()))
    const state = Object(two.state)
    state.plates[1].actions = actions
    assert.throws(() => unpack(two), /layer actions|must be/i)
  }
})

test('export writes the plate actions without slicing again', async () => {
  const p = { ...demo(), actions: [{ ...pause, z: 0.2 }] }
  const gcode =
    '; LAYER 0 Z0.200\nG1 Z0.200 F300\nG1 X1 Y1 E1 F1200\n; LAYER 1 Z0.400\nG1 Z0.400 F300\nG1 X2 Y2 E1\n; end\n'
  const result = { gcode, layers: [{ z: 0.2 }, { z: 0.4 }], seconds: 1, grams: 1, meters: 1, warnings: [] }
  const settings = {
    ...p.settings,
    printer: 'Creality Ender-3 V2',
    bed: [220, 220, 250] as [number, number, number],
  }
  const plate = platesOf(p)[0]
  const out = await exportGcode(result as never, { project: { ...p, settings }, plate, index: 0 })
  assert.match(out, /^; LAYER 1 Z0\.400\nG1 Z0\.400 F300\n;ZPLANE_ACTION:Pause\n/m)
  assert.equal(
    await exportGcode(result as never, { project: p, plate: { ...plate, actions: undefined }, index: 0 }),
    gcode,
  )
})
