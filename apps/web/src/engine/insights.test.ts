import assert from 'node:assert/strict'
import test from 'node:test'
import { CylinderGeometry, TorusKnotGeometry } from 'three'
import { runSlice } from './kernel'
import { defaultLimits, Planner } from './motion'
import type { Settings, SliceResult } from './types'

const profile: Settings = {
  bed: [220, 220, 250],
  printer: 'Creality Ender-3 V2',
  material: 'PLA',
  nozzle: 0.4,
  layerHeight: 0.2,
  walls: 2,
  infill: 15,
  pattern: 'grid',
  supports: true,
  brim: true,
  speed: 50,
  nozzleTemp: 205,
  bedTemp: 60,
}

function vase() {
  const p = new CylinderGeometry(25, 25, 40, 96)
    .rotateX(Math.PI / 2)
    .translate(110, 110, 20)
    .toNonIndexed().attributes.position.array as Float32Array
  return p
}

function knot(scale = 1) {
  const p = new TorusKnotGeometry(15 * scale, 5 * scale, 96, 16).translate(110, 110, 0).toNonIndexed()
    .attributes.position.array as Float32Array
  let low = Infinity
  for (let i = 2; i < p.length; i += 3) low = Math.min(low, p[i])
  for (let i = 2; i < p.length; i += 3) p[i] -= low
  return p
}

const sum = (values: ArrayLike<number>) => {
  let total = 0
  for (let i = 0; i < values.length; i++) total += values[i]
  return total
}

function checkShape(result: SliceResult) {
  const total = new Float64Array(8)
  for (const layer of result.layers) {
    const moves = layer.segments.length / 5
    assert.equal(layer.speeds?.length, moves)
    assert.equal(layer.flows?.length, moves)
    assert.equal(layer.roleTime?.length, 8)
    assert.ok(Math.abs(sum(layer.roleTime!) - layer.seconds!) < 1e-3)
    for (let i = 0; i < moves; i++) {
      assert.ok(layer.speeds![i] > 0, 'every move has a feed rate')
      if (layer.segments[i * 5 + 4] === 0) assert.equal(layer.flows![i], 0)
    }
    layer.roleFilament!.forEach((v, i) => (total[i] += v))
  }
  return total
}

test('a trapezoid move takes its cruise time plus the ramps', () => {
  const planner = new Planner({ ...defaultLimits, accelTravel: 1000, jerkXY: 0, jerkE: 0, jerkZ: 0 })
  planner.push(100, 0, 0, 0, 100)
  // 100 mm at 100 mm/s from and to rest at 1000 mm/s²: 0.1 s each way covering 5 mm each.
  assert.ok(Math.abs(planner.finish()[0] - (0.2 + 90 / 100)) < 1e-9)
  planner.push(1, 0, 0, 0, 100)
  // Too short to cruise: triangle profile peaking at sqrt(a·d).
  assert.ok(Math.abs(planner.finish()[0] - (2 * Math.sqrt(1000 * 1)) / 1000) < 1e-9)
  // Two collinear moves keep their speed through the joint.
  planner.push(50, 0, 0, 0, 100)
  planner.push(50, 0, 0, 0, 100)
  assert.ok(Math.abs(sum(planner.finish()) - 1.1) < 1e-9)
  // A reversal stops at the joint, so it costs two extra ramps.
  planner.push(50, 0, 0, 0, 100)
  planner.push(-50, 0, 0, 0, 100)
  assert.ok(Math.abs(sum(planner.finish()) - 1.2) < 1e-9)
})

test('per-move feed, flow and per-layer time add up to the kernel totals', async () => {
  for (const [mesh, extra] of [
    [knot(), {}],
    [vase(), { spiral: true, supports: false, brim: false }],
    [knot(), { printer: 'Creality K1' }],
  ] as [Float32Array, Partial<Settings>][]) {
    const result = await runSlice(mesh, { ...profile, ...extra })
    const filament = checkShape(result)
    const seconds = sum(result.layers.map((l) => l.seconds!))
    // Layer times are scaled to the kernel's estimate, which is rounded to whole seconds.
    assert.ok(Math.abs(seconds - result.seconds) < 1, `${seconds} vs ${result.seconds}`)
    // The unscaled model agrees with the kernel's own estimator within 3.5%.
    const error = Math.abs(result.modelSeconds! / result.seconds - 1)
    assert.ok(error < 0.035, `motion model off by ${(error * 100).toFixed(2)}% for ${JSON.stringify(extra)}`)
    // Filament per feature adds up to the kernel's filament total.
    assert.ok(Math.abs(sum(filament) / (result.meters * 1000) - 1) < 0.002)
    assert.equal(filament[0], 0)
  }
})

test('speeds follow the G-code feed rates, including cooling slowdowns', async () => {
  const fast = await runSlice(knot(0.3), {
    ...profile,
    supports: false,
    brim: false,
    expert: { minLayerTime: 30 },
  })
  const free = await runSlice(knot(0.3), {
    ...profile,
    supports: false,
    brim: false,
    expert: { minLayerTime: 1 },
  })
  const top = (r: SliceResult) => {
    const l = r.layers[Math.floor(r.layers.length / 2)]
    let max = 0
    for (let i = 0; i < l.speeds!.length; i++) if (l.segments[i * 5 + 4]) max = Math.max(max, l.speeds![i])
    return { max, seconds: l.seconds! }
  }
  // A small part hits the minimum layer time: the kernel slows its extrusion to stretch the layer.
  assert.ok(top(fast).max < top(free).max)
  assert.ok(top(fast).seconds > top(free).seconds)
})
