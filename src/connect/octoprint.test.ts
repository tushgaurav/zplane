import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { startFakePrinter, type FakePrinterOptions } from '../../scripts/fake-printer.mjs'
import {
  KeyRequestError,
  OctoPrintClient,
  octoprintFiles,
  octoprintStatus,
  requestOctoPrintKey,
  type OctoJob,
  type OctoPrinter,
} from './octoprint'
import { ConnectError, type Device, type DeviceState, type DeviceStatus } from './types'

const operational: OctoPrinter = {
  state: { text: 'Operational' },
  temperature: {
    tool0: { actual: 214.84, target: 215 },
    bed: { actual: 60.1, target: 60 },
    chamber: { actual: null, target: null },
  },
}
const printing = (text: string, completion: number | null = 42.1): [OctoPrinter, OctoJob] => [
  { ...operational, state: { text } },
  {
    job: { file: { name: 'Gear.gcode', path: 'parts/Gear.gcode' }, estimatedPrintTime: 3600 },
    progress: { completion, printTime: 1500.4, printTimeLeft: 2100 },
    state: text,
  },
]

test('OctoPrint printer and job states become a device status', () => {
  assert.deepEqual(octoprintStatus(...printing('Printing')), {
    state: 'printing',
    nozzle: { actual: 214.8, target: 215 },
    bed: { actual: 60.1, target: 60 },
    chamber: undefined,
    file: 'parts/Gear.gcode',
    progress: 42.1 / 100,
    elapsed: 1500,
    remaining: 2100,
  })
  assert.equal(octoprintStatus(...printing('Printing from SD')).state, 'printing')
  assert.equal(octoprintStatus(...printing('Paused')).state, 'paused')
  for (const text of ['Pausing', 'Resuming', 'Cancelling', 'Finishing', 'Starting', 'Sending file to SD']) {
    const busy = octoprintStatus(...printing(text))
    assert.equal(busy.state, 'busy', text)
    assert.equal(busy.message, text + '…')
    assert.equal(busy.file, 'parts/Gear.gcode')
  }
  // OctoPrint returns to Operational after a print and keeps the file at 100%.
  const done = octoprintStatus(...printing('Operational', 100))
  assert.equal(done.state, 'finished')
  assert.equal(done.progress, 1)
  assert.equal(done.remaining, undefined)
  const idle = octoprintStatus(...printing('Operational', 37))
  assert.equal(idle.state, 'idle')
  assert.equal(idle.file, undefined)
  const empty = octoprintStatus(operational, {
    job: { file: { name: null, path: null } },
    progress: { completion: null, printTime: null, printTimeLeft: null },
    state: 'Operational',
  })
  assert.equal(empty.state, 'idle')
  assert.equal(empty.progress, undefined)
  const starting = octoprintStatus(...printing('Printing', null))
  assert.equal(starting.progress, 0)
})

test('an OctoPrint without a printer connection is an error, not an offline printer', () => {
  const offline = octoprintStatus(undefined, { state: 'Offline' })
  assert.equal(offline.state, 'error')
  assert.match(offline.message ?? '', /isn’t connected to the printer/)
  assert.equal(offline.nozzle, undefined)
  const failed = octoprintStatus(undefined, {
    state: 'Offline after error',
    error: 'Too many consecutive timeouts, printer still connected and alive?',
  })
  assert.equal(failed.state, 'error')
  assert.equal(failed.message, 'Too many consecutive timeouts, printer still connected and alive?')
  assert.equal(octoprintStatus(undefined, { state: 'Error' }).message, 'OctoPrint reported an error.')
  const connecting = octoprintStatus(undefined, { state: 'Opening serial connection' })
  assert.equal(connecting.state, 'busy')
  assert.equal(connecting.message, 'Opening serial connection…')
  // A 409 from /api/printer outweighs a job state that hasn't caught up yet.
  assert.equal(octoprintStatus(undefined, { state: 'Operational' }).state, 'error')
})

test('OctoPrint files are flattened out of folders, G-code only and newest first', () => {
  assert.deepEqual(
    octoprintFiles([
      { name: 'old.gcode', path: 'old.gcode', type: 'machinecode', size: 10, date: 100 },
      { name: 'Part.stl', path: 'Part.stl', type: 'model', size: 50, date: 400 },
      {
        name: 'plates',
        path: 'plates',
        type: 'folder',
        children: [
          { name: 'new.gcode', path: 'plates/new.gcode', type: 'machinecode', size: 20, date: 300 },
          { name: 'deeper', path: 'plates/deeper', type: 'folder', children: [] },
        ],
      },
      { name: 'legacy.gco', date: 200 },
    ]),
    [
      { name: 'plates/new.gcode', size: 20, modified: 300000 },
      { name: 'legacy.gco', size: undefined, modified: 200000 },
      { name: 'old.gcode', size: 10, modified: 100000 },
    ],
  )
})

