import { BaseClient } from './base'
import {
  chromium,
  closeFailure,
  networkPermission,
  openSocket,
  plainSocketAllowed,
  readsEveryReply,
  request,
  securePage,
  uploadForm,
  type PrinterSocket,
} from './net'
import { urlHost } from './store'
import { ConnectError, type Device, type DeviceStatus, type RemoteFile, type UploadOptions } from './types'

// Stock Creality K1, K1C, K1 Max and K1 SE firmware. Status and commands travel as JSON
// over a WebSocket on port 9999, and files are uploaded over HTTP on port 80. Neither
// asks for a login. The HTTP server sends no CORS headers, so a browser sends an upload
// blind, while the desktop app reads the reply and its progress. Either way the upload is
// confirmed from the file list on the WebSocket.

export const crealityPort = 9999
const gcodeFolder = '/usr/data/printer_data/gcodes'
const heartbeatMs = 6000,
  quietMs = 20000,
  deadMs = 30000

type Raw = Record<string, unknown>
type Listed = RemoteFile & { path: string }

const num = (value: unknown) => {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''))
  return Number.isFinite(n) ? n : undefined
}
const round = (n: number) => Math.round(n * 10) / 10
const heat = (actual: unknown, target: unknown) => {
  const a = num(actual)
  return a === undefined ? undefined : { actual: round(a), target: round(num(target) ?? 0) }
}

/** The name a file gets on the printer. Creality Print strips these characters and
 * OrcaSlicer replaces spaces, so a name survives both the upload URL and the print command. */
