import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry, CylinderGeometry } from 'three'
import { slice, type Settings, type SliceResult } from './index'
import { runSlice, zMoves } from './kernel'
import type { MotionLimits } from './types'

const profile: Settings = {
  bed: [220, 180, 250],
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

function box(x: number, y: number, z = 0, width = 12, height = 6) {
  const geometry = new BoxGeometry(width, 12, height).translate(x, y, z + height / 2).toNonIndexed()
  return geometry.attributes.position.array as Float32Array
}

function roles(result: SliceResult) {
  const types = new Set<number>()
  for (const { segments } of result.layers) {
    for (let i = 4; i < segments.length; i += 5) types.add(segments[i])
  }
  return types
}

test('off-center model on a rectangular bed produces matching G-code and preview coordinates', async () => {
  const progress: number[] = []
  const result = await runSlice(box(140, 33), profile, (value) => progress.push(value))
  assert.ok(progress.length > 2 && progress.every((p, i) => !i || p > progress[i - 1]))
  assert.equal(progress.at(-1), 1)
  assert.equal(result.layers.length, 30)
  for (const layer of result.layers) {
    assert.equal(layer.widths.length, layer.segments.length / 5)
    assert.ok(layer.widths.some((width) => Math.abs(width - profile.nozzle * 1.05) < 0.001))
  }
  assert.equal(result.layers[0].z, 0.2)
  assert.equal(result.layers.at(-1)?.z, 6)
  assert.deepEqual(roles(result), new Set([0, 1, 3, 4]))
  const { gcode } = result
  assert.match(gcode, /G90\nM83/)
  assert.match(gcode, /M190 S60\nG28\nG1 Z5 /)
  assert.match(gcode, /M109 S205\nG92 E0/)
  assert.match(gcode, /M104 S0\nM140 S0\nM107\nM400\nM84\n$/)
  assert.equal(gcode.match(/^; LAYER /gm)?.length, result.layers.length)
  const extrusions = [...gcode.matchAll(/^G1 X([\d.]+) Y([\d.]+) E([\d.]+)/gm)]
  assert.ok(extrusions.length > 0)
  let n = 0
  for (const { segments } of result.layers) {
    for (let i = 0; i < segments.length; i += 5) {
      if (!segments[i + 4]) continue
      const x = segments[i + 2],
        y = segments[i + 3]
      assert.ok(x >= 134 && x <= 146 && y >= 27 && y <= 39)
      assert.ok(Math.abs(x - Number(extrusions[n][1])) < 0.001)
      assert.ok(Math.abs(y - Number(extrusions[n][2])) < 0.001)
      n++
    }
  }
  assert.equal(n, extrusions.length)
  const filamentMm = extrusions.reduce((sum, match) => sum + Number(match[3]), 0)
  assert.ok(Math.abs(filamentMm - result.meters * 1000) < 0.1)
  assert.ok(result.seconds > 0 && result.grams > 0)
  assert.deepEqual(result.warnings, [])
})

test('grid and tree supports add real paths underneath an overhang', async () => {
  const part = new Float32Array([...box(100, 83), ...box(100, 83, 6, 30, 1.2)])
  const bare = await runSlice(part, profile)
  assert.ok(!roles(bare).has(5))
  for (const supportStyle of ['grid', 'tree'] as const) {
    const supported = await runSlice(part, { ...profile, supports: true, supportStyle, brim: true })
    const types = roles(supported)
    assert.ok(types.has(5) && types.has(6))
    assert.ok(supported.grams > bare.grams)
  }
})

test('changing infill and layer height changes the toolpath, time and mass', async () => {
  const part = box(100, 83)
  const hollow = await runSlice(part, { ...profile, infill: 0 })
  const filled = await runSlice(part, { ...profile, pattern: 'gyroid', infill: 50, layerHeight: 0.1 })
  assert.ok(!roles(hollow).has(3) && roles(filled).has(3))
  assert.equal(filled.layers.length, 2 * hollow.layers.length)
  assert.ok(filled.grams > hollow.grams && filled.seconds > hollow.seconds)
  assert.match(filled.gcode, /pattern=gyroid/)
})

test('invalid jobs and off-bed ancillary paths cannot produce a download', async () => {
  await assert.rejects(runSlice(box(1, 100), profile), /build volume/)
  await assert.rejects(runSlice(box(7, 100), { ...profile, brim: true }), /Toolpaths exceed/)
  await assert.rejects(runSlice(box(100, 100), { ...profile, layerHeight: 0.5 }), /Layer height/)
  await assert.rejects(runSlice(box(100, 100), { ...profile, nozzleTemp: NaN }), /temperature/)
  await assert.rejects(runSlice(box(100, 100, 5), profile), /on the bed/)
  await assert.rejects(runSlice(new Float32Array(), profile), /mesh/)
  await assert.rejects(slice(box(100, 100), profile, undefined, AbortSignal.abort()), { name: 'AbortError' })
})

test('every offered infill pattern is supported and has a distinct trace', async () => {
  const part = box(90, 75)
  const traces = new Set<string>()
  for (const pattern of [
    'grid',
    'rectilinear',
    'triangles',
    'gyroid',
    'honeycomb',
    'cubic',
    'crosshatch',
  ] as const) {
    const result = await runSlice(part, { ...profile, pattern, infill: 30 })
    assert.deepEqual(result.warnings, [])
    assert.ok(roles(result).has(3))
    traces.add(result.layers[10].segments.toString())
  }
  assert.equal(traces.size, 7)
})

test('G-code respects build height and sanitizes user labels', async () => {
  const result = await runSlice(box(130, 85, 0, 10, 10), {
    ...profile,
    bed: [220, 180, 10],
    bedTemp: 0,
    nozzleTemp: 218,
    retraction: 0,
    printer: 'Workshop\nM112',
    material: 'PLA\r\nG90',
  })
  assert.ok(result.gcode.includes(';TIME:' + result.seconds))
  assert.ok(result.gcode.includes('M109 S218'))
  assert.doesNotMatch(result.gcode, /^M112|^M190|^G1 E-/m)
  for (const move of result.gcode.matchAll(/^G1 Z([\d.]+) F([\d.]+)/gm)) {
    assert.ok(Number(move[1]) <= 10)
    assert.ok(Number(move[2]) <= 300)
  }
})

test('preset comparison keeps the same estimates without retaining full paths', async () => {
  const mesh = box(110, 80)
  const full = await runSlice(mesh, profile)
  const summary = await runSlice(mesh, profile, undefined, true)
  assert.equal(summary.seconds, full.seconds)
  assert.equal(summary.grams, full.grams)
  assert.equal(summary.gcode, '')
  assert.equal(summary.layers.length, 0)
})

test('Ender-5 Pro uses the taller build volume and Marlin startup', async () => {
  const s = {
    ...profile,
    printer: 'Creality Ender-5 Pro',
    bed: [220, 220, 300] as Settings['bed'],
    layerHeight: 0.3,
  }
  const result = await runSlice(box(110, 110, 0, 12, 252), s)
  assert.equal(result.layers.at(-1)?.z, 252)
  assert.match(result.gcode, /;FLAVOR:Marlin/)
  assert.match(result.gcode, /^G28$/m)
  await assert.rejects(runSlice(box(110, 110), { ...s, nozzleTemp: 270 }), /temperature/)
})

test('K1 uses Klipper macros with the selected temperatures instead of Marlin startup and shutdown', async () => {
  const s = {
    ...profile,
    printer: 'Creality K1',
    bed: [220, 220, 250] as Settings['bed'],
    nozzleTemp: 232,
    bedTemp: 70,
  }
  const { gcode } = await runSlice(box(110, 110), s)
  assert.match(gcode, /;FLAVOR:Klipper/)
  assert.match(gcode, /^START_PRINT EXTRUDER_TEMP=232 BED_TEMP=70\nG90\nM83/m)
  assert.match(gcode, /END_PRINT\n$/)
  assert.doesNotMatch(gcode, /^(?:G28|M84|M190|M109)\b/m)
  await assert.rejects(runSlice(box(110, 110), { ...s, bedTemp: 110 }), /temperature/)
})

test('A1 profiles preview real layers without emitting a generic printer file', async () => {
  for (const [printer, size] of [
    ['Bambu Lab A1', 256],
    ['Bambu Lab A1 mini', 180],
  ] as const) {
    const s = { ...profile, printer, bed: [size, size, size] as Settings['bed'] }
    const result = await runSlice(box(size / 2, size / 2), s)
    assert.ok(result.layers.length && result.seconds && result.grams)
    assert.equal(result.gcode, '')
    await assert.rejects(runSlice(box(size - 3, size / 2), s), /build volume/)
    await assert.rejects(runSlice(box(80, 80), { ...s, nozzle: 0.5 }), /nozzle/)
    if (size === 180) await assert.rejects(runSlice(box(80, 80), { ...s, bedTemp: 95 }), /temperature/)
  }
})

test('each expert setting changes emitted tool motion for a pair of pillars and bridge', async () => {
  const part = new Float32Array([...box(100, 100), ...box(125, 100), ...box(112, 100, 6, 36, 2)])
  const settings = { ...profile, walls: 3, infill: 20, skirt: true }
  const commands = (r: SliceResult) =>
    r.gcode
      .split('\n')
      .filter((line) => line.startsWith('G'))
      .join('\n')
  const baseline = commands(await runSlice(part, settings))
  for (const expert of [
    { lineWidth: 0.49 },
    { seam: 'Aligned' },
    { wallOrder: 'Outer first' },
    { infillAngle: 17 },
    { firstSpeed: 12 },
    { bridgeSpeed: 12 },
    { retractSpeed: 43 },
    { zHop: 1.1 },
    { skirtLoops: 3 },
    { skirtDistance: 8 },
  ] as const) {
    const result = await runSlice(part, { ...settings, expert })
    assert.ok(commands(result) !== baseline, JSON.stringify(expert) + ' did not affect motion.')
    assert.deepEqual(result.warnings, [])
  }
})

test('large Z-hop overrides are suppressed close to the printer ceiling', async () => {
  const part = box(100, 80, 0, 12, 9)
  const result = await runSlice(part, { ...profile, bed: [220, 180, 10], skirt: true, expert: { zHop: 5 } })
  for (const [, z] of result.gcode.matchAll(/^G1 Z([\d.]+)/gm)) assert.ok(Number(z) <= 10)
})

// --- Process settings depth. Each setting must visibly change the kernel's output. ---

const cylinder = (r = 15, h = 20, x = 110, y = 90) => {
  const geometry = new CylinderGeometry(r, r, h, 96)
  return geometry
    .rotateX(Math.PI / 2)
    .translate(x, y, h / 2)
    .toNonIndexed().attributes.position.array as Float32Array
}
const slab = (x: number, y: number, z: number, w: number, d: number, h: number) =>
  new BoxGeometry(w, d, h).translate(x, y, z + h / 2).toNonIndexed().attributes.position.array as Float32Array
const motion = (r: SliceResult) =>
  r.gcode
    .split('\n')
    .filter((line) => /^[GM]\d/.test(line))
    .join('\n')
const count = (r: SliceResult, role: number, layer?: number) => {
  let n = 0
  for (const { segments } of layer === undefined ? r.layers : [r.layers[layer]])
    for (let i = 4; i < segments.length; i += 5) if (segments[i] === role) n++
  return n
}
// Feed rates in mm/min for each ;TYPE: section of the G-code.
function feeds(gcode: string) {
  const out: Record<string, Set<number>> = {}
  let type = ''
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';TYPE:')) type = line.slice(6)
    const f = /^G1 X\S+ Y\S+ E\S+ F(\d+)/.exec(line)
    if (f) (out[type] ??= new Set()).add(Number(f[1]))
  }
  return out
}
const wide = { ...profile, bed: [220, 220, 250] as Settings['bed'] }
const block = slab(110, 110, 0, 60, 60, 8)

