import assert from 'node:assert/strict'
import test from 'node:test'
import type { DesktopApi } from '@zplane/bridge'
import { startFakePrinter } from '../../../web/scripts/fake-printer.mjs'
import { NetService } from './service.ts'
import { closedPort, connectPage } from './testing.ts'

// Zplane's printer drivers, unchanged, connecting the way they do in the desktop app: the
// page's transport hands every request and socket to this module instead of the browser.
// The simulated printers send no CORS headers, which is what the desktop app is for.

const service = new NetService()
const page = connectPage(service)
// The page finds the desktop app's API on window.zplane when its modules load.
// The drivers use its connections and ask which system they are on. Nothing else is needed here.
type Api = { net: DesktopApi['net']; app: Pick<DesktopApi['app'], 'platform'> }
;(globalThis as { zplane?: Api }).zplane = { net: page.api, app: { platform: 'darwin' } }
const { CrealityClient } = await import('../../../web/src/connect/creality.ts')
const { MoonrakerClient } = await import('../../../web/src/connect/moonraker.ts')
const { helpFor } = await import('../../../web/src/connect/help.ts')
type Client = InstanceType<typeof CrealityClient> | InstanceType<typeof MoonrakerClient>

function reach(client: Client, states: string[], ms = 10000) {
  return new Promise<Client['status']>((resolve, reject) => {
    let stop = () => {}
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`Never reached ${states.join(' or ')}; last ${JSON.stringify(client.status)}`))
    }, ms)
    stop = client.subscribe((status) => {
      if (!states.includes(status.state)) return
      clearTimeout(timer)
      queueMicrotask(() => stop())
      resolve(status)
    })
  })
}

const gcode = (layers: number, filler: number) => {
  let text = ';FLAVOR:Klipper\n'
  for (let i = 1; i <= layers; i++)
    text += `;LAYER_CHANGE\nG1 X10 Y10 E1\n` + 'G1 X20 Y20 E0.5\n'.repeat(filler)
  return text
}

test('the K1 driver reads its upload reply and reports progress in the desktop app', async (t) => {
  const sim = await startFakePrinter({ speed: 200, tickMs: 20, strictCors: true })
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
  const idle = await reach(client, ['idle'])
  assert.equal(idle.model, 'K1 Max')
  assert.equal(service.count(1).sockets, 1)

  const file = new Blob([gcode(40, 60_000)])
  assert.ok(file.size > 30 * 1024 * 1024)
  const progress: number[] = []
  const stored = await client.upload(file, 'Big Part.gcode', { onProgress: (p) => progress.push(p) })
  assert.equal(stored, 'Big_Part.gcode')
  assert.equal(sim.state.files.get(stored)?.data.length, file.size)
  assert.ok(progress.length > 20, 'progress while the file goes out, not only at the end')
  assert.ok(progress.every((p, i) => p >= 0 && p <= 1 && (i === 0 || p >= progress[i - 1])))
  assert.equal(progress.at(-1), 1)

  await client.print(stored)
  await reach(client, ['printing'])
  await client.pause()
  await reach(client, ['paused'])
  await client.resume()
  await reach(client, ['printing'])
  await client.cancel()
  await reach(client, ['cancelled'])

  client.close()
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(service.count(1).sockets, 0, 'closing the client closes its socket')
})

test('the Moonraker driver polls and uploads without CORS headers', async (t) => {
  const sim = await startFakePrinter({ speed: 200, tickMs: 20, strictCors: true })
  t.after(() => sim.close())
  const client = new MoonrakerClient({
    id: 'm',
    name: 'Voron',
    kind: 'moonraker',
    host: '127.0.0.1',
    port: sim.moonraker.port,
    added: 0,
  })
  t.after(() => client.close())
  const idle = await reach(client, ['idle'])
  assert.equal(idle.hostname, 'K1Max-1A2B')
  const progress: number[] = []
  const stored = await client.upload(new Blob([gcode(30, 2000)]), 'part one.gcode', {
    onProgress: (p) => progress.push(p),
  })
  assert.equal(stored, 'part one.gcode')
  assert.equal(progress.at(-1), 1)

  // Cancel Upload stops the transfer in the main process, and the printer never stores it.
  const abort = new AbortController()
  const canceled = client.upload(new Blob([gcode(40, 60_000)]), 'canceled.gcode', {
    signal: abort.signal,
    onProgress: (p) => p > 0.1 && abort.abort(),
  })
  await assert.rejects(canceled, (error: Error) => error.name === 'AbortError')
  assert.equal(service.count(1).requests, 0)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(sim.state.files.has('canceled.gcode'), false)

  await client.print(stored)
  await reach(client, ['printing'])
  await client.cancel()
  await reach(client, ['cancelled'])
})

test('a K1 that is not there says why, with advice for the desktop app', async (t) => {
  const port = await closedPort()
  const device = { id: 'off', name: 'Off', kind: 'creality' as const, host: '127.0.0.1', port, added: 0 }
  const client = new CrealityClient(device)
  t.after(() => client.close())
  const offline = await reach(client, ['offline'])
  assert.equal(offline.reason, 'port-closed')
  assert.equal(offline.message, `127.0.0.1 refused the connection on port ${port}.`)
  const help = helpFor(offline.reason, device)
  const text = [help.title, ...help.steps].join(' ')
  assert.doesNotMatch(text, /browser|Chrome|cors|CORS/)

  const missing = new MoonrakerClient({ ...device, kind: 'moonraker', host: 'zplane-printer.invalid' })
  t.after(() => missing.close())
  const unknown = await reach(missing, ['offline'])
  assert.equal(unknown.reason, 'not-found')
  // On a Mac, a missing route is how a denied Local Network permission shows itself.
  const route = helpFor('no-route', device)
  assert.match(route.steps.join(' '), /System Settings → Privacy & Security → Local Network/)
})
