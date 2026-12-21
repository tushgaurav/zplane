import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fromSettings,
  loadPrinters,
  parseSavedPrinter,
  printerStorageKey,
  storePrinters,
  type SavedPrinter,
} from './printerLibrary'
import { gcodeLimit } from './machine'

const voron: SavedPrinter = {
  format: 'zplane.printer',
  version: 1,
  name: 'Workshop Voron 0.2',
  bed: [120, 120, 120],
  machine: {
    definition: { flavor: 'klipper', nozzles: [0.4], retraction: 0.5, maxNozzle: 300, maxBed: 110 },
    start: 'PRINT_START BED=[bed_temperature_initial_layer_single] HOTEND=[nozzle_temperature_initial_layer]',
    end: 'PRINT_END',
  },
}
const ender: SavedPrinter = {
  format: 'zplane.printer',
  version: 1,
  name: 'Creality Ender-3 V2',
  machine: { start: 'G28\nM109 S{nozzle_temperature}' },
}

function memory() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

test('saved printers round trip through storage and detect writes from another tab', () => {
  const store = memory()
  let { raw, printers } = loadPrinters(store)
  assert.deepEqual(printers, [])
  raw = storePrinters(store, [voron, ender], raw)
  const loaded = loadPrinters(store)
  assert.deepEqual(loaded.printers, [voron, ender])
  store.setItem(printerStorageKey, JSON.stringify([ender]))
  assert.throws(() => storePrinters(store, [voron], raw), /another tab/)
  assert.throws(() => storePrinters(store, [voron, { ...voron, name: 'workshop voron 0.2' }], loaded.raw))
  store.setItem(printerStorageKey, '{bad')
  assert.throws(() => loadPrinters(store), SyntaxError)
})

test('printer files reject unknown keys, oversized text and built-in definitions', () => {
  assert.deepEqual(parseSavedPrinter(JSON.parse(JSON.stringify(voron))), voron)
  assert.deepEqual(parseSavedPrinter({ ...voron, name: '  Workshop Voron 0.2 ' }).name, voron.name)
  const bad: unknown[] = [
    null,
    [],
    { ...voron, version: 2 },
    { ...voron, format: 'zplane.process' },
    { ...voron, extra: 1 },
    { ...voron, bed: [5, 120, 120] },
    { ...voron, bed: undefined },
    { ...voron, machine: { start: 'G28' } },
    { ...voron, machine: { ...voron.machine, start: 'G28\x07' } },
    { ...voron, machine: { ...voron.machine, end: ' '.repeat(gcodeLimit + 1) } },
    { ...voron, name: 'Bambu Lab A1', bed: undefined },
    { ...ender, bed: [220, 220, 250] },
    { ...ender, machine: {} },
    { ...ender, machine: { ...ender.machine, definition: voron.machine.definition } },
    { ...ender, name: 'Bambu Lab A1' },
  ]
  for (const value of bad) assert.throws(() => parseSavedPrinter(value), JSON.stringify(value)?.slice(0, 80))
})

test('current settings describe a saved printer only when they carry machine settings', () => {
  const base = {
    bed: [120, 120, 120] as [number, number, number],
    printer: voron.name,
    machine: voron.machine,
  }
  assert.deepEqual(fromSettings(base as never), voron)
  assert.deepEqual(fromSettings({ ...base, printer: ender.name, machine: ender.machine } as never), ender)
  assert.equal(fromSettings({ ...base, printer: ender.name, machine: undefined } as never), undefined)
})

test('library printers with motion limits round trip and reject bad limits', () => {
  const store = memory()
  const definition = {
    ...voron.machine.definition!,
    retractSpeed: 35,
    zHop: 0.2,
    motion: { accelPrint: 8000, accelTravel: 12000, speedZ: 15 },
  }
  const printer = { ...voron, machine: { ...voron.machine, definition } }
  storePrinters(store, [printer], null)
  assert.deepEqual(loadPrinters(store).printers, [printer])
  const bad = {
    ...printer,
    machine: { ...printer.machine, definition: { ...definition, motion: { accel: 1 } } },
  }
  assert.throws(() => parseSavedPrinter(bad), /motion limits/)
  store.setItem(printerStorageKey, JSON.stringify([bad]))
  assert.throws(() => loadPrinters(store), /motion limits/)
})
