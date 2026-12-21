import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry, CylinderGeometry } from 'three'
import type { Settings, SliceResult } from './index'
import { runSlice } from './kernel'
import { extruded, finishVase } from './vase'

const profile: Settings = {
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
  spiral: true,
}
const cylinder = (h = 20) =>
  new CylinderGeometry(15, 15, h, 96)
    .rotateX(Math.PI / 2)
    .translate(110, 110, h / 2)
    .toNonIndexed().attributes.position.array as Float32Array
// A box keeps its seam in one corner, so the kernel adds no travel between loops.
const box = (h = 20) =>
  new BoxGeometry(30, 30, h).translate(110, 110, h / 2).toNonIndexed().attributes.position
    .array as Float32Array

type Step = {
  layer: number
  from: number[]
  to: number[]
  e: number
  f: number
  rim: boolean
  level: boolean
}
// Read the file the way firmware does: positions and the feed rate carry over between moves.
function walk(gcode: string) {
  const at = [0, 0, 0],
    steps: Step[] = []
  let f = 0,
    layer = -1,
    rim = false
  for (const line of gcode.split('\n')) {
    const mark = /^; LAYER (\d+) /.exec(line)
    if (mark) layer = Number(mark[1])
    rim ||= line === '; level rim'
    if (!/^G[01] /.test(line)) continue
    const word = (key: string) => {
      const m = new RegExp(` ${key}(-?[\\d.]+)`).exec(line)
      return m ? Number(m[1]) : undefined
    }
    const from = [...at]
    at[0] = word('X') ?? at[0]
    at[1] = word('Y') ?? at[1]
    at[2] = word('Z') ?? at[2]
    f = word('F') ?? f
    const e = word('E') ?? 0
    if (e > 0 && (at[0] !== from[0] || at[1] !== from[1]))
      steps.push({ layer, from, to: [...at], e, f, rim, level: word('Z') === undefined })
  }
  return steps
}
const sum = (steps: Step[]) => steps.reduce((total, s) => total + s.e, 0)
const length = (s: Step) => Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
const solid = (r: SliceResult, layer: number) => {
  const { segments } = r.layers[layer]
  for (let i = 4; i < segments.length; i += 5) if (segments[i] === 4) return true
  return false
}
const close = (a: number, b: number, tolerance = 0.0011) => Math.abs(a - b) <= tolerance
const motion = (r: SliceResult) =>
  r.gcode
    .split('\n')
    .filter((line) => /^[GM]\d/.test(line))
    .join('\n')

test('a vase has a solid floor, then one wall that climbs a layer per loop up to the model height', async () => {
  const r = await runSlice(cylinder(), { ...profile, bottomLayers: 3 })
  assert.equal(r.layers.length, 100)
  for (let i = 0; i < 100; i++) assert.equal(solid(r, i), i < 3, `layer ${i}`)
  const steps = walk(r.gcode),
    floor = steps.filter((s) => s.layer < 3),
    spiral = steps.filter((s) => s.layer >= 3 && !s.rim)
  // The floor is printed flat at its own layer heights.
  assert.ok(floor.every((s) => s.level && close(s.to[2], (s.layer + 1) * 0.2)))
  // The spiral starts at the height of the floor and never comes back down.
  assert.ok(close(spiral[0].from[2], 0.6))
  assert.ok(spiral.every((s) => s.to[2] >= s.from[2] - 1e-9))
  for (let i = 3; i < 100; i++) {
    const loop = spiral.filter((s) => s.layer === i)
    assert.ok(close(loop[0].from[2], i * 0.2) && close(loop.at(-1)!.to[2], (i + 1) * 0.2), `loop ${i}`)
  }
  assert.ok(close(Math.max(...steps.map((s) => s.to[2])), 20))
})

test('every vase extrusion keeps its print feed rate and the file agrees with the estimate', async () => {
  for (const mesh of [box(), cylinder()]) {
    const r = await runSlice(mesh, { ...profile, bottomLayers: 3 })
    const steps = walk(r.gcode)
    // 300 mm/min is the Z feed. The kernel left it on the wall after every layer change.
    assert.equal(steps.filter((s) => s.f < 1200).length, 0)
    assert.ok(steps.filter((s) => s.layer > 3).every((s) => s.f === 3000))
    const seconds = steps.reduce((total, s) => total + (length(s) / s.f) * 60, 0)
    // Feed rates alone leave out acceleration, which slows the floor's short solid lines most.
    assert.ok(seconds > r.seconds * 0.5 && seconds < r.seconds * 1.05, `${seconds} against ${r.seconds}`)
    assert.ok(close(r.meters * 1000, sum(steps), 0.01))
  }
})