test('spiral vase mode prints one rising outer wall and ignores walls, infill, top layers and supports', async () => {
  const vase = cylinder()
  const normal = await runSlice(vase, profile)
  const spiral = await runSlice(vase, { ...profile, spiral: true })
  const extras = await runSlice(vase, {
    ...profile,
    spiral: true,
    walls: 4,
    infill: 60,
    topLayers: 6,
    supports: true,
  })
  assert.equal(motion(extras), motion(spiral))
  // The floor is solid, everything above it is wall. See vase.test.ts for the floor, entry and rim.
  assert.deepEqual(roles(spiral), new Set([0, 1, 4]))
  assert.ok(roles(normal).has(3) && roles(normal).has(4))
  assert.ok(count(spiral, 4, 0) > 0 && count(spiral, 4, 50) === 0)
  // Z climbs during each layer instead of stepping between them.
  const layer = spiral.gcode.split('; LAYER 50 ')[1].split('; LAYER 51 ')[0]
  assert.ok(new Set(layer.match(/^G1 X\S+ Y\S+ Z(\S+)/gm)).size > 20)
  assert.ok(spiral.seconds < normal.seconds / 2 && spiral.grams < normal.grams / 2)
  assert.equal(spiral.layers.length, normal.layers.length)
})

test('wall generator, thin wall detection and one first-layer wall change the walls', async () => {
  const fin = new Float32Array([...slab(100, 90, 0, 0.6, 20, 6), ...slab(115, 90, 0, 6, 6, 6)])
  const classic = await runSlice(fin, profile)
  const arachne = await runSlice(fin, { ...profile, expert: { wallGenerator: 'Arachne' } })
  const widths = (r: SliceResult) => new Set(r.layers.flatMap((l) => [...l.widths].map((w) => w.toFixed(3))))
  assert.notEqual(motion(arachne), motion(classic))
  assert.ok(widths(arachne).size > widths(classic).size, 'Arachne should vary the bead width')
  const thin = await runSlice(fin, { ...profile, expert: { thinWalls: true } })
  assert.notEqual(motion(thin), motion(classic))
  // Arachne handles thin features itself, so the switch has no effect there.
  const both = await runSlice(fin, { ...profile, expert: { wallGenerator: 'Arachne', thinWalls: true } })
  assert.equal(motion(both), motion(arachne))
  const part = box(100, 83)
  const three = await runSlice(part, { ...profile, walls: 3 })
  const one = await runSlice(part, { ...profile, walls: 3, expert: { oneWallFirstLayer: true } })
  assert.equal(count(one, 1, 0) * 3, count(three, 1, 0))
  assert.equal(count(one, 1, 5), count(three, 1, 5))
})

