import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { connect as tcp } from 'node:net'
import test, { type TestContext } from 'node:test'
import { startFakePrinter, type FakePrinterOptions } from '../../scripts/fake-printer.mjs'
import { MoonrakerClient } from './moonraker'
import type { DeviceState, DeviceStatus } from './types'

// The simulator runs 200 times faster than a printer: a 50 KB file prints in about half a
// second and a 2 MB one takes about 20, long enough to pause, resume and cancel.
const fast: FakePrinterOptions = { speed: 200, tickMs: 20 }
const origin = 'https://zplane.nodebench.com'
const gcodes = '/usr/data/printer_data/gcodes'

async function simulator(t: TestContext, options: FakePrinterOptions = {}) {
  const sim = await startFakePrinter({ ...fast, ...options })
  t.after(() => sim.close())
  return sim
}

/** G-code with `layers` OrcaSlicer layer markers and `filler` moves per layer. */
function gcode(layers: number, filler = 0) {
  let text = ';FLAVOR:Klipper\nSTART_PRINT EXTRUDER_TEMP=220 BED_TEMP=60\n'
  for (let i = 1; i <= layers; i++)
    text += `;LAYER_CHANGE\n;Z:${(i * 0.2).toFixed(1)}\nG1 X10 Y10 E1\n` + 'G1 X20 Y20 E0.5\n'.repeat(filler)
  return text
}

type Status = Record<string, any>

/** A K1 status socket that merges deltas the way a driver must. */
async function k1Socket(url: string) {
  const ws = new WebSocket(url)
  const status: Status = {}
  const messages: string[] = []
  const deltas: Status[] = []
  let check = () => {}
  ws.addEventListener('message', (e) => {
    const text = String(e.data)
    messages.push(text)
    if (text !== 'ok') {
      const message = JSON.parse(text)
      if (!('ModeCode' in message) && !('retGcodeFileInfo' in message)) {
        deltas.push(message)
        Object.assign(status, message)
      }
    }
    check()
  })
  const closed = new Promise<void>((resolve) => ws.addEventListener('close', () => resolve()))
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', reject)
  })
  return {
    status,
    messages,
    deltas,
    closed,
    send: (message: unknown) => ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    close: () => ws.close(),
    /** Resolves once `done` is true, checking after every message. */
    until(done: () => boolean, what: string, ms = 3000) {
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          check = () => {}
          reject(new Error(`Timed out waiting for ${what}. Status: ${JSON.stringify(status).slice(0, 400)}`))
        }, ms)
        check = () => {
          if (!done()) return
          clearTimeout(timer)
          check = () => {}
          resolve()
        }
        check()
      })
    },
  }
}

/** Starts a K1 print the way the firmware wants it, then reconnects after the socket closes. */
async function k1Print(url: string, name: string, params: Record<string, unknown> = { enableSelfTest: 0 }) {
  const first = await k1Socket(url)
  first.send({ method: 'set', params: { opGcodeFile: `printprt:${gcodes}/${name}`, ...params } })
  await first.closed
  return k1Socket(url)
}

function k1Upload(base: string, name: string, data: string | Uint8Array<ArrayBuffer>) {
  const form = new FormData()
  form.append('file', new Blob([data]), name)
  return fetch(`${base}/upload/${encodeURIComponent(name)}`, {
    method: 'POST',
    body: form,
    headers: { Origin: origin },
  })
}