test('the spiral starts with the flow ramping in and ends by levelling the rim', async () => {
  const r = await runSlice(box(), { ...profile, bottomLayers: 3 })
  const steps = walk(r.gcode)
  const loop = (i: number) => steps.filter((s) => s.layer === i && !s.rim)
  const full = sum(loop(4))
  assert.ok(close(sum(loop(3)), full / 2, full * 0.01))
  const flow = loop(3).map((s) => s.e / length(s))
  assert.ok(flow.every((v, i) => !i || v > flow[i - 1]))
  assert.ok(loop(3).every((s) => length(s) <= 1.001))
  // The approach from the floor: retract, lift, travel, lower to the floor height, prime.
  assert.match(
    r.gcode.split('; LAYER 3 ')[1].split('\nG1 X')[0],
    /^Z0\.800\nM106 S255\nG1 E-5\.0000 F1800\nG1 Z1\.000 F300\nG0 X\S+ Y\S+ F\d+\nG1 Z0\.600 F300\nG1 E5\.0000 F1800\n;TYPE:Outer wall$/,
  )
  const rim = steps.filter((s) => s.rim)
  assert.ok(rim.length > 100 && rim.every((s) => s.level && close(s.to[2], 20)))
  assert.ok(close(sum(rim), full / 2, full * 0.01))
  const fade = rim.map((s) => s.e / length(s))
  assert.ok(fade.every((v, i) => !i || v < fade[i - 1]))
  // The rim loop closes where the spiral ended.
  assert.ok(Math.hypot(rim.at(-1)!.to[0] - rim[0].from[0], rim.at(-1)!.to[1] - rim[0].from[1]) < 0.01)
  assert.match(r.gcode, /; level rim\n[^;]+\n; end\n/)
})

test('with no bottom layers the first loop is level on the bed and the spiral starts above it', async () => {
  for (const firstLayerHeight of [0.2, 0.3]) {
    const r = await runSlice(box(), { ...profile, bottomLayers: 0, expert: { firstLayerHeight } })
    assert.ok(r.layers.every((_, i) => !solid(r, i)))
    const steps = walk(r.gcode).filter((s) => !s.rim)
    const first = steps.filter((s) => s.layer === 0)
    assert.ok(first.length >= 4 && first.every((s) => s.level && close(s.to[2], firstLayerHeight)))
    // A taller first layer used to send the second loop back down into the first.
    assert.ok(steps.every((s) => s.to[2] >= s.from[2] - 1e-9))
    const second = steps.filter((s) => s.layer === 1)
    assert.ok(
      close(second[0].from[2], firstLayerHeight) && close(second.at(-1)!.to[2], firstLayerHeight + 0.2),
    )
    // The loop ends where the next one starts, so there is no retraction or lift between them.
    assert.doesNotMatch(r.gcode.split('; LAYER 1 ')[1].split('; LAYER 2 ')[0], /G1 E-|G1 Z\S+ F300\nG0/)
  }
  const floor = await runSlice(box(), { ...profile, bottomLayers: 2, expert: { firstLayerHeight: 0.3 } })
  const steps = walk(floor.gcode).filter((s) => s.layer >= 2)
  assert.ok(close(steps[0].from[2], 0.5) && steps.every((s) => s.to[2] >= s.from[2] - 1e-9))
})

test('skirt and brim print with the floor while walls, infill, top layers, supports and raft stay out', async () => {
  const count = (r: SliceResult, layer: number) => {
    let n = 0
    const { segments } = r.layers[layer]
    for (let i = 4; i < segments.length; i += 5) if (segments[i] === 6) n++
    return n
  }
  const plain = await runSlice(cylinder(), { ...profile, bottomLayers: 3 })
  assert.equal(count(plain, 0), 0)
  const brim = await runSlice(cylinder(), { ...profile, bottomLayers: 3, brim: true, skirt: true })
  assert.ok(count(brim, 0) > 200 && count(brim, 1) === 0)
  assert.ok(brim.meters > plain.meters && brim.seconds > plain.seconds)
  const extras = await runSlice(cylinder(), {
    ...profile,
    bottomLayers: 3,
    walls: 4,
    infill: 60,
    topLayers: 6,
    supports: true,
    ironing: true,
    expert: { raftLayers: 3 },
  })
  assert.equal(motion(extras), motion(plain))
})

