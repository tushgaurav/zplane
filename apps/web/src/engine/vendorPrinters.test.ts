import assert from 'node:assert/strict'
import test from 'node:test'
import {
  convertGcode,
  convertModel,
  exclusion,
  importOrcaPrinter,
  libraryModels,
  libraryStats,
  printerNameFor,
  printerSettings,
  searchModels,
} from './vendorPrinters'
import { renderGcode, validateMachine } from './machine'

const model = (name: string) => {
  const m = libraryModels().find((m) => m.name === name)
  assert.ok(m, name)
  return m
}

test('the bundled library keeps only machines the engine can drive', () => {
  const { profiles, supported, reasons } = libraryStats()
  assert.equal(profiles, 927)
  assert.equal(supported, 598)
  assert.equal(reasons.get('Resin (SLA) printer'), 6)
  assert.equal(reasons.get('More than one extruder or tool head'), 159)
  assert.equal(reasons.get('Round or irregular bed, such as a delta'), 14)
  assert.equal(reasons.get('The bed origin is not at the front-left corner'), 38)
  assert.equal(
    [...reasons.values()].reduce((a, b) => a + b, 0),
    profiles - supported,
  )
  for (const [name, reason] of [
    ['Bambu Lab X1 Carbon', /Bambu Lab start sequences are proprietary/],
    ['FLSun V400', /Round or irregular bed/],
    ['Prusa XL 5T', /More than one extruder/],
    ['RatRig V-Core 4 IDEX 300', /More than one extruder/],
    ['Lulzbot Taz 6', /2\.85 mm filament/],
    ['Flashforge Adventurer 5M', /origin/],
    ['CONSTRUCT3D Construct 1', /reprapfirmware G-code flavor/],
    ['Anycubic PHOTON MONO', /Resin/],
    ['Co Print ChromaSet', /Multi-material/],
  ] as const)
    assert.match(model(name).excluded ?? '', reason, name)
  assert.throws(() => convertModel(model('Bambu Lab X1 Carbon')), /not supported/)
})

test('exclusion rules on synthetic profiles', () => {
  const base = {
    gcode_flavor: 'marlin',
    printable_area: [
      [0, 0],
      [200, 0],
      [200, 200],
      [0, 200],
    ],
    printable_height: 200,
    nozzle_diameter: [0.4],
    extruder_offset: [[0, 0]],
  }
  assert.equal(exclusion(base, 'Acme', 'Acme One 0.4 nozzle'), undefined)
  assert.equal(exclusion({ ...base, gcode_flavor: 'klipper' }, 'Acme', 'Acme One'), undefined)
  assert.match(exclusion({ ...base, gcode_flavor: 'smoothie' }, 'Acme', 'Acme One')!, /smoothie/)
  assert.match(exclusion({ ...base, gcode_flavor: undefined }, 'Acme', 'Acme One')!, /Unknown/)
  assert.match(exclusion({ ...base, printer_technology: 'SLA' }, 'Acme', 'Acme One')!, /Resin/)
  assert.match(exclusion(base, 'BBL', 'Bambu Lab P1S 0.4 nozzle')!, /Bambu/)
  assert.match(exclusion({ ...base, printer_model: 'Bambu Lab A1' }, 'Acme', 'Clone')!, /Bambu/)
  assert.match(
    exclusion(
      {
        ...base,
        extruder_offset: [
          [0, 0],
          [0, 30],
        ],
      },
      'Acme',
      'Acme One',
    )!,
    /extruder/,
  )
  assert.match(exclusion(base, 'Acme', 'Acme One IDEX 0.4 nozzle')!, /extruder/)
  assert.match(exclusion({ ...base, machine_start_gcode: 'G28\nT1\n' }, 'Acme', 'Acme One')!, /extruder/)
  assert.match(
    exclusion(
      {
        ...base,
        printable_area: [
          [-100, -100],
          [100, -100],
          [100, 100],
          [-100, 100],
        ],
      },
      'Acme',
      'Acme One',
    )!,
    /origin/,
  )
  assert.match(exclusion({ ...base, printable_area: [[0, 0]] }, 'Acme', 'Acme One')!, /Round/)
  assert.match(exclusion({ ...base, printable_area: 'x' }, 'Acme', 'Acme One')!, /Round/)
  assert.match(exclusion({ ...base, printable_height: 5000 }, 'Acme', 'Acme One')!, /Build volume/)
  assert.match(exclusion({ ...base, nozzle_diameter: [1.75] }, 'Acme', 'Acme One')!, /Nozzle/)
  assert.match(exclusion(base, 'UltiMaker', 'UltiMaker 2')!, /2\.85/)
})