test('the K1 sends one full status on connect, then only the keys that change', async (t) => {
  const sim = await simulator(t)
  const k1 = await k1Socket(sim.k1.ws)
  await k1.until(() => k1.messages.length > 0, 'the first status')
  const first = JSON.parse(k1.messages[0])
  assert.ok(Object.keys(first).length > 50)
  assert.equal(first.state, 4, 'a freshly booted K1 reports a stopped print')
  assert.equal(first.deviceState, 0)
  assert.equal(first.printFileName, '')
  assert.match(first.nozzleTemp, /^\d+\.\d{6}$/)
  assert.match(first.bedTemp0, /^\d+\.\d{6}$/)
  assert.equal(first.targetNozzleTemp, 0)
  assert.equal(first.maxNozzleTemp, 300)
  assert.equal(first.maxBedTemp, 100)
  assert.equal(typeof first.boxTemp, 'number')
  assert.deepEqual(first.err, { errcode: 0, key: 0 })
  assert.equal(first.model, 'K1 Max')
  assert.equal(first.hostname, 'K1Max-1A2B')
  assert.match(first.modelVersion, /DWIN sw ver:1\.3\.3\.46;/)

  k1.send({ method: 'set', params: { nozzleTempControl: 200, bedTempControl: { num: 0, val: 55 } } })
  await k1.until(() => k1.status.targetNozzleTemp === 200 && k1.status.targetBedTemp0 === 55, 'the targets')
  await k1.until(() => parseFloat(k1.status.nozzleTemp) > 60, 'the nozzle to heat')
  const deltas = k1.deltas.slice(1)
  assert.ok(deltas.length >= 2)
  for (const delta of deltas)
    assert.ok(!('model' in delta) && Object.keys(delta).length < 10, JSON.stringify(delta))

  k1.send({ method: 'get', params: { ReqPrinterPara: 1 } })
  await k1.until(() => k1.deltas.at(-1)?.model === 'K1 Max', 'a full status on request')
  k1.close()
})

test('K1 heartbeats are answered with a bare ok in both directions', async (t) => {
  const sim = await simulator(t, { heartbeatMs: 40 })
  const k1 = await k1Socket(sim.k1.ws)
  await k1.until(() => k1.messages.includes('{"ModeCode":"heart_beat"}'), 'a heartbeat')
  k1.send('ok')
  k1.send({ ModeCode: 'heart_beat', msg: new Date().toISOString() })
  await k1.until(() => k1.messages.includes('ok'), 'ok')
  k1.close()
})

test('a K1 upload is stored byte for byte, listed and pushed to every client, with no CORS', async (t) => {
  const sim = await simulator(t)
  const k1 = await k1Socket(sim.k1.ws)
  // Random bytes with line breaks and dashes, so a sloppy multipart parser would cut the file short.
  const data = randomBytes(3 * 2 ** 20)
  for (let i = 0; i < data.length; i += 4096) data.write('\r\n--', i)
  const name = 'Bracket v2 (PLA).gcode'
  const response = await k1Upload(sim.k1.url, name, new Uint8Array(data))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'OK')
  assert.equal(response.headers.get('access-control-allow-origin'), null)
  assert.ok(sim.state.files.get(name)?.data.equals(data))

  const lists = () => k1.messages.filter((m) => m.includes('retGcodeFileInfo'))
  await k1.until(() => lists().length === 1, 'the file list pushed after the upload')
  k1.send({ method: 'get', params: { reqGcodeFile: 1 } })
  await k1.until(() => lists().length === 2, 'the requested file list')
  const info = JSON.parse(lists()[1]).retGcodeFileInfo
  assert.equal(info.totalNum, 1)
  const [dir, file, size, , uploaded, , thumbnail] = info.fileInfo.replace(/;$/, '').split(':')
  assert.deepEqual([dir, file, Number(size)], [gcodes, name, data.length])
  assert.ok(Math.abs(Number(uploaded) - Date.now() / 1000) < 10)
  assert.equal(thumbnail, '/tmp/creality/local_gcode/humbnail/Bracket v2 (PLA).png')

  // The stock server has no CORS at all, not even for a preflight.
  const preflight = await fetch(`${sim.k1.url}/upload/x.gcode`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
  })
  assert.notEqual(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), null)
  const identity = await fetch(`${sim.k1.url}/info`, { headers: { Origin: origin } })
  assert.equal(identity.headers.get('access-control-allow-origin'), null)
  assert.deepEqual(await identity.json(), { mac: 'AABBCCDDEEFF', model: 'K1 Max' })
  // A name with a slash would leave the gcodes folder.
  assert.equal((await k1Upload(sim.k1.url, 'a/b.gcode', 'x')).status, 400)
  k1.close()
})

