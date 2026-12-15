#!/usr/bin/env node
// A pretend network printer for trying Zplane's "send to printer" without hardware and for
// testing its drivers. One port plays a Creality K1 Max on stock firmware, serving HTTP and the
// status WebSocket together (the real printer splits them across 80 and 9999). Another port
// plays Moonraker on Klipper and a third OctoPrint. All drive one simulated machine, the way a
// rooted K1 shows the same printer through each, so a file uploaded on one side is listed on
// the others.
//
//   node scripts/fake-printer.mjs [--k1-port 8999] [--moonraker-port 7125] [--octoprint-port 8080]
//                                 [--speed 10] [--strict-cors] [--api-key KEY] [--host 127.0.0.1]
//                                 [--octoprint-key KEY] [--octoprint-appkeys approve|deny|wait|off]
//
// Behaviour follows captures from real printers: Creality's state codes, a full status then
// deltas, bare "ok" heartbeats, the socket closing after a print starts, no CORS headers;
// Moonraker's {"result": ...} wrapper, status codes and cors_domains handling. The OctoPrint
// side follows OctoPrint 1.10's source: its REST API, {"error": ...} replies, 409 while it isn't
// connected to the printer, the API key and CORS checks and the Application Keys plugin.
// No dependencies, so the WebSocket server is a minimal RFC 6455 implementation.

import { createHash, randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const gcodeDir = '/usr/data/printer_data/gcodes'
// Creality's own spelling.
const thumbnailDir = '/tmp/creality/local_gcode/humbnail'
const ambient = 23.98
const maxNozzleTemp = 300,
  maxBedTemp = 100
// Simulated printing rate, so progress follows the file position like the real printers.
const bytesPerSecond = 500,
  minPrintSeconds = 20
// Printer-time delays in ms, divided by `speed`. A K1C took 44 s to pause while heating, 17 s
// to resume and 18 s to stop, and held "complete" for about 50 s before going idle.
const delays = { pause: 6000, resume: 4000, stop: 6000, completeHold: 50000, selfTestStep: 3000 }
const selfTestSteps = [2, 3, 4, 5, 20]
const gcodeExtensions = /\.(gcode|g|gco|ufp|nc)$/i

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const round2 = (n) => Math.round(n * 100) / 100
const clamp = (n, min, max) => (Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min)

// ---------------------------------------------------------------------------------------------
// G-code inspection

// The markers Cura, PrusaSlicer, OrcaSlicer, Bambu Studio and Zplane put at each layer start.
const layerMark = /^;\s*(?:LAYER:\s*-?\d+|LAYER_CHANGE|CHANGE_LAYER|BEGIN_LAYER|LAYER\s+\d+)/gim

function firstPositive(text, patterns) {
  for (const pattern of patterns)
    for (const m of text.matchAll(pattern)) if (Number(m[1]) > 0) return Number(m[1])
}

/** What the simulation needs from a G-code file: layer offsets, temperatures and filament. */
function describeGcode(data) {
  // latin1 keeps one character per byte, so match offsets are file positions.
  const text = data.toString('latin1')
  const marks = Array.from(text.matchAll(layerMark), (m) => m.index)
  const count = /^;\s*(?:LAYER_COUNT|total layer number|total layers count)\s*[:=]\s*(\d+)/im.exec(text)
  const mm = /^;\s*filament used \[mm\]\s*=\s*([\d.]+)/im.exec(text)
  const meters = /^;\s*Filament used:\s*([\d.]+)m\b/im.exec(text)
  return {
    marks,
    totalLayers: count ? Number(count[1]) : marks.length || 100,
    nozzle:
      firstPositive(text, [
        /\b(?:EXTRUDER_TEMP|HOTEND_TEMP|EXTRUDER|HOTEND)=(\d+(?:\.\d+)?)/g,
        /^M109\b[^;\n]*?\bS(\d+(?:\.\d+)?)/gm,
        /^M104\b[^;\n]*?\bS(\d+(?:\.\d+)?)/gm,
      ]) ?? 210,
    bed:
      firstPositive(text, [
        /\b(?:BED_TEMP|BED)=(\d+(?:\.\d+)?)/g,
        /^M190\b[^;\n]*?\bS(\d+(?:\.\d+)?)/gm,
        /^M140\b[^;\n]*?\bS(\d+(?:\.\d+)?)/gm,
      ]) ?? 60,
    filament: mm ? Number(mm[1]) : meters ? Number(meters[1]) * 1000 : data.length / 30,
  }
}

/** Number of layer marks at or before `position`. */
function layersBefore(marks, position) {
  let lo = 0,
    hi = marks.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (marks[mid] <= position) lo = mid + 1
    else hi = mid
  }
  return lo
}

// ---------------------------------------------------------------------------------------------
// The simulated machine, shared by both front ends

function createPrinter({ speed, log }) {
  const state = {
    // Klipper's print_stats.state vocabulary: standby, printing, paused, complete, cancelled, error.
    printState: 'standby',
    // A command still running. The K1 reports state 0 meanwhile and Klipper the previous state.
    transition: null,
    // A finished print whose K1 state has gone from 2 back to 0.
    settled: false,
    file: '',
    progress: 0,
    printDuration: 0,
    totalDuration: 0,
    duration: 0,
    startTime: 0,
    printId: '',
    layer: 0,
    totalLayers: 0,
    filament: 0,
    selfTest: 0,
    nozzle: ambient,
    nozzleTarget: 0,
    bed: ambient,
    bedTarget: 0,
    chamber: ambient,
    error: { errcode: 0, key: 0 },
    message: '',
    klippyState: 'ready',
    // OctoPrint's serial link. Without it OctoPrint reports Offline and answers 409.
    octoprintConnected: true,
    hostname: 'K1Max-1A2B',
    model: 'K1 Max',
    modelVersion: 'printer hw ver:;printer sw ver:;DWIN hw ver:CR4CU220812S11;DWIN sw ver:1.3.3.46;',
    mac: 'AABBCCDDEEFF',
    light: 1,
    modelFan: 0,
    auxiliaryFan: 0,
    caseFan: 0,
    feedrate: 100,
    position: [0, 0, 0],
    homed: false,
    files: new Map(),
  }
  const listeners = new Set()
  const timers = new Set()
  let marks = []
  let pending

  const changed = () => {
    for (const listener of listeners) listener()
  }
  const later = (ms, fn) => {
    const timer = setTimeout(
      () => {
        timers.delete(timer)
        fn()
      },
      Math.max(5, Math.round(ms / speed)),
    )
    timers.add(timer)
  }
  const active = () => state.printState === 'printing' || state.printState === 'paused'

  function transition(kind, ms, done) {
    state.transition = kind
    log(`${kind}…`)
    changed()
    pending = new Promise((resolve) =>
      later(ms, () => {
        state.transition = null
        pending = undefined
        done()
        log(state.printState)
        changed()
        resolve(true)
      }),
    )
    return pending
  }

  function calibrate(step, id) {
    later(delays.selfTestStep, () => {
      if (state.printId !== id || !active()) return
      state.selfTest = selfTestSteps[step] ?? 100
      if (step < selfTestSteps.length) calibrate(step + 1, id)
      changed()
    })
  }

  function finish() {
    Object.assign(state, {
      printState: 'complete',
      progress: 1,
      layer: state.totalLayers,
      nozzleTarget: 0,
      bedTarget: 0,
      modelFan: 0,
    })
    log(`complete: ${state.file}`)
    const id = state.printId
    later(delays.completeHold, () => {
      if (state.printId !== id || state.printState !== 'complete') return
      state.settled = true
      changed()
    })
  }

  const heat = (current, target, up, down, dt) => {
    const goal = target > 0 ? target : ambient
    const next = current < goal ? Math.min(goal, current + up * dt) : Math.max(goal, current - down * dt)
    // A heater holding its target wobbles a little, which keeps deltas coming like a real one.
    return round2(target > 0 && next === goal ? goal + (Math.random() - 0.5) * 0.4 : next)
  }

  return {
    state,
    listeners,
    changed,
    store(name, data) {
      state.files.set(name, { data, modified: Date.now() / 1000, meta: describeGcode(data) })
      log(`stored ${name} (${data.length} bytes)`)
    },
    /** True when `name` is the file of a print that is running or paused. */
    inUse: (name) => (active() || Boolean(state.transition)) && state.file === name,
    canStart: () => !state.transition && !active(),
    /** Resolves once the command in progress, if any, has finished. */
    settled: () => pending ?? Promise.resolve(),
    start(name, { selfTest = false } = {}) {
      const file = state.files.get(name)
      const id = randomBytes(8).toString('hex')
      marks = file.meta.marks
      Object.assign(state, {
        printState: 'printing',
        transition: null,
        settled: false,
        file: name,
        progress: 0,
        printDuration: 0,
        totalDuration: 0,
        duration: Math.max(minPrintSeconds, file.data.length / bytesPerSecond),
        startTime: Math.floor(Date.now() / 1000),
        printId: id,
        layer: 0,
        totalLayers: file.meta.totalLayers,
        filament: file.meta.filament,
        selfTest: selfTest ? 1 : 0,
        nozzleTarget: clamp(file.meta.nozzle, 0, maxNozzleTemp),
        bedTarget: clamp(file.meta.bed, 0, maxBedTemp),
        message: '',
        homed: true,
        modelFan: 100,
      })
      log(`printing ${name}${selfTest ? ' after a self-test' : ''}`)
      if (selfTest) calibrate(0, id)
      changed()
    },
    pause() {
      if (state.printState !== 'printing' || state.transition) return false
      return transition('pausing', delays.pause, () => (state.printState = 'paused'))
    },
    resume() {
      if (state.printState !== 'paused' || state.transition) return false
      return transition('resuming', delays.resume, () => (state.printState = 'printing'))
    },
    cancel() {
      if (!active() || state.transition) return false
      // The K1 drops both targets as soon as the stop is accepted.
      state.nozzleTarget = 0
      state.bedTarget = 0
      return transition('cancelling', delays.stop, () => {
        state.printState = 'cancelled'
        state.modelFan = 0
      })
    },
    /** Advances the simulation by `dt` seconds of printer time. */
    tick(dt) {
      state.nozzle = heat(state.nozzle, state.nozzleTarget, 4, 2, dt)
      state.bed = heat(state.bed, state.bedTarget, 1.2, 0.4, dt)
      const warm = ambient + Math.max(0, state.bed - ambient) * 0.3
      state.chamber = round2(
        state.chamber < warm
          ? Math.min(warm, state.chamber + 0.05 * dt)
          : Math.max(warm, state.chamber - 0.05 * dt),
      )
      if (!active()) return
      // A coarse tick can pass the end of a short print. Count only the time it needed.
      const duration = state.duration || 600
      const used = moving(state) ? Math.min(dt, (1 - state.progress) * duration) : dt
      state.totalDuration += used
      if (!moving(state)) return
      state.printDuration += used
      state.progress = Math.min(1, state.progress + used / duration)
      const size = state.files.get(state.file)?.data.length ?? 0
      state.layer = marks.length
        ? Math.min(state.totalLayers, layersBefore(marks, state.progress * size))
        : Math.ceil(state.progress * state.totalLayers)
      const t = state.progress * 2000
      state.position = [
        round2(150 + 80 * Math.sin(t)),
        round2(150 + 80 * Math.cos(t * 0.7)),
        round2(state.layer * 0.2),
      ]
      if (state.progress >= 1) finish()
    },
    close() {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      listeners.clear()
    },
  }
}

