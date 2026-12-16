import assert from 'node:assert/strict'
import test from 'node:test'
import { chamberObject, MoonrakerClient, moonrakerFiles, moonrakerStatus } from './moonraker'
import type { DeviceStatus } from './types'

const ready = { state: 'ready', hostname: 'K1Max-1A2B', software_version: 'v0.12.0-180-g1a2b3c4d' }

test('Klipper print stats become a device status', () => {
  const printing = moonrakerStatus(
    ready,
    {
      print_stats: {
        state: 'printing',
        filename: 'Gear.gcode',
        print_duration: 600,
        total_duration: 660,
        info: { current_layer: 12, total_layer: 60 },
      },
      virtual_sdcard: { progress: 0.25, is_active: true },
      extruder: { temperature: 219.96, target: 220 },
      heater_bed: { temperature: 59.4, target: 60 },
      'temperature_sensor chamber_temp': { temperature: 35.12 },
    },
    'temperature_sensor chamber_temp',
  )
  assert.deepEqual(printing, {
    state: 'printing',
    hostname: 'K1Max-1A2B',
    firmware: 'Klipper v0.12.0-180',
    nozzle: { actual: 220, target: 220 },
    bed: { actual: 59.4, target: 60 },
    chamber: { actual: 35.1, target: 0 },
    file: 'Gear.gcode',
    progress: 0.25,
    elapsed: 660,
    remaining: 1800,
    layer: 12,
    layers: 60,
  })
  assert.equal(moonrakerStatus(ready, { print_stats: { state: 'standby' } }).state, 'idle')
  assert.equal(moonrakerStatus(ready, { print_stats: { state: 'paused' } }).state, 'paused')
  const done = moonrakerStatus(ready, { print_stats: { state: 'complete', filename: 'a.gcode' } })
  assert.equal(done.state, 'finished')
  assert.equal(done.progress, 1)
  assert.equal(done.remaining, undefined)
  const failed = moonrakerStatus(ready, { print_stats: { state: 'error', filename: 'a.gcode' } })
  assert.equal(failed.state, 'error')
  assert.equal(failed.failed, true, 'Klipper takes a new print after a failed one')
  const halted = moonrakerStatus({ state: 'shutdown', state_message: 'MCU shutdown\n' }, {})
  assert.equal(halted.state, 'error')
  assert.equal(halted.message, 'MCU shutdown')
  assert.equal(halted.failed, undefined)
  assert.equal(moonrakerStatus({ state: 'startup' }, {}).state, 'busy')
})

test('the chamber sensor is found under the names K1 and Voron configs use', () => {
  assert.equal(
    chamberObject(['extruder', 'temperature_sensor chamber_temp']),
    'temperature_sensor chamber_temp',
  )
  assert.equal(
    chamberObject(['temperature_sensor chamber_temp', 'heater_generic chamber_heater']),
    'heater_generic chamber_heater',
  )
  assert.equal(chamberObject(['temperature_sensor mcu_temp']), undefined)
})

test('printer files are G-code only and newest first', () => {
  assert.deepEqual(
    moonrakerFiles([
      { path: 'old.gcode', modified: 100, size: 10 },
      { path: 'notes.txt', modified: 300 },
      { path: 'sub/new.gcode', modified: 200.5, size: 20 },
    ]),
    [
      { name: 'sub/new.gcode', size: 20, modified: 200500 },
      { name: 'old.gcode', size: 10, modified: 100000 },
    ],
  )
})

test('the Moonraker client polls status, sends commands and reports an unreachable printer', async (t) => {
  const calls: string[] = []
  let up = true
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push((init?.method ?? 'GET') + ' ' + url.replace('http://10.0.0.9:7125', ''))
    if (!up) throw new TypeError('Failed to fetch')
    const json = (result: unknown) => new Response(JSON.stringify({ result }))
    if (url.endsWith('/printer/info')) return json(ready)
    if (url.endsWith('/printer/objects/list')) return json({ objects: ['extruder', 'heater_bed'] })
    if (url.includes('/printer/objects/query'))
      return json({ status: { print_stats: { state: 'standby' }, extruder: { temperature: 25, target: 0 } } })
    if (url.includes('/printer/print/start')) return json('ok')
    return new Response('{}', { status: 404, statusText: 'Not Found' })
  })
  const client = new MoonrakerClient({
    id: 'v',
    name: 'Voron',
    kind: 'moonraker',
    host: '10.0.0.9',
    added: 0,
  })
  const seen: DeviceStatus[] = []
  client.subscribe((s) => seen.push(s))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(client.status.state, 'idle')
  assert.deepEqual(client.status.nozzle, { actual: 25, target: 0 })
  assert.equal(client.status.hostname, 'K1Max-1A2B')
  assert.deepEqual(calls.slice(0, 3), [
    'GET /printer/info',
    'GET /printer/objects/list',
    'GET /printer/objects/query?print_stats&virtual_sdcard&display_status&extruder&heater_bed',
  ])
  await client.print('My Plate.gcode')
  assert.ok(calls.includes('POST /printer/print/start?filename=My%20Plate.gcode'))
  await assert.rejects(client.files(), /404/)
  up = false
  // @ts-expect-error The poll is private. Calling it twice skips the wait between polls.
  await client.poll()
  assert.equal(client.status.state, 'idle', 'one dropped poll keeps the last status')
  // @ts-expect-error As above.
  await client.poll()
  assert.equal(client.status.state, 'offline')
  assert.equal(client.status.reason, 'unreachable')
  assert.equal(client.status.nozzle?.actual, 25, 'the last temperatures stay visible')
  client.close()
  assert.ok(seen.length >= 2)
})

test('Moonraker without Klipper shows as an error, not an unreachable printer', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      { error: { code: 503, message: 'Klippy Disconnected' } },
      { status: 503, statusText: 'Service Unavailable' },
    ),
  )
  const client = new MoonrakerClient({
    id: 'v',
    name: 'Voron',
    kind: 'moonraker',
    host: '10.0.0.9',
    added: 0,
  })
  t.after(() => client.close())
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(client.status.state, 'error')
  assert.match(client.status.message!, /Klippy Disconnected/)
})