test('per-feature line widths and the first layer height reach the toolpaths', async () => {
  const part = box(100, 83)
  const has = (r: SliceResult, layer: number, width: number) =>
    r.layers[layer].widths.some((w) => Math.abs(w - width) < 0.001)
  const base = await runSlice(part, profile)
  assert.ok(!has(base, 0, 0.5) && !has(base, 3, 0.46) && !has(base, 3, 0.48))
  const first = await runSlice(part, { ...profile, expert: { firstLineWidth: 0.5 } })
  assert.ok(has(first, 0, 0.5) && !has(first, 1, 0.5))
  const outer = await runSlice(part, { ...profile, expert: { outerLineWidth: 0.46 } })
  const inner = await runSlice(part, { ...profile, expert: { innerLineWidth: 0.48 } })
  assert.ok(has(outer, 3, 0.46) && has(inner, 3, 0.48))
  assert.notEqual(motion(outer), motion(inner))
  const tall = await runSlice(part, { ...profile, expert: { firstLayerHeight: 0.3 } })
  assert.equal(tall.layers[0].z, 0.3)
  assert.equal(tall.layers[1].z, 0.5)
  assert.equal(tall.layers.length, base.layers.length - 1)
  assert.match(tall.gcode, /^; LAYER 0 Z0\.300/m)
})

test('first layer temperatures heat up the start and switch back at layer 1', async () => {
  const part = box(100, 83)
  const s = { ...profile, firstNozzleTemp: 215, firstBedTemp: 65 }
  const { gcode } = await runSlice(part, s)
  const [start, rest] = gcode.split('; LAYER 1 ')
  assert.match(start, /^M140 S65$/m)
  assert.match(start, /^M190 S65\nG28/m)
  assert.match(start, /^M109 S215\nG92 E0/m)
  assert.match(rest, /^M104 S205\b/m)
  assert.match(rest, /^M140 S60\b/m)
  const plain = await runSlice(part, profile)
  assert.doesNotMatch(plain.gcode.split('; LAYER 1 ')[1], /^M104 S[1-9]/m)
  const k1 = await runSlice(box(110, 110), {
    ...s,
    printer: 'Creality K1',
    bed: [220, 220, 250],
  })
  assert.match(k1.gcode, /^START_PRINT EXTRUDER_TEMP=215 BED_TEMP=65$/m)
  await assert.rejects(runSlice(part, { ...s, firstNozzleTemp: 320 }), /First layer nozzle/)
})