test('a K1 print closes the socket when it starts and runs to completion', async (t) => {
  const sim = await simulator(t)
  const text = gcode(5, 600)
  await k1Upload(sim.k1.url, 'cube.gcode', text)
  const k1 = await k1Socket(sim.k1.ws)
  // Relative paths and missing files are ignored without a reply. The socket stays open.
  k1.send({ method: 'set', params: { opGcodeFile: 'printprt:cube.gcode' } })
  k1.send({ method: 'set', params: { opGcodeFile: `printprt:${gcodes}/missing.gcode` } })
  k1.send({ method: 'set', params: { opGcodeFile: `printprt:${gcodes}/cube.gcode`, enableSelfTest: 0 } })
  await k1.closed
  assert.equal(k1.status.state, 4, 'the starting socket got no deltas before it closed')

  const again = await k1Socket(sim.k1.ws)
  await again.until(() => again.status.state === 1, 'printing')
  assert.equal(again.status.deviceState, 1)
  assert.equal(again.status.printFileName, `${gcodes}/cube.gcode`)
  assert.ok(Math.abs(again.status.printStartTime - Date.now() / 1000) < 10)
  assert.equal(again.status.TotalLayer, 5)
  assert.equal(again.status.targetNozzleTemp, 220)
  assert.equal(again.status.targetBedTemp0, 60)
  const left: number[] = []
  await again.until(() => {
    if (again.status.state === 1) left.push(again.status.printLeftTime)
    return again.status.state === 2
  }, 'the print to finish')
  assert.equal(again.status.printProgress, 100)
  assert.equal(again.status.layer, 5)
  assert.equal(again.status.deviceState, 0)
  assert.ok(left[0] > left.at(-1)!, 'the time left counts down')
  assert.ok(again.deltas.some((d) => d.printProgress > 0 && d.printProgress < 100))
  await again.until(() => again.status.state === 0, 'the finished print to settle')
  assert.equal(again.status.printProgress, 100, 'an idle K1 keeps the last print')
  assert.equal(again.status.printFileName, `${gcodes}/cube.gcode`)
  again.close()
})

test('K1 pause, resume and stop pass through state 0', async (t) => {
  const sim = await simulator(t, { files: { 'big.gcode': gcode(50, 2600) } })
  const k1 = await k1Print(sim.k1.ws, 'big.gcode')
  await k1.until(() => k1.status.state === 1, 'printing')
  // Another start while printing is ignored and leaves the socket open.
  k1.send({ method: 'set', params: { opGcodeFile: `printprt:${gcodes}/big.gcode` } })
  const states = () => k1.deltas.filter((d) => 'state' in d).map((d) => d.state)

  let from = states().length
  k1.send({ method: 'set', params: { pause: 1 } })
  await k1.until(() => k1.status.state === 5, 'paused')
  assert.deepEqual(states().slice(from), [0, 5])
  assert.equal(k1.status.deviceState, 1)
  const progress = k1.status.printProgress
  assert.ok(progress < 100)

  from = states().length
  k1.send({ method: 'set', params: { pause: 0 } })
  await k1.until(() => k1.status.state === 1, 'printing again')
  assert.deepEqual(states().slice(from), [0, 1])

  from = states().length
  const before = k1.deltas.length
  k1.send({ method: 'set', params: { stop: 1 } })
  await k1.until(() => k1.status.state === 4, 'stopped')
  assert.deepEqual(states().slice(from), [0, 4])
  const stopping = k1.deltas.slice(before).find((d) => d.state === 0)
  assert.equal(stopping?.targetNozzleTemp, 0, 'targets drop as the stop is accepted')
  assert.equal(stopping?.targetBedTemp0, 0)
  assert.equal(k1.status.deviceState, 0)
  assert.equal(k1.status.printFileName, `${gcodes}/big.gcode`)
  assert.equal(sim.state.printState, 'cancelled')
  k1.close()
})