/** Printing for real: not paused, not mid-command and not calibrating. */
function moving(s) {
  return s.printState === 'printing' && !s.transition && !(s.selfTest > 0 && s.selfTest < 100)
}

/** G-code a person can send from either side. Only heater targets have an effect. */
function applyGcode(s, script) {
  for (const raw of String(script).split('\n')) {
    const line = raw.replace(/;.*/, '').trim().toUpperCase()
    const value = Number(/\bS(\d+(?:\.\d+)?)/.exec(line)?.[1])
    if (/^M10[49]\b/.test(line) && value >= 0) s.nozzleTarget = clamp(value, 0, maxNozzleTemp)
    else if (/^M1[49]0\b/.test(line) && value >= 0) s.bedTarget = clamp(value, 0, maxBedTemp)
    else if (/^SET_HEATER_TEMPERATURE\b/.test(line)) {
      const heater = /HEATER=(\w+)/.exec(line)?.[1]
      const target = Number(/TARGET=(\d+(?:\.\d+)?)/.exec(line)?.[1] ?? 0)
      if (heater === 'EXTRUDER') s.nozzleTarget = clamp(target, 0, maxNozzleTemp)
      if (heater === 'HEATER_BED') s.bedTarget = clamp(target, 0, maxBedTemp)
    }
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP helpers

function readBody(req, limit = 2 ** 30) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new HttpError(413, 'Request body is too large'))
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function dispositionParams(value) {
  const params = {}
  for (const m of value.matchAll(/;\s*([\w*-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]*))/g))
    params[m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3]
  const extended = /^utf-8''(.*)$/i.exec(params['filename*'] ?? '')
  if (extended) params.filename = decodeURIComponent(extended[1])
  return params
}

/** Splits a multipart/form-data body into its parts. File data stays as bytes. */
function parseMultipart(body, contentType = '') {
  const m = /^multipart\/form-data\b.*?;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
  if (!m) throw new HttpError(400, 'Expected multipart/form-data with a boundary')
  const delimiter = Buffer.from('--' + (m[1] ?? m[2]))
  const next = Buffer.from('\r\n--' + (m[1] ?? m[2]))
  const parts = []
  let pos = body.indexOf(delimiter)
  if (pos < 0) throw new HttpError(400, 'Multipart body has no boundary')
  pos += delimiter.length
  for (;;) {
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) return parts
    const lineEnd = body.indexOf('\r\n', pos)
    if (lineEnd < 0) throw new HttpError(400, 'Multipart body ends early')
    pos = lineEnd + 2
    const headerEnd = body.subarray(pos, pos + 2).toString() === '\r\n' ? pos : body.indexOf('\r\n\r\n', pos)
    if (headerEnd < 0) throw new HttpError(400, 'Multipart part has no header end')
    const headers = {}
    for (const line of body.subarray(pos, headerEnd).toString('utf8').split('\r\n')) {
      const colon = line.indexOf(':')
      if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
    }
    const start = headerEnd + (headerEnd === pos ? 2 : 4)
    const end = body.indexOf(next, start)
    if (end < 0) throw new HttpError(400, 'Multipart part is not terminated')
    const params = dispositionParams(headers['content-disposition'] ?? '')
    parts.push({
      name: params.name,
      filename: params.filename,
      type: headers['content-type'],
      data: body.subarray(start, end),
    })
    pos = end + next.length
  }
}

/** A gcodes-relative path with no empty, "." or ".." segments, or undefined. */
function safePath(path) {
  const segments = path.split('/')
  if (!path || segments.some((p) => !p || p === '.' || p === '..')) return undefined
  return path
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve(server.address().port)
    })
  })
}

function shut(server) {
  return new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}

// ---------------------------------------------------------------------------------------------
// WebSocket (RFC 6455), server side only

const websocketGuid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const maxMessage = 64 * 2 ** 20

class WebSocketConnection {
  /** Completes the opening handshake, or answers 400 and returns undefined. */
  static accept(req, socket) {
    const key = req.headers['sec-websocket-key']
    if (
      req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      !key ||
      req.headers['sec-websocket-version'] !== '13'
    ) {
      socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return undefined
    }
    const accept = createHash('sha1')
      .update(key + websocketGuid)
      .digest('base64')
    // libhv picks the first offered subprotocol without checking it.
    const protocol = req.headers['sec-websocket-protocol']?.split(',')[0].trim()
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
        '',
        '',
      ].join('\r\n'),
    )
    return new WebSocketConnection(socket)
  }

  constructor(socket) {
    this.socket = socket
    this.buffer = Buffer.alloc(0)
    this.fragments = undefined
    this.closed = false
    this.onmessage = () => {}
    this.onbinary = () => {}
    this.onclose = () => {}
    socket.setNoDelay(true)
    socket.on('data', (chunk) => this.feed(chunk))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => this.gone())
  }

  gone() {
    if (this.ended) return
    this.ended = this.closed = true
    this.onclose()
  }

  feed(chunk) {
    if (!chunk?.length || this.closed) return
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    while (!this.closed && this.buffer.length >= 2) {
      const b = this.buffer
      const fin = (b[0] & 0x80) !== 0,
        opcode = b[0] & 0x0f
      let length = b[1] & 0x7f,
        offset = 2
      if (length === 126) {
        if (b.length < 4) return
        length = b.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (b.length < 10) return
        const long = b.readBigUInt64BE(2)
        if (long > BigInt(maxMessage)) return this.fail(1009)
        length = Number(long)
        offset = 10
      }
      // Clients must mask every frame.
      if (!(b[1] & 0x80)) return this.fail(1002)
      if (length > maxMessage) return this.fail(1009)
      if (b.length < offset + 4 + length) return
      const mask = b.subarray(offset, offset + 4)
      const payload = Buffer.from(b.subarray(offset + 4, offset + 4 + length))
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
      this.buffer = b.subarray(offset + 4 + length)
      this.frame(fin, opcode, payload)
    }
  }

  frame(fin, opcode, payload) {
    if (opcode >= 8) {
      if (!fin || payload.length > 125) return this.fail(1002)
      if (opcode === 8) {
        // Echo the close and let the client close TCP, as the RFC asks of servers.
        this.write(8, payload.subarray(0, 2))
        this.closed = true
        this.socket.end()
        setTimeout(() => this.socket.destroy(), 1000).unref()
      } else if (opcode === 9) this.write(10, payload)
      return
    }
    if (opcode === 0) {
      if (!this.fragments) return this.fail(1002)
      this.fragments.data.push(payload)
      this.fragments.size += payload.length
      if (this.fragments.size > maxMessage) return this.fail(1009)
      if (!fin) return
      const { type, data } = this.fragments
      this.fragments = undefined
      return this.message(type, Buffer.concat(data))
    }
    if (opcode !== 1 && opcode !== 2) return this.fail(1002)
    if (this.fragments) return this.fail(1002)
    if (fin) return this.message(opcode, payload)
    this.fragments = { type: opcode, data: [payload], size: payload.length }
  }

  message(type, data) {
    if (type === 1) this.onmessage(data.toString('utf8'))
    else this.onbinary(data)
  }

  write(opcode, payload) {
    if (this.closed || !this.socket.writable) return
    const n = payload.length
    const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10)
    head[0] = 0x80 | opcode
    if (n < 126) head[1] = n
    else if (n < 65536) {
      head[1] = 126
      head.writeUInt16BE(n, 2)
    } else {
      head[1] = 127
      head.writeBigUInt64BE(BigInt(n), 2)
    }
    this.socket.write(Buffer.concat([head, payload]))
  }

  send(text) {
    this.write(1, Buffer.from(text, 'utf8'))
  }

  /** Sends a close frame, then gives the client a moment to answer before dropping TCP. */
  close(code = 1000) {
    if (this.closed) return
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(code)
    this.write(8, payload)
    this.closed = true
    setTimeout(() => this.socket.destroy(), 1000).unref()
  }

  fail(code) {
    this.close(code)
    this.socket.end()
  }

  /** Ends TCP without a close frame. A browser reports code 1006. */
  drop() {
    this.closed = true
    this.socket.end()
    setTimeout(() => this.socket.destroy(), 500).unref()
  }
}