test('per-feature speeds change their own feed rates and the time estimate', async () => {
  const base = await runSlice(block, wide)
  const f = feeds(base.gcode)
  assert.ok(f['Sparse infill'].has(3000) && !f['Sparse infill'].has(6000))
  for (const [expert, type] of [
    [{ outerWallSpeed: 30 }, 'Outer wall'],
    [{ innerWallSpeed: 90 }, 'Outer wall'],
    [{ sparseSpeed: 100 }, 'Sparse infill'],
    [{ solidSpeed: 110 }, 'Internal solid infill'],
  ] as const) {
    const value = Object.values(expert)[0] * 60
    const result = await runSlice(block, { ...wide, expert })
    assert.ok(feeds(result.gcode)[type].has(value), JSON.stringify(expert) + ' feed missing')
    assert.notEqual(result.seconds, base.seconds, JSON.stringify(expert) + ' did not change the time')
  }
  // The outer wall speed leaves infill at the general speed.
  const outer = await runSlice(block, { ...wide, expert: { outerWallSpeed: 30 } })
  assert.deepEqual(feeds(outer.gcode)['Sparse infill'], f['Sparse infill'])
  const shelf = new Float32Array([...slab(110, 110, 0, 30, 30, 6), ...slab(110, 110, 6, 70, 70, 1.2)])
  const supported = { ...wide, supports: true }
  const slow = await runSlice(shelf, supported)
  const fast = await runSlice(shelf, { ...supported, expert: { supportSpeed: 80 } })
  assert.ok(feeds(fast.gcode).Support.has(4800) && !feeds(slow.gcode).Support.has(4800))
  assert.ok(fast.seconds < slow.seconds)
})

test('support options change support paths and organic trees differ from the light tree', async () => {
  const shelf = new Float32Array([...slab(110, 110, 0, 30, 30, 6), ...slab(110, 110, 6, 70, 70, 1.2)])
  const s = { ...wide, supports: true }
  const support = (r: SliceResult) => count(r, 5)
  const grid = await runSlice(shelf, s)
  const lite = await runSlice(shelf, { ...s, supportStyle: 'tree' })
  const organic = await runSlice(shelf, { ...s, supportStyle: 'organic' })
  assert.ok(support(organic) > 0 && support(organic) !== support(lite) && support(lite) !== support(grid))
  for (const [style, expert] of [
    ['grid', { supportTopGap: 0.4 }],
    ['grid', { interfaceLayers: 0 }],
    ['grid', { supportXY: 1.2 }],
    ['grid', { supportSpacing: 1.5 }],
    ['tree', { treeDensity: 40 }],
    ['organic', { supportTopGap: 0.4 }],
    ['organic', { supportXY: 1.2 }],
  ] as const) {
    const before = { grid, tree: lite, organic }[style]
    const after = await runSlice(shelf, { ...s, supportStyle: style, expert })
    assert.notEqual(motion(after), motion(before), style + ' ' + JSON.stringify(expert))
  }
  // Spacing only shapes grid support and density only the light tree.
  assert.equal(
    motion(await runSlice(shelf, { ...s, supportStyle: 'tree', expert: { supportSpacing: 1.5 } })),
    motion(lite),
  )
  assert.equal(motion(await runSlice(shelf, { ...s, expert: { treeDensity: 40 } })), motion(grid))
  // A ledge printed over a lower step only gets support from the plate with this option.
  const ledge = new Float32Array([
    ...slab(110, 110, 0, 30, 20, 2),
    ...slab(100, 110, 2, 6, 20, 10),
    ...slab(110, 110, 12, 30, 20, 2),
  ])
  const everywhere = await runSlice(ledge, s)
  const plate = await runSlice(ledge, { ...s, expert: { buildPlateOnly: true } })
  assert.ok(support(plate) < support(everywhere) && plate.grams < everywhere.grams)
})

test('raft, brim gap and skirt height change adhesion paths', async () => {
  const part = box(100, 83)
  const base = await runSlice(part, { ...profile, brim: true, skirt: true })
  const raft = await runSlice(part, { ...profile, expert: { raftLayers: 2 } })
  assert.equal(raft.layers.length, 32)
  assert.ok(count(raft, 6, 0) > 0 && count(raft, 6, 1) > 0 && raft.grams > base.grams)
  // The raft is printed after the start sequence, before layer 0.
  assert.match(raft.gcode, /^M109 S205\nG92 E0\n; raft 0 /m)
  assert.match(raft.gcode, /^; raft 1 [^]*^; LAYER 0 /m)
  const gap = await runSlice(part, { ...profile, brim: true, skirt: true, expert: { brimGap: 1 } })
  assert.notEqual(motion(gap), motion(base))
  const skirt = await runSlice(part, { ...profile, brim: true, skirt: true, expert: { skirtHeight: 3 } })
  const skirtLayers = (r: SliceResult) =>
    r.gcode.split('; LAYER ').filter((l) => l.includes(';TYPE:Skirt')).length
  assert.equal(skirtLayers(base), 1)
  assert.equal(skirtLayers(skirt), 3)
})

test('scarf seams ramp Z along the outer wall and the length shapes the ramp', async () => {
  const vase = cylinder(12, 6)
  const plain = await runSlice(vase, profile)
  const scarf = await runSlice(vase, { ...profile, expert: { scarfSeam: true } })
  const longer = await runSlice(vase, { ...profile, expert: { scarfSeam: true, scarfLength: 25 } })
  const ramps = (r: SliceResult) => r.gcode.match(/^G1 X\S+ Y\S+ Z\S+ E/gm)?.length ?? 0
  assert.equal(ramps(plain), 0)
  assert.ok(ramps(scarf) > 0)
  assert.notEqual(motion(longer), motion(scarf))
})