test('a K1 self-test only runs when enableSelfTest comes before opGcodeFile', async (t) => {
  // Slower, so the calibration steps last long enough to see after reconnecting.
  const sim = await simulator(t, { speed: 20, files: { 'big.gcode': gcode(50, 2600) } })
  let k1 = await k1Print(sim.k1.ws, 'big.gcode', { enableSelfTest: 1 })
  await k1.until(() => k1.status.state === 1, 'printing')
  assert.equal(k1.status.withSelfTest, 0)
  k1.send({ method: 'set', params: { stop: 1 } })
  await k1.until(() => k1.status.state === 4, 'stopped')
  k1.close()

  const socket = await k1Socket(sim.k1.ws)
  socket.send({ method: 'set', params: { enableSelfTest: 1, opGcodeFile: `printprt:${gcodes}/big.gcode` } })
  await socket.closed
  k1 = await k1Socket(sim.k1.ws)
  await k1.until(() => k1.status.withSelfTest === 100, 'the self-test to finish')
  assert.ok(k1.deltas.some((d) => d.withSelfTest > 1 && d.withSelfTest < 100))
  assert.equal(k1.status.state, 1, 'a K1 stays in state 1 while it calibrates')
  k1.close()
})

test('Moonraker uploads, starts, reports, pauses, cancels and deletes', async (t) => {
  const sim = await simulator(t)
  const base = sim.moonraker.url
  const call = async (path: string, init?: RequestInit) => {
    const response = await fetch(base + path, init)
    return { status: response.status, body: await response.json() }
  }
  const text = gcode(50, 2600)
  const form = new FormData()
  form.append('root', 'gcodes')
  form.append('file', new Blob([text]), 'big.gcode')
  const upload = await call('/server/files/upload', { method: 'POST', body: form })
  assert.equal(upload.status, 201)
  assert.equal(upload.body.result.item.path, 'big.gcode')
  assert.equal(upload.body.result.item.root, 'gcodes')
  assert.equal(upload.body.result.item.size, text.length)
  assert.equal(upload.body.result.print_started, false)
  assert.equal(upload.body.result.action, 'create_file')
  const list = await call('/server/files/list?root=gcodes')
  assert.deepEqual(
    list.body.result.map((f: { path: string; size: number }) => [f.path, f.size]),
    [['big.gcode', text.length]],
  )

  const objects = await call('/printer/objects/list')
  assert.ok(objects.body.result.objects.includes('temperature_sensor chamber_temp'))
  assert.equal((await call('/printer/info')).body.result.state, 'ready')
  assert.equal((await call('/server/info')).body.result.klippy_state, 'ready')

  assert.deepEqual((await call('/printer/print/start?filename=big.gcode', { method: 'POST' })).body, {
    result: 'ok',
  })
  const query = await call('/printer/objects/query?print_stats&extruder=temperature,target&no_such_object')
  assert.deepEqual(Object.keys(query.body.result.status), ['print_stats', 'extruder', 'no_such_object'])
  assert.deepEqual(Object.keys(query.body.result.status.extruder), ['temperature', 'target'])
  assert.deepEqual(query.body.result.status.no_such_object, {})
  assert.equal(query.body.result.status.print_stats.state, 'printing')
  assert.equal(query.body.result.status.print_stats.filename, 'big.gcode')
  assert.equal(query.body.result.status.extruder.target, 220)

  const busy = await call('/printer/print/start?filename=big.gcode', { method: 'POST' })
  assert.equal(busy.status, 400)
  assert.equal(busy.body.error.code, 400)
  const missing = await call('/printer/print/start?filename=nope.gcode', { method: 'POST' })
  assert.equal(missing.status, 404)
  assert.equal((await call('/server/files/gcodes/big.gcode', { method: 'DELETE' })).status, 403)

  const state = async () =>
    (await call('/printer/objects/query?print_stats=state')).body.result.status.print_stats.state
  // Commands answer once Klipper has finished them.
  await call('/printer/print/pause', { method: 'POST' })
  assert.equal(await state(), 'paused')
  await call('/printer/print/resume', { method: 'POST' })
  assert.equal(await state(), 'printing')
  await call('/printer/print/cancel', { method: 'POST' })
  assert.equal(await state(), 'cancelled')

  const removed = await call('/server/files/gcodes/big.gcode', { method: 'DELETE' })
  assert.equal(removed.body.result.action, 'delete_file')
  assert.equal((await call('/server/files/gcodes/big.gcode', { method: 'DELETE' })).status, 404)
  assert.deepEqual((await call('/server/files/list?root=gcodes')).body.result, [])
  assert.equal((await call('/no/such/endpoint')).status, 404)
})