// ---------------------------------------------------------------------------------------------
// Creality K1 stock firmware

function crealityCode(s) {
  if (s.transition) return 0
  const codes = { printing: 1, paused: 5, complete: s.settled ? 0 : 2, cancelled: 4, error: 3 }
  // A freshly booted K1 reports 4 with no file. After a finished print it idles at 0.
  return codes[s.printState] ?? (s.file ? 0 : 4)
}

/** The flat status object the K1 sends, with temperatures as strings like the real one. */
function crealityStatus(s) {
  const active = s.printState === 'printing' || s.printState === 'paused' || Boolean(s.transition)
  const running = moving(s)
  const percent = Math.min(100, Math.floor(s.progress * 100 + 1e-9))
  const [x, y, z] = s.position
  return {
    state: crealityCode(s),
    deviceState: active ? 1 : 0,
    printFileName: s.file ? `${gcodeDir}/${s.file}` : '',
    printProgress: percent,
    dProgress: percent,
    layer: s.layer,
    TotalLayer: s.totalLayers,
    printJobTime: Math.round(s.printDuration),
    printLeftTime: active ? Math.max(0, Math.round(s.duration * (1 - s.progress))) : 0,
    printStartTime: s.startTime,
    printId: s.printId,
    nozzleTemp: s.nozzle.toFixed(6),
    targetNozzleTemp: s.nozzleTarget,
    bedTemp0: s.bed.toFixed(6),
    targetBedTemp0: s.bedTarget,
    bedTemp1: '0.000000',
    bedTemp2: '0.000000',
    targetBedTemp1: 0,
    targetBedTemp2: 0,
    maxNozzleTemp,
    maxBedTemp,
    boxTemp: Math.round(s.chamber),
    curPosition: `X:${x.toFixed(2)} Y:${y.toFixed(2)} Z:${z.toFixed(2)}`,
    autohome: s.homed ? 'X:1 Y:1 Z:1' : 'X:0 Y:0 Z:0',
    curFeedratePct: s.feedrate,
    curFlowratePct: 100,
    realTimeSpeed: (running ? (150 * s.feedrate) / 100 : 0).toFixed(6),
    realTimeFlow: (running ? 12.5 : 0).toFixed(6),
    usedMaterialLength: Math.round(s.progress * s.filament),
    fan: s.modelFan > 0 ? 1 : 0,
    fanAuxiliary: s.auxiliaryFan > 0 ? 1 : 0,
    fanCase: s.caseFan > 0 ? 1 : 0,
    modelFanPct: s.modelFan,
    auxiliaryFanPct: s.auxiliaryFan,
    caseFanPct: s.caseFan,
    lightSw: s.light,
    materialDetect: 0,
    materialStatus: 0,
    err: { errcode: s.error.errcode, key: s.error.key },
    connect: 1,
    tfCard: 0,
    video: 1,
    video1: 0,
    powerLoss: 0,
    hostname: s.hostname,
    model: s.model,
    modelVersion: s.modelVersion,
    pressureAdvance: '0.040000',
    smoothTime: '0.040000',
    velocityLimits: 800,
    accelerationLimits: 20000,
    accelToDecelLimits: 10000,
    cornerVelocityLimits: 8,
    enableSelfTest: 0,
    withSelfTest: s.selfTest,
    autoLevelResult: '',
    upgradeStatus: 0,
    aiSw: 0,
    aiDetection: 0,
    aiFirstFloor: 0,
    aiPausePrint: 0,
    repoPlrStatus: 0,
    videoElapse: 0,
    videoElapseFrame: 0,
    videoElapseInterval: 0,
    nozzleMoveSnapshot: 0,
    bedTempAutoPid: 0,
    nozzleTempAutoPid: 0,
    webrtcSupport: 0,
  }
}

/** The K1 file list: one string of "dir:name:bytes:layerHeight:uploaded:filament:thumbnail;" entries. */
function crealityFiles(files) {
  // The stock server lists the gcodes folder itself, not sub-folders Moonraker may have made.
  const list = [...files]
    .filter(([name]) => !name.includes('/'))
    .sort((a, b) => b[1].modified - a[1].modified)
  const entry = ([name, file]) =>
    `${gcodeDir}:${name}:${file.data.length}:0.000000:${Math.floor(file.modified)}:0:` +
    `${thumbnailDir}/${name.replace(/\.[^.]*$/, '')}.png;`
  return { retGcodeFileInfo: { totalNum: list.length, fileInfo: list.map(entry).join('') } }
}

const sameValue = (a, b) =>
  a === b || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b))