test('ironing, overlap and flow settings change extrusion', async () => {
  const part = box(100, 83)
  const ironed = { ...profile, ironing: true }
  const base = await runSlice(part, ironed)
  const spacing = await runSlice(part, { ...ironed, expert: { ironingSpacing: 0.25 } })
  const flow = await runSlice(part, { ...ironed, expert: { ironingFlow: 30 } })
  const speed = await runSlice(part, { ...ironed, expert: { ironingSpeed: 60 } })
  assert.ok(spacing.seconds < base.seconds && flow.meters > base.meters && speed.seconds < base.seconds)
  const overlap = await runSlice(part, { ...profile, expert: { infillOverlap: 40 } })
  assert.notEqual(motion(overlap), motion(await runSlice(part, profile)))
  const plain = await runSlice(part, profile)
  const under = await runSlice(part, { ...profile, expert: { flowRatio: 0.9 } })
  assert.ok(Math.abs(under.meters / plain.meters - 0.9) < 0.01)
})

test('pressure advance is emitted for Marlin and Klipper only when set', async () => {
  const part = box(110, 110)
  const marlin = await runSlice(part, { ...wide, expert: { pressureAdvance: 0.05 } })
  assert.match(marlin.gcode, /^M109 S205\nM900 K0\.05\b.*\nG92 E0/m)
  const k1 = { ...wide, printer: 'Creality K1' }
  const klipper = await runSlice(part, { ...k1, expert: { pressureAdvance: 0.04 } })
  assert.match(klipper.gcode, /^SET_PRESSURE_ADVANCE ADVANCE=0\.04\b/m)
  assert.ok(klipper.gcode.indexOf('START_PRINT') < klipper.gcode.indexOf('SET_PRESSURE_ADVANCE'))
  for (const r of [await runSlice(part, wide), await runSlice(part, k1)])
    assert.doesNotMatch(r.gcode, /^(M900|SET_PRESSURE_ADVANCE)/m)
})

test('retraction travel, wall avoidance and infill retraction change travel moves', async () => {
  const part = new Float32Array([...box(100, 100), ...box(125, 100), ...box(112, 100, 6, 36, 2)])
  const retracts = (r: SliceResult) => r.gcode.match(/^G1 E-/gm)?.length ?? 0
  const base = await runSlice(part, profile)
  const far = await runSlice(part, { ...profile, expert: { minTravel: 10 } })
  assert.ok(retracts(far) < retracts(base) && far.seconds < base.seconds)
  const avoid = await runSlice(part, { ...profile, expert: { avoidCrossing: true } })
  assert.notEqual(motion(avoid), motion(base))
  // Travel between infill lines stays down by default. Off, every long move retracts.
  const infill = await runSlice(part, { ...profile, expert: { reduceInfillRetraction: false } })
  assert.ok(retracts(infill) > retracts(base) * 1.3, `${retracts(infill)} vs ${retracts(base)}`)
})

test('cooling layers and minimum layer time change fan commands and speed', async () => {
  const part = box(100, 83)
  const fanAt = (r: SliceResult, speed?: number) =>
    r.gcode
      .split('; LAYER ')
      .findIndex((l) => (speed ? l.includes('M106 S' + speed) : /^M106 S[1-9]/m.test(l))) - 1
  const base = await runSlice(part, profile)
  assert.equal(fanAt(base), 1)
  assert.equal(fanAt(base, 255), 3)
  const late = await runSlice(part, { ...profile, expert: { fanOffLayers: 3, fullFanLayer: 6 } })
  assert.equal(fanAt(late), 3)
  assert.equal(fanAt(late, 255), 6)
  const small = box(100, 83, 0, 10, 6)
  const quick = await runSlice(small, profile)
  const cool = await runSlice(small, { ...profile, expert: { minLayerTime: 20 } })
  assert.ok(cool.seconds > quick.seconds)
})

test('custom start and end G-code are expanded and still leave absolute XY and relative extrusion', async () => {
  const s: Settings = {
    ...profile,
    printer: 'Workshop Klipper',
    bed: [235, 235, 250],
    nozzle: 0.6,
    layerHeight: 0.3,
    nozzleTemp: 212,
    bedTemp: 58,
    machine: {
      definition: { flavor: 'klipper', nozzles: [0.4, 0.6], retraction: 1.2, maxNozzle: 280, maxBed: 110 },
      start: [
        'M82 ; absolute extrusion from a pasted profile',
        'PRINT_START BED=[bed_temperature_initial_layer_single] HOTEND={first_layer_temperature[0]}',
        'G1 X{first_layer_print_min[0]} Y{start_y} Z5 F3000',
        '',
      ].join('\n'),
      end: 'G1 Z{park_z} F300\nPRINT_END ; [material] {layer_count} layers\n',
    },
  }
  const result = await runSlice(box(120, 90), s)
  const { gcode } = result
  assert.match(gcode, /;FLAVOR:Klipper/)
  assert.match(gcode, /^PRINT_START BED=58 HOTEND=212$/m)
  assert.match(
    gcode,
    /^G1 X114\.315 Y95\.055 Z5 F3000\n; Zplane: absolute XY, relative extrusion\nG90\nM83\nG92 E0\n; LAYER 0 /m,
  )
  assert.match(gcode, /^G1 Z11 F300\nPRINT_END ; PLA 20 layers\n$/m)
  assert.doesNotMatch(gcode, /[{}]|\[[a-z_]+\]|START_PRINT|END_PRINT\n/)
  assert.equal(gcode.match(/^; LAYER /gm)?.length, result.layers.length)
  const extruded = [...gcode.matchAll(/^G1 X[\d.]+ Y[\d.]+ E([\d.]+)/gm)].reduce(
    (a, m) => a + Number(m[1]),
    0,
  )
  assert.ok(Math.abs(extruded - result.meters * 1000) < 0.1)
  // The default retraction comes from the user printer.
  assert.match(gcode, /^G1 E-1\.2000 /m)
  await assert.rejects(
    runSlice(box(120, 90), { ...s, machine: { ...s.machine, end: 'M117 [plate_name]' } }),
    /End G-code line 1: unknown placeholder/,
  )
  await assert.rejects(runSlice(box(120, 90), { ...s, nozzle: 0.8, layerHeight: 0.4 }), /nozzle/)
})

