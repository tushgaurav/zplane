import assert from 'node:assert/strict'
import test from 'node:test'
import data from 'three-slicer/data/filaments.js'
import { buildCatalog, searchCatalog } from './filamentCatalog'
import {
  filamentStorageKey,
  fitPrinter,
  fromOrca,
  fromProject,
  loadFilaments,
  parseSavedFilament,
  readOrcaFilament,
  sameFilament,
  storeFilaments,
  type SavedFilament,
} from './filamentLibrary'
import { builtInFilament, validateFilament } from './materials'
import { validate } from './validate'
import type { Settings } from './types'

const catalog = buildCatalog(data)
const library = (name: string) => fromOrca(catalog.settingsFor(name)!, name)

test('real OrcaSlicer presets map every field the kernel uses', () => {
  const pla = library('Generic PLA')
  assert.deepEqual(pla.notes, [])
  assert.deepEqual(pla.entry, {
    format: 'zplane.filament',
    version: 1,
    material: 'PLA',
    nozzleTemp: 220,
    bedTemp: 55,
    fan: 100,
    price: 20,
    filament: {
      name: 'Generic PLA',
      vendor: 'Generic',
      diameter: 1.75,
      density: 1.24,
      maxFlow: 12,
      flowRatio: 0.98,
      fanOffLayers: 1,
      fullFanLayer: 0,
      minLayerTime: 8,
    },
  })
  const petg = library('Generic PETG').entry
  assert.equal(petg.material, 'PETG')
  assert.deepEqual([petg.nozzleTemp, petg.bedTemp, petg.fan, petg.price], [255, 70, 90, 30])
  assert.deepEqual(
    [petg.filament.flowRatio, petg.filament.fanOffLayers, petg.filament.minLayerTime],
    [0.95, 3, 12],
  )
  const tpu = library('Generic TPU').entry
  assert.equal(tpu.filament.maxFlow, 3.2)
  assert.equal(tpu.filament.retraction, 0.4)
  const pacf = library('Generic PA-CF').entry
  assert.equal(pacf.material, 'PA-CF')
  assert.deepEqual([pacf.nozzleTemp, pacf.bedTemp, pacf.fan], [290, 100, 30])
  assert.deepEqual([pacf.filament.density, pacf.filament.maxFlow, pacf.filament.fullFanLayer], [1.04, 8, 2])
  const bambu = library('Bambu PLA Basic @BBL X1C').entry
  assert.equal(bambu.filament.vendor, 'Bambu Lab')
  assert.deepEqual([bambu.filament.maxFlow, bambu.filament.density, bambu.price], [21, 1.26, 24.99])
  // Pressure advance is only taken when the preset enables it.
  const advanced = data.presets.find(
    ([name]) => catalog.settingsFor(name)!.enable_pressure_advance?.toString() === 'true',
  )!
  const pa = library(advanced[0]).entry.filament.pressureAdvance
  assert.ok(pa! > 0 && pa! <= 2)
  assert.equal(library('Generic PLA').entry.filament.pressureAdvance, undefined)
})

test('every bundled preset maps to a valid filament', () => {
  let noted = 0
  for (const [name] of data.presets) {
    const { entry, notes } = library(name)
    assert.doesNotThrow(() => parseSavedFilament(JSON.parse(JSON.stringify(entry))), name)
    noted += +!!notes.length
  }
  // A handful use values outside Zplane's ranges, such as a 200 mm/s retraction.
  assert.ok(noted < data.presets.length / 10, String(noted))
})

test('the catalog folds printer variants and puts vendor-neutral generics first', () => {
  assert.equal(data.presets.length, 5999)
  assert.ok(catalog.entries.length > 900 && catalog.entries.length < 1300)
  const pla = catalog.entries.find((e) => e.name === 'Generic PLA')!
  assert.equal(pla.preset, 'Generic PLA')
  assert.ok(pla.variants > 40)
  assert.ok(
    catalog.entries.slice(0, 20).every((e) => e.vendor === 'Generic' && e.name.startsWith('Generic ')),
  )
  assert.equal(catalog.vendors[0], 'Generic')
  assert.ok(!catalog.entries.some((e) => /@/.test(e.name)))
  const found = searchCatalog(catalog.entries, 'petg cf')
  assert.ok(found.some((e) => e.name === 'Generic PETG-CF'))
  assert.ok(
    searchCatalog(catalog.entries, '', 'Polymaker', 'PLA').every(
      (e) => e.vendor === 'Polymaker' && e.type === 'PLA',
    ),
  )
  assert.deepEqual(searchCatalog(catalog.entries, 'no such filament zz'), [])
  assert.equal(catalog.settingsFor('No such preset'), null)
})