function crealityServer(printer, { heartbeatMs, quietAfterMs, log }) {
  const s = printer.state
  const clients = new Set()
  const sockets = new Set()

  const send = (client, message) =>
    client.ws.send(typeof message === 'string' ? message : JSON.stringify(message))

  function sendFull(client) {
    client.sent = crealityStatus(s)
    send(client, client.sent)
  }

  /** Sends each client the keys that changed since its last message. */
  function broadcast() {
    const full = crealityStatus(s)
    const now = Date.now()
    for (const client of clients) {
      // A K1 stops pushing to a client that has said nothing for a few minutes.
      if (now - client.heard > quietAfterMs) continue
      const delta = {}
      for (const [key, value] of Object.entries(full))
        if (!sameValue(client.sent[key], value)) delta[key] = value
      if (Object.keys(delta).length === 0) continue
      client.sent = full
      send(client, delta)
    }
  }

  function pushFiles() {
    const list = crealityFiles(s.files)
    for (const client of clients) send(client, list)
  }

  /** The gcodes-relative name of an absolute K1 path, or undefined when it is elsewhere. */
  const nameOf = (path) => (path.startsWith(gcodeDir + '/') ? path.slice(gcodeDir.length + 1) : undefined)

  function fileCommand(client, value, selfTest) {
    const m = /^(printprt|deleteprt|renameprt):(.*)$/s.exec(value)
    if (!m) return log(`[k1] ignored opGcodeFile ${JSON.stringify(value)}`)
    const [, op, arg] = m
    if (op === 'printprt') {
      const name = nameOf(arg)
      // Printing from a sub-folder fails with key 514, "Malformed command args", on a rooted K1.
      if (name?.includes('/') && s.files.has(name)) {
        s.error = { errcode: 1, key: 514 }
        return log(`[k1] cannot print from a folder: ${arg}`)
      }
      if (!name || !s.files.has(name)) return log(`[k1] ignored print of a missing file: ${arg}`)
      if (!printer.canStart() || s.error.errcode) return log(`[k1] ignored print while busy: ${arg}`)
      // The K1 closes the socket right after it accepts a print. The client has to reconnect.
      client.ws.drop()
      clients.delete(client)
      printer.start(name, { selfTest })
    } else if (op === 'deleteprt') {
      const name = nameOf(arg)
      if (!name || !s.files.has(name) || printer.inUse(name)) return log(`[k1] ignored delete of ${arg}`)
      s.files.delete(name)
      log(`[k1] deleted ${name}`)
      pushFiles()
    } else {
      // renameprt:<old full path>:<new full path>. Names may contain ':', so split at the folder.
      const split = arg.indexOf(':' + gcodeDir + '/', 1)
      const from = split > 0 ? nameOf(arg.slice(0, split)) : undefined
      const to = split > 0 ? nameOf(arg.slice(split + 1)) : undefined
      if (!from || !to || !s.files.has(from) || printer.inUse(from) || !safePath(to))
        return log(`[k1] ignored rename ${arg}`)
      s.files.set(to, { ...s.files.get(from), modified: Date.now() / 1000 })
      s.files.delete(from)
      pushFiles()
    }
  }

  function onSet(client, params) {
    // Keys are handled in order: enableSelfTest only counts when it comes before opGcodeFile.
    let selfTest = false
    for (const [key, value] of Object.entries(params)) {
      if (key === 'enableSelfTest') selfTest = Number(value) === 1
      else if (key === 'opGcodeFile') fileCommand(client, String(value), selfTest)
      else if (key === 'pause') Number(value) === 1 ? printer.pause() : printer.resume()
      else if (key === 'stop') Number(value) === 1 && printer.cancel()
      else if (key === 'nozzleTempControl') s.nozzleTarget = clamp(Number(value), 0, maxNozzleTemp)
      else if (key === 'bedTempControl') {
        if (Number(value?.num) === 0) s.bedTarget = clamp(Number(value.val), 0, maxBedTemp)
      } else if (key === 'cleanErr') {
        s.error = { errcode: 0, key: 0 }
        if (s.printState === 'error') s.printState = 'standby'
      } else if (key === 'lightSw') s.light = Number(value) ? 1 : 0
      else if (key === 'modelFanPct') s.modelFan = clamp(Number(value), 0, 100)
      else if (key === 'auxiliaryFanPct') s.auxiliaryFan = clamp(Number(value), 0, 100)
      else if (key === 'caseFanPct') s.caseFan = clamp(Number(value), 0, 100)
      else if (key === 'setFeedratePct') s.feedrate = clamp(Number(value), 10, 300)
      else if (key === 'hostname' && typeof value === 'string') s.hostname = value
      else if (key === 'gcodeCmd') applyGcode(s, value)
      else log(`[k1] ignored set ${key}`)
    }
    // A set gets no reply of its own. The changes arrive as deltas.
    printer.changed()
  }

  function onMessage(client, text) {
    client.heard = Date.now()
    if (text === 'ok') return
    let message
    try {
      message = JSON.parse(text)
    } catch {
      return log(`[k1] ignored text that is not JSON: ${text.slice(0, 80)}`)
    }
    if (!message || typeof message !== 'object') return
    if (message.ModeCode === 'heart_beat') return send(client, 'ok')
    log(`[k1] ← ${text.length > 200 ? text.slice(0, 200) + '…' : text}`)
    const params = message.params && typeof message.params === 'object' ? message.params : {}
    if (message.method === 'set') return onSet(client, params)
    if (message.method !== 'get') return
    for (const key of Object.keys(params)) {
      if (key === 'reqGcodeFile') send(client, crealityFiles(s.files))
      else if (key === 'ReqPrinterPara') sendFull(client)
      // Unknown requests get no answer, as on the firmware captured.
      else log(`[k1] no answer for get ${key}`)
    }
  }

  const server = createServer(async (req, res) => {
    // The stock libhv server sends no CORS headers and has no OPTIONS handler.
    res.setHeader('Server', 'libhv/1.3.3')
    const reply = (status, body, type = 'text/plain') => {
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) })
      res.end(body)
    }
    // The raw path, so "/upload/.." isn't normalized away before it is checked.
    const path = req.url.split('?')[0]
    try {
      if (path.startsWith('/upload/')) {
        if (req.method !== 'POST') return reply(405, 'Method Not Allowed')
        let name
        try {
          name = decodeURIComponent(path.slice('/upload/'.length))
        } catch {
          return reply(400, 'Bad Request')
        }
        if (!name || name.includes('/') || name === '.' || name === '..') return reply(400, 'Bad Request')
        const parts = parseMultipart(await readBody(req), req.headers['content-type'])
        const file = parts.find((p) => p.name === 'file')
        if (!file) return reply(400, 'Bad Request')
        printer.store(name, Buffer.from(file.data))
        log(`[k1] upload ${name}`)
        reply(200, 'OK')
        // Every connected client is sent the new list without asking.
        pushFiles()
        return
      }
      if (req.method === 'GET' && path === '/info')
        return reply(200, JSON.stringify({ mac: s.mac, model: s.model }), 'application/json')
      if (req.method === 'GET' && path.startsWith('/downloads/gcode/')) {
        const file = s.files.get(decodeURIComponent(path.slice('/downloads/gcode/'.length)))
        if (!file) return reply(404, 'Not Found')
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.data.length })
        return res.end(file.data)
      }
      if (req.method === 'GET' && path === '/')
        return reply(
          200,
          `<!doctype html><title>${s.model}</title><p>Fake ${s.model} (Zplane)</p>`,
          'text/html',
        )
      reply(404, 'Not Found')
    } catch (error) {
      reply(error instanceof HttpError ? error.status : 500, error.message)
    }
  })

  server.on('upgrade', (req, socket, head) => {
    // Status lives at "/". The Origin header is not checked.
    if (req.url.split('?')[0] !== '/') {
      socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    const ws = WebSocketConnection.accept(req, socket)
    if (!ws) return
    const client = { ws, sent: {}, heard: Date.now() }
    clients.add(client)
    sockets.add(socket)
    log(`[k1] client connected (${clients.size} open)`)
    ws.onmessage = (text) => onMessage(client, text)
    // The firmware wants TEXT frames and ignores binary ones.
    ws.onbinary = () => log('[k1] ignored a binary frame')
    ws.onclose = () => {
      clients.delete(client)
      sockets.delete(socket)
      log(`[k1] client disconnected (${clients.size} open)`)
    }
    sendFull(client)
    ws.feed(head)
  })

  const heartbeat = setInterval(() => {
    for (const client of clients) send(client, { ModeCode: 'heart_beat' })
  }, heartbeatMs)
  printer.listeners.add(broadcast)

  return {
    server,
    close() {
      clearInterval(heartbeat)
      for (const socket of sockets) socket.destroy()
      clients.clear()
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Moonraker on Klipper

const klippyMessages = {
  ready: 'Printer is ready',
  startup: 'Klipper is starting up.',
  shutdown: 'Klipper is shut down.',
  error: 'Klipper reported an error.',
}

/** Klipper's printer objects and their get_status() values. */
function klipperObjects(s) {
  const active = s.printState === 'printing' || s.printState === 'paused'
  const size = s.files.get(s.file)?.data.length ?? 0
  const heater = (temperature, target) => ({
    temperature,
    target,
    power: target > 0 ? round2(clamp((target - temperature) / 20 + 0.3, 0, 1)) : 0,
  })
  return {
    webhooks: { state: s.klippyState, state_message: s.message || klippyMessages[s.klippyState] },
    print_stats: {
      filename: s.file,
      total_duration: s.totalDuration,
      print_duration: s.printDuration,
      filament_used: s.progress * s.filament,
      state: s.printState,
      message: s.message,
      info: s.file
        ? { total_layer: s.totalLayers, current_layer: s.layer }
        : { total_layer: null, current_layer: null },
    },
    virtual_sdcard: {
      file_path: active ? `${gcodeDir}/${s.file}` : null,
      progress: s.progress,
      is_active: moving(s),
      file_position: Math.floor(s.progress * size),
      file_size: size,
    },
    display_status: { progress: s.progress, message: null },
    pause_resume: { is_paused: s.printState === 'paused' },
    idle_timeout: { state: active ? 'Printing' : 'Ready', printing_time: active ? s.totalDuration : 0 },
    toolhead: {
      homed_axes: s.homed ? 'xyz' : '',
      position: [...s.position, 0],
      extruder: 'extruder',
      max_velocity: 800,
      max_accel: 20000,
    },
    extruder: {
      ...heater(s.nozzle, s.nozzleTarget),
      can_extrude: s.nozzle >= 170,
      pressure_advance: 0.04,
      smooth_time: 0.04,
    },
    heater_bed: heater(s.bed, s.bedTarget),
    heaters: {
      available_heaters: ['extruder', 'heater_bed'],
      available_sensors: [
        'extruder',
        'heater_bed',
        'temperature_sensor chamber_temp',
        'temperature_sensor mcu_temp',
      ],
    },
    fan: { speed: s.modelFan / 100, rpm: null },
    'temperature_sensor chamber_temp': {
      temperature: s.chamber,
      measured_min_temp: ambient,
      measured_max_temp: Math.max(ambient, s.chamber),
    },
    'temperature_sensor mcu_temp': { temperature: 45.2, measured_min_temp: 40.1, measured_max_temp: 48.6 },
  }
}

function moonrakerServer(printer, { strictCors, apiKey, log }) {
  const s = printer.state
  const item = (path, file) => ({
    path,
    root: 'gcodes',
    modified: file.modified,
    size: file.data.length,
    permissions: 'rw',
  })

  async function start(args) {
    if (!args.filename) throw new HttpError(400, 'No data for argument: filename')
    const name = String(args.filename).replace(/^\/+/, '')
    // Klipper runs G-code one command at a time, so a start waits for a pause or cancel to finish.
    await printer.settled()
    if (!s.files.has(name)) throw new HttpError(404, `File ${name} does not exist`)
    if (!printer.canStart()) throw new HttpError(400, 'SD busy')
    printer.start(name)
    return 'ok'
  }

  async function upload(args, req) {
    const parts = parseMultipart(await readBody(req), req.headers['content-type'])
    const field = (name) => {
      const part = parts.find((p) => p.name === name && p.filename === undefined)
      return part ? part.data.toString('utf8') : undefined
    }
    const file = parts.find((p) => p.name === 'file' && p.filename !== undefined)
    if (!file?.filename) throw new HttpError(400, 'No file name specified in upload form')
    const root = field('root') ?? 'gcodes'
    if (root !== 'gcodes') throw new HttpError(400, `Invalid root request: ${root}`)
    const folder = (field('path') ?? '').replace(/^\/+|\/+$/g, '')
    const path = safePath(folder ? `${folder}/${file.filename}` : file.filename)
    if (!path) throw new HttpError(400, `Invalid file name: ${file.filename}`)
    if (!gcodeExtensions.test(path)) throw new HttpError(400, `Invalid file extension: ${file.filename}`)
    const checksum = field('checksum')?.trim().toLowerCase()
    if (checksum) {
      const actual = createHash('sha256').update(file.data).digest('hex')
      if (actual !== checksum)
        throw new HttpError(422, `File checksum mismatch: expected ${checksum}, calculated ${actual}`)
    }
    if (printer.inUse(path)) throw new HttpError(403, `File ${path} is currently in use`)
    printer.store(path, Buffer.from(file.data))
    let started = false
    if (field('print')?.toLowerCase() === 'true' && printer.canStart()) {
      printer.start(path)
      started = true
    }
    return {
      item: item(path, s.files.get(path)),
      print_started: started,
      print_queued: false,
      action: 'create_file',
    }
  }

  function query(url) {
    const objects = klipperObjects(s)
    const status = {}
    for (const [name, attributes] of url.searchParams) {
      const object = objects[name]
      // Klipper answers an object it doesn't have with an empty one, and a missing field with null.
      if (!object) status[name] = {}
      else if (!attributes) status[name] = object
      else status[name] = Object.fromEntries(attributes.split(',').map((a) => [a, object[a] ?? null]))
    }
    return { eventtime: round2(performance.now() / 1000 + 1000), status }
  }

  const command = (run) => async () => {
    await printer.settled()
    // Klipper answers PAUSE while paused, or RESUME while printing, with a note and no error.
    await run()
    return 'ok'
  }

  const routes = new Map([
    [
      '/server/info',
      {
        GET: () => ({
          klippy_connected: true,
          klippy_state: s.klippyState,
          components: ['klippy_apis', 'file_manager', 'authorization', 'job_state', 'history', 'webcam'],
          failed_components: [],
          registered_directories: ['config', 'logs', 'gcodes'],
          warnings: [],
          websocket_count: 0,
          moonraker_version: 'v0.9.3-38-g3f2d2b4',
          missing_klippy_requirements: [],
          api_version: [1, 5, 0],
          api_version_string: '1.5.0',
        }),
      },
    ],
    [
      '/printer/info',
      {
        GET: () => ({
          state: s.klippyState,
          state_message:
            s.klippyState === 'ready' ? klippyMessages.ready : s.message || klippyMessages[s.klippyState],
          hostname: s.hostname,
          klipper_path: '/usr/share/klipper',
          python_path: '/usr/share/klippy-env/bin/python',
          log_file: '/usr/data/printer_data/logs/klippy.log',
          config_file: '/usr/data/printer_data/config/printer.cfg',
          software_version: 'v0.12.0-180-g1a2b3c4d',
          cpu_info: '2 core MIPS Ingenic X2000E',
          app: 'Klipper',
        }),
      },
    ],
    ['/printer/objects/list', { GET: () => ({ objects: Object.keys(klipperObjects(s)) }) }],
    ['/printer/objects/query', { GET: (args, req, url) => query(url) }],
    [
      '/server/files/list',
      {
        GET: (args) => {
          const root = args.root ?? 'gcodes'
          if (root === 'config') return []
          if (root !== 'gcodes') throw new HttpError(400, `Invalid root request: ${root}`)
          return [...s.files].map(([path, file]) => {
            const { root: _, ...rest } = item(path, file)
            return rest
          })
        },
      },
    ],
    ['/server/files/upload', { POST: upload, created: true }],
    ['/printer/print/start', { POST: start }],
    ['/printer/print/pause', { POST: command(() => printer.pause()) }],
    ['/printer/print/resume', { POST: command(() => printer.resume()) }],
    ['/printer/print/cancel', { POST: command(() => printer.cancel()) }],
    [
      '/printer/gcode/script',
      {
        POST: (args) => {
          if (!args.script) throw new HttpError(400, 'No data for argument: script')
          applyGcode(s, args.script)
          printer.changed()
          return 'ok'
        },
      },
    ],
  ])

  function fileRoute(method, path) {
    let name
    try {
      name = safePath(path.split('/').map(decodeURIComponent).join('/'))
    } catch {
      throw new HttpError(400, 'Invalid file path')
    }
    const file = name && s.files.get(name)
    if (!file) throw new HttpError(404, `File ${name ?? path} does not exist`)
    if (method === 'GET') return { download: file.data }
    if (method !== 'DELETE') throw new HttpError(405, 'Method Not Allowed')
    if (printer.inUse(name)) throw new HttpError(403, `File ${name} is currently in use`)
    s.files.delete(name)
    log(`[moonraker] deleted ${name}`)
    return { result: { item: item(name, file), action: 'delete_file' } }
  }

  async function requestArgs(req, url) {
    const args = Object.fromEntries(url.searchParams)
    if (req.method === 'POST' && /json/i.test(req.headers['content-type'] ?? '')) {
      try {
        Object.assign(args, JSON.parse((await readBody(req)).toString('utf8') || '{}'))
      } catch {
        throw new HttpError(400, 'Invalid JSON body')
      }
    }
    return args
  }

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin
    // Like Moonraker with this page's origin in cors_domains. strictCors is the default empty list.
    const cors = !strictCors && typeof origin === 'string'
    if (cors) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Origin, Accept, Content-Type, X-Requested-With, X-CRSF-Token, Authorization, X-Access-Token, X-Api-Key',
        )
        if (req.headers['access-control-request-private-network'] === 'true')
          res.setHeader('Access-Control-Allow-Private-Network', 'true')
      }
    }
    const reply = (status, body) => {
      const text = JSON.stringify(body)
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=UTF-8',
        'Content-Length': Buffer.byteLength(text),
      })
      res.end(text)
    }
    try {
      if (req.method === 'OPTIONS') {
        // Tornado's default OPTIONS handler refuses when CORS is off.
        if (!cors) throw new HttpError(405, 'Method Not Allowed')
        res.writeHead(204)
        return res.end()
      }
      if (apiKey && req.headers['x-api-key'] !== apiKey) throw new HttpError(401, 'Unauthorized')
      const path = req.url.split('?')[0]
      const url = new URL(req.url, 'http://moonraker')
      if (req.method !== 'GET') log(`[moonraker] ${req.method} ${req.url}`)
      if (path.startsWith('/server/files/gcodes/')) {
        const done = fileRoute(req.method, path.slice('/server/files/gcodes/'.length))
        if (!done.download) return reply(200, { result: done.result })
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': done.download.length,
        })
        return res.end(done.download)
      }
      const route = routes.get(path)
      if (!route) throw new HttpError(404, 'Not Found')
      const handler = route[req.method]
      if (typeof handler !== 'function') throw new HttpError(405, 'Method Not Allowed')
      const result = await handler(await requestArgs(req, url), req, url)
      reply(route.created ? 201 : 200, { result })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status >= 500) log(`[moonraker] ${error.stack}`)
      reply(status, { error: { code: status, message: error.message } })
    }
  })
  // The real one also serves JSON-RPC on /websocket. Zplane's driver polls HTTP instead.
  server.on('upgrade', (req, socket) =>
    socket.end('HTTP/1.1 501 Not Implemented\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'),
  )
  return { server }
}