export const remoteName = (name: string) =>
  name
    .replace(/[\\/:*?"'<>|]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^\.+/, '') || 'plate.gcode'

/** Build volume in mm for the K1 models, from the model name the printer reports. */
export function crealityBed(model?: string): [number, number, number] | undefined {
  const m = model?.toLowerCase() ?? ''
  if (!m.includes('k1')) return undefined
  return m.includes('max') ? [300, 300, 300] : [220, 220, 250]
}

/** The firmware version inside modelVersion, such as "1.3.3.46". */
const firmwareOf = (modelVersion: unknown) =>
  typeof modelVersion === 'string' ? modelVersion.match(/DWIN sw ver:\s*([^;]+);/)?.[1]?.trim() : undefined

/** Turns the printer's merged status object into a device status. Follows Creality
 * Print's state codes and the transitions K1 printers are seen to go through.
 * `transition` is set for a while after Zplane sends a pause, resume or stop. */
export function crealityStatus(raw: Raw, transition = false): Omit<DeviceStatus, 'updated'> {
  const state = num(raw.state) ?? 0
  const path = typeof raw.printFileName === 'string' ? raw.printFileName : ''
  const file = path.split('/').pop() || undefined
  const progress = num(raw.printProgress) ?? num(raw.dProgress)
  const left = num(raw.printLeftTime) ?? num(raw.printTimeLeft)
  const selfTest = num(raw.withSelfTest) ?? 0
  const error = raw.err && typeof raw.err === 'object' ? num((raw.err as Raw).errcode) : 0
  const box = num(raw.boxTemp)
  const status: Omit<DeviceStatus, 'updated'> = {
    state: 'idle',
    nozzle: heat(raw.nozzleTemp, raw.targetNozzleTemp),
    bed: heat(raw.bedTemp0, raw.targetBedTemp0),
    // Printers without a chamber sensor report 0.
    chamber: box ? heat(box, raw.targetBoxTemp) : undefined,
    model: typeof raw.model === 'string' && raw.model ? raw.model : undefined,
    hostname: typeof raw.hostname === 'string' && raw.hostname ? raw.hostname : undefined,
    firmware: firmwareOf(raw.modelVersion),
  }
  const job = () => {
    status.file = file
    if (progress !== undefined) status.progress = Math.min(1, Math.max(0, progress / 100))
    const elapsed = num(raw.printJobTime)
    if (elapsed !== undefined) status.elapsed = elapsed
    if (left !== undefined && status.state !== 'finished') status.remaining = left
    const layer = num(raw.layer),
      layers = num(raw.TotalLayer)
    if (layers) {
      status.layers = layers
      if (layer !== undefined) status.layer = layer
    }
  }
  if (error) {
    status.state = 'error'
    status.message = `Printer error ${error}. Check the printer's screen.`
  } else if (file && selfTest > 0 && selfTest < 100) {
    status.state = 'printing'
    status.message = 'Calibrating before the print'
  } else if (file && (progress ?? 0) >= 100 && !((state === 1 || state === 5) && (left ?? 0) > 0)) {
    status.state = 'finished'
  } else if (file && state === 5) status.state = 'paused'
  else if (file && state === 6) {
    status.state = 'busy'
    status.message = 'Pausing'
  } else if (file && state === 7) {
    status.state = 'busy'
    status.message = 'Stopping'
  } else if (file && state === 4) status.state = 'cancelled'
  else if (file && state === 3) {
    status.state = 'error'
    status.failed = true
    status.message = 'The print failed. Check the printer’s screen.'
  } else if (file && (state === 1 || state === 9)) {
    status.state = 'printing'
    if (state === 9) status.message = 'Starting the print'
  } else if (file && state === 8) {
    status.state = 'busy'
    status.message = 'Resuming'
  } else if (file && state === 0 && (num(raw.deviceState) === 1 || transition)) {
    // K1 printers pass through 0 on their way to paused, printing or stopped, and may
    // drop deviceState meanwhile, so a pause, resume or stop just sent counts too.
    status.state = 'busy'
    status.message = 'Working'
  } else if (state === 2) status.state = 'finished'
  if (status.state !== 'idle') job()
  else if (file && state === 0 && (progress ?? 0) >= 100) {
    status.state = 'finished'
    job()
  }
  return status
}

/** Reads the K1 file list: "dir:name:bytes:layer height:upload time:filament:thumbnail;"
 * per file. Names may hold ':' or ';', so each entry is matched by its numeric tail. */
export function crealityFiles(info: unknown): Listed[] {
  const files: Listed[] = []
  if (typeof info === 'string') {
    const entry = /(\/[^:;]*):(.+?):(\d+):(-?[\d.]+):(\d+):(-?[\d.]+):([^;]*);/g
    for (const m of info.matchAll(entry)) {
      files.push({
        name: m[2],
        path: m[1].replace(/\/$/, '') + '/' + m[2],
        size: Number(m[3]),
        modified: Number(m[5]) * 1000 || undefined,
      })
    }
  } else if (Array.isArray(info)) {
    // Creality OS printers (K2, Hi) answer with objects instead.
    for (const f of info) {
      if (!f || typeof f !== 'object' || typeof f.name !== 'string') continue
      const dir = typeof f.path === 'string' ? f.path : gcodeFolder
      files.push({
        name: f.name,
        path: dir.endsWith('/' + f.name) ? dir : dir.replace(/\/$/, '') + '/' + f.name,
        size: num(f.file_size),
        modified: (num(f.create_time) ?? 0) * 1000 || undefined,
      })
    }
  }
  return files
    .filter((f) => /\.(gcode|gco|g)$/i.test(f.name))
    .sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0))
}

export class CrealityClient extends BaseClient {
  private socket?: PrinterSocket
  private raw: Raw = {}
  private timers: ReturnType<typeof setTimeout>[] = []
  private retry?: ReturnType<typeof setTimeout>
  private limit?: ReturnType<typeof setTimeout>
  private heard = 0
  private failures = 0
  private list?: Listed[]
  private waiting = new Set<(files: Listed[] | ConnectError) => void>()
  private starting = false
  /** Until this time a K1 in state 0 is still carrying out a pause, resume or stop. */
  private transitionUntil = 0
  private transitionTimer?: ReturnType<typeof setTimeout>

  constructor(device: Device) {
    super(device)
    this.open()
  }

  /** A custom port means a proxy or simulator that serves HTTP and the WebSocket together.
   * Port 9999 typed into the address is the stock socket, with uploads still on 80. */
  private get custom() {
    return this.device.port && this.device.port !== crealityPort ? this.device.port : undefined
  }
  private get wsUrl() {
    return `ws://${urlHost(this.device.host)}:${this.custom ?? crealityPort}/`
  }
  private get httpUrl() {
    return `http://${urlHost(this.device.host)}${this.custom ? ':' + this.custom : ''}`
  }