test('vase estimates include the floor and match with or without a file', async () => {
  const open = await runSlice(cylinder(), { ...profile, bottomLayers: 0 })
  const floor = await runSlice(cylinder(), { ...profile, bottomLayers: 4 })
  const solidPrint = await runSlice(cylinder(), { ...profile, spiral: false })
  assert.ok(floor.seconds > open.seconds + 60 && floor.grams > open.grams * 1.2)
  assert.ok(floor.seconds < solidPrint.seconds / 2 && floor.grams < solidPrint.grams / 2)
  const estimate = await runSlice(cylinder(), { ...profile, bottomLayers: 4 }, undefined, true)
  assert.deepEqual([estimate.seconds, estimate.grams, estimate.gcode], [floor.seconds, floor.grams, ''])
  // Bambu Lab printers preview the same paths and leave the file to Bambu Studio.
  const handoff = await runSlice(cylinder(), {
    ...profile,
    bottomLayers: 4,
    printer: 'Bambu Lab A1 mini',
    bed: [180, 180, 180],
  })
  assert.equal(handoff.gcode, '')
  assert.ok(handoff.seconds > 0 && solid(handoff, 3) && !solid(handoff, 4))
})

test('a model thinner than its floor is printed solid without a spiral', async () => {
  const r = await runSlice(box(0.6), { ...profile, bottomLayers: 5 })
  assert.equal(r.layers.length, 3)
  assert.ok(r.layers.every((_, i) => solid(r, i)))
  assert.ok(walk(r.gcode).every((s) => s.level))
  assert.doesNotMatch(r.gcode, /level rim/)
})

test('separate outlines in the entry loop are joined by travel, not by plastic', () => {
  const spiral = [
    '; kernel\n; LAYER 0 Z0.200\nG1 Z0.200 F300\nG0 X0.000 Y0.000 F6000\nG1 X10.000 Y0.000 Z0.300 E1.00000 F1200\nG1 X0.000 Y0.000 Z0.400 E1.00000\n',
    '; LAYER 1 Z0.400\nM106 S255\nG1 Z0.400 F300\n;TYPE:Outer wall\nG1 X10.000 Y0.000 Z0.450 E1.00000 F3000\nG0 X20.000 Y0.000 F6000\nG1 X30.000 Y0.000 Z0.600 E1.00000 F3000\n',
    '; LAYER 2 Z0.600\nG1 Z0.600 F300\n;TYPE:Outer wall\nG1 X0.000 Y0.000 Z0.800 E3.00000\n',
    '; end\n',
  ]
  const base = ['; other\n; LAYER 0 Z0.200\nM106 S0\nG1 Z0.200 F300\nG1 X5.000 Y5.000 E0.50000 F1200\n']
  const { chunks, share, filament } = finishVase(spiral, base, {
    height: 0.2,
    retract: 1,
    retractFeed: 1800,
    travelFeed: 6000,
    zFeed: 300,
    hop: 0.4,
  })
  assert.equal(
    chunks[0],
    '; kernel\n; LAYER 0 Z0.200\nM106 S0\nG1 Z0.200 F300\nG1 X5.000 Y5.000 E0.50000 F1200\n',
  )
  const entry = chunks[1].split('\n')
  assert.deepEqual(entry.slice(0, 8), [
    '; LAYER 1 Z0.400',
    'M106 S255',
    'G1 E-1.0000 F1800',
    'G1 Z0.600 F300',
    'G0 X0.000 Y0.000 F6000',
    'G1 Z0.200 F300',
    'G1 E1.0000 F1800',
    ';TYPE:Outer wall',
  ])
  assert.equal(entry[8], 'G1 X1.000 Y0.000 Z0.205 E0.00250 F3000')
  const jump = entry.indexOf('G0 X20.000 Y0.000 F6000')
  assert.equal(entry[jump - 1], 'G1 X10.000 Y0.000 Z0.250 E0.04750')
  // The move after the travel states its feed rate again.
  assert.equal(entry[jump + 1], 'G1 X21.000 Y0.000 Z0.265 E0.05250 F3000')
  assert.equal(entry.at(-2), 'G1 X30.000 Y0.000 Z0.400 E0.09750')
  // The next loop lost its repeated Z move, and nothing levels a rim that does not close.
  assert.equal(chunks[2], '; LAYER 2 Z0.600\n;TYPE:Outer wall\nG1 X0.000 Y0.000 Z0.600 E3.00000\n')
  assert.equal(chunks[3], '; end\n')
  assert.ok(close(filament, 0.5 + 1 + 3, 1e-6) && close(extruded(chunks), filament, 1e-9))
  // Time share: loops 1 and 2 of the three, weighted by length over feed rate.
  const weights = [20 / 1200, 20 / 3000, 30 / 3000]
  assert.ok(close(share, (weights[1] + weights[2]) / (weights[0] + weights[1] + weights[2]), 1e-9))
})
