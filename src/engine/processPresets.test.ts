import test from 'node:test'
import assert from 'node:assert/strict'
import { initial } from '../project'
import { applyProcess, makePreset, matchesProcess, parseLibrary, parsePreset } from './processPresets'
import { automatic } from './processSettings'

test('JSON process presets are nozzle-specific and preserve machine and material data', () => {
  const input = initial().settings
  const draft = { ...input, speed: 32, expert: { seam: 'Random' as const, zHop: 0.9 } }
  const saved = makePreset('  Résine ✦   ', draft)
  const copy = parsePreset(JSON.parse(JSON.stringify(saved)))
  assert.equal(copy.name, 'Résine ✦')
  const target = { ...input, printer: 'Creality K1', material: 'PETG', nozzleTemp: 235, bedTemp: 75 }
  const applied = applyProcess(target, copy)
  assert.equal(applied.printer, target.printer)
  assert.equal(applied.material, target.material)
  assert.equal(applied.nozzleTemp, target.nozzleTemp)
  assert.equal(applied.bedTemp, target.bedTemp)
  assert.equal(applied.speed, 32)
  assert.deepEqual(applied.expert, draft.expert)
  assert.ok(matchesProcess(applied, copy))
  assert.ok(!matchesProcess(target, copy))
  assert.ok(!matchesProcess({ ...applied, expert: { seam: 'Back' } }, copy))
  assert.throws(() => applyProcess({ ...target, nozzle: 0.6 }, copy), /nozzle/)
  assert.equal(applyProcess(applied, makePreset('Basic', input)).expert, undefined)
})

test('presets reject unsupported fields and invalid settings before applying', () => {
  const base = makePreset('My preset', initial().settings)
  const bad = [
    { version: 9 },
    { format: 'other' },
    { name: ' ' },
    { name: 'a\nb' },
    { name: 'x'.repeat(57) },
    { nozzle: -1 },
    { nozzle: '0.4' },
    { settings: [] },
    { settings: { speed: 42 } },
    { other: true },
    ...[
      { nozzleTemp: 205 },
      { printer: 'Custom Marlin' },
      { gcode: 'G28' },
      { fan: null },
      { speed: Infinity },
      { infill: 101 },
      { walls: 1.1 },
      { pattern: 'none' },
      { supportStyle: 5 },
      { expert: [] },
      { expert: { seam: 'Inside' } },
      { expert: { lineWidth: 0.8 } },
      { expert: { firstSpeed: 0 } },
      { expert: { zHop: 50 } },
      { expert: { skirtLoops: 2.5 } },
      { expert: JSON.parse('{"__proto__":{"a":"b"}}') },
    ].map((fields) => ({ settings: { ...base.settings, ...fields } })),
  ]
  for (const values of bad) assert.throws(() => parsePreset({ ...base, ...values }), JSON.stringify(values))
  assert.throws(() => parseLibrary([base, { ...base, name: 'MY PRESET' }]), /already exists/)
  assert.throws(() => parseLibrary(Array(101).fill(base)), /100/)
})

test('unset optional settings match their automatic values and never read as zero', () => {
  const input = initial().settings
  const sparse = parsePreset({
    format: 'zplane.process',
    version: 1,
    name: 'Hand written',
    nozzle: 0.4,
    settings: {
      layerHeight: 0.2,
      walls: 2,
      infill: 15,
      pattern: 'grid',
      supports: false,
      brim: false,
      speed: 50,
    },
  })
  const applied = applyProcess(input, sparse)
  assert.equal(applied.fan, undefined)
  assert.ok(matchesProcess(applied, sparse))
  const auto = automatic(applied)
  assert.deepEqual(auto, {
    topLayers: 4,
    bottomLayers: 3,
    supportAngle: 45,
    fan: 100,
    retraction: 5,
    brimWidth: 5,
    travelSpeed: 150,
  })
  assert.equal(automatic({ ...applied, material: 'PETG', printer: 'Creality K1' }).fan, 40)
  // Toggling a switch on and off leaves false where the preset has nothing.
  assert.ok(matchesProcess({ ...applied, ironing: false, skirt: false, topLayers: 4 }, sparse))
  assert.ok(!matchesProcess({ ...applied, topLayers: 5 }, sparse))
})
