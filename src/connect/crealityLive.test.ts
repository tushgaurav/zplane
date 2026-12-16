import assert from 'node:assert/strict'
import test from 'node:test'
import { startFakePrinter } from '../../scripts/fake-printer.mjs'
import { CrealityClient } from './creality'
import type { DeviceState, DeviceStatus } from './types'

// The K1 driver against the simulated printer, over a real socket and real uploads.

function gcode(layers: number, filler = 0) {
  let text = ';FLAVOR:Klipper\nSTART_PRINT EXTRUDER_TEMP=220 BED_TEMP=60\n'
  for (let i = 1; i <= layers; i++)
    text += `;LAYER_CHANGE\n;Z:${(i * 0.2).toFixed(1)}\nG1 X10 Y10 E1\n` + 'G1 X20 Y20 E0.5\n'.repeat(filler)
  return text
}

test('the K1 driver uploads, starts, pauses, resumes and cancels a print', async (t) => {
  const sim = await startFakePrinter({ speed: 200, tickMs: 20 })
  t.after(() => sim.close())
  const client = new CrealityClient({
    id: 'k1',
    name: 'K1',
    kind: 'creality',
    host: '127.0.0.1',
    port: sim.k1.port,
    added: 0,
  })
  t.after(() => client.close())
  const reach = (states: DeviceState[], ms = 8000) =>
    new Promise<DeviceStatus>((resolve, reject) => {
      let stop = () => {}
      const timer = setTimeout(() => {
        stop()
        reject(new Error(`Never reached ${states.join(' or ')}; last ${client.status.state}`))
      }, ms)
      stop = client.subscribe((status) => {
        if (!states.includes(status.state)) return
        clearTimeout(timer)
        queueMicrotask(() => stop())
        resolve(status)
      })
    })

  const idle = await reach(['idle'])
  assert.equal(idle.model, 'K1 Max')
  assert.equal(idle.hostname, 'K1Max-1A2B')
  assert.ok(idle.nozzle && idle.bed)

  // About 3 MB prints for ~30 simulated minutes, a few wall seconds at this speed.
  const text = gcode(60, 2800)
  const file = new Blob([text], { type: 'text/plain' })
  await client.upload(file, 'Spur Gear - Plate 1.gcode')
  const stored = sim.state.files.get('Spur_Gear_-_Plate_1.gcode')
  assert.ok(stored, 'stored under the safe name')
  assert.equal(stored.data.length, file.size)
  const listed = await client.files()
  assert.equal(listed[0].name, 'Spur_Gear_-_Plate_1.gcode')
  assert.equal(listed[0].size, file.size)

  await client.print('Spur Gear - Plate 1.gcode')
  const printing = await reach(['printing'])
  assert.equal(printing.file, 'Spur_Gear_-_Plate_1.gcode')
  assert.equal(printing.layers, 60)
  await assert.rejects(client.print('Spur Gear - Plate 1.gcode'), /busy/)
  await assert.rejects(client.upload(file, 'Spur Gear - Plate 1.gcode'), /is printing/)

  await client.pause()
  await reach(['paused'])
  await client.resume()
  await reach(['printing'])
  await client.cancel()
  const cancelled = await reach(['cancelled'])
  assert.equal(cancelled.file, 'Spur_Gear_-_Plate_1.gcode')
})

test('the K1 driver reports a printer that is off as unreachable', async (t) => {
  const sim = await startFakePrinter({ speed: 200, tickMs: 20 })
  const port = sim.k1.port
  await sim.close()
  const client = new CrealityClient({
    id: 'k1',
    name: 'K1',
    kind: 'creality',
    host: '127.0.0.1',
    port,
    added: 0,
  })
  t.after(() => client.close())
  const offline = await new Promise<DeviceStatus>((resolve) => {
    const stop = client.subscribe((s) => {
      if (s.state !== 'offline') return
      queueMicrotask(() => stop())
      resolve(s)
    })
  })
  assert.equal(offline.reason, 'unreachable')
  await assert.rejects(client.files(), /Nothing answered/)
})

test('the K1 driver prints the exact file picked and never overwrites the one printing', async (t) => {
  const sim = await startFakePrinter({
    speed: 200,
    tickMs: 20,
    files: { 'Benchy PLA.gcode': gcode(400, 400), 'Benchy_PLA.gcode': gcode(5) },
  })
  t.after(() => sim.close())
  const client = new CrealityClient({
    id: 'k1',
    name: 'K1',
    kind: 'creality',
    host: '127.0.0.1',
    // Typing the stock socket port keeps uploads on the web server's port.
    port: sim.k1.port,
    added: 0,
  })
  t.after(() => client.close())
  while (client.status.state === 'connecting') await new Promise((r) => setTimeout(r, 20))
  // A name from Creality Print with a space in it starts that file, not its look-alike.
  await client.print('Benchy PLA.gcode')
  assert.equal(sim.state.file, 'Benchy PLA.gcode')
  // The same name uploaded from Zplane lands on the look-alike and leaves this one alone.
  const printing = sim.state.files.get('Benchy PLA.gcode')!.data.length
  assert.equal(await client.upload(new Blob(['G28\n']), 'Benchy PLA.gcode'), 'Benchy_PLA.gcode')
  assert.equal(sim.state.files.get('Benchy PLA.gcode')!.data.length, printing)
  assert.equal(sim.state.files.get('Benchy_PLA.gcode')!.data.length, 4)
  await assert.rejects(client.print('Benchy_PLA.gcode'), /busy/)
  await client.pause()
  // Right after a pause the K1 sits in state 0, which must not look idle.
  assert.notEqual(client.status.state, 'idle')
  await client.cancel().catch(() => {})
})

test('the K1 driver clears a printer fault', async (t) => {
  const sim = await startFakePrinter({ speed: 200, tickMs: 20 })
  t.after(() => sim.close())
  const client = new CrealityClient({
    id: 'k1',
    name: 'K1',
    kind: 'creality',
    host: '127.0.0.1',
    port: sim.k1.port,
    added: 0,
  })
  t.after(() => client.close())
  const until = async (check: () => boolean) => {
    const end = Date.now() + 5000
    while (!check()) {
      if (Date.now() > end) throw new Error('Timed out at ' + client.status.state)
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  await until(() => client.status.state === 'idle')
  sim.setState({ error: { errcode: 2839, key: 12 } })
  await until(() => client.status.state === 'error')
  assert.match(client.status.message!, /2839/)
  assert.equal(client.status.failed, undefined)
  await client.clearError()
  assert.equal(client.status.state, 'idle')
  assert.equal(sim.state.error.errcode, 0)
})