  private open() {
    if (this.closed) return
    let socket: PrinterSocket
    try {
      socket = openSocket(this.wsUrl)
    } catch (error) {
      // Firefox and Safari refuse ws:// from an HTTPS page right here.
      const secure = error instanceof DOMException && error.name === 'SecurityError'
      return this.lost(
        secure ? new ConnectError('mixed-content', 'This page can’t open ws:// addresses.') : error,
      )
    }
    this.socket = socket
    let opened = false
    // An address that drops packets leaves a socket waiting for a minute or more. Give
    // up sooner, unless Chrome is waiting for the person to answer its permission prompt.
    void (securePage() ? networkPermission(this.device.host) : Promise.resolve(undefined)).then((state) => {
      if (opened || this.socket !== socket) return
      const ms = state === 'prompt' ? 60000 : 12000
      clearTimeout(this.limit)
      this.limit = setTimeout(() => this.socket === socket && socket.close(), ms)
    })
    socket.onopen = () => {
      opened = true
      clearTimeout(this.limit)
      this.failures = 0
      this.heard = Date.now()
      this.timers.push(
        setInterval(() => this.send({ ModeCode: 'heart_beat', msg: new Date().toISOString() }), heartbeatMs),
        setInterval(() => this.watch(), 5000),
      )
    }
    socket.onmessage = (event) => this.receive(event.data)
    socket.onclose = (event) => {
      if (this.socket !== socket) return
      this.stopTimers()
      this.socket = undefined
      if (this.closed) return
      // K1 printers close the socket after accepting a print, and the K1 SE after any
      // reply. A socket that was working reconnects at once without going offline.
      if (opened) this.schedule(this.starting ? 300 : 1000)
      else void this.explain(event).then((e) => this.lost(e))
    }
  }

  private schedule(ms: number) {
    clearTimeout(this.retry)
    this.retry = setTimeout(() => this.open(), ms)
  }

  /** Marks the printer offline and tries again later, more slowly each time, because
   * Chrome throttles repeated failed WebSocket connections. */
  private lost(error: unknown) {
    if (this.closed) return
    const e = error instanceof ConnectError ? error : new ConnectError('unreachable', String(error))
    this.failures++
    this.emit({ state: 'offline', reason: e.reason, message: e.message, updated: Date.now() })
    this.settle(e)
    if (e.reason !== 'mixed-content') this.schedule(Math.min(30000, 1000 * 2 ** Math.min(this.failures, 5)))
  }

  /** Why the WebSocket closed without opening. The desktop app says; a browser doesn't, so
   * the printer's web server is asked instead. */
  private async explain(closed: CloseEvent): Promise<ConnectError> {
    const known = closeFailure(closed)
    if (known) return known
    try {
      await request(this.httpUrl + '/info', { mode: 'no-cors', timeout: 4000 })
    } catch (error) {
      if (!(error instanceof ConnectError)) return new ConnectError('unreachable', String(error))
      if (error.reason === 'unreachable')
        return new ConnectError('unreachable', 'Nothing answered at this address.')
      if (error.reason !== 'cors') return error
    }
    // The web server answered but the WebSocket didn't connect. Chrome 147 and newer
    // allow ws:// to IP addresses and .local names once HTTP got through, so then the
    // socket itself is down, for example while the printer is still starting.
    const version = chromium()
    if (securePage() && !(version >= 147 && plainSocketAllowed(this.device.host))) {
      const message =
        version && version < 147
          ? `Chrome ${version} can’t open the printer’s ws:// connection from an HTTPS page. Chrome 147 and newer can.`
          : !plainSocketAllowed(this.device.host)
            ? 'The browser only opens ws:// connections to IP addresses and .local names. Use the printer’s IP address.'
            : 'The printer answered, but the browser blocked its ws:// connection.'
      return new ConnectError('mixed-content', message)
    }
    return new ConnectError(
      'unreachable',
      `The printer answered at ${this.device.host}, but not on port ${this.custom ?? crealityPort}. It may still be starting, or not be on stock Creality firmware.`,
    )
  }

