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
