import assert from 'node:assert/strict'
import test from 'node:test'
import {
  defaultGcode,
  gcodeLimit,
  printerName,
  renderGcode,
  sameMachine,
  startWarnings,
  validateDefinition,
  validateMachine,
  type GcodeContext,
} from './machine'
import { validate } from './validate'
import type { MachineDefinition, Settings } from './types'

const context: GcodeContext = {
  nozzle_temperature: 215,
  bed_temperature: 65,
  bed_x: 235,
  bed_y: 225,
  bed_z: 250,
  nozzle_diameter: 0.6,
  layer_height: 0.28,
  first_layer_height: 0.28,
  material: 'PETG',
  filament_diameter: 1.75,
  retraction: 0.8,
  start_x: 101.5,
  start_y: 88.25,
  park_z: 30.2,
  max_layer_z: 25.2,
  layer_count: 90,
  initial_extruder: 0,
  first_layer_print_min: [90, 80.123456],
  first_layer_print_max: [130, 120],
}
const definition: MachineDefinition = {
  flavor: 'marlin',
  nozzles: [0.4, 0.6],
  retraction: 2,
  maxNozzle: 280,
  maxBed: 110,
}
const settings: Settings = {
  bed: [235, 225, 250],
  printer: 'Workshop Voron',
  machine: { definition },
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

test('native placeholders and OrcaSlicer or PrusaSlicer spellings expand', () => {
  const { output, errors } = renderGcode(
    [
      'M190 S{bed_temperature} ; bed',
      'M104 S[nozzle_temperature_initial_layer]',
      'M109 S{first_layer_temperature[0]}',
      'M140 S[bed_temperature_initial_layer_single]',
      'M190 S[first_layer_bed_temperature]',
      'M109 S{nozzle_temperature_initial_layer[initial_extruder]} T[initial_tool]',
      'M104 S[first_layer_temperature_0]',
      'G0 X{start_x} Y{ start_y } Z{park_z}',
      'BED_MESH_CALIBRATE MESH_MIN={first_layer_print_min[0]},{first_layer_print_min[1]}',
      '; {material} {nozzle_diameter} {layer_height} {bed_x}x{bed_y}x[printable_height] {layer_count}',
    ].join('\n'),
    context,
  )
  assert.deepEqual(errors, [])
  assert.equal(
    output,
    [
      'M190 S65 ; bed',
      'M104 S215',
      'M109 S215',
      'M140 S65',
      'M190 S65',
      'M109 S215 T0',
      'M104 S215',
      'G0 X101.5 Y88.25 Z30.2',
      'BED_MESH_CALIBRATE MESH_MIN=90,80.123',
      '; PETG 0.6 0.28 235x225x250 90',
    ].join('\n'),
  )
})

test('unknown placeholders, expressions and stray braces are reported with line numbers', () => {
  const { errors } = renderGcode(
    [
      'G28',
      'M117 [plate_name]',
      '{if bed_temperature > 60}M190 S70{endif}',
      'G1 X{first_layer_print_min[2]}',
      'M109 S{nozzle_temperature[3]}',
      'G1 X{start_x',
      'G1 X{bed_x * 2}',
    ].join('\n'),
    context,
  )
  assert.equal(errors.length, 7)
  assert.match(errors[0], /^Line 2: unknown placeholder \[plate_name\]/)
  assert.match(errors[1], /^Line 3: unsupported expression/)
  assert.match(errors[3], /^Line 4: .*\[0\] for X/)
  assert.match(errors[4], /^Line 5: .*unsupported index/)
  assert.match(errors[5], /^Line 6: unmatched/)
  assert.match(errors[6], /^Line 7: unsupported expression/)
  const missing = renderGcode('G0 X{start_x}', { ...context, start_x: undefined })
  assert.match(missing.errors[0], /not available/)
})

test('default blocks expand without errors and contain no braces', () => {
  for (const flavor of ['marlin', 'klipper'] as const) {
    for (const block of ['start', 'end'] as const) {
      const { output, errors } = renderGcode(defaultGcode[flavor][block], context)
      assert.deepEqual(errors, [])
      assert.doesNotMatch(output, /[{}[\]]/)
    }
  }
  assert.deepEqual(startWarnings(defaultGcode.marlin.start), [])
  assert.deepEqual(startWarnings(defaultGcode.klipper.start), [])
})

test('start blocks without homing or heating get warnings, comments do not count', () => {
  assert.equal(startWarnings('; G28\n; M109 S200\nG1 Z5').length, 2)
  assert.match(startWarnings('G28\nG1 Z5')[0], /heating/)
  assert.match(startWarnings('M109 S200')[0], /homing/)
  assert.deepEqual(startWarnings('PRINT_START BED=[bed_temperature] HOTEND=[nozzle_temperature]'), [])
})

test('machine settings reject malformed, oversized and control-character input', () => {
  const ok = { ...settings, machine: { definition, start: 'G28\tM109 S200\n', end: 'M84' } }
  validate(ok as Settings)
  const bad: unknown[] = [
    { start: 'G28\rM109' },
    { start: 'G28\x00' },
    { start: 'G28\x1b[2J' },
    { end: 'x'.repeat(gcodeLimit + 1) },
    { start: 42 },
    { definition, extra: true },
    { definition: { ...definition, flavor: 'reprap' } },
    { definition: { ...definition, nozzles: [] } },
    { definition: { ...definition, nozzles: [0.4, 0.4] } },
    { definition: { ...definition, nozzles: [2] } },
    { definition: { ...definition, retraction: 20 } },
    { definition: { ...definition, maxNozzle: NaN } },
    { definition: { ...definition, maxBed: '60' } },
    { definition: { ...definition, unknown: 1 } },
    { definition: { flavor: 'marlin' } },
    {},
    [],
    'G28',
  ]
  for (const machine of bad)
    assert.throws(() => validate({ ...settings, machine } as Settings), JSON.stringify(machine).slice(0, 60))
  assert.equal(validateDefinition(definition).flavor, 'marlin')
  // A user printer must not borrow a built-in name, and built-in printers take only G-code overrides.
  assert.throws(() => printerName('creality ender-3 v2'), /built-in/)
  assert.throws(() => printerName(''), /name/)
  assert.throws(() => printerName('x'.repeat(57)), /name/)
  assert.throws(() => printerName('Bad\nName'), /name/)
  assert.throws(() => validateMachine({ printer: 'Creality Ender-3 V2', machine: { definition } }))
  assert.throws(() => validateMachine({ printer: 'Bambu Lab A1', machine: { start: 'G28' } }))
  validateMachine({ printer: 'Creality Ender-3 V2', machine: { start: 'G28' } })
  validateMachine({ printer: 'Custom Marlin', machine: { end: '' } })
  // The nozzle must be one the user printer offers, and its temperature caps apply.
  assert.throws(() => validate({ ...settings, nozzle: 0.8 }), /nozzle/)
  assert.throws(() => validate({ ...settings, nozzleTemp: 290 }), /temperature/)
})

test('plain placeholders from vendor profiles expand for a single extruder', () => {
  const { output, errors } = renderGcode(
    [
      'T[initial_no_support_extruder]',
      'M109 S{nozzle_temperature[initial_no_support_extruder]}',
      '; min_y = [first_layer_print_min_1] max_x = [first_layer_print_max_0]',
      '; size {first_layer_print_size[0]},{first_layer_print_size[1]}',
      'G1 X{print_bed_max[0]} Y{print_bed_size[1]} ; {print_bed_min[1]}',
      'M141 S[chamber_temperature] ; [overall_chamber_temperature]',
      '; Printer : [printer_preset]',
    ].join('\n'),
    { ...context, printer_preset: 'Shop <Voron>' },
  )
  assert.deepEqual(errors, [])
  assert.deepEqual(output.split('\n'), [
    'T0',
    'M109 S215',
    '; min_y = 80.123 max_x = 130',
    '; size 40,39.877',
    'G1 X235 Y225 ; 0',
    'M141 S0 ; 0',
    '; Printer : Shop Voron',
  ])
  assert.match(renderGcode('M104 S[temperature_1]', context).errors[0], /unsupported index/)
  assert.match(
    renderGcode('{first_layer_print_size[0]}', { ...context, first_layer_print_min: undefined }).errors[0],
    /not available/,
  )
})

test('optional retraction speed, Z-hop and motion limits are validated', () => {
  const full: MachineDefinition = {
    ...definition,
    retractSpeed: 40,
    zHop: 0.4,
    motion: { speedXY: 500, speedZ: 12, accelPrint: 20000, accelTravel: 20000, jerkXY: 0, jerkE: 2.5 },
  }
  assert.deepEqual(validateDefinition(full), full)
  for (const [patch, message] of [
    [{ retractSpeed: 0 }, /Retraction speed/],
    [{ retractSpeed: '40' }, /Retraction speed/],
    [{ zHop: 6 }, /Z-hop/],
    [{ zHop: NaN }, /Z-hop/],
    [{ motion: [] }, /motion limits/],
    [{ motion: null }, /motion limits/],
    [{ motion: { accelPrint: 20 } }, /Print acceleration/],
    [{ motion: { speedZ: Infinity } }, /Maximum Z speed/],
    [{ motion: { speed: 100 } }, /motion limits/],
    [{ motion: { jerkXY: -1 } }, /XY jerk/],
    [{ extra: 1 }, /Invalid printer definition/],
  ] as const)
    assert.throws(() => validateDefinition({ ...definition, ...patch }), message, JSON.stringify(patch))
  // Old definitions without the new fields stay valid and compare by their values.
  assert.doesNotThrow(() => validateMachine(settings))
  assert.ok(sameMachine({ definition }, { definition: { ...definition } }))
  assert.ok(!sameMachine({ definition }, { definition: full }))
  assert.ok(
    !sameMachine(
      { definition: full },
      { definition: { ...full, motion: { ...full.motion, accelPrint: 5000 } } },
    ),
  )
  assert.ok(
    sameMachine({ definition: full }, { definition: { ...full, motion: { jerkE: 2.5, ...full.motion } } }),
  )
})
