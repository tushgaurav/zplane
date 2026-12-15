import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry } from 'three'
import { createSlicer } from 'three-slicer'
import { chainFills, chainStats, type ChainOptions } from './chain'
import { parameters, toStl } from './kernel'
import { samples } from '../models'
import { arrange, newPart, triangles } from '../project'
import type { Settings } from './types'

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
}
const options: ChainOptions = {
  center: [110, 110],
  minTravel: 2,
  inside: false,
  travelSpeed: 150,
  accel: 500,
  jerk: 9,
  retract: 0.5,
}
const box = (w = 60, d = 30, h = 3) =>
  new BoxGeometry(w, d, h).translate(110, 110, h / 2).toNonIndexed().attributes.position.array as Float32Array
const sample = (id: string, scale = 1) => {
  const part = { ...newPart('a', samples.find((m) => m.id === id)!.create()), scale: [scale, scale, scale] }
  return triangles(arrange([part as never], profile.bed), profile.bed)
}

type Raw = { gcode: string; paths: Float32Array; widths: Float32Array }
async function kernelLayers(points: Float32Array, s: Settings, limit = Infinity) {
  const { stl, maxZ } = toStl(points, s.bed)
  const slicer = await createSlicer()
  const layers: Raw[] = []
  try {
    const result = slicer.slice(stl, parameters(s, maxZ), {
      onLayer(layer) {
        if (layer.idx >= 0 && layer.paths.length && layers.length < limit)
          layers.push({ gcode: layer.gcode, paths: layer.paths.slice(), widths: layer.widths.slice() })
      },
    })
    assert.equal(result.error, undefined)
  } finally {
    slicer.dispose()
  }
  return layers
}

type Move = {
  from: number[]
  to: number[]
  e: number
  extruding: boolean
  f: number
  z: number
  type: string
  retracted: boolean
}
// Read a layer the way firmware does. Returns every XY move plus what else matters for safety.
function read(gcode: string) {
  const moves: Move[] = []
  const at = [NaN, NaN]
  let z = NaN,
    f = 0,
    type = '',
    retracted = false,
    retracts = 0,
    balance = 0
  const other: string[] = []
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';TYPE:')) type = line.slice(6)
    const word = (key: string) => {
      const m = new RegExp(` ${key}(-?[\\d.]+)`).exec(line)
      return m ? Number(m[1]) : undefined
    }
    if (!/^G[01] /.test(line)) {
      other.push(line)
      continue
    }
    f = word('F') ?? f
    z = word('Z') ?? z
    const x = word('X'),
      e = word('E') ?? 0,
      // A move too short for its plastic to show in five decimals still extrudes.
      extruding = x !== undefined && word('E') !== undefined
    if (x === undefined) {
      if (e < 0) {
        assert.ok(!retracted, 'retracted twice')
        retracted = true
        retracts++
      } else if (e > 0) {
        assert.ok(retracted, 'primed without a retraction')
        retracted = false
      }
      balance += e
      continue
    }
    const to = [x, word('Y')!]
    if (extruding) assert.ok(!retracted, 'extruding while retracted: ' + line)
    moves.push({ from: [...at], to, e, extruding, f, z, type, retracted })
    at[0] = to[0]
    at[1] = to[1]
  }
  assert.ok(Math.abs(balance) < 1e-9 && !retracted, 'retraction left open')
  return { moves, retracts, other, end: at }
}
const length = (m: Move) => Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1])
// An extrusion whatever its direction: sorted end points, height, amount and feed rate.
const key = (m: Move) =>
  [
    [m.from.map((v) => v.toFixed(3)).join(','), m.to.map((v) => v.toFixed(3)).join(',')].sort().join('>'),
    m.z.toFixed(3),
    m.e,
    m.f,
    m.type,
  ].join(' ')
// Which side of the line from a to b the point is on.
const side = (a: number[], b: number[], p: number[]) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
const copy = (layers: Raw[]) =>
  layers.map((l) => ({ gcode: l.gcode, paths: l.paths.slice(), widths: l.widths.slice() }))