// ---------------------------------------------------------------------------------------------
// OctoPrint

const octoprintVersion = '1.10.2'
const machinecode = /\.(gcode|gco|g)$/i
const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/')
// Werkzeug's text for a 403 without a description, which is what a missing key gets.
const forbidden =
  "You don't have the permission to access the requested resource. It is either read-protected or not readable by the server."

/** OctoPrint's state text and error for the simulated machine, as /api/job and /api/printer report them. */
function octoprintState(s) {
  if (!s.octoprintConnected) return { text: 'Offline', operational: false }
  if (s.klippyState === 'startup') return { text: 'Connecting', operational: false }
  if (s.klippyState !== 'ready')
    return {
      text: 'Offline after error',
      error: s.message || klippyMessages[s.klippyState],
      operational: false,
    }
  if (s.printState === 'error')
    return { text: 'Error', error: s.message || 'Printer reported an error', operational: false }
  const busy = { pausing: 'Pausing', resuming: 'Resuming', cancelling: 'Cancelling' }[s.transition]
  if (busy) return { text: busy, operational: true }
  if (s.printState === 'printing') return { text: 'Printing', operational: true }
  if (s.printState === 'paused') return { text: 'Paused', operational: true }
  return { text: 'Operational', operational: true }
}

/** Like pathvalidate, which OctoPrint uses: characters no file system allows become "_" and a
 * leading dot goes. Spaces stay. */