test('a built-in printer with a start override keeps its default end block', async () => {
  const { gcode } = await runSlice(box(100, 80), {
    ...profile,
    machine: { start: 'G28\nM109 S{nozzle_temperature}' },
  })
  assert.match(gcode, /; Custom start G-code\nG28\nM109 S205\n; Zplane/)
  assert.doesNotMatch(gcode, /M190 S60/)
  assert.match(gcode, /M104 S0\nM140 S0\nM107\nM400\nM84\n$/)
})

test('filament density, diameter and flow ratio change extrusion and mass', async () => {
  const part = box(100, 83)
  const generic = await runSlice(part, profile)
  const pla = { name: 'Shop PLA', diameter: 1.75, density: 1.24, maxFlow: 12, flowRatio: 1 }
  const same = await runSlice(part, { ...profile, filament: pla })
  // The built-in PLA and an identical filament slice the same.
  assert.equal(same.gcode, generic.gcode)
  assert.equal(same.grams, generic.grams)
  const heavy = await runSlice(part, { ...profile, filament: { ...pla, density: 2.48 } })
  assert.equal(heavy.meters, generic.meters)
  assert.ok(Math.abs(heavy.grams / generic.grams - 2) < 1e-9)
  // Thicker filament feeds less length for the same volume, so the mass stays put.
  const thick = await runSlice(part, { ...profile, filament: { ...pla, diameter: 2.85 } })
  assert.ok(Math.abs(thick.meters / generic.meters - (1.75 / 2.85) ** 2) < 0.01)
  assert.ok(Math.abs(thick.grams / generic.grams - 1) < 0.01)
  const e = (r: SliceResult) => Number(/^G1 X\S+ Y\S+ E([\d.]+)/m.exec(r.gcode.split('; LAYER 3 ')[1])![1])
  assert.ok(e(thick) < e(generic) * 0.4)
  assert.match(thick.gcode, /^; LAYER 0 /m)
  // Filament and process flow ratios multiply, as in OrcaSlicer.
  const under = await runSlice(part, { ...profile, filament: { ...pla, flowRatio: 0.9 } })
  assert.ok(Math.abs(under.meters / generic.meters - 0.9) < 0.01)
  const both = await runSlice(part, {
    ...profile,
    filament: { ...pla, flowRatio: 0.9 },
    expert: { flowRatio: 0.9 },
  })
  assert.ok(Math.abs(both.meters / generic.meters - 0.81) < 0.01)
})

test('the filament volumetric limit caps extrusion speed and lengthens the print', async () => {
  const fast = { ...wide, speed: 150 }
  const pla = { name: 'Shop PLA', diameter: 1.75, density: 1.24, maxFlow: 30, flowRatio: 1 }
  const open = await runSlice(block, { ...fast, filament: pla })
  const capped = await runSlice(block, { ...fast, filament: { ...pla, maxFlow: 3 } })
  const top = (r: SliceResult) =>
    Math.max(...[...r.gcode.matchAll(/^G1 X\S+ Y\S+ E\S+ F(\d+)/gm)].map((m) => +m[1]))
  assert.equal(top(open), 9000)
  // 3 mm³/s through a 0.42 × 0.2 mm bead with rounded sides, as OrcaSlicer models it, is about 40 mm/s.
  const bead = (0.42 - 0.2 * (1 - Math.PI / 4)) * 0.2
  assert.ok(Math.abs(top(capped) - (3 / bead) * 60) < 5, String(top(capped)))
  assert.ok(capped.seconds > open.seconds * 1.3, `${capped.seconds} vs ${open.seconds}`)
  assert.equal(capped.meters, open.meters)
  // The built-in TPU keeps its old 3 mm³/s cap.
  const tpu = await runSlice(block, { ...fast, material: 'TPU' })
  assert.ok(top(tpu) <= top(capped) * 1.1)
})

test('filament pressure advance, cooling and retraction reach the G-code unless an expert override is set', async () => {
  const part = box(100, 83)
  const pla = { name: 'Shop PLA', diameter: 1.75, density: 1.24, maxFlow: 12, flowRatio: 1 }
  const generic = await runSlice(part, profile)
  assert.doesNotMatch(generic.gcode, /^M900/m)
  const tuned = await runSlice(part, {
    ...profile,
    filament: { ...pla, pressureAdvance: 0.035, fanOffLayers: 3, fullFanLayer: 6, minLayerTime: 30 },
  })
  assert.match(tuned.gcode, /^M109 S205\nM900 K0\.035\b.*\nG92 E0/m)
  const fanAt = (r: SliceResult, speed?: number) =>
    r.gcode
      .split('; LAYER ')
      .findIndex((l) => (speed ? l.includes('M106 S' + speed) : /^M106 S[1-9]/m.test(l))) - 1
  assert.deepEqual([fanAt(generic), fanAt(generic, 255)], [1, 3])
  assert.deepEqual([fanAt(tuned), fanAt(tuned, 255)], [3, 6])
  assert.ok(tuned.seconds > generic.seconds)
  const expert = await runSlice(part, {
    ...profile,
    filament: { ...pla, pressureAdvance: 0.035, fanOffLayers: 3 },
    expert: { pressureAdvance: 0.06, fanOffLayers: 2 },
  })
  assert.match(expert.gcode, /^M900 K0\.06\b/m)
  assert.equal(fanAt(expert), 2)
  // Retraction length replaces the printer default; the Retraction field still wins when set.
  const twin = new Float32Array([...box(100, 100), ...box(125, 100)])
  const base = await runSlice(twin, profile)
  assert.match(base.gcode, /^G1 E-5\.0000 F1800$/m)
  const retracting = { ...pla, retraction: 1.2, retractSpeed: 40, zHop: 0.8, minTravel: 15 }
  const short = await runSlice(twin, { ...profile, filament: retracting })
  assert.match(short.gcode, /^G1 E-1\.2000 F2400$/m)
  assert.doesNotMatch(short.gcode, /^G1 E-5\.0000/m)
  const hops = (r: SliceResult) => new Set(r.gcode.match(/^G1 Z[\d.]+(?= F)/gm)).size
  assert.ok(hops(short) > hops(base))
  const retracts = (r: SliceResult) => r.gcode.match(/^G1 E-/gm)?.length ?? 0
  assert.ok(retracts(short) < retracts(base))
  const field = await runSlice(twin, { ...profile, retraction: 3, filament: retracting })
  assert.match(field.gcode, /^G1 E-3\.0000 F2400$/m)
})