const inside = { ...options, inside: true }
const filled = (type: string) => ['Sparse infill', 'Internal solid infill', 'Gap infill'].includes(type)

// Chains every layer and checks that nothing but the order and direction of fill lines changed.
function check(layers: Raw[], o = options) {
  const stats = chainStats()
  const total = {
    before: 0,
    after: 0,
    retractsBefore: 0,
    retractsAfter: 0,
    changed: 0,
    fillBefore: 0,
    fillAfter: 0,
    // Long moves between fill lines made without a retraction.
    down: 0,
  }
  for (const [index, layer] of layers.entries()) {
    const was = read(layer.gcode)
    const records = layer.paths.slice(),
      widths = layer.widths.slice()
    const gcode = chainFills(layer, o, stats)
    const now = read(gcode)
    const where = `layer ${index}`
    if (gcode !== layer.gcode) total.changed++
    // The same extrusions, the same other commands in the same order, the same end point.
    const extrusions = (r: typeof was) =>
      r.moves
        .filter((m) => m.extruding)
        .map(key)
        .sort()
    assert.deepEqual(extrusions(now), extrusions(was), where)
    assert.deepEqual(now.other, was.other, where)
    assert.deepEqual(now.end, was.end, where)
    // Everything outside the fills is untouched, move for move.
    const outside = (r: typeof was) =>
      r.moves.filter((m) => !filled(m.type) && m.extruding).map((m) => [m.from, m.to, m.e, m.f])
    assert.deepEqual(outside(now), outside(was), where)
    // Where the kernel retracted every long travel inside its fills, so does the result,
    // unless it may stay down inside the part. Then no such move crosses a wall, a surface
    // or anything else that is not a fill.
    const long = (r: typeof was) =>
      r.moves.filter((m, i) => i && !m.extruding && filled(m.type) && length(m) >= o.minTravel + 0.05)
    if (long(was).every((m) => m.retracted)) {
      const down = long(now).filter((m) => !m.retracted)
      if (!o.inside) assert.equal(down.length, 0, where + ' long travel without retraction')
      const solid = now.moves.filter((m) => m.extruding && !filled(m.type))
      for (const m of down)
        for (const wall of solid)
          assert.ok(
            !(
              side(wall.from, wall.to, m.from) * side(wall.from, wall.to, m.to) < 0 &&
              side(m.from, m.to, wall.from) * side(m.from, m.to, wall.to) <= 0
            ),
            `${where} travel ${m.from} to ${m.to} crosses ${wall.type} ${wall.from} to ${wall.to}`,
          )
      total.down += down.length
    }
    // The preview records follow the new order: one per XY move apart from the ones too
    // short to be written, each starting where the last ended, and the same set of extrusions.
    assert.equal(layer.paths.length, records.length)
    const p = layer.paths
    const reaches = (r: number, m: Move) =>
      p[r * 8 + 3] > 0 === m.extruding &&
      Math.abs(p[r * 8 + 4] + o.center[0] - m.to[0]) < 0.01 &&
      Math.abs(p[r * 8 + 5] + o.center[1] - m.to[1]) < 0.01
    let r = 0
    for (const m of now.moves) {
      while (r < p.length / 8 && !reaches(r, m)) {
        assert.ok(
          Math.hypot(p[r * 8 + 4] - p[r * 8], p[r * 8 + 5] - p[r * 8 + 1]) < 0.015,
          where + ' record ' + r,
        )
        r++
      }
      assert.ok(r < p.length / 8, where)
      assert.equal(p[r * 8 + 3] > 0, m.extruding, where)
      r++
    }
    for (let i = 1; i < p.length / 8; i++)
      for (const k of [0, 1, 2]) assert.equal(p[i * 8 + k], p[(i - 1) * 8 + 4 + k], where + ' record ' + i)
    const set = (a: Float32Array, b: Float32Array) => {
      const out: string[] = []
      for (let i = 0; i < a.length; i += 8)
        if (a[i + 3])
          out.push(
            [[a[i], a[i + 1]].join(','), [a[i + 4], a[i + 5]].join(',')].sort().join('>') +
              ` ${a[i + 2]} ${a[i + 3]} ${b[i / 8]}`,
          )
      return out.sort()
    }
    assert.deepEqual(set(p, layer.widths), set(records, widths), where)
    const travel = (r: typeof was, inFill: boolean) =>
      r.moves
        .filter((m, i) => i && !m.e && (!inFill || filled(m.type)))
        .reduce((sum, m) => sum + length(m), 0)
    total.before += travel(was, false)
    total.after += travel(now, false)
    total.fillBefore += travel(was, true)
    total.fillAfter += travel(now, true)
    total.retractsBefore += was.retracts
    total.retractsAfter += now.retracts
  }
  assert.equal(stats.retracts, total.retractsBefore)
  assert.equal(stats.savedRetracts, total.retractsBefore - total.retractsAfter)
  return { ...total, stats }
}