test('Moonraker CORS follows cors_domains, and an API key is enforced when set', async (t) => {
  const sim = await simulator(t)
  const info = await fetch(sim.moonraker.url + '/server/info', { headers: { Origin: origin } })
  assert.equal(info.headers.get('access-control-allow-origin'), origin)
  const preflight = await fetch(sim.moonraker.url + '/server/files/upload', {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'x-api-key',
      'Access-Control-Request-Private-Network': 'true',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, PUT, DELETE, OPTIONS')
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /X-Api-Key/)
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true')

  const strict = await simulator(t, { strictCors: true })
  const plain = await fetch(strict.moonraker.url + '/server/info', { headers: { Origin: origin } })
  assert.equal(plain.status, 200)
  assert.equal(plain.headers.get('access-control-allow-origin'), null)
  const refused = await fetch(strict.moonraker.url + '/server/info', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
  })
  assert.equal(refused.status, 405)
  assert.equal(refused.headers.get('access-control-allow-origin'), null)

  const locked = await simulator(t, { apiKey: 'secret' })
  const denied = await fetch(locked.moonraker.url + '/printer/info', { headers: { Origin: origin } })
  assert.equal(denied.status, 401)
  assert.equal(denied.headers.get('access-control-allow-origin'), origin)
  assert.deepEqual(await denied.json(), { error: { code: 401, message: 'Unauthorized' } })
  const allowed = await fetch(locked.moonraker.url + '/printer/info', { headers: { 'X-Api-Key': 'secret' } })
  assert.equal(allowed.status, 200)
})

test('the Moonraker driver follows a print on the simulator', async (t) => {
  const sim = await simulator(t, { files: { 'Plate 1.gcode': gcode(20, 2600) } })
  const client = new MoonrakerClient({
    id: 'fake',
    name: 'Fake',
    kind: 'moonraker',
    host: '127.0.0.1',
    port: sim.moonraker.port,
    added: 0,
  })
  t.after(() => client.close())
  const reach = (state: DeviceState) =>
    new Promise<DeviceStatus>((resolve, reject) => {
      let done = false
      const timer = setTimeout(() => reject(new Error(`The driver never reported ${state}`)), 4000)
      const stop = client.subscribe((status) => {
        if (done || status.state !== state) return
        done = true
        clearTimeout(timer)
        queueMicrotask(() => stop())
        resolve(status)
      })
    })
  const idle = await reach('idle')
  assert.equal(idle.hostname, 'K1Max-1A2B')
  assert.equal(idle.chamber?.actual, 24)
  const [file] = await client.files()
  assert.equal(file.name, 'Plate 1.gcode')
  assert.equal(file.size, gcode(20, 2600).length)
  await client.print('Plate 1.gcode')
  const printing = await reach('printing')
  assert.equal(printing.file, 'Plate 1.gcode')
  assert.equal(printing.layers, 20)
  await client.pause()
  await reach('paused')
  await client.resume()
  await reach('printing')
  await client.cancel()
  await reach('cancelled')
})

