import assert from 'node:assert/strict'
import test from 'node:test'
import { crealityBed, crealityFiles, crealityStatus, remoteName } from './creality'

// The full status a K1 Max sends on connect, trimmed to the keys the driver reads.
const idle = {
  state: 4,
  deviceState: 0,
  printFileName: '',
  printProgress: 0,
  layer: 0,
  TotalLayer: 0,
  printJobTime: 0,
  printLeftTime: 0,
  nozzleTemp: '23.980000',
  targetNozzleTemp: 0,
  bedTemp0: '24.030000',
  targetBedTemp0: 0,
  boxTemp: 0,
  err: { errcode: 0, key: 0 },
  withSelfTest: 0,
  hostname: 'K1Max-1A2B',
  model: 'K1 Max',
  modelVersion: 'printer hw ver:;printer sw ver:;DWIN hw ver:CR4CU220812S11;DWIN sw ver:1.3.3.46;',
}
const job = { printFileName: '/usr/data/printer_data/gcodes/Gear.gcode', deviceState: 1 }

test('a freshly booted K1 is idle and reports its identity', () => {
  assert.deepEqual(crealityStatus(idle), {
    state: 'idle',
    nozzle: { actual: 24, target: 0 },
    bed: { actual: 24, target: 0 },
    chamber: undefined,
    model: 'K1 Max',
    hostname: 'K1Max-1A2B',
    firmware: '1.3.3.46',
  })
})

test('K1 state codes and transitions map to device states', () => {
  const at = (patch: object) => crealityStatus({ ...idle, ...job, ...patch })
  const printing = at({
    state: 1,
    printProgress: 42,
    printJobTime: 600,
    printLeftTime: 900,
    layer: 12,
    TotalLayer: 60,
    boxTemp: 35.4,
    nozzleTemp: '219.96',
    targetNozzleTemp: 220,
  })
  assert.equal(printing.state, 'printing')
  assert.equal(printing.file, 'Gear.gcode')
  assert.equal(printing.progress, 0.42)
  assert.equal(printing.elapsed, 600)
  assert.equal(printing.remaining, 900)
  assert.equal(printing.layer, 12)
  assert.equal(printing.layers, 60)
  assert.deepEqual(printing.chamber, { actual: 35.4, target: 0 })
  assert.deepEqual(printing.nozzle, { actual: 220, target: 220 })
  assert.equal(at({ state: 1, withSelfTest: 3 }).message, 'Calibrating before the print')
  assert.equal(at({ state: 5 }).state, 'paused')
  assert.equal(at({ state: 0 }).state, 'busy', 'K1 passes through 0 while pausing or resuming')
  assert.equal(at({ state: 0, deviceState: 0 }).state, 'idle')
  assert.equal(
    crealityStatus({ ...idle, ...job, state: 0, deviceState: 0 }, true).state,
    'busy',
    'a pause, resume or stop just sent keeps state 0 busy',
  )
  assert.equal(at({ state: 7 }).state, 'busy')
  assert.equal(at({ state: 4 }).state, 'cancelled')
  assert.equal(at({ state: 3 }).state, 'error')
  assert.equal(at({ state: 3 }).failed, true, 'a failed print leaves the printer ready for the next')
  assert.equal(at({ state: 9 }).state, 'printing')
  const done = at({ state: 2, printProgress: 100, printLeftTime: 0 })
  assert.equal(done.state, 'finished')
  assert.equal(done.remaining, undefined)
  // A K1C returns to 0 about a minute after finishing and keeps the file at 100%.
  assert.equal(at({ state: 0, deviceState: 0, printProgress: 100 }).state, 'finished')
  // 100% while still printing with time left is the last layers, not the end.
  assert.equal(at({ state: 1, printProgress: 100, printLeftTime: 30 }).state, 'printing')
  const failed = at({ state: 1, err: { errcode: 2839, key: 12 } })
  assert.equal(failed.state, 'error')
  assert.match(failed.message!, /2839/)
  assert.equal(failed.failed, undefined, 'a fault has to be cleared before the next print')
  assert.equal(crealityStatus({ ...idle, TotalLayer: 0, layer: 0 }).layers, undefined)
})

test('the K1 file list is read even when names hold separators', () => {
  const files = crealityFiles(
    '/usr/data/printer_data/gcodes:square.gcode:8324:0.000000:1795904559:0:/tmp/creality/local_gcode/humbnail/square.png;' +
      '/usr/data/printer_data/gcodes:odd:name;v2.gcode:120:0.200000:1795904600:512.5:;' +
      '/usr/data/printer_data/gcodes:notes.txt:10:0:1795904700:0:;',
  )
  assert.deepEqual(files, [
    {
      name: 'odd:name;v2.gcode',
      path: '/usr/data/printer_data/gcodes/odd:name;v2.gcode',
      size: 120,
      modified: 1795904600000,
    },
    {
      name: 'square.gcode',
      path: '/usr/data/printer_data/gcodes/square.gcode',
      size: 8324,
      modified: 1795904559000,
    },
  ])
  assert.deepEqual(
    crealityFiles([
      { name: 'a.gcode', path: '/mnt/UDISK/printer_data/gcodes', file_size: 5, create_time: 2 },
    ]),
    [{ name: 'a.gcode', path: '/mnt/UDISK/printer_data/gcodes/a.gcode', size: 5, modified: 2000 }],
  )
  assert.deepEqual(crealityFiles(undefined), [])
})

test('file names are made safe for the upload URL and the print command', () => {
  assert.equal(remoteName('Spur Gear - Plate 1.gcode'), 'Spur_Gear_-_Plate_1.gcode')
  assert.equal(remoteName('a/b:c*?"<>|\'.gcode'), 'abc.gcode')
  assert.equal(remoteName(remoteName('x y.gcode')), 'x_y.gcode')
  assert.equal(remoteName('...'), 'plate.gcode')
})

test('K1 build volumes follow the model the printer reports', () => {
  assert.deepEqual(crealityBed('K1 Max'), [300, 300, 300])
  assert.deepEqual(crealityBed('CR-K1 Max'), [300, 300, 300])
  assert.deepEqual(crealityBed('K1C'), [220, 220, 250])
  assert.deepEqual(crealityBed('K1 SE'), [220, 220, 250])
  assert.equal(crealityBed('F008'), undefined)
  assert.equal(crealityBed(undefined), undefined)
})