  /** Answers everyone waiting for the file list. */
  private settle(result: Listed[] | ConnectError) {
    for (const done of [...this.waiting]) done(result)
    this.waiting.clear()
  }

  private watch() {
    const quiet = Date.now() - this.heard
    if (quiet > deadMs) {
      // A vanished printer can leave close() waiting a minute for its handshake. Drop the
      // socket and connect again, which goes offline quickly if nothing answers.
      const socket = this.socket
      this.socket = undefined
      this.stopTimers()
      socket?.close()
      this.open()
    } else if (quiet > quietMs) this.send({ method: 'get', params: { ReqPrinterPara: 1 } })
  }

  private stopTimers() {
    for (const t of this.timers) clearInterval(t)
    this.timers = []
  }

  private send(message: object | string) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(typeof message === 'string' ? message : JSON.stringify(message))
    return true
  }

  /** Sends a command once the socket is open, since the K1 closes it after a print
   * starts and the K1 SE after a reply. */
  private async command(params: Raw) {
    await this.ready()
    if (!this.send({ method: 'set', params }))
      throw new ConnectError('unreachable', 'Not connected to the printer.')
  }

  /** Marks the next 45 seconds as a K1 working through a pause, resume or stop. */
  private transition() {
    this.transitionUntil = Date.now() + 45000
    clearTimeout(this.transitionTimer)
    this.transitionTimer = setTimeout(() => this.update(), 45100)
  }

  private update() {
    if (!('state' in this.raw) && !('nozzleTemp' in this.raw)) return
    this.replace({ ...crealityStatus(this.raw, Date.now() < this.transitionUntil), updated: Date.now() })
  }

  private receive(data: unknown) {
    if (typeof data !== 'string') return
    this.heard = Date.now()
    if (data === 'ok') return
    let message: unknown
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    const m = message as Raw
    if (m.ModeCode === 'heart_beat') return void this.send('ok')
    const files = (m.retGcodeFileInfo as Raw | undefined)?.fileInfo ?? m.retGcodeFileInfo2
    if (files !== undefined) {
      this.list = crealityFiles(files)
      this.settle(this.list)
      return
    }
    // The first message is a full status. Later ones hold only the keys that changed.
    Object.assign(this.raw, m)
    this.update()
  }

  /** Waits for a socket that is open, or fails after `ms`. */
  private async ready(ms = 8000) {
    const end = Date.now() + ms
    while (this.socket?.readyState !== WebSocket.OPEN) {
      // An offline printer fails at once. A socket the K1 just closed after a start is
      // reconnecting without going offline, and that is worth the wait.
      const { state, reason, message } = this.status
      if (state === 'offline') throw new ConnectError(reason ?? 'unreachable', message ?? 'Not connected.')
      if (this.closed || Date.now() > end)
        throw new ConnectError('unreachable', 'Not connected to the printer.')
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  private async fetchList(ms = 5000): Promise<Listed[]> {
    await this.ready()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(done)
        reject(new ConnectError('timeout', 'The printer didn’t send its file list.'))
      }, ms)
      const done = (files: Listed[] | ConnectError) => {
        clearTimeout(timer)
        if (files instanceof ConnectError) reject(files)
        else resolve(files)
      }
      this.waiting.add(done)
      this.send({ method: 'get', params: { reqGcodeFile: 1 } })
    })
  }

  async files(): Promise<RemoteFile[]> {
    return (await this.fetchList()).map(({ name, size, modified }) => ({ name, size, modified }))
  }

  async upload(file: Blob, name: string, options: UploadOptions = {}) {
    const remote = remoteName(name)
    const { state, file: printing } = this.status
    if ((state === 'printing' || state === 'paused' || state === 'busy') && printing === remote)
      throw new ConnectError(
        'busy',
        `The printer is printing ${remote}. Rename the project, or wait for the print to end.`,
      )
    await this.ready()
    // The file list is what proves the upload arrived, so an older file under the same
    // name must not count as this one.
    const before = (await this.fetchList().catch(() => [])).find((f) => f.name === remote)
    const form = new FormData()
    form.append('file', new File([file], remote, { type: 'application/octet-stream' }))
    const url = this.httpUrl + '/upload/' + encodeURIComponent(remote)
    const timeout = 15 * 60_000
    if (readsEveryReply()) {
      // The desktop app sees the printer refuse an upload, and how far it has got.
      await uploadForm(url, form, { signal: options.signal, onProgress: options.onProgress, timeout })
    } else {
      // A browser can't read the reply without CORS headers, and asking for upload progress
      // would need a preflight the printer doesn't answer. Send it opaque instead.
      await request(url, { method: 'POST', body: form, mode: 'no-cors', signal: options.signal, timeout })
    }
    options.onProgress?.(1)
    // The printer lists a stored file within a second or two.
    for (let attempt = 0; attempt < 8; attempt++) {
      options.signal?.throwIfAborted()
      const found = (await this.fetchList().catch(() => [])).find((f) => f.name === remote)
      const fresh = !before || found?.modified !== before.modified || found?.size !== before.size
      if (found && found.size === file.size && fresh) return remote
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new ConnectError(
      'protocol',
      'The printer didn’t list the file after the upload. Check its free space.',
    )
  }

  async print(name: string) {
    const { state } = this.status
    if (this.starting || state === 'printing' || state === 'paused' || state === 'busy')
      throw new ConnectError('busy', 'The printer is busy with another print.')
    this.starting = true
    try {
      // Files from Creality Print keep their spaces, files from Zplane don't. Use the
      // exact name listed, and only then the name an upload would have given it.
      const exact = (list?: Listed[]) => list?.find((f) => f.name === name)
      let listed = exact(this.list)
      if (!listed) {
        const fresh = await this.fetchList().catch(() => undefined)
        listed = exact(fresh) ?? fresh?.find((f) => f.name === remoteName(name))
      }
      const target = listed?.name ?? remoteName(name)
      // Creality Print sends enableSelfTest 0 unless calibration is ticked.
      await this.command({
        opGcodeFile: 'printprt:' + (listed?.path ?? `${gcodeFolder}/${target}`),
        enableSelfTest: 0,
      })
      const end = Date.now() + 20000
      while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, 250))
        const s = this.status
        if (this.closed) return
        if (s.file === target && (s.state === 'printing' || s.state === 'busy')) return
        if (s.state === 'error')
          throw new ConnectError('refused', s.message ?? 'The printer refused the print.')
      }
      throw new ConnectError('timeout', 'The printer didn’t start the print. Check its screen.')
    } finally {
      this.starting = false
    }
  }

  async pause() {
    await this.command({ pause: 1 })
    this.transition()
  }
  async resume() {
    await this.command({ pause: 0 })
    this.transition()
  }
  async cancel() {
    const { state, file } = this.status
    // A stop sent while a K1 is still pausing or resuming can leave it stuck until a restart.
    if (state === 'busy')
      throw new ConnectError('busy', 'Wait for the printer to finish what it is doing, then cancel.')
    if (state !== 'printing' && state !== 'paused' && !(state === 'error' && file))
      throw new ConnectError('busy', 'There is no print to cancel.')
    await this.command({ stop: 1 })
    this.transition()
  }

  async clearError() {
    if (this.status.state !== 'error' || this.status.failed) return
    await this.command({ cleanErr: 1 })
    // A fault that is still there, such as a heater fault, comes straight back.
    const end = Date.now() + 5000
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 250))
      if (this.closed || this.status.state !== 'error' || this.status.failed) return
    }
    throw new ConnectError('refused', 'The printer kept the error. Check its screen.')
  }

  close() {
    super.close()
    clearTimeout(this.retry)
    clearTimeout(this.limit)
    clearTimeout(this.transitionTimer)
    this.stopTimers()
    this.settle(new ConnectError('unreachable', 'The connection was closed.'))
    const socket = this.socket
    this.socket = undefined
    socket?.close()
  }
}