test('OctoPrint shares the machine, checks its key and answers 409 without a printer connection', async (t) => {
  const sim = await simulator(t)
  const key = { 'X-Api-Key': sim.octoprint.key }
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(sim.octoprint.url + path, { ...init, headers: { ...key, ...init.headers } })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : undefined, headers: response.headers }
  }
  const json = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  // A missing key, a wrong one, and the three places OctoPrint looks for one.
  const anonymous = await fetch(sim.octoprint.url + '/api/version')
  assert.equal(anonymous.status, 403)
  assert.match((await anonymous.json()).error, /permission/)
  assert.deepEqual((await call('/api/version', { headers: { 'X-Api-Key': 'nope' } })).body, {
    error: 'Invalid API key',
  })
  assert.equal((await fetch(`${sim.octoprint.url}/api/version?apikey=${sim.octoprint.key}`)).status, 200)
  const bearer = await fetch(sim.octoprint.url + '/api/version', {
    headers: { Authorization: 'Bearer ' + sim.octoprint.key },
  })
  assert.deepEqual(await bearer.json(), { api: '0.1', server: '1.10.2', text: 'OctoPrint 1.10.2' })

  const form = new FormData()
  form.append('file', new Blob([gcode(30, 2600)]), 'Gear: v2.gcode')
  const upload = await call('/api/files/local', { method: 'POST', body: form })
  assert.equal(upload.status, 201)
  assert.equal(upload.body.files.local.path, 'Gear_ v2.gcode')
  assert.equal(upload.body.done, true)
  assert.equal(upload.body.effectivePrint, false)
  assert.match(upload.headers.get('location') ?? '', /\/api\/files\/local\/Gear_%20v2\.gcode$/)
  const stl = new FormData()
  stl.append('file', new Blob(['solid']), 'part.stl')
  assert.equal((await call('/api/files/local', { method: 'POST', body: stl })).status, 415)
  // Moonraker sees the same storage, and its sub-folders become OctoPrint folders.
  const nested = new FormData()
  nested.append('root', 'gcodes')
  nested.append('path', 'plates')
  nested.append('file', new Blob(['G28\n']), 'cube.gcode')
  await fetch(sim.moonraker.url + '/server/files/upload', { method: 'POST', body: nested })
  const tree = (await call('/api/files/local?recursive=true')).body.files
  assert.deepEqual(
    tree.map((f: { path: string; type: string }) => [f.path, f.type]),
    [
      ['Gear_ v2.gcode', 'machinecode'],
      ['plates', 'folder'],
    ],
  )
  assert.equal(tree[1].children[0].path, 'plates/cube.gcode')
  assert.equal((await call('/api/files/local')).body.files[1].children, undefined)

  assert.equal((await call('/api/job', json({ command: 'pause', action: 'pause' }))).status, 409)
  assert.equal(
    (await call('/api/files/local/nope.gcode', json({ command: 'select', print: true }))).status,
    404,
  )
  const start = await call('/api/files/local/Gear_%20v2.gcode', json({ command: 'select', print: true }))
  assert.equal(start.status, 204)
  const job = (await call('/api/job')).body
  assert.equal(job.state, 'Printing')
  assert.equal(job.job.file.path, 'Gear_ v2.gcode')
  assert.ok(job.progress.completion >= 0 && job.progress.completion < 100)
  const moonraker = await fetch(sim.moonraker.url + '/printer/objects/query?print_stats=state,filename')
  assert.deepEqual((await moonraker.json()).result.status.print_stats, {
    state: 'printing',
    filename: 'Gear_ v2.gcode',
  })
  const again = await call('/api/files/local/plates/cube.gcode', json({ command: 'select', print: true }))
  assert.equal(again.status, 409)
  assert.match(again.body.error, /already printing/)
  const overwrite = new FormData()
  overwrite.append('file', new Blob(['G28\n']), 'Gear_ v2.gcode')
  assert.equal((await call('/api/files/local', { method: 'POST', body: overwrite })).status, 409)
  assert.equal((await call('/api/job', json({ command: 'pause', action: 'pause' }))).status, 204)
  await new Promise((r) => setTimeout(r, 80))
  assert.equal((await call('/api/job')).body.state, 'Paused')
  assert.equal((await call('/api/job', json({ command: 'cancel' }))).status, 204)
  assert.equal((await call('/api/job')).body.state, 'Cancelling')
  await new Promise((r) => setTimeout(r, 80))
  assert.equal((await call('/api/job')).body.state, 'Operational')
  assert.equal(sim.state.printState, 'cancelled')

  const printer = await call('/api/printer?exclude=sd')
  assert.equal(printer.body.state.text, 'Operational')
  assert.equal(printer.body.sd, undefined)
  assert.deepEqual(Object.keys(printer.body.temperature), ['tool0', 'bed', 'chamber'])
  assert.equal((await call('/api/connection', json({ command: 'disconnect' }))).status, 204)
  assert.equal(sim.state.octoprintConnected, false)
  assert.deepEqual(await call('/api/printer').then((r) => [r.status, r.body]), [
    409,
    { error: 'Printer is not operational' },
  ])
  assert.equal((await call('/api/job')).body.state, 'Offline')
  sim.setState({ octoprintConnected: true, klippyState: 'shutdown', message: 'MCU shutdown' })
  assert.deepEqual(await call('/api/job').then((r) => [r.body.state, r.body.error]), [
    'Offline after error',
    'MCU shutdown',
  ])
})