const sample = (): SavedFilament => ({ ...library('Generic PETG').entry, color: '#15a49a' })

test('saved filaments reject malformed and out-of-range input', () => {
  const good = sample()
  assert.deepEqual(parseSavedFilament(JSON.parse(JSON.stringify(good))), good)
  const bad: [unknown, RegExp][] = [
    [null, /Zplane filament JSON/],
    [[], /Zplane filament JSON/],
    [{ ...good, extra: 1 }, /Zplane filament JSON/],
    [{ ...good, format: 'zplane.printer' }, /version 1 Zplane filament/],
    [{ ...good, version: 2 }, /version 1/],
    [{ format: 'zplane.filament', version: 1, nozzleTemp: 999 }, /incomplete/],
    [{ ...good, material: '<script>' }, /material type/],
    [{ ...good, material: 'P'.repeat(25) }, /material type/],
    [{ ...good, nozzleTemp: 500 }, /Nozzle temperature/],
    [{ ...good, nozzleTemp: '220' }, /Nozzle temperature/],
    [{ ...good, bedTemp: -1 }, /Bed temperature/],
    [{ ...good, firstBedTemp: NaN }, /First layer bed/],
    [{ ...good, fan: 101 }, /Fan speed/],
    [{ ...good, price: -5 }, /Cost per kilogram/],
    [{ ...good, color: 'red' }, /hex color/],
    [{ ...good, filament: undefined }, /Invalid filament/],
    [{ ...good, filament: { ...good.filament, gcode: 'M104' } }, /Invalid filament/],
    [{ ...good, filament: { ...good.filament, name: '' } }, /filament name/],
    [{ ...good, filament: { ...good.filament, name: 'x'.repeat(81) } }, /filament name/],
    [{ ...good, filament: { ...good.filament, name: 'a\nb' } }, /filament name/],
    [{ ...good, filament: { ...good.filament, diameter: 0.5 } }, /Filament diameter/],
    [{ ...good, filament: { ...good.filament, density: undefined } }, /Density/],
    [{ ...good, filament: { ...good.filament, maxFlow: 0 } }, /volumetric/],
    [{ ...good, filament: { ...good.filament, flowRatio: 2 } }, /Flow ratio/],
    [{ ...good, filament: { ...good.filament, pressureAdvance: -0.1 } }, /Pressure advance/],
    [{ ...good, filament: { ...good.filament, fanOffLayers: 1.5 } }, /No cooling/],
    [{ ...good, filament: { ...good.filament, retractSpeed: 200 } }, /Retraction speed/],
    [{ ...good, filament: { ...good.filament, zHop: Infinity } }, /Z-hop/],
  ]
  for (const [value, error] of bad)
    assert.throws(() => parseSavedFilament(value), error, JSON.stringify(value))
})

test('settings validation accepts a filament type only with an embedded filament', () => {
  const s: Settings = {
    bed: [220, 220, 250],
    printer: 'Creality Ender-3 V2',
    material: 'PA-CF',
    nozzle: 0.4,
    layerHeight: 0.2,
    walls: 2,
    infill: 15,
    pattern: 'grid',
    supports: false,
    brim: false,
    speed: 50,
    nozzleTemp: 280,
    bedTemp: 100,
    filament: library('Generic PA-CF').entry.filament,
  }
  validate(s)
  assert.throws(() => validate({ ...s, material: 'PA CF; M104' }), /material type/)
  assert.throws(() => validate({ ...s, filament: { ...s.filament!, density: 9 } }), /Density/)
  assert.throws(() => validate({ ...s, filament: [] as never }), /Invalid filament/)
  assert.deepEqual(validateFilament(builtInFilament('PLA')), builtInFilament('PLA'))
})