function octoprintName(name) {
  const clean = name
    .replace(/[\x00-\x1f\x7f"*/:<>?\\|]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[ .]+$/, '')
  return clean || undefined
}

function octoprintServer(printer, { strictCors, key, appKeys, approveMs, log }) {
  const s = printer.state
  const keys = new Set([key])
  // Application Keys requests by app token: { app, decision, key, polled }.
  const requests = new Map()
  const timers = new Set()
  const later = (ms, fn) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timers.add(timer)
  }

  const fileEntry = (path, file, base) => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    return {
      name,
      display: name,
      path,
      type: 'machinecode',
      typePath: ['machinecode', 'gcode'],
      origin: 'local',
      size: file.data.length,
      date: Math.floor(file.modified),
      hash: createHash('sha1').update(file.data).digest('hex'),
      refs: {
        resource: `${base}/api/files/local/${encodePath(path)}`,
        download: `${base}/downloads/files/local/${encodePath(path)}`,
      },
    }
  }

  /** The gcodes folder as OctoPrint's tree. Without `recursive`, folders come without children. */
  function fileTree(base, recursive) {
    const root = []
    const folders = new Map([['', root]])
    for (const [path, file] of [...s.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (!machinecode.test(path)) continue
      const segments = path.split('/')
      let dir = ''
      for (const segment of segments.slice(0, -1)) {
        const next = dir ? `${dir}/${segment}` : segment
        if (!folders.has(next)) {
          const folder = {
            name: segment,
            display: segment,
            path: next,
            type: 'folder',
            typePath: ['folder'],
            origin: 'local',
            children: [],
            refs: { resource: `${base}/api/files/local/${encodePath(next)}` },
          }
          folders.get(dir).push(folder)
          folders.set(next, folder.children)
        }
        dir = next
      }
      folders.get(dir).push(fileEntry(path, file, base))
    }
    if (!recursive) for (const entry of root) if (entry.type === 'folder') delete entry.children
    return { files: root, free: 12_884_901_888, total: 31_138_512_896 }
  }

  function job() {
    const { text, error } = octoprintState(s)
    const file = s.file ? s.files.get(s.file) : undefined
    const active = s.printState === 'printing' || s.printState === 'paused'
    const name = s.file.slice(s.file.lastIndexOf('/') + 1)
    return {
      job: {
        file: s.file
          ? {
              name,
              display: name,
              path: s.file,
              origin: 'local',
              size: file?.data.length ?? null,
              date: file ? Math.floor(file.modified) : null,
            }
          : { name: null, path: null, display: null, origin: null, size: null, date: null },
        estimatedPrintTime: s.file ? Math.round(s.duration) : null,
        lastPrintTime: null,
        filament: s.file
          ? { tool0: { length: round2(s.filament), volume: round2(s.filament * 0.0024) } }
          : null,
        user: s.file ? 'zplane' : null,
      },
      progress: s.file
        ? {
            completion: s.progress * 100,
            filepos: Math.floor(s.progress * (file?.data.length ?? 0)),
            printTime: Math.round(s.totalDuration),
            printTimeLeft: active ? Math.max(0, Math.round(s.duration * (1 - s.progress))) : 0,
            printTimeLeftOrigin: 'linear',
          }
        : {
            completion: null,
            filepos: null,
            printTime: null,
            printTimeLeft: null,
            printTimeLeftOrigin: null,
          },
      state: text,
      ...(error ? { error } : {}),
    }
  }

  function printerStatus(url) {
    const { text, error, operational } = octoprintState(s)
    if (!operational) throw new HttpError(409, 'Printer is not operational')
    const excluded = (url.searchParams.get('exclude') ?? '').split(',').map((x) => x.trim())
    const paused = text === 'Paused',
      printing = text === 'Printing' || text === 'Pausing' || text === 'Resuming'
    const result = {}
    if (!excluded.includes('temperature'))
      result.temperature = {
        tool0: { actual: s.nozzle, target: s.nozzleTarget, offset: 0 },
        bed: { actual: s.bed, target: s.bedTarget, offset: 0 },
        chamber: { actual: s.chamber, target: 0, offset: 0 },
      }
    if (!excluded.includes('sd')) result.sd = { ready: false }
    if (!excluded.includes('state'))
      result.state = {
        text,
        error: error ?? '',
        flags: {
          operational,
          printing,
          paused,
          pausing: text === 'Pausing',
          resuming: text === 'Resuming',
          cancelling: text === 'Cancelling',
          finishing: false,
          sdReady: false,
          error: false,
          ready: operational && !printing && !paused && text !== 'Cancelling',
          closedOrError: false,
        },
      }
    return result
  }

  async function upload(req, base) {
    const parts = parseMultipart(await readBody(req), req.headers['content-type'])
    const field = (name) => {
      const part = parts.find((p) => p.name === name && p.filename === undefined)
      return part ? part.data.toString('utf8') : undefined
    }
    const file = parts.find((p) => p.name === 'file' && p.filename !== undefined)
    if (!file) throw new HttpError(400, 'No file to upload and no folder to create')
    const name = octoprintName(field('filename') || file.filename || '')
    if (!name) throw new HttpError(400, 'Can not upload file, invalid file name')
    if (!machinecode.test(name)) throw new HttpError(415, 'Could not upload file, wrong type')
    const folder = (field('path') ?? '')
      .split('/')
      .map((p) => p && octoprintName(p))
      .filter(Boolean)
      .join('/')
    const path = safePath(folder ? `${folder}/${name}` : name)
    if (!path) throw new HttpError(400, 'Can not upload file, invalid provided path')
    if (printer.inUse(path))
      throw new HttpError(409, 'Trying to overwrite file that is currently being printed')
    printer.store(path, Buffer.from(file.data))
    const yes = (value) => ['true', 'yes', 'y', '1'].includes(String(value ?? '').toLowerCase())
    const ready = octoprintState(s).operational && printer.canStart()
    const effectivePrint = yes(field('print')) && ready
    if (effectivePrint) printer.start(path)
    const entry = fileEntry(path, s.files.get(path), base)
    return {
      status: 201,
      headers: { Location: entry.refs.resource },
      body: {
        files: {
          local: { name, display: name, path, origin: 'local', refs: entry.refs },
        },
        done: true,
        effectiveSelect: (yes(field('select')) || effectivePrint) && ready,
        effectivePrint,
      },
    }
  }

  function fileCommand(path, data) {
    if (!s.files.has(path)) throw new HttpError(404, 'File not found')
    if (data.command !== 'select') throw new HttpError(400, 'command is invalid')
    if (!octoprintState(s).operational || !printer.canStart())
      throw new HttpError(409, 'Printer is already printing, cannot select a new file')
    // Selecting without printing only changes which file OctoPrint would print next.
    // Selecting alone isn't simulated: the machine has one current file, shared with Moonraker
    // and the K1, and it only changes when a print starts.
    if (data.print === true || data.print === 'true') printer.start(path)
  }

  function jobCommand(data) {
    const { operational } = octoprintState(s)
    if (!operational) throw new HttpError(409, 'Printer is not operational')
    const active = s.printState === 'printing' || s.printState === 'paused'
    if (data.command === 'pause') {
      if (!active)
        throw new HttpError(
          409,
          "Printer is neither printing nor paused, 'pause' command cannot be performed",
        )
      const action = data.action ?? 'toggle'
      if (action === 'pause' || (action === 'toggle' && s.printState === 'printing')) printer.pause()
      else if (action === 'resume' || action === 'toggle') printer.resume()
      else throw new HttpError(400, 'Unknown action')
      return
    }
    if (data.command === 'cancel') {
      if (!active)
        throw new HttpError(
          409,
          "Printer is neither printing nor paused, 'cancel' command cannot be performed",
        )
      printer.cancel()
      return
    }
    if (data.command === 'start') {
      if (!s.file || !s.files.has(s.file) || !printer.canStart())
        throw new HttpError(409, 'Printer is not ready to start a new print job')
      printer.start(s.file)
      return
    }
    throw new HttpError(400, 'command is invalid')
  }

  // ------------------------------------------------------------------------------------------
  // Application Keys plugin

  function startRequest(data, base) {
    if (appKeys === 'off') throw new HttpError(404, 'Not Found')
    if (typeof data.app !== 'string' || !data.app) throw new HttpError(400, 'No app name provided')
    const token = randomBytes(16).toString('hex')
    requests.set(token, { app: data.app, decision: undefined, key: undefined, polled: Date.now() })
    log(`[octoprint] ${data.app} asks for an API key`)
    if (appKeys === 'approve' || appKeys === 'deny')
      later(approveMs, () => decide(token, appKeys === 'approve'))
    return {
      status: 201,
      headers: { Location: `${base}/plugin/appkeys/request/${token}` },
      body: { app_token: token, auth_dialog: `${base}/plugin/appkeys/auth/${token}` },
    }
  }

  /** The pending request, or undefined once it was denied or nobody asked about it for 5 s. */
  function pending(token) {
    const request = requests.get(token)
    if (request && request.decision === undefined && Date.now() - request.polled > 5000) {
      requests.delete(token)
      log(`[octoprint] key request for ${request.app} expired`)
      return undefined
    }
    return request
  }

  function decide(token, allow) {
    const request = pending(token)
    if (!request || request.decision !== undefined) return false
    request.decision = allow
    if (allow) {
      request.key = randomBytes(16).toString('hex').toUpperCase()
      keys.add(request.key)
    }
    log(`[octoprint] ${allow ? 'allowed' : 'denied'} ${request.app}`)
    return true
  }

  function poll(token) {
    const request = pending(token)
    if (!request || request.decision === false) throw new HttpError(404, 'Not Found')
    if (request.decision === undefined) {
      request.polled = Date.now()
      return { status: 202, body: { message: 'Awaiting decision' } }
    }
    return { status: 200, body: { api_key: request.key } }
  }

  const page = (title, body) =>
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<title>${title}</title><body style="font:15px system-ui;max-width:28em;margin:3em auto">${body}`
  const escape = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

  // ------------------------------------------------------------------------------------------

  /** The key a request carries in X-Api-Key, as a bearer token or as ?apikey=. */
  const requestKey = (req, url) =>
    req.headers['x-api-key'] ??
    /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1] ??
    url.searchParams.get('apikey') ??
    undefined

  async function jsonBody(req) {
    if (!/json/i.test(req.headers['content-type'] ?? ''))
      throw new HttpError(400, 'Expected content-type JSON')
    try {
      return JSON.parse((await readBody(req, 2 ** 20)).toString('utf8') || 'null') ?? {}
    } catch {
      throw new HttpError(400, 'Malformed JSON body in request')
    }
  }

  async function route(req, url, base) {
    const path = url.pathname
    const method = req.method
    if (path === '/plugin/appkeys/probe' && method === 'GET') {
      if (appKeys === 'off') throw new HttpError(404, 'Not Found')
      return { status: 204 }
    }
    if (path === '/plugin/appkeys/request' && method === 'POST')
      return startRequest(await jsonBody(req), base)
    let m = /^\/plugin\/appkeys\/request\/([\w-]+)$/.exec(path)
    if (m && method === 'GET') return poll(m[1])
    m = /^\/plugin\/appkeys\/auth\/([\w-]+)$/.exec(path)
    if (m && method === 'GET') {
      const request = pending(m[1])
      if (!request || request.decision !== undefined) throw new HttpError(404, 'Not Found')
      const button = (allow, label) =>
        `<form method="post" action="/plugin/appkeys/decision/${m[1]}" style="display:inline">` +
        `<input type="hidden" name="decision" value="${allow}"><button>${label}</button></form> `
      return {
        status: 200,
        html: page(
          'Access Request',
          `<h1>Access Request</h1><p><b>${escape(request.app)}</b> is asking for access to this ` +
            `simulated OctoPrint.</p>${button(true, 'Allow')}${button(false, 'Deny')}`,
        ),
      }
    }
    m = /^\/plugin\/appkeys\/decision\/([\w-]+)$/.exec(path)
    if (m && method === 'POST') {
      const form = /json/i.test(req.headers['content-type'] ?? '')
        ? await jsonBody(req)
        : Object.fromEntries(new URLSearchParams((await readBody(req, 2 ** 16)).toString('utf8')))
      if (form.decision === undefined) throw new HttpError(400, 'No decision provided')
      const allow = form.decision === true || form.decision === 'true'
      if (!decide(m[1], allow)) throw new HttpError(404, 'Not Found')
      if (typeof form.decision === 'boolean') return { status: 204 }
      return { status: 200, html: page('Access Request', `<p>Access ${allow ? 'allowed' : 'denied'}.</p>`) }
    }

    if (!path.startsWith('/api/')) throw new HttpError(404, 'Not Found')
    const given = requestKey(req, url)
    if (given === undefined) throw new HttpError(403, forbidden)
    if (!keys.has(given)) throw new HttpError(403, 'Invalid API key')

    if (path === '/api/version' && method === 'GET')
      return { body: { api: '0.1', server: octoprintVersion, text: `OctoPrint ${octoprintVersion}` } }
    if (path === '/api/server' && method === 'GET')
      return { body: { version: octoprintVersion, safemode: null } }
    if (path === '/api/printer' && method === 'GET') return { body: printerStatus(url) }
    if (path === '/api/job' && method === 'GET') return { body: job() }
    if (path === '/api/job' && method === 'POST') {
      jobCommand(await jsonBody(req))
      return { status: 204 }
    }
    if (path === '/api/connection' && method === 'GET') {
      const { text } = octoprintState(s)
      return {
        body: {
          current: {
            state: text,
            port: s.octoprintConnected ? '/dev/ttyUSB0' : null,
            baudrate: s.octoprintConnected ? 115200 : null,
            printerProfile: '_default',
          },
          options: {
            ports: ['/dev/ttyUSB0'],
            baudrates: [250000, 115200],
            printerProfiles: [{ id: '_default', name: 'Default' }],
            portPreference: null,
            baudratePreference: null,
            printerProfilePreference: '_default',
            autoconnect: true,
          },
        },
      }
    }
    if (path === '/api/connection' && method === 'POST') {
      const data = await jsonBody(req)
      if (data.command !== 'connect' && data.command !== 'disconnect')
        throw new HttpError(400, 'command is invalid')
      s.octoprintConnected = data.command === 'connect'
      log(`[octoprint] ${s.octoprintConnected ? 'connected to' : 'disconnected from'} the printer`)
      printer.changed()
      return { status: 204 }
    }
    if ((path === '/api/files' || path === '/api/files/local') && method === 'GET') {
      const recursive = ['true', 'yes', '1'].includes(url.searchParams.get('recursive') ?? '')
      return { body: fileTree(base, recursive) }
    }
    if (path === '/api/files/local' && method === 'POST') return upload(req, base)
    if (path.startsWith('/api/files/local/')) {
      let name
      try {
        name = safePath(path.slice('/api/files/local/'.length).split('/').map(decodeURIComponent).join('/'))
      } catch {
        throw new HttpError(400, 'Invalid file path')
      }
      if (!name) throw new HttpError(404, 'File not found')
      if (method === 'GET') {
        const file = s.files.get(name)
        if (!file) throw new HttpError(404, 'File not found')
        return { body: fileEntry(name, file, base) }
      }
      if (method === 'POST') {
        fileCommand(name, await jsonBody(req))
        return { status: 204 }
      }
      if (method === 'DELETE') {
        if (!s.files.has(name)) throw new HttpError(404, 'File not found')
        if (printer.inUse(name)) throw new HttpError(409, 'Trying to delete a file that is currently in use')
        s.files.delete(name)
        log(`[octoprint] deleted ${name}`)
        return { status: 204 }
      }
    }
    throw new HttpError(404, 'Not Found')
  }

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin
    // "Allow Cross Origin Resource Sharing (CORS)" under Settings → API. strictCors is the
    // default: off, so nothing carries CORS headers.
    const cors = !strictCors && typeof origin === 'string'
    if (req.method === 'OPTIONS') {
      // Flask answers every OPTIONS request itself. Only the CORS setting adds the headers.
      const headers = { Allow: 'GET, HEAD, OPTIONS, POST, DELETE', 'Content-Length': 0 }
      if (cors) {
        headers['Access-Control-Allow-Origin'] = origin
        const method = req.headers['access-control-request-method']
        const asked = req.headers['access-control-request-headers']
        if (method) headers['Access-Control-Allow-Methods'] = method
        if (asked) headers['Access-Control-Allow-Headers'] = asked
        headers['Access-Control-Max-Age'] = '10'
      }
      res.writeHead(200, headers)
      return res.end()
    }
    if (cors) res.setHeader('Access-Control-Allow-Origin', origin)
    const send = (status, body, headers = {}) => {
      if (body === undefined) {
        res.writeHead(status, { ...headers, 'Content-Length': 0 })
        return res.end()
      }
      const text = JSON.stringify(body)
      res.writeHead(status, {
        ...headers,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(text),
      })
      res.end(text)
    }
    const host = req.headers.host ?? 'octopi.local'
    const base = `http://${host}`
    try {
      const url = new URL(req.url, base)
      if (req.method !== 'GET') log(`[octoprint] ${req.method} ${url.pathname}`)
      const reply = await route(req, url, base)
      if (reply.html !== undefined) {
        res.writeHead(reply.status ?? 200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(reply.html),
        })
        return res.end(reply.html)
      }
      send(reply.status ?? 200, reply.body, reply.headers)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status >= 500) log(`[octoprint] ${error.stack}`)
      send(status, { error: error.message })
    }
  })
  // The real one also pushes status over SockJS, which needs a login session. Zplane polls.
  server.on('upgrade', (req, socket) =>
    socket.end('HTTP/1.1 501 Not Implemented\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'),
  )
  return {
    server,
    /** Answers every open key request. Returns how many there were. */
    decideAll(allow) {
      let count = 0
      for (const token of [...requests.keys()]) if (decide(token, allow)) count++
      return count
    },
    close() {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Entry points

const urlHost = (host) => (host.includes(':') ? `[${host}]` : host)

/** Starts the pretend printers. Ports default to 0, which picks free ones. */
export async function startFakePrinter(options = {}) {
  const {
    host = '127.0.0.1',
    k1Port = 0,
    moonrakerPort = 0,
    octoprintPort = 0,
    speed = 1,
    strictCors = false,
    apiKey,
    octoprintKey = 'zplane-test-key',
    octoprintAppKeys = 'approve',
    octoprintApproveMs = 1000,
    tickMs = 1000,
    heartbeatMs = 5000,
    quietAfterMs = 180_000,
    files = {},
    log = () => {},
  } = options
  if (!(speed > 0)) throw new RangeError('speed must be a positive number')
  if (!['approve', 'deny', 'wait', 'off'].includes(octoprintAppKeys))
    throw new RangeError('octoprintAppKeys must be approve, deny, wait or off')
  const printer = createPrinter({ speed, log })
  for (const [name, content] of Object.entries(files)) printer.store(name, Buffer.from(content))
  const k1 = crealityServer(printer, { heartbeatMs, quietAfterMs, log })
  const moonraker = moonrakerServer(printer, { strictCors, apiKey, log })
  const octoprint = octoprintServer(printer, {
    strictCors,
    key: octoprintKey,
    appKeys: octoprintAppKeys,
    approveMs: octoprintApproveMs,
    log,
  })
  const servers = [k1.server, moonraker.server, octoprint.server]
  let ports
  try {
    ports = [
      await listen(k1.server, k1Port, host),
      await listen(moonraker.server, moonrakerPort, host),
      await listen(octoprint.server, octoprintPort, host),
    ]
  } catch (error) {
    k1.close()
    octoprint.close()
    printer.close()
    await Promise.all(servers.filter((s) => s.listening).map(shut))
    throw error
  }
  let last = performance.now()
  const loop = setInterval(() => {
    const now = performance.now()
    printer.tick(((now - last) / 1000) * speed)
    last = now
    printer.changed()
  }, tickMs)
  const shown = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : urlHost(host)
  return {
    k1: { port: ports[0], url: `http://${shown}:${ports[0]}`, ws: `ws://${shown}:${ports[0]}/` },
    moonraker: { port: ports[1], url: `http://${shown}:${ports[1]}` },
    octoprint: {
      port: ports[2],
      url: `http://${shown}:${ports[2]}`,
      key: octoprintKey,
      decide: (allow) => octoprint.decideAll(allow),
    },
    state: printer.state,
    setState(patch) {
      Object.assign(printer.state, patch)
      printer.changed()
    },
    async close() {
      clearInterval(loop)
      printer.close()
      k1.close()
      octoprint.close()
      await Promise.all(servers.map(shut))
    },
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'k1-port': { type: 'string', default: '8999' },
      'moonraker-port': { type: 'string', default: '7125' },
      'octoprint-port': { type: 'string', default: '8080' },
      speed: { type: 'string', default: '10' },
      host: { type: 'string', default: '127.0.0.1' },
      'strict-cors': { type: 'boolean', default: false },
      'api-key': { type: 'string' },
      'octoprint-key': { type: 'string', default: 'zplane-test-key' },
      'octoprint-appkeys': { type: 'string', default: 'approve' },
      quiet: { type: 'boolean', short: 'q', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  if (values.help) {
    console.log(`Usage: node scripts/fake-printer.mjs [options]

  --k1-port <port>         Creality K1 HTTP and WebSocket port (default 8999)
  --moonraker-port <port>  Moonraker port (default 7125)
  --octoprint-port <port>  OctoPrint port (default 8080)
  --speed <n>              Simulated time runs n times faster (default 10)
  --host <address>         Address to listen on (default 127.0.0.1, 0.0.0.0 for the LAN)
  --strict-cors            Moonraker and OctoPrint send no CORS headers, like an empty
                           cors_domains and OctoPrint's CORS setting left off
  --api-key <key>          Moonraker requires this X-Api-Key
  --octoprint-key <key>    OctoPrint's API key (default zplane-test-key)
  --octoprint-appkeys <a>  Answer to Request Key: approve or deny after a second, wait for
                           the approval page, or off for no Application Keys plugin
                           (default approve)
  --quiet, -q              Don't log requests and state changes`)
    return
  }
  const time = () => new Date().toTimeString().slice(0, 8)
  const options = {
    host: values.host,
    k1Port: Number(values['k1-port']),
    moonrakerPort: Number(values['moonraker-port']),
    octoprintPort: Number(values['octoprint-port']),
    speed: Number(values.speed),
    strictCors: values['strict-cors'],
    apiKey: values['api-key'],
    octoprintKey: values['octoprint-key'],
    octoprintAppKeys: values['octoprint-appkeys'],
    log: values.quiet ? () => {} : (line) => console.log(`${time()} ${line}`),
  }
  let printer
  try {
    printer = await startFakePrinter(options)
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error
    console.error(
      `Port ${error.port} is in use. Choose another with --k1-port, --moonraker-port or --octoprint-port.`,
    )
    process.exitCode = 1
    return
  }
  const lan =
    options.host === '0.0.0.0' || options.host === '::'
      ? Object.values(networkInterfaces())
          .flat()
          .filter((a) => a.family === 'IPv4' && !a.internal)
          .map((a) => a.address)
      : []
  const at = (port) => [`${new URL(printer.k1.url).hostname}:${port}`, ...lan.map((ip) => `${ip}:${port}`)]
  const k1Label = `Fake ${printer.state.model} (stock Creality firmware)`
  const notes = [options.strictCors && 'no CORS headers', options.apiKey && 'X-Api-Key required'].filter(
    Boolean,
  )
  const octoNotes = [
    options.strictCors && 'no CORS headers',
    `API key ${options.octoprintKey}`,
    `Request Key: ${options.octoprintAppKeys}`,
  ].filter(Boolean)
  console.log(`${k1Label}  ${printer.k1.url}  ${printer.k1.ws}
${'Fake Moonraker (Klipper)'.padEnd(k1Label.length)}  ${printer.moonraker.url}${
    notes.length ? `  (${notes.join(', ')})` : ''
  }
${'Fake OctoPrint'.padEnd(k1Label.length)}  ${printer.octoprint.url}  (${octoNotes.join(', ')})
Simulated time runs ${options.speed}x faster. Press Ctrl+C to stop.

In Zplane, add a Creality K1 Series printer at ${at(printer.k1.port).join(' or ')},
a Klipper (Moonraker) printer at ${at(printer.moonraker.port).join(' or ')}
or an OctoPrint printer at ${at(printer.octoprint.port).join(' or ')}.
`)
  const stop = async () => {
    await printer.close()
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

const invoked = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()
if (invoked) await main()
