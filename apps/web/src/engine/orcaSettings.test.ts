// The settings files Zplane writes for OrcaSlicer, checked without running it: what wins between a vendor
// preset and Zplane, how values are written, how start and end G-code are translated, and which presets a
// project asks for. orcaCli.test.ts checks the same files against OrcaSlicer itself.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { OrcaBase, OrcaConfig } from '@zplane/bridge'
import { loadProject, saveProject } from '../io/project'
import { pack, unpack } from '../io/serialize'
import { demo } from '../project'
import { activeEngine, unsupported } from './engines'
import { fillMarkers, markers, orcaGcode } from './orca/gcode'
import { baseRequest, usableFilament } from './orca/names'
import { orcaFiles } from './orca/settings'
import type { Settings } from './types'
import { validate } from './validate'

const k1: OrcaBase = JSON.parse(readFileSync(new URL('./orca/fixtures/k1.json', import.meta.url), 'utf8'))

const marlin: Settings = {
  bed: [220, 220, 250],
  printer: 'Custom Marlin',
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
const klipper: Settings = { ...marlin, printer: 'Creality K1', speed: 120 }

const value = (config: OrcaConfig, key: string) => config[key]

test('every value is text, as OrcaSlicer requires', () => {
  for (const files of [orcaFiles(marlin), orcaFiles(klipper, k1)])
    for (const config of [files.machine, files.process, files.filament])
      for (const [key, v] of Object.entries(config))
        assert.ok(
          typeof v === 'string' || (Array.isArray(v) && v.every((item) => typeof item === 'string')),
          `${config.type} ${key}`,
        )
})

test('Zplane’s values win over the vendor preset, which fills in everything else', () => {
  const files = orcaFiles({ ...klipper, retraction: 1.3, infill: 22 }, k1)
  // Zplane's own.
  assert.deepEqual(value(files.machine, 'retraction_length'), ['1.3'])
  assert.equal(value(files.process, 'sparse_infill_density'), '22%')
  assert.deepEqual(value(files.filament, 'nozzle_temperature'), ['205'])
  // The vendor's, which Zplane has no setting for.
  for (const key of ['machine_pause_gcode', 'extruder_clearance_radius', 'printer_model'])
    assert.deepEqual(value(files.machine, key), k1.machine!.config[key], key)
  // Bookkeeping from the vendor file is left out: the files stand alone, with nothing to inherit.
  for (const config of [files.machine, files.process, files.filament]) {
    for (const key of ['inherits', 'setting_id', 'compatible_printers', 'instantiation', 'filament_id'])
      assert.equal(Object.hasOwn(config, key), false, `${config.type} ${key}`)
    assert.equal(config.from, 'User')
  }
  assert.deepEqual(
    [files.machine.type, files.process.type, files.filament.type],
    ['machine', 'process', 'filament'],
  )
  assert.deepEqual(
    [files.machine.name, files.process.name, files.filament.name],
    ['Creality K1', 'Zplane process', 'Generic PLA'],
  )
})

test('numbers, lists, percentages and choices are written the way OrcaSlicer reads them', () => {
  const files = orcaFiles({
    ...marlin,
    nozzle: 0.6,
    supports: true,
    supportStyle: 'organic',
    expert: { seam: 'Nearest', infillOverlap: 12.5 },
  })
  assert.deepEqual(value(files.machine, 'printable_area'), ['0x0', '220x0', '220x220', '0x220'])
  assert.equal(value(files.machine, 'printable_height'), '250')
  assert.deepEqual(value(files.machine, 'nozzle_diameter'), ['0.6'])
  assert.equal(value(files.machine, 'gcode_flavor'), 'marlin')
  assert.equal(value(files.process, 'seam_position'), 'nearest')
  assert.equal(value(files.process, 'infill_wall_overlap'), '12.5%')
  assert.equal(value(files.process, 'support_type'), 'tree(auto)')
  assert.equal(value(files.process, 'support_style'), 'organic')
  assert.equal(value(files.process, 'sparse_infill_pattern'), 'grid')
  // Each build plate type heats to the project's temperatures, whichever plate the printer is set to.
  for (const plate of ['cool', 'textured_cool', 'eng', 'hot', 'textured', 'supertack']) {
    assert.deepEqual(value(files.filament, `${plate}_plate_temp`), ['60'], plate)
    assert.deepEqual(value(files.filament, `${plate}_plate_temp_initial_layer`), ['60'], plate)
  }
  // Without a printer preset: no firmware limits in the G-code, and a gentle acceleration.
  assert.equal(value(files.machine, 'emit_machine_limits_to_gcode'), '0')
  assert.deepEqual(value(files.machine, 'machine_max_acceleration_x'), ['1500', '1500'])
})

test('each layer change resets the extruder once', () => {
  // The built-in blocks for a printer without a preset have no G92 E0, so it is added.
  assert.equal(value(orcaFiles(marlin).machine, 'layer_change_gcode'), 'G92 E0')
  // The K1's preset has it already.
  assert.match(String(k1.machine!.config.before_layer_change_gcode), /G92 E0/)
  assert.equal(Object.hasOwn(orcaFiles(klipper, k1).own.machine, 'layer_change_gcode'), false)
  // A vendor block that does other things keeps them.
  const base: OrcaBase = {
    ...k1,
    machine: {
      ...k1.machine!,
      config: { ...k1.machine!.config, before_layer_change_gcode: ';BEFORE', layer_change_gcode: 'M117 Up' },
    },
  }
  assert.equal(value(orcaFiles(klipper, base).machine, 'layer_change_gcode'), 'M117 Up\nG92 E0')
})

test('a vendor’s start and end G-code pass through untouched', () => {
  const files = orcaFiles(klipper, k1)
  assert.equal(value(files.machine, 'machine_start_gcode'), k1.machine!.config.machine_start_gcode)
  assert.equal(value(files.machine, 'machine_end_gcode'), k1.machine!.config.machine_end_gcode)
  assert.equal(files.markers, false)
})

test('start G-code from Zplane’s editor is written in OrcaSlicer’s language', () => {
  const start = [
    'M190 S{bed_temperature}',
    'M109 S{nozzle_temperature[0]} ; {material}',
    'M117 {layer_count} layers',
    'EXCLUDE_OBJECT_DEFINE POLYGON=[[1,2],[3,4]]',
    'G1 X{first_layer_print_min[0]} Y{first_layer_print_max[1]}',
    'G1 X{start_x} Y{start_y} Z{park_z}',
  ].join('\n')
  const s: Settings = { ...marlin, firstBedTemp: 65, machine: { start, end: 'G1 Z{park_z} ; {max_layer_z}' } }
  const files = orcaFiles(s)
  assert.equal(
    value(files.machine, 'machine_start_gcode'),
    [
      'M190 S65',
      'M109 S205 ; PLA',
      'M117 [total_layer_count] layers',
      'EXCLUDE_OBJECT_DEFINE POLYGON={"["}{"["}1,2],{"["}3,4]]',
      'G1 X{first_layer_print_min[0]} Y{first_layer_print_max[1]}',
      `G1 X${markers.start_x} Y${markers.start_y} Z${markers.park_z}`,
    ].join('\n'),
  )
  assert.equal(value(files.machine, 'machine_end_gcode'), 'G1 Z{min(250, max_layer_z + 5)} ; {max_layer_z}')
  assert.equal(files.markers, true)
})

test('a block that cannot be written fails the slice with the line to fix', () => {
  assert.throws(
    () => orcaGcode('G28\nM117 {nonsense}', 'start', marlin),
    /^Error: Start G-code line 2: .*Printer\.$/,
  )
  assert.throws(() => orcaGcode('G1 X{start_x[2]}', 'end', marlin), /^Error: End G-code line 1: /)
  assert.throws(() => orcaGcode('M117 {', 'start', marlin), /^Error: Start G-code line 1: /)
  // A Zplane block for a printer with a vendor preset is still translated.
  const files = orcaFiles(
    { ...klipper, machine: { start: 'START_PRINT EXTRUDER_TEMP={nozzle_temperature}' } },
    k1,
  )
  assert.equal(value(files.machine, 'machine_start_gcode'), 'START_PRINT EXTRUDER_TEMP=205')
})

test('values only the finished file knows are filled in, or the slice fails', () => {
  const gcode = [
    '; HEADER_BLOCK_START',
    '; max_z_height: 12.40',
    '; HEADER_BLOCK_END',
    `G1 X${markers.start_x} Y${markers.start_y}`,
    `G1 Z${markers.park_z} ; ${markers.max_layer_z}`,
    ';LAYER_CHANGE',
    'G1 Z.2 F600',
    'G1 X40.5 Y-2 F9000',
    'G1 X50 Y30 E1',
  ].join('\n')
  const filled = fillMarkers(gcode, 15)
  assert.match(filled, /^G1 X40\.5 Y-2$/m)
  assert.match(filled, /^G1 Z15 ; 12\.4$/m)
  assert.equal(filled.includes('@ZPLANE_'), false)
  // No layers, so no first move.
  assert.throws(() => fillMarkers(`G1 X${markers.start_x}`, 15), /could not be completed/)
  // Nothing to fill leaves the text as it is.
  assert.equal(fillMarkers('G28', 15), 'G28')
})

test('a vase turns off what a vase cannot print', () => {
  const files = orcaFiles({ ...marlin, spiral: true, supports: true, ironing: true }, {}, { parts: 2 })
  assert.equal(value(files.process, 'spiral_mode'), '1')
  assert.equal(value(files.process, 'wall_loops'), '1')
  assert.equal(value(files.process, 'top_shell_layers'), '0')
  assert.equal(value(files.process, 'sparse_infill_density'), '0%')
  assert.equal(value(files.process, 'enable_support'), '0')
  assert.equal(value(files.process, 'ironing_type'), 'no ironing')
  assert.equal(value(files.process, 'print_sequence'), 'by object')
})

test('a project asks for the presets named like its printer and filament', () => {
  const k1Request = baseRequest(klipper)
  assert.equal(k1Request.machine[0], 'Creality K1 (0.4 nozzle)')
  assert.ok(k1Request.machine.includes('Creality K1 0.4 nozzle'))
  assert.deepEqual(k1Request.filament, [
    'Generic PLA @Creality K1-all',
    'Generic PLA @K1-all',
    'Generic PLA @Creality',
    'Generic PLA @System',
    'Generic PLA',
  ])
  assert.equal(k1Request.layerHeight, 0.2)
  assert.equal(Object.hasOwn(k1Request, 'process'), false)
  // A custom printer has no preset; a chosen process preset is asked for by name.
  const custom = baseRequest({ ...marlin, orcaProcess: '0.20mm Standard @Creality K1 (0.4 nozzle)' })
  assert.deepEqual(custom.machine, [])
  assert.equal(custom.process, '0.20mm Standard @Creality K1 (0.4 nozzle)')
  // Bambu Lab printers name their filament variants by printer code.
  const a1 = baseRequest({ ...marlin, printer: 'Bambu Lab A1 mini', bed: [180, 180, 180], nozzle: 0.2 })
  assert.deepEqual(a1.filament.slice(0, 2), ['Generic PLA @BBL A1M 0.2 nozzle', 'Generic PLA @BBL A1M'])
})

test('a bare filament name only matches the user’s own preset, except on Bambu Lab printers', () => {
  assert.equal(usableFilament(klipper, { name: 'Generic PLA', source: 'system' }), false)
  assert.equal(usableFilament(klipper, { name: 'Generic PLA', source: 'user' }), true)
  assert.equal(usableFilament(klipper, { name: 'Generic PLA @Creality', source: 'system' }), true)
  assert.equal(
    usableFilament({ ...klipper, printer: 'Bambu Lab A1' }, { name: 'Generic PLA', source: 'system' }),
    true,
  )
  assert.equal(usableFilament(klipper, undefined), false)
})

test('the chosen OrcaSlicer process preset is checked and kept in a project', async () => {
  const name = '0.20mm Standard @Creality K1 (0.4 nozzle)'
  const project = { ...demo(), settings: { ...demo().settings, orcaProcess: name } }
  const loaded = unpack(await loadProject(saveProject(pack(project))))
  assert.equal(loaded.settings.orcaProcess, name)
  for (const bad of ['', '   ', 'a\nb', 'x'.repeat(201), 42])
    assert.throws(
      () => validate({ ...marlin, orcaProcess: bad as string }),
      /Choose an OrcaSlicer process preset by its name\./,
    )
})

test('the settings dialog knows which settings OrcaSlicer ignores', () => {
  // Tests run outside the desktop app, where Zplane's own engine slices and uses everything.
  assert.equal(activeEngine, 'zplane')
  assert.equal(unsupported('orderInfill'), false)
  assert.match(String(unsupported('orderInfill', 'orca')), /^OrcaSlicer .*\.$/)
  assert.match(String(unsupported('treeDensity', 'orca')), /^OrcaSlicer .*\.$/)
  for (const key of ['seam', 'scarfSeam', 'pressureAdvance', 'toString', 'constructor'])
    assert.equal(unsupported(key, 'orca'), false, key)
})