test('one model with several nozzle variants is one searchable entry', () => {
  const ender = model('Creality Ender-3 V3 SE')
  assert.deepEqual(
    ender.variants.map((v) => v.nozzle),
    [0.2, 0.4, 0.6, 0.8],
  )
  assert.deepEqual(ender.bed, [220, 220, 250])
  assert.ok(searchModels('ender-3 v3 se').includes(ender))
  assert.ok(searchModels('CREALITY  0.6mm se').includes(ender))
  assert.ok(!searchModels('ender 0.15').includes(ender))
  assert.ok(searchModels('voron 0.15').every((m) => m.variants.some((v) => v.nozzle === 0.15)))
  assert.equal(searchModels('').length, libraryModels().length)
  // A vendor prefix is added when the model name lacks it.
  assert.ok(libraryModels().some((m) => m.name === 'Mellow M1'))
})

test('a Marlin profile maps bed, nozzles, retraction, limits and its own G-code', () => {
  const c = convertModel(model('Creality Ender-3 V3 SE'))
  const d = c.entry.machine.definition!
  assert.deepEqual(c.entry.bed, [220, 220, 250])
  assert.equal(c.entry.name, 'Creality Ender-3 V3 SE')
  assert.equal(d.flavor, 'marlin')
  assert.deepEqual(d.nozzles, [0.2, 0.4, 0.6, 0.8])
  assert.equal(d.retraction, 1.2)
  assert.equal(d.retractSpeed, 40)
  assert.equal(d.zHop, 0.4)
  assert.deepEqual(d.motion, {
    speedXY: 250,
    speedZ: 5,
    speedE: 40,
    accelXY: 2500,
    accelZ: 500,
    accelE: 5000,
    accelPrint: 2500,
    accelTravel: 2500,
    accelRetract: 500,
    jerkXY: 10,
    jerkZ: 0.4,
    jerkE: 5,
  })
  assert.deepEqual([c.start.imported, c.end.imported], [true, true])
  // It heats on its own, so nothing is added.
  assert.ok(c.entry.machine.start!.startsWith('M220 S100'))
  assert.equal(renderGcode(c.entry.machine.start!).errors.length, 0)
  assert.doesNotThrow(() => validateMachine({ printer: c.entry.name, machine: c.entry.machine }))
  assert.match(c.notes.join(' '), /0\.4 mm profile/)
})

test('a Klipper profile keeps its macro and gets the heating OrcaSlicer would add', () => {
  const c = convertModel(model('Generic MyKlipper'))
  assert.equal(c.entry.machine.definition!.flavor, 'klipper')
  assert.match(c.entry.machine.start!, /^PRINT_START EXTRUDER=\[nozzle_temperature_initial_layer\]/m)
  const voron = convertModel(model('Voron 2.4 350'))
  assert.deepEqual(voron.entry.bed, [350, 350, 325])
  assert.equal(voron.entry.machine.definition!.motion!.accelPrint, 20000)
  assert.equal(voron.entry.machine.definition!.motion!.speedZ, 12)
  assert.equal(voron.start.imported, true)
  // Placeholders count in comments too. Zplane never asks for chamber heat.
  assert.match(renderGcode(voron.entry.machine.start!).output, /^; PRINT_START .* Chamber=0 PRINT_MIN=/m)
  // A macro without M104 or M109 is wrapped in the commands OrcaSlicer emits around it.
  const { gcode } = convertGcode('M140 S[bed_temperature_initial_layer_single]\nPRINT_START', 'start')
  assert.equal(
    gcode,
    [
      'M104 S{nozzle_temperature} ; added: OrcaSlicer starts heating the nozzle',
      'M140 S[bed_temperature_initial_layer_single]',
      'PRINT_START',
      'M109 S{nozzle_temperature} ; added: OrcaSlicer waits for the nozzle',
    ].join('\n'),
  )
  assert.match(convertGcode('START_PRINT', 'start').gcode!, /^M190 S\{bed_temperature\}/)
  assert.equal(convertGcode('M84', 'end').gcode, 'M84')
})