const path = (input: string | URL) => {
  const url = new URL(input)
  return url.pathname + url.search
}

const octopi = (patch: Partial<Device> = {}): Device => ({
  id: 'o',
  name: 'OctoPi',
  kind: 'octoprint',
  host: 'octopi.local',
  apiKey: 'K3Y',
  added: 0,
  ...patch,
})

test('the OctoPrint client sends its key, polls status, sends commands and reports trouble', async (t) => {
  const calls: string[] = []
  let up = true,
    connected = true
  const conflict = (error: string) => Response.json({ error }, { status: 409, statusText: 'CONFLICT' })
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = path(input)
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url}${init?.body ? ' ' + init.body : ''}`)
    if (!up) throw new TypeError('Failed to fetch')
    if (new Headers(init?.headers).get('X-Api-Key') !== 'K3Y')
      return Response.json({ error: 'Invalid API key' }, { status: 403, statusText: 'FORBIDDEN' })
    if (url === '/api/version')
      return Response.json({ api: '0.1', server: '1.10.2', text: 'OctoPrint 1.10.2' })
    if (url === '/api/job' && method === 'GET')
      return Response.json({ job: { file: {} }, progress: {}, state: connected ? 'Operational' : 'Offline' })
    if (url.startsWith('/api/printer'))
      return connected ? Response.json(operational) : conflict('Printer is not operational')
    if (method === 'POST' && url.startsWith('/api/'))
      return connected
        ? new Response(null, { status: 204 })
        : conflict('Printer is already printing, cannot select a new file')
    if (url === '/api/files/local?recursive=true')
      return Response.json({ files: [{ name: 'a.gcode', path: 'a.gcode', type: 'machinecode', date: 5 }] })
    return Response.json({ error: 'Not Found' }, { status: 404, statusText: 'NOT FOUND' })
  })
  const client = new OctoPrintClient(octopi())
  t.after(() => client.close())
  const seen: DeviceStatus[] = []
  client.subscribe((s) => seen.push(s))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(client.status.state, 'idle')
  assert.equal(client.status.firmware, 'OctoPrint 1.10.2')
  assert.equal(client.status.hostname, 'octopi.local')
  assert.deepEqual(client.status.nozzle, { actual: 214.8, target: 215 })
  assert.deepEqual(calls.slice(0, 3), [
    'GET /api/version',
    'GET /api/job',
    'GET /api/printer?exclude=sd,storage',
  ])
  assert.deepEqual(await client.files(), [{ name: 'a.gcode', size: undefined, modified: 5000 }])
  calls.length = 0
  await client.print('My Plates/Plate 1.gcode')
  await client.pause()
  await client.resume()
  await client.cancel()
  assert.deepEqual(
    calls.filter((c) => c.startsWith('POST')),
    [
      'POST /api/files/local/My%20Plates/Plate%201.gcode {"command":"select","print":true}',
      'POST /api/job {"command":"pause","action":"pause"}',
      'POST /api/job {"command":"pause","action":"resume"}',
      'POST /api/job {"command":"cancel"}',
    ],
  )
  client.close()
  assert.ok(seen.length >= 2)

  connected = false
  const unplugged = new OctoPrintClient(octopi({ host: '192.168.1.50' }))
  t.after(() => unplugged.close())
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(unplugged.status.state, 'error')
  assert.match(unplugged.status.message ?? '', /isn’t connected to the printer/)
  assert.equal(unplugged.status.hostname, undefined, 'an IP address is not a name')
  await assert.rejects(unplugged.print('a.gcode'), (e: unknown) => {
    assert.ok(e instanceof ConnectError)
    assert.equal(e.reason, 'busy')
    assert.match(e.message, /^409 CONFLICT: Printer is already printing/)
    return true
  })
  up = false
  // @ts-expect-error The poll is private. Calling it twice skips the wait between polls.
  await unplugged.poll()
  assert.equal(unplugged.status.state, 'error', 'one dropped poll keeps the last status')
  // @ts-expect-error As above.
  await unplugged.poll()
  assert.equal(unplugged.status.state, 'offline')
  assert.equal(unplugged.status.reason, 'unreachable')

  up = true
  const wrongKey = new OctoPrintClient(octopi({ apiKey: 'nope' }))
  t.after(() => wrongKey.close())
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(wrongKey.status.state, 'offline')
  assert.equal(wrongKey.status.reason, 'refused')
  assert.equal(wrongKey.status.message, '403 FORBIDDEN: Invalid API key')
})

// ---------------------------------------------------------------------------------------------
// Against the simulator in scripts/fake-printer.mjs, over real HTTP

const fast: FakePrinterOptions = { speed: 200, tickMs: 20, octoprintApproveMs: 30 }

async function simulator(t: TestContext, options: FakePrinterOptions = {}) {
  const sim = await startFakePrinter({ ...fast, ...options })
  t.after(() => sim.close())
  return sim
}

/** G-code with `layers` OrcaSlicer layer markers and `filler` moves per layer. */
function gcode(layers: number, filler = 0) {
  let text = ';FLAVOR:Marlin\nM190 S60\nM109 S215\n'
  for (let i = 1; i <= layers; i++)
    text += `;LAYER_CHANGE\n;Z:${(i * 0.2).toFixed(1)}\nG1 X10 Y10 E1\n` + 'G1 X20 Y20 E0.5\n'.repeat(filler)
  return text
}

/** Just enough XMLHttpRequest for uploadForm, on top of fetch. Node has no XHR. */
class FetchXhr {
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {}
  status = 0
  statusText = ''
  responseText = ''
  timeout = 0
  onload?: () => void
  onerror?: () => void
  ontimeout?: () => void
  onabort?: () => void
  private method = 'GET'
  private url = ''
  private headers: Record<string, string> = {}
  private controller = new AbortController()
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  abort() {
    this.controller.abort()
    this.onabort?.()
  }
  send(body: FormData) {
    fetch(this.url, {
      method: this.method,
      headers: this.headers,
      body,
      signal: this.controller.signal,
    }).then(
      async (response) => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 })
        this.status = response.status
        this.statusText = response.statusText
        this.responseText = await response.text()
        this.onload?.()
      },
      () => {
        if (!this.controller.signal.aborted) this.onerror?.()
      },
    )
  }
}

function withXhr(t: TestContext) {
  const global = globalThis as { XMLHttpRequest?: unknown }
  const before = global.XMLHttpRequest
  global.XMLHttpRequest = FetchXhr
  t.after(() => {
    global.XMLHttpRequest = before
  })
}

/** Polls until the driver reports `state`, rather than waiting out the poll interval. */
async function settle(client: OctoPrintClient, state: DeviceState) {
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 30))
    // @ts-expect-error The poll is private.
    await client.poll()
    if (client.status.state === state) return client.status
  }
  throw new Error(`The driver never reported ${state}, last ${client.status.state}`)
}

function waitFor(client: OctoPrintClient, state: DeviceState, ms = 6000) {
  return new Promise<DeviceStatus>((resolve, reject) => {
    let done = false
    const timer = setTimeout(
      () => reject(new Error(`The driver never reported ${state}, last ${client.status.state}`)),
      ms,
    )
    const stop = client.subscribe((status) => {
      if (done || status.state !== state) return
      done = true
      clearTimeout(timer)
      queueMicrotask(() => stop())
      resolve(status)
    })
  })
}

test('the OctoPrint driver uploads, prints, pauses, resumes and cancels on the simulator', async (t) => {
  withXhr(t)
  const sim = await simulator(t, { files: { 'old.gcode': gcode(5) } })
  sim.state.files.get('old.gcode')!.modified -= 3600
  const device = octopi({ host: '127.0.0.1', port: sim.octoprint.port, apiKey: sim.octoprint.key })
  const client = new OctoPrintClient(device)
  t.after(() => client.close())
  const idle = await waitFor(client, 'idle')
  assert.equal(idle.firmware, 'OctoPrint 1.10.2')
  assert.equal(idle.chamber?.actual, 24)
  const progress: number[] = []
  // OctoPrint keeps spaces and changes characters file systems refuse.
  const stored = await client.upload(new Blob([gcode(20, 2600)]), 'Plate: 1.gcode', {
    onProgress: (f) => progress.push(f),
  })
  assert.equal(stored, 'Plate_ 1.gcode')
  assert.deepEqual(progress, [1])
  assert.equal(sim.state.files.get('Plate_ 1.gcode')?.data.length, gcode(20, 2600).length)
  const files = await client.files()
  assert.deepEqual(
    files.map((f) => f.name),
    ['Plate_ 1.gcode', 'old.gcode'],
  )
  await client.print(stored)
  const running = await settle(client, 'printing')
  assert.equal(running.file, 'Plate_ 1.gcode')
  assert.equal(running.nozzle?.target, 215)
  assert.ok(running.remaining !== undefined && running.remaining > 0)
  await assert.rejects(client.print('old.gcode'), /409/)
  await client.pause()
  await settle(client, 'paused')
  await client.resume()
  await settle(client, 'printing')
  await client.cancel()
  await settle(client, 'idle')
  assert.equal(sim.state.printState, 'cancelled')

  sim.setState({ octoprintConnected: false })
  // @ts-expect-error The poll is private. Calling it skips the wait.
  await client.poll()
  assert.equal(client.status.state, 'error')
  assert.match(client.status.message ?? '', /Connection panel/)
  await assert.rejects(
    client.upload(new Blob(['G28\n']), 'Plate: 1.gcode').then(() => client.print('Plate_ 1.gcode')),
    /409/,
    'files can still be uploaded, but nothing prints',
  )
})

test('a wrong OctoPrint key is refused and a missing printer goes offline', async (t) => {
  const sim = await simulator(t)
  const wrong = new OctoPrintClient(octopi({ host: '127.0.0.1', port: sim.octoprint.port, apiKey: 'nope' }))
  t.after(() => wrong.close())
  const refused = await waitFor(wrong, 'offline')
  assert.equal(refused.reason, 'refused')
  assert.match(refused.message ?? '', /403.*Invalid API key/)
  const port = sim.octoprint.port
  await sim.close()
  const gone = new OctoPrintClient(octopi({ host: '127.0.0.1', port, apiKey: 'K3Y' }))
  t.after(() => gone.close())
  assert.equal((await waitFor(gone, 'offline')).reason, 'unreachable')
})

test('Request Key gets a working key from the Application Keys plugin', async (t) => {
  const sim = await simulator(t)
  const target = { host: '127.0.0.1', port: sim.octoprint.port }
  let approval: string | undefined
  const key = await requestOctoPrintKey(target, { interval: 20, waiting: (url) => (approval = url) })
  assert.match(key, /^[0-9A-F]{32}$/)
  assert.match(approval ?? '', new RegExp(`^${sim.octoprint.url}/plugin/appkeys/auth/\\w+$`))
  const client = new OctoPrintClient(octopi({ ...target, apiKey: key }))
  t.after(() => client.close())
  assert.equal((await waitFor(client, 'idle')).firmware, 'OctoPrint 1.10.2')

  const denying = await simulator(t, { octoprintAppKeys: 'deny' })
  await assert.rejects(
    requestOctoPrintKey({ host: '127.0.0.1', port: denying.octoprint.port }, { interval: 20 }),
    (e: unknown) => e instanceof KeyRequestError && /denied/.test(e.message),
  )
  const without = await simulator(t, { octoprintAppKeys: 'off' })
  await assert.rejects(
    requestOctoPrintKey({ host: '127.0.0.1', port: without.octoprint.port }, { interval: 20 }),
    (e: unknown) => e instanceof KeyRequestError && /Application Keys/.test(e.message),
  )

  const waiting = await simulator(t, { octoprintAppKeys: 'wait' })
  const manual = { host: '127.0.0.1', port: waiting.octoprint.port }
  const abort = new AbortController()
  const cancelled = requestOctoPrintKey(manual, {
    interval: 20,
    signal: abort.signal,
    waiting: () => setTimeout(() => abort.abort(), 60),
  })
  await assert.rejects(cancelled, { name: 'AbortError' })
  const pending = requestOctoPrintKey(manual, {
    interval: 20,
    waiting: () => setTimeout(() => waiting.octoprint.decide(true), 60),
  })
  const approved = await pending
  const version = await fetch(waiting.octoprint.url + '/api/version', { headers: { 'X-Api-Key': approved } })
  assert.equal(version.status, 200)
  await assert.rejects(
    requestOctoPrintKey(manual, { interval: 20, timeout: 50 }),
    (e: unknown) => e instanceof KeyRequestError && /in time/.test(e.message),
  )
  // Nothing answers: the same network errors as every other request.
  await sim.close()
  await assert.rejects(requestOctoPrintKey(target, { interval: 20 }), (e: unknown) => {
    assert.ok(e instanceof ConnectError)
    assert.equal(e.reason, 'unreachable')
    return true
  })
})