test('solid layers print as a zigzag: far less travel, a fraction of the retractions, same plastic', async () => {
  const r = check(await kernelLayers(box(), profile))
  console.log('box', r)
  assert.ok(r.fillAfter < r.fillBefore * 0.4, `${r.fillAfter} of ${r.fillBefore}`)
  assert.ok(r.retractsAfter < r.retractsBefore * 0.35, `${r.retractsAfter} of ${r.retractsBefore}`)
  assert.ok(r.stats.savedTravel > 0 && r.changed > 10)
})

test('holes, ribs and curved infill keep every extrusion on real models', async () => {
  for (const [id, scale, extra, limit] of [
    ['helix', 0.5, { pattern: 'grid' }, 60],
    ['gear', 1, { pattern: 'gyroid' }, 40],
    ['planter', 0.6, { pattern: 'honeycomb', infill: 25 }, 40],
    ['cube', 1, { pattern: 'triangles', supports: true }, 100],
    ['knot', 0.7, { pattern: 'cubic', supports: true, supportStyle: 'tree' }, 60],
  ] as const) {
    const layers = await kernelLayers(sample(id, scale), { ...profile, ...extra } as Settings, limit)
    const r = check(copy(layers))
    console.log(id, { ...r, stats: undefined })
    assert.ok(r.after <= r.before, id)
    assert.ok(r.retractsAfter <= r.retractsBefore && r.down === 0, id)
    // Staying down inside the part saves more retractions and never crosses a wall.
    const kept = check(layers, inside)
    console.log(id, 'inside', { ...kept, stats: undefined })
    assert.ok(kept.retractsAfter <= r.retractsAfter && kept.down > 0, id)
  }
})

test('retraction turned off stays off, and reduced infill retraction leaves it to this pass', async () => {
  const none = check(await kernelLayers(box(), { ...profile, retraction: 0 }))
  assert.equal(none.retractsBefore, 0)
  assert.equal(none.retractsAfter, 0)
  assert.ok(none.fillAfter < none.fillBefore * 0.4)
  // The kernel's own rule lets travel cross holes, so it is not asked while fills are reordered.
  const reduce = { ...profile, expert: { reduceInfillRetraction: true } }
  const { maxZ } = toStl(box(), profile.bed)
  assert.equal(parameters(reduce, maxZ).reduce_infill_retraction, false)
  assert.equal(
    parameters({ ...reduce, expert: { ...reduce.expert, orderInfill: false } }, maxZ)
      .reduce_infill_retraction,
    true,
  )
  const layers = await kernelLayers(box(), reduce)
  const plain = check(copy(layers))
  const reduced = check(layers, inside)
  console.log('reduced', { ...reduced, stats: undefined })
  assert.ok(reduced.retractsAfter < plain.retractsAfter && reduced.fillAfter < reduced.fillBefore * 0.4)
  // A gear has a bore and teeth for travel to cross.
  const gear = check(await kernelLayers(sample('gear'), { ...profile, infill: 20 }, 30), inside)
  console.log('gear inside', { ...gear, stats: undefined })
  assert.ok(gear.retractsAfter < gear.retractsBefore * 0.4 && gear.down > 100)
})