test('a profile with OrcaSlicer conditions falls back to the default block with a reason', () => {
  const c = convertModel(model('Prusa MK4S'))
  assert.equal(c.start.imported, false)
  assert.match(c.start.reason!, /conditions/)
  assert.equal(c.entry.machine.start, undefined)
  assert.equal(c.entry.machine.end, undefined)
  assert.match(c.notes.join(' '), /layer change G-code is not used/)
  const qidi = convertModel(model('Qidi X-Max 3'))
  assert.match(qidi.start.reason!, /arithmetic/)
  assert.match(convertGcode('M141 S[unknown_thing]', 'start').reason!, /\[unknown_thing\]/)
  assert.match(convertGcode('M104 S{temperature[1]}', 'start').reason!, /more than one extruder/)
  assert.match(convertGcode('G28\x07', 'start').reason!, /control characters/)
  assert.match(convertGcode('', 'end').reason!, /no end G-code/)
  assert.match(convertGcode('G1 X1\n'.repeat(3000), 'end').reason!, /16 KB/)
  assert.equal(convertGcode(['G28', 'M84'], 'end').gcode, 'G28\nM84')
})

test('names never collide with built-in printers and fit the name limit', () => {
  assert.equal(printerNameFor('Creality K1'), 'Creality K1 (OrcaSlicer)')
  assert.equal(printerNameFor('creality ender-3 v2'), 'creality ender-3 v2 (OrcaSlicer)')
  assert.equal(printerNameFor('Voron 2.4 350'), 'Voron 2.4 350')
  assert.ok(printerNameFor('x'.repeat(90)).length <= 56)
  assert.equal(printerNameFor(' \x01 '), 'Imported printer')
  const k1 = convertModel(model('Creality K1'))
  assert.equal(k1.entry.name, 'Creality K1 (OrcaSlicer)')
})

test('an OrcaSlicer machine preset is imported through the same mapping', () => {
  const file = {
    type: 'machine',
    name: 'Workshop Ender 0.4 nozzle',
    inherits: 'Creality Ender-3 V3 SE 0.4 nozzle',
    from: 'User',
    printer_settings_id: 'Workshop Ender 0.4 nozzle',
    printable_height: '240',
    retraction_length: ['0.8'],
    machine_max_acceleration_extruding: ['1800', '1250'],
    machine_start_gcode: 'G28\nM109 S[nozzle_temperature_initial_layer]',
    version: '2.2.0.4',
  }
  const c = importOrcaPrinter(file)
  assert.equal(c.entry.name, 'Workshop Ender')
  assert.deepEqual(c.entry.bed, [220, 220, 240])
  assert.equal(c.entry.machine.definition!.retraction, 0.8)
  assert.equal(c.entry.machine.definition!.retractSpeed, 40)
  assert.equal(c.entry.machine.definition!.motion!.accelPrint, 1800)
  assert.equal(c.entry.machine.definition!.motion!.accelXY, 2500)
  assert.equal(
    c.entry.machine.start,
    'M190 S{bed_temperature} ; added: OrcaSlicer heats the bed first\nG28\nM109 S[nozzle_temperature_initial_layer]',
  )
  assert.match(c.entry.machine.end!, /^G91/)
  // A standalone file without type or parent, with points written as text.
  const alone = importOrcaPrinter({
    name: 'Garage Klipper',
    printer_settings_id: 'Garage Klipper',
    printable_area: ['0x0', '300x0', '300x300', '0x300'],
    printable_height: '350',
    nozzle_diameter: ['0.6'],
    gcode_flavor: 'klipper',
    machine_start_gcode:
      'PRINT_START EXTRUDER=[nozzle_temperature_initial_layer] BED=[bed_temperature_initial_layer]',
    machine_end_gcode: 'PRINT_END',
  })
  assert.deepEqual(alone.entry.bed, [300, 300, 350])
  assert.deepEqual(alone.entry.machine.definition!.nozzles, [0.6])
  assert.equal(alone.entry.machine.definition!.flavor, 'klipper')
  assert.equal(alone.entry.machine.end, 'PRINT_END')
  assert.match(alone.notes.join(' '), /no machine limits/)
  const orphan = importOrcaPrinter({
    ...file,
    inherits: 'Some Printer That Does Not Exist',
    printable_area: '0x0,200x0,200x200,0x200',
    nozzle_diameter: '0.4',
    gcode_flavor: 'marlin',
  })
  assert.match(orphan.notes[0], /does not have/)
  assert.deepEqual(orphan.entry.bed, [200, 200, 240])
})