test('the library stores, refuses duplicates and detects other tabs', () => {
  const values = new Map<string, string>()
  const store = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
  }
  assert.deepEqual(loadFilaments(store), { raw: null, filaments: [] })
  const raw = storeFilaments(store, [sample()], null)
  assert.deepEqual(loadFilaments(store).filaments, [sample()])
  assert.throws(() => storeFilaments(store, [sample(), sample()], raw), /already exists/)
  assert.throws(() => storeFilaments(store, [], null), /another tab/)
  storeFilaments(store, [], raw)
  assert.equal(values.get(filamentStorageKey), '[]')
  values.set(filamentStorageKey, '[{"format":"zplane.filament"}]')
  assert.throws(() => loadFilaments(store))
  assert.throws(() => storeFilaments(store, Array(101).fill(sample()), null), /up to 100/)
})

test('an OrcaSlicer user preset is read on top of its library parent', () => {
  const exported = {
    type: 'filament',
    name: 'Shop PETG',
    inherits: 'Generic PETG @System',
    from: 'User',
    filament_settings_id: ['Shop PETG'],
    nozzle_temperature: ['245'],
    nozzle_temperature_initial_layer: ['250'],
    filament_flow_ratio: ['0.93'],
    enable_pressure_advance: ['1'],
    pressure_advance: ['0.045'],
    filament_retraction_length: ['nil'],
    filament_cost: ['27.5'],
    default_filament_colour: ['#FF7138'],
    version: '2.3.0.4',
  }
  // OrcaSlicer writes booleans as "1" or "0".
  const { entry, notes } = readOrcaFilament(exported, (name) => catalog.settingsFor(name))
  assert.deepEqual(notes, [])
  assert.equal(entry.filament.name, 'Shop PETG')
  assert.deepEqual(
    [entry.nozzleTemp, entry.firstNozzleTemp, entry.bedTemp, entry.price],
    [245, 250, 70, 27.5],
  )
  assert.deepEqual([entry.filament.flowRatio, entry.filament.pressureAdvance], [0.93, 0.045])
  assert.equal(entry.filament.maxFlow, 12)
  assert.equal(entry.filament.retraction, undefined)
  assert.equal(entry.color, '#ff7138')
  const orphan = readOrcaFilament({ ...exported, inherits: 'Missing Parent' }, () => null)
  assert.match(orphan.notes[0], /Missing Parent is not in the bundled library/)
  assert.equal(orphan.entry.material, 'PLA')
  assert.equal(orphan.entry.nozzleTemp, 245)
  const hot = fromOrca(
    { filament_type: ['PEEK'], nozzle_temperature: ['480'], filament_density: ['12'] },
    'Hot',
  )
  assert.equal(hot.entry.nozzleTemp, 450)
  assert.equal(hot.entry.filament.density, 3.5)
  assert.equal(hot.notes.length, 2)
  assert.throws(
    () => readOrcaFilament({ type: 'machine', name: 'X1C' }, () => null),
    /machine preset, not a filament/,
  )
  assert.throws(() => readOrcaFilament([], () => null), /OrcaSlicer filament/)
  assert.throws(() => readOrcaFilament({ name: 'nothing' }, () => null), /OrcaSlicer filament/)
})

test('temperatures above the printer maximum are lowered with a note', () => {
  const { entry, notes } = fitPrinter({ ...library('Generic PA-CF').entry, firstNozzleTemp: 295 }, 260, 110)
  assert.deepEqual([entry.nozzleTemp, entry.firstNozzleTemp, entry.bedTemp], [260, 260, 100])
  assert.equal(notes.length, 2)
  assert.match(notes[0], /Nozzle temperature lowered from 290 to 260/)
  assert.deepEqual(fitPrinter(sample(), 300, 120).notes, [])
})

test('a project filament round trips through a saved entry', () => {
  const s = {
    material: 'PLA',
    nozzleTemp: 205,
    bedTemp: 60,
    fan: 100,
  } as Settings
  const generic = fromProject(s, 20)
  assert.deepEqual(generic.filament, builtInFilament('PLA'))
  const saved = sample()
  const back = fromProject(
    {
      ...s,
      material: saved.material,
      nozzleTemp: saved.nozzleTemp,
      bedTemp: saved.bedTemp,
      fan: saved.fan,
      filament: saved.filament,
    },
    saved.price,
    '#000000',
  )
  assert.ok(sameFilament(back, saved))
  assert.ok(!sameFilament(back, { ...saved, nozzleTemp: 250 }))
})
