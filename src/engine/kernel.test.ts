import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry } from 'three'
import { slice, type Settings, type SliceResult } from './index'
import { runSlice } from './kernel'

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
  for (const pattern of ['grid', 'rectilinear', 'triangles', 'gyroid', 'honeycomb', 'cubic'] as const) {
    const result = await runSlice(part, { ...profile, pattern, infill: 30 })
    assert.deepEqual(result.warnings, [])
    assert.ok(roles(result).has(3))
    traces.add(result.layers[10].segments.toString())
  }
  assert.equal(traces.size, 6)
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