test('a library filament prints its own temperatures and fan', async () => {
  const s: Settings = {
    ...profile,
    material: 'PETG',
    nozzleTemp: 255,
    bedTemp: 70,
    firstNozzleTemp: 250,
    fan: 90,
    filament: {
      name: 'Generic PETG',
      vendor: 'Generic',
      diameter: 1.75,
      density: 1.27,
      maxFlow: 12,
      flowRatio: 0.95,
    },
  }
  const { gcode } = await runSlice(box(100, 83), s)
  assert.match(gcode, /^M190 S70\nG28/m)
  assert.match(gcode, /^M109 S250\n/m)
  assert.match(gcode.split('; LAYER 1 ')[1], /^M104 S255\b/m)
  assert.match(gcode, /^M106 S230\b/m)
  assert.match(gcode, /\| PETG \|/)
})

test('printer motion limits drive the time estimate and the Z feed', async () => {
  const machine = (motion?: MotionLimits) => ({
    definition: {
      flavor: 'klipper' as const,
      nozzles: [0.4],
      retraction: 0.8,
      maxNozzle: 300,
      maxBed: 110,
      motion,
    },
  })
  const s: Settings = { ...profile, printer: 'Library Klipper', bed: [220, 220, 250], speed: 150 }
  const part = box(100, 100, 0, 40, 8)
  const plain = await runSlice(part, { ...s, machine: machine() })
  const slow = await runSlice(part, {
    ...s,
    machine: machine({ accelPrint: 500, accelTravel: 500, accelXY: 500 }),
  })
  const fast = await runSlice(part, {
    ...s,
    machine: machine({ accelPrint: 10000, accelTravel: 10000, accelXY: 10000, speedXY: 500, speedZ: 12 }),
  })
  const capped = await runSlice(part, { ...s, machine: machine({ speedXY: 60 }) })
  assert.ok(slow.seconds > plain.seconds * 1.05, `${slow.seconds} vs ${plain.seconds}`)
  assert.ok(fast.seconds < plain.seconds, `${fast.seconds} vs ${plain.seconds}`)
  assert.ok(capped.seconds > plain.seconds * 1.05, `${capped.seconds} vs ${plain.seconds}`)
  // Only the estimate and Z feed change. The toolpath is the same.
  assert.equal(fast.meters.toFixed(4), plain.meters.toFixed(4))
  assert.match(plain.gcode, /^G1 Z[\d.]+ F300$/m)
  assert.match(fast.gcode, /^G1 Z[\d.]+ F720$/m)
  // Layer changes follow the limit. The fixed start block keeps its own lift.
  assert.equal(fast.gcode.match(/^G1 Z[\d.]+ F300$/gm)?.length, 1)
})

test('feature widths, gap fill and first layer infill speeds, interface spacing and bridge flow', async () => {
  const part = new Float32Array([...block, ...slab(150, 110, 0, 0.9, 20, 8)])
  const base = await runSlice(part, wide)
  // Values equal to the defaults print exactly as before the settings existed.
  const same = {
    gapFillSpeed: 50,
    firstInfillSpeed: 20,
    topLineWidth: 0.42,
    bridgeFlow: 1,
    interfaceSpacing: 0.5,
  }
  assert.equal(motion(await runSlice(part, { ...wide, expert: same })), motion(base))
  const outer = { ...wide, expert: { outerWallSpeed: 37 } }
  assert.equal(
    motion(await runSlice(part, { ...outer, expert: { ...outer.expert, gapFillSpeed: 37 } })),
    motion(await runSlice(part, outer)),
  )
  const gap = await runSlice(part, { ...wide, expert: { gapFillSpeed: 91 } })
  assert.ok(feeds(gap.gcode)['Gap infill'].has(5460) && !feeds(base.gcode)['Gap infill'].has(5460))
  const firstFill = await runSlice(part, { ...wide, expert: { firstInfillSpeed: 35 } })
  const layer0 = (r: SliceResult) => feeds(r.gcode.split('; LAYER 1 ')[0])['Internal solid infill']
  assert.ok(layer0(firstFill).has(2100) && !layer0(base).has(2100))
  assert.ok(!feeds(firstFill.gcode.split('; LAYER 1 ')[1])['Internal solid infill'].has(2100))
  const has = (r: SliceResult, layer: number, width: number) =>
    r.layers[layer].widths.some((w) => Math.abs(w - width) < 0.001)
  const top = base.layers.length - 1
  for (const [expert, layer] of [
    [{ topLineWidth: 0.5 }, top],
    [{ sparseLineWidth: 0.5 }, 20],
    [{ solidLineWidth: 0.5 }, 1],
  ] as const) {
    const result = await runSlice(part, { ...wide, expert })
    assert.ok(has(result, layer, 0.5) && !has(base, layer, 0.5), JSON.stringify(expert))
    assert.notEqual(result.meters, base.meters, JSON.stringify(expert))
  }
  const shelf = new Float32Array([...slab(110, 110, 0, 30, 30, 6), ...slab(110, 110, 6, 70, 70, 1.2)])
  const s = { ...wide, supports: true }
  const supported = await runSlice(shelf, s)
  const thick = await runSlice(shelf, { ...s, expert: { supportLineWidth: 0.5 } })
  const supportWidths = (r: SliceResult) => {
    const out = new Set<string>()
    for (const { segments, widths } of r.layers)
      for (let i = 0; i < widths.length; i++) if (segments[i * 5 + 4] === 5) out.add(widths[i].toFixed(3))
    return out
  }
  assert.ok(supportWidths(thick).has('0.500') && !supportWidths(supported).has('0.500'))
  const dense = await runSlice(shelf, { ...s, expert: { interfaceSpacing: 0.2 } })
  assert.ok(dense.meters > supported.meters && motion(dense) !== motion(supported))
  const bridge = await runSlice(shelf, { ...wide, expert: { bridgeFlow: 0.8 } })
  const plain = await runSlice(shelf, wide)
  assert.ok(bridge.meters < plain.meters && motion(bridge) !== motion(plain))
})