test('OctoPrint CORS follows its setting, and Request Key runs the Application Keys flow', async (t) => {
  const sim = await simulator(t, { octoprintAppKeys: 'wait' })
  const preflight = await fetch(sim.octoprint.url + '/api/files/local', {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'x-api-key',
    },
  })
  assert.equal(preflight.status, 200)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST')
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'x-api-key')
  const denied = await fetch(sim.octoprint.url + '/api/job', { headers: { Origin: origin } })
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.get('access-control-allow-origin'), origin, 'errors are readable too')

  const strict = await simulator(t, { strictCors: true })
  const plain = await fetch(strict.octoprint.url + '/api/files/local', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
  })
  assert.equal(plain.status, 200)
  assert.equal(plain.headers.get('access-control-allow-origin'), null)
  const probe = await fetch(strict.octoprint.url + '/plugin/appkeys/probe', { headers: { Origin: origin } })
  assert.equal(probe.status, 204)
  assert.equal(probe.headers.get('access-control-allow-origin'), null)

  const appkeys = sim.octoprint.url + '/plugin/appkeys'
  assert.equal((await fetch(appkeys + '/probe')).status, 204)
  const ask = () =>
    fetch(appkeys + '/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: 'Zplane' }),
    })
  const started = await ask()
  assert.equal(started.status, 201)
  const { app_token: token, auth_dialog: dialog } = await started.json()
  assert.equal(started.headers.get('location'), `${appkeys}/request/${token}`)
  assert.equal(dialog, `${appkeys}/auth/${token}`)
  assert.deepEqual(await fetch(appkeys + '/request/' + token).then((r) => r.status), 202)
  // The approval page posts a form, as OctoPrint's own dialog does.
  const page = await fetch(dialog).then((r) => r.text())
  assert.match(page, /Zplane/)
  const allow = await fetch(appkeys + '/decision/' + token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'decision=true',
  })
  assert.match(await allow.text(), /allowed/)
  const granted = await fetch(appkeys + '/request/' + token)
  assert.equal(granted.status, 200)
  const { api_key: key } = await granted.json()
  assert.equal((await fetch(sim.octoprint.url + '/api/job', { headers: { 'X-Api-Key': key } })).status, 200)

  const second = (await (await ask()).json()).app_token
  assert.equal(sim.octoprint.decide(false), 1)
  assert.equal((await fetch(appkeys + '/request/' + second)).status, 404)
  assert.equal((await fetch(appkeys + '/request/unknown')).status, 404)
  assert.equal(
    (
      await fetch(appkeys + '/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).status,
    400,
  )
  const without = await simulator(t, { octoprintAppKeys: 'off' })
  assert.equal((await fetch(without.octoprint.url + '/plugin/appkeys/probe')).status, 404)
})