test('malformed or unsupported OrcaSlicer files are rejected with a reason', () => {
  const ok = { type: 'machine', name: 'X', inherits: 'Creality Ender-3 V3 SE 0.4 nozzle' }
  for (const [file, message] of [
    [null, /OrcaSlicer printer preset/],
    [[], /OrcaSlicer printer preset/],
    ['machine', /OrcaSlicer printer preset/],
    [{ type: 'process', name: 'x' }, /process preset/],
    [{ type: 'filament', name: 'x' }, /filament preset/],
    [{ type: 'sla_print' }, /not an OrcaSlicer preset/],
    [{ name: 'only a name' }, /not an OrcaSlicer printer preset/],
    [{ ...ok, printable_area: { x: 1 } }, /not an OrcaSlicer preset/],
    [{ ...ok, retraction_length: [['1']] }, /not an OrcaSlicer preset/],
    [{ ...ok, retraction_length: null }, /not an OrcaSlicer preset/],
    [Object.fromEntries(Array.from({ length: 1001 }, (_, i) => ['k' + i, '1'])), /too many/],
    [{ ...ok, inherits: 'Bambu Lab X1 Carbon 0.4 nozzle' }, /Bambu/],
    [{ ...ok, inherits: 'FLSun V400 0.4 nozzle' }, /Round/],
    [{ ...ok, gcode_flavor: 'reprapfirmware' }, /reprapfirmware/],
    [{ ...ok, extruder_offset: ['0x0', '25x0'] }, /extruder/],
    [{ ...ok, printable_area: ['-110x-110', '110x-110', '110x110', '-110x110'] }, /origin/],
    [{ ...ok, printable_height: 'tall' }, /Build volume/],
    [{ type: 'machine', name: 'Bare', printer_model: 'Thing' }, /G-code flavor|Round/],
  ] as const)
    assert.throws(() => importOrcaPrinter(file), message, JSON.stringify(file).slice(0, 80))
  // Out-of-range values fall back or are left out instead of reaching the engine.
  const odd = importOrcaPrinter({
    ...ok,
    retraction_length: ['40'],
    retraction_speed: ['0'],
    z_hop: ['-1'],
    machine_max_acceleration_extruding: ['1e9'],
    machine_start_gcode: '{if 1}G28{endif}',
  })
  const d = odd.entry.machine.definition!
  assert.equal(d.retraction, 0.8)
  assert.equal(d.retractSpeed, undefined)
  assert.equal(d.zHop, undefined)
  assert.equal(d.motion!.accelPrint, undefined)
  assert.equal(odd.entry.machine.start, undefined)
  assert.match(odd.notes.join(' '), /retraction length/)
})

test('parent profiles resolve and unknown names return nothing', () => {
  assert.equal(printerSettings('No Such Printer'), null)
  assert.equal(printerSettings('__proto__'), null)
  assert.equal(printerSettings('Creality Ender-3 V3 SE 0.4 nozzle')!.gcode_flavor, 'marlin2')
})
