import test from 'node:test'
import assert from 'node:assert/strict'
import { initial } from '../project'
import { applyProcess, makePreset, matchesProcess, parseLibrary, parsePreset } from './processPresets'
import { automatic, expertLimits, nozzleBound, validateExpert } from './processSettings'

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
      { supportStyle: 'organic tree' },
      { spiral: 'yes' },
      { expert: { wallGenerator: 'arachne' } },
      { expert: { thinWalls: 1 } },
      { expert: { firstLayerHeight: 0.4 } },
      { expert: { outerLineWidth: 0.3 } },
      { expert: { raftLayers: 1.5 } },
      { expert: { fanOffLayers: -1 } },
      { expert: { pressureAdvance: 3 } },
      { expert: { flowRatio: 0 } },
      { expert: { treeDensity: 101 } },
      { expert: { sparseSpeed: '80' } },
      { expert: { arcFitting: true } },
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

test('older expert values keep working and new process options round-trip', () => {
  const input = initial().settings
  // Fractional values that earlier versions accepted stay valid.
  const legacy = { ...input, expert: { firstSpeed: 12.5, infillAngle: 22.5, zHop: 0.45 } }
  const legacyPreset = makePreset('Legacy', legacy)
  assert.deepEqual(applyProcess(input, legacyPreset).expert, legacy.expert)
  const draft = {
    ...input,
    spiral: true,
    supports: true,
    supportStyle: 'organic' as const,
    expert: {
      wallGenerator: 'Arachne' as const,
      thinWalls: true,
      firstLayerHeight: 0.28,
      outerLineWidth: 0.45,
      sparseSpeed: 120,
      raftLayers: 2,
      pressureAdvance: 0.04,
    },
  }
  const preset = parsePreset(JSON.parse(JSON.stringify(makePreset('Vase', draft))))
  const applied = applyProcess(input, preset)
  assert.equal(applied.spiral, true)
  assert.equal(applied.supportStyle, 'organic')
  assert.deepEqual(applied.expert, draft.expert)
  assert.ok(matchesProcess(applied, preset))
  assert.ok(!matchesProcess({ ...applied, spiral: false }, preset))
  assert.ok(!matchesProcess({ ...applied, expert: { ...draft.expert, thinWalls: false } }, preset))
  // Presets without the new keys switch vase mode off and match an explicit false.
  const plain = makePreset('Plain', input)
  assert.equal(applyProcess(applied, plain).spiral, undefined)
  assert.ok(matchesProcess({ ...input, spiral: false }, plain))
  // An override equal to its default prints the same, so it still matches.
  assert.ok(matchesProcess({ ...input, expert: { innerWallSpeed: input.speed, raftLayers: 0 } }, plain))
  // Filament temperatures never travel with a process preset.
  assert.throws(() => parsePreset({ ...plain, settings: { ...plain.settings, firstNozzleTemp: 215 } }))
  assert.ok(!('firstNozzleTemp' in makePreset('Hot', { ...input, firstNozzleTemp: 215 }).settings))
})

test('expert limits follow the nozzle and reject unknown keys', () => {
  assert.doesNotThrow(() => validateExpert({ outerLineWidth: 0.62, firstLayerHeight: 0.45 }, 0.6))
  assert.throws(() => validateExpert({ outerLineWidth: 0.62 }, 0.4), /Outer wall line width/)
  assert.throws(() => validateExpert({ firstLayerHeight: 0.45 }, 0.4), /First layer height/)
  assert.throws(() => validateExpert({ spiral: true }, 0.4), /Unknown/)
  for (const key of nozzleBound) assert.ok(key in expertLimits(0.4))
})