test('the WebSocket server handles fragments, long frames, ping and close', async (t) => {
  const many = Object.fromEntries(
    Array.from({ length: 600 }, (_, i) => [`part ${i} ${'x'.repeat(100)}.gcode`, 'G28']),
  )
  const sim = await simulator(t, { files: many })
  const socket = tcp(sim.k1.port, '127.0.0.1')
  t.after(() => socket.destroy())
  let received = Buffer.alloc(0)
  let check = () => {}
  socket.on('data', (chunk: Buffer) => {
    received = Buffer.concat([received, chunk])
    check()
  })
  const ended = new Promise<void>((resolve) => socket.on('end', () => resolve()))
  const wait = (done: () => boolean) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out')), 3000)
      check = () => done() && (clearTimeout(timer), resolve())
      check()
    })

  const key = randomBytes(16).toString('base64')
  socket.write(
    `GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: wsslicer, other\r\n\r\n`,
  )
  await wait(() => received.includes('\r\n\r\n'))
  const headEnd = received.indexOf('\r\n\r\n') + 4
  const head = received.subarray(0, headEnd).toString()
  received = received.subarray(headEnd)
  assert.match(head, /^HTTP\/1\.1 101 /)
  const accept = createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64')
  assert.ok(head.includes(`Sec-WebSocket-Accept: ${accept}\r\n`))
  assert.ok(head.includes('Sec-WebSocket-Protocol: wsslicer\r\n'))

  const frames = () => readFrames(received)
  await wait(() => frames().length > 0)
  assert.equal(frames()[0].opcode, 1)
  assert.equal(JSON.parse(frames()[0].payload.toString()).state, 4)

  // A heartbeat split over two fragments with a ping between them.
  socket.write(frame(1, Buffer.from('{"ModeCode":'), false))
  socket.write(frame(9, Buffer.from('are you there')))
  socket.write(frame(0, Buffer.from('"heart_beat"}')))
  await wait(() => frames().some((f) => f.opcode === 1 && f.payload.toString() === 'ok'))
  const pong = frames().find((f) => f.opcode === 10)
  assert.equal(pong?.payload.toString(), 'are you there')

  // A 64-bit length from the client, then a reply long enough to need one from the server.
  const long = JSON.stringify({ ModeCode: 'heart_beat', msg: 'x'.repeat(70_000) })
  socket.write(frame(1, Buffer.from(long)))
  await wait(() => frames().filter((f) => f.payload.toString() === 'ok').length === 2)
  socket.write(frame(1, Buffer.from('{"method":"get","params":{"reqGcodeFile":1}}')))
  await wait(() => frames().some((f) => f.payload.includes('retGcodeFileInfo')))
  const list = frames().find((f) => f.payload.includes('retGcodeFileInfo'))!
  assert.ok(list.payload.length > 65535)
  assert.equal(JSON.parse(list.payload.toString()).retGcodeFileInfo.totalNum, 600)

  const code = Buffer.alloc(2)
  code.writeUInt16BE(1000)
  socket.write(frame(8, code))
  await wait(() => frames().some((f) => f.opcode === 8))
  assert.equal(
    frames()
      .find((f) => f.opcode === 8)
      ?.payload.readUInt16BE(0),
    1000,
  )
  await ended
})

/** A masked client frame. */
function frame(opcode: number, payload: Buffer, fin = true) {
  const mask = randomBytes(4)
  const n = payload.length
  const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10)
  head[0] = (fin ? 0x80 : 0) | opcode
  if (n < 126) head[1] = 0x80 | n
  else if (n < 65536) {
    head[1] = 0x80 | 126
    head.writeUInt16BE(n, 2)
  } else {
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(n), 2)
  }
  return Buffer.concat([head, mask, payload.map((b, i) => b ^ mask[i & 3])])
}

/** Every complete unmasked server frame in `data`. */
function readFrames(data: Buffer) {
  const frames: { opcode: number; payload: Buffer }[] = []
  let at = 0
  while (data.length - at >= 2) {
    let n = data[at + 1] & 0x7f,
      offset = 2
    if (n === 126) [n, offset] = [data.readUInt16BE(at + 2), 4]
    else if (n === 127) [n, offset] = [Number(data.readBigUInt64BE(at + 2)), 10]
    if (data.length - at < offset + n) break
    frames.push({ opcode: data[at] & 0x0f, payload: data.subarray(at + offset, at + offset + n) })
    at += offset + n
  }
  return frames
}