test('infill lines are chained by nearest end, which cuts travel, retractions and time', async () => {
  const part = slab(110, 110, 0, 60, 30, 6)
  const plain = await runSlice(part, { ...wide, expert: { orderInfill: false } })
  const chained = await runSlice(part, wide)
  const retractions = (r: SliceResult) => (r.gcode.match(/^G1 E-/gm) ?? []).length
  // Distance moved without extruding, from the preview's own records.
  const travel = (r: SliceResult) =>
    r.layers.reduce((sum, { segments: s }) => {
      for (let i = 0; i < s.length; i += 5)
        if (!s[i + 4]) sum += Math.hypot(s[i + 2] - s[i], s[i + 3] - s[i + 1])
      return sum
    }, 0)
  assert.ok(retractions(chained) < retractions(plain) / 2, `${retractions(chained)} of ${retractions(plain)}`)
  assert.ok(travel(chained) < travel(plain) / 3, `${travel(chained)} of ${travel(plain)}`)
  assert.ok(chained.seconds < plain.seconds * 0.75 && chained.seconds > plain.seconds * 0.4)
  // The same plastic goes down, and the preview has the same moves in a new order.
  assert.equal(chained.meters, plain.meters)
  assert.equal(chained.layers.length, plain.layers.length)
  chained.layers.forEach((layer, i) => {
    assert.equal(layer.segments.length, plain.layers[i].segments.length)
    assert.equal(count(chained, 2, i), count(plain, 2, i))
  })
  // The time the file's own feed rates add up to, ignoring acceleration, stays below the estimate and near it.
  let f = 0,
    seconds = 0
  const at = [NaN, NaN, 0]
  for (const line of chained.gcode.split('\n')) {
    if (!/^G[01] /.test(line)) continue
    const word = (key: string) => Number(new RegExp(` ${key}(-?[\\d.]+)`).exec(line)?.[1] ?? NaN)
    f = word('F') || f
    const to = [word('X'), word('Y'), word('Z')].map((v, i) => (Number.isNaN(v) ? at[i] : v))
    const d = Math.hypot(to[0] - at[0], to[1] - at[1], to[2] - at[2]) || Math.abs(word('E')) || 0
    seconds += d / (f / 60)
    at.splice(0, 3, ...to)
  }
  assert.ok(
    seconds > chained.seconds * 0.6 && seconds < chained.seconds * 1.02,
    `${seconds} of ${chained.seconds}`,
  )
  // A vase has no fills, so the switch changes nothing there.
  const vase = cylinder()
  const spiral = await runSlice(vase, { ...profile, spiral: true })
  const off = await runSlice(vase, { ...profile, spiral: true, expert: { orderInfill: false } })
  assert.equal(off.gcode, spiral.gcode)
})

test('a wall that starts a layer without a travel keeps its print feed after the Z move', async () => {
  const code = zMoves(300)
  assert.equal(
    code('G1 X1 Y1 E0.1 F1200\n') + code('G1 Z0.4 F9000\nG1 X2 Y1 E0.1\nG1 X3 Y1 E0.1\n'),
    'G1 X1 Y1 E0.1 F1200\nG1 Z0.4 F300\nG1 X2 Y1 E0.1 F1200\nG1 X3 Y1 E0.1\n',
  )
  // A move that sets its own feed is left alone.
  assert.equal(code('G1 Z0.6 F9000\nG0 X5 Y5 F9000\n'), 'G1 Z0.6 F300\nG0 X5 Y5 F9000\n')
  // A one-wall cylinder has its seam in one place, so most layers start right where the last one ended.
  const r = await runSlice(
    new CylinderGeometry(20, 20, 10, 64)
      .rotateX(Math.PI / 2)
      .translate(110, 110, 5)
      .toNonIndexed().attributes.position.array as Float32Array,
    { ...profile, walls: 1, infill: 0, topLayers: 0, brim: false },
  )
  let feed = 0,
    slow = 0
  for (const line of r.gcode.split('\n')) {
    if (!/^G[01] /.test(line)) continue
    const f = / F([\d.]+)/.exec(line)
    if (f) feed = Number(f[1])
    if (/ X/.test(line) && / E[\d.]/.test(line) && feed <= 300) slow++
  }
  assert.equal(slow, 0)
})

test('reordering infill leaves a layer slowed for cooling at its minimum time', async () => {
  const part = slab(110, 110, 0, 18, 18, 4)
  const settings = { ...wide, expert: { minLayerTime: 15 } }
  const plain = await runSlice(part, { ...settings, expert: { ...settings.expert, orderInfill: false } })
  const chained = await runSlice(part, settings)
  assert.ok(chained.seconds >= plain.seconds * 0.97, `${chained.seconds} of ${plain.seconds}`)
  for (const r of [plain, chained]) assert.ok(r.seconds >= 15 * r.layers.length, `${r.seconds}`)
})