test('a layer the pass does not understand is returned untouched', () => {
  const gcode =
    ';TYPE:Sparse infill\nG0 X1.000 Y1.000 F9000\nG1 X2.000 Y2.000 E0.10000 F1200\nG0 X1.000 Y3.000 F9000\nG1 X5.000 Y5.000 E0.20000 F1200\nG0 X1.000 Y2.000 F9000\nG1 X9.000 Y9.000 E0.30000 F1200\n'
  // Three travels and three extrusions need six records. Five means the two are out of step.
  const paths = new Float32Array(5 * 8),
    widths = new Float32Array(5)
  assert.equal(chainFills({ gcode, paths, widths }, options, chainStats()), gcode)
  assert.ok(paths.every((v) => v === 0))
})

test('a fill of more than 1500 lines is ordered in pieces', () => {
  // One sparse fill of 1,600 lines, each printed left to right after a travel back.
  const lines = ['G1 Z0.4 F300', ';TYPE:Sparse infill'],
    records: number[] = [],
    widths: number[] = []
  let x = 100,
    y = 100
  const move = (nx: number, ny: number, e: boolean) => {
    records.push(x - 110, y - 110, 0.4, e ? 1 : 0, nx - 110, ny - 110, 0.4, e ? 3 : 0)
    widths.push(e ? 0.45 : 0)
    lines.push(
      e
        ? `G1 X${nx.toFixed(3)} Y${ny.toFixed(3)} E0.30000 F1200`
        : `G0 X${nx.toFixed(3)} Y${ny.toFixed(3)} F9000`,
    )
    x = nx
    y = ny
  }
  for (let k = 0; k < 1600; k++) {
    move(100, 100 + k * 0.025, false)
    move(110, 100 + k * 0.025, true)
  }
  lines.push(';TYPE:Outer wall')
  move(90, 90, false)
  move(130, 90, true)
  const layer = {
    gcode: lines.join('\n'),
    paths: new Float32Array(records),
    widths: new Float32Array(widths),
  }
  const r = check([layer], { ...options, minTravel: 50 })
  assert.equal(r.changed, 1)
  assert.ok(r.fillAfter < r.fillBefore * 0.05, `${r.fillAfter} of ${r.fillBefore}`)
})

test('a layer slowed to its minimum time keeps it, and larger layers stay above it', async () => {
  // Time at the feed rates written, which is what the pass budgets with.
  const feedTime = (gcode: string) => {
    let t = 0
    for (const m of read(gcode).moves) if (m.f > 0 && !Number.isNaN(m.from[0])) t += length(m) / (m.f / 60)
    return t
  }
  for (const [part, minLayerTime] of [
    [box(18, 18, 2), 15],
    [box(60, 30, 2), 0],
  ] as const) {
    // The kernel slows the small part's layers to 15 s.
    const layers = await kernelLayers(part, {
      ...profile,
      infill: 40,
      expert: { minLayerTime: minLayerTime || 1 },
    })
    const before = layers.map((l) => feedTime(l.gcode))
    // For the large part, a minimum just under its quickest layer.
    const min = minLayerTime || Math.min(...before) - 1
    const stats = chainStats()
    let kept = 0
    for (const [i, layer] of layers.entries()) {
      const gcode = chainFills(layer, { ...options, minLayerTime: min }, stats)
      const after = feedTime(gcode)
      if (gcode === layer.gcode) kept++
      if (before[i] < min) assert.equal(gcode, layer.gcode, `layer ${i}`)
      else assert.ok(after >= min - 1e-6 && after <= before[i] + 1e-6, `layer ${i}: ${after} of ${before[i]}`)
    }
    if (minLayerTime) assert.ok(kept > layers.length * 0.8, `${kept} of ${layers.length}`)
    else assert.ok(stats.savedTravel > 0)
  }
})
