import { BaseClient } from './base'
import { baseUrl, plainSocketAllowed, request, securePage, uploadForm } from './net'
import {
  ConnectError,
  type ConnectReason,
  type Device,
  type DeviceState,
  type DeviceStatus,
  type RemoteFile,
  type UploadOptions,
} from './types'

// OctoPrint's REST API: https://docs.octoprint.org/en/master/api/
// Every request carries the API key in X-Api-Key, which makes the browser send a CORS
// preflight. OctoPrint only answers it once "Allow Cross Origin Resource Sharing" is on
// under Settings → API. Status is polled: the push socket needs a login session.

export const octoprintPort = 80
const pollMs = 2000,
  idleMs = 5000

type Heater = { actual?: number | null; target?: number | null }
/** GET /api/printer. OctoPrint answers 409 instead while it isn't connected to the printer. */
export type OctoPrinter = {
  state?: { text?: string; error?: string }
  temperature?: Record<string, Heater | undefined>
}
/** GET /api/job. Fields are null when no file is selected. */
export type OctoJob = {
  job?: {
    file?: { name?: string | null; path?: string | null }
    estimatedPrintTime?: number | null
  }
  progress?: {
    /** Percent, 0 to 100. */
    completion?: number | null
    printTime?: number | null
    printTimeLeft?: number | null
  }
  state?: string
  error?: string
}
/** One entry of GET /api/files/local. Folders hold their files in `children`. */
export type OctoFile = {
  name: string
  path?: string
  type?: string
  size?: number | null
  /** Unix seconds. */
  date?: number | null
  children?: OctoFile[]
}

/** A ConnectError that keeps OctoPrint's HTTP status, so a 409 can be told apart. */
export class OctoPrintError extends ConnectError {
  constructor(
    reason: ConnectReason,
    message: string,
    readonly status: number,
  ) {
    super(reason, message)
  }
}

const notConnected =
  'OctoPrint isn’t connected to the printer. Select Connect in OctoPrint’s Connection panel.'

const round = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : 0
const heat = (h?: Heater) =>
  h && typeof h.actual === 'number' ? { actual: round(h.actual), target: round(h.target) } : undefined
const seconds = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined

/** OctoPrint's state text, such as "Printing from SD" or "Offline after error", as a device state. */
function stateOf(text: string): DeviceState {
  if (/^operational$/i.test(text)) return 'idle'
  if (/^printing\b/i.test(text)) return 'printing'
  if (/^paused$/i.test(text)) return 'paused'
  if (/^(error|offline after error)\b/i.test(text)) return 'error'
  if (/^(offline|closed)$/i.test(text)) return 'error'
  // Pausing, Resuming, Cancelling, Finishing, Starting, Connecting, Opening serial
  // connection, Transferring file to SD and anything newer. None take a new print.
  return 'busy'
}

/** Turns /api/printer and /api/job into a device status. `printer` is undefined when
 * /api/printer answered 409 because OctoPrint has no connection to the printer. */
export function octoprintStatus(printer: OctoPrinter | undefined, job: OctoJob) {
  const text = (printer?.state?.text ?? job.state ?? '').trim()
  const t = printer?.temperature ?? {}
  const next: Omit<DeviceStatus, 'updated'> = {
    state: stateOf(text),
    nozzle: heat(t.tool0),
    bed: heat(t.bed),
    chamber: heat(t.chamber),
  }
  const error = (job.error ?? printer?.state?.error ?? '').trim()
  if (next.state === 'error') {
    next.message = /^(offline|closed)$/i.test(text)
      ? notConnected
      : error ||
        (/after/i.test(text) ? 'OctoPrint disconnected after an error.' : 'OctoPrint reported an error.')
    return next
  }
  if (!printer && next.state !== 'busy') {
    // The 409 wins over a state text that hasn't caught up.
    next.state = 'error'
    next.message = notConnected
    return next
  }
  if (next.state === 'busy') next.message = text ? text + '…' : 'OctoPrint is busy.'
  const file = job.job?.file?.path || job.job?.file?.name || undefined
  const percent = job.progress?.completion
  const done = typeof percent === 'number' && percent >= 100
  // OctoPrint goes back to Operational after a print and keeps the file and its progress.
  if (next.state === 'idle' && file && done) next.state = 'finished'
  if (!file || next.state === 'idle') return next
  next.file = file
  next.progress =
    next.state === 'finished' ? 1 : typeof percent === 'number' ? Math.min(1, Math.max(0, percent / 100)) : 0
  next.elapsed = seconds(job.progress?.printTime)
  if (next.state !== 'finished') next.remaining = seconds(job.progress?.printTimeLeft)
  return next
}

/** OctoPrint's file tree, flattened. The display name is the path inside local storage. */
export function octoprintFiles(list: OctoFile[]): RemoteFile[] {
  const files: RemoteFile[] = []
  const walk = (entries: OctoFile[] | undefined) => {
    for (const f of entries ?? []) {
      if (f.type === 'folder') walk(f.children)
      else if (f.type === 'machinecode' || (!f.type && /\.(gcode|gco|g)$/i.test(f.name)))
        files.push({
          name: f.path || f.name,
          size: typeof f.size === 'number' ? f.size : undefined,
          modified: typeof f.date === 'number' ? Math.round(f.date * 1000) : undefined,
        })
    }
  }
  walk(list)
  return files.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0))
}

/** request() that turns OctoPrint's {"error": "..."} replies into errors and allows an empty 204. */
async function call<T>(url: string, init: RequestInit & { timeout?: number } = {}) {
  const response = await request(url, init)
  const body = await response.text()
  if (!response.ok) {
    let message = body.slice(0, 200)
    try {
      const parsed = JSON.parse(body)
      if (typeof parsed?.error === 'string') message = parsed.error
    } catch {
      // Not JSON. Keep the text.
    }
    const status = response.status
    const reason = status === 401 || status === 403 ? 'refused' : status === 409 ? 'busy' : 'protocol'
    throw new OctoPrintError(
      reason,
      `${status} ${response.statusText}${message ? ': ' + message : ''}`,
      status,
    )
  }
  if (!body.trim()) return undefined
  try {
    return JSON.parse(body) as T
  } catch {
    throw new ConnectError('protocol', 'OctoPrint sent a response that is not JSON.')
  }
}

/** Path segments escaped for a URL, keeping the slashes between folders. */
const pathUrl = (path: string) => path.split('/').map(encodeURIComponent).join('/')

export class OctoPrintClient extends BaseClient {
  private timer?: ReturnType<typeof setTimeout>
  private firmware?: string
  private failures = 0
  private turn = 0

  constructor(device: Device) {
    super(device)
    void this.poll()
  }

  private url(path: string) {
    return baseUrl(this.device, octoprintPort) + path
  }
  private get headers(): Record<string, string> {
    return this.device.apiKey ? { 'X-Api-Key': this.device.apiKey } : {}
  }
  private get<T>(path: string, timeout = 6000) {
    return call<T>(this.url(path), { headers: this.headers, timeout })
  }
  private async command(path: string, body: object) {
    await call(this.url(path), {
      method: 'POST',
      headers: { ...this.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeout: 10000,
    })
    void this.poll()
  }

  private async poll() {
    clearTimeout(this.timer)
    if (this.closed) return
    // A command starts a poll of its own. Only the newest one reports.
    const turn = ++this.turn
    try {
      // Asked once. It also checks the API key before anything else.
      if (!this.firmware) {
        const version = await this.get<{ text?: string; server?: string }>('/api/version')
        this.firmware =
          version?.text?.trim() || (version?.server ? 'OctoPrint ' + version.server : 'OctoPrint')
      }
      const [job, printer] = await Promise.all([
        this.get<OctoJob>('/api/job'),
        this.get<OctoPrinter>('/api/printer?exclude=sd,storage').catch((error) => {
          if (error instanceof OctoPrintError && error.status === 409) return undefined
          throw error
        }),
      ])
      if (this.closed || turn !== this.turn) return
      this.failures = 0
      const host = this.device.host
      this.replace({
        ...octoprintStatus(printer, job ?? {}),
        firmware: this.firmware,
        // OctoPrint doesn't report a host name. A name like octopi.local is worth showing, an IP isn't.
        hostname: /[a-z]/i.test(host) && !host.includes(':') ? host : undefined,
        updated: Date.now(),
      })
    } catch (error) {
      if (this.closed || turn !== this.turn) return
      // One dropped poll on Wi-Fi isn't worth flashing the printer offline.
      if (++this.failures > 1 || this.status.state === 'connecting') {
        const e = error instanceof ConnectError ? error : new ConnectError('unreachable', String(error))
        this.emit({ ...lapsed, state: 'offline', reason: e.reason, message: e.message })
      }
    }
    if (this.closed || turn !== this.turn) return
    const s = this.status.state
    const quick = s === 'printing' || s === 'paused' || s === 'busy' || s === 'offline'
    // A command can start a poll while another is waiting. Keep only one timer.
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.poll(), quick ? pollMs : idleMs)
  }

  async upload(file: Blob, name: string, options: UploadOptions = {}) {
    const form = new FormData()
    form.append('file', file, name)
    const url = this.url('/api/files/local')
    type Reply = { files?: { local?: { path?: unknown } }; file?: { path?: unknown } } | undefined
    // XHR reports progress but can't say where a request goes, so on an HTTPS page Chrome
    // only lets it reach IP addresses and .local names. Other names upload through fetch.
    const reply: Reply =
      securePage() && !plainSocketAllowed(this.device.host)
        ? await call<Reply>(url, {
            method: 'POST',
            body: form,
            headers: this.headers,
            signal: options.signal,
            timeout: 15 * 60_000,
          }).then((r) => (options.onProgress?.(1), r))
        : await uploadForm(url, form, { ...options, headers: this.headers }).then((text) => {
            try {
              return JSON.parse(text) as Reply
            } catch {
              return undefined
            }
          })
    void this.poll()
    // OctoPrint can change characters it doesn't allow in names, so keep the path it chose.
    const path = reply?.files?.local?.path ?? reply?.file?.path
    return typeof path === 'string' && path ? path : name
  }
  print(name: string) {
    return this.command('/api/files/local/' + pathUrl(name), { command: 'select', print: true })
  }
  pause() {
    return this.command('/api/job', { command: 'pause', action: 'pause' })
  }
  resume() {
    return this.command('/api/job', { command: 'pause', action: 'resume' })
  }
  cancel() {
    return this.command('/api/job', { command: 'cancel' })
  }
  async files() {
    const list = await this.get<{ files?: OctoFile[] }>('/api/files/local?recursive=true', 10000)
    return octoprintFiles(list?.files ?? [])
  }
  close() {
    clearTimeout(this.timer)
    super.close()
  }
}

// An offline printer keeps its last temperatures on screen but not a job it can't vouch for.
const lapsed: Partial<DeviceStatus> = {
  file: undefined,
  progress: undefined,
  elapsed: undefined,
  remaining: undefined,
}

/** Why the Application Keys request ended without a key: the plugin is missing, someone
 * selected Deny, the request expired or OctoPrint is limiting requests. */
export class KeyRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyRequestError'
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted()
    const stop = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })

/** OctoPrint's approval page, when it sent a plain web address. */
function approvalPage(value: unknown) {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

/** Asks OctoPrint for an API key through its bundled Application Keys plugin. Resolves with
 * the key once someone selects Allow in OctoPrint. `waiting` receives OctoPrint's approval
 * page, which OctoPrint 1.8 and newer offer, once the request is open. Network failures
 * reject with a ConnectError, the plugin's own answers with a KeyRequestError. */
export async function requestOctoPrintKey(
  target: Pick<Device, 'host' | 'port'>,
  options: {
    signal?: AbortSignal
    waiting?: (approval?: string) => void
    /** How often to ask for the decision. OctoPrint drops a request not asked about for 5 s. */
    interval?: number
    /** Gives up after this long. */
    timeout?: number
  } = {},
): Promise<string> {
  const { signal, waiting, interval = 1000, timeout = 5 * 60_000 } = options
  const base = baseUrl(target as Device, octoprintPort) + '/plugin/appkeys'
  const probe = await request(base + '/probe', { signal, timeout: 8000 })
  if (probe.status !== 204)
    throw new KeyRequestError(
      'This OctoPrint can’t hand out keys. Copy one from Settings → Application Keys in OctoPrint.',
    )
  const started = await request(base + '/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app: 'Zplane' }),
    signal,
    timeout: 8000,
  })
  if (started.status === 429)
    throw new KeyRequestError('OctoPrint allows a few key requests a minute. Wait a minute and try again.')
  const reply = (await started.json().catch(() => undefined)) as
    { app_token?: unknown; auth_dialog?: unknown } | undefined
  if (started.status !== 201 || typeof reply?.app_token !== 'string' || !reply.app_token)
    throw new KeyRequestError(`OctoPrint didn’t accept the request (${started.status}).`)
  waiting?.(approvalPage(reply.auth_dialog))
  const decision = base + '/request/' + encodeURIComponent(reply.app_token)
  const end = Date.now() + timeout
  for (;;) {
    await sleep(interval, signal)
    if (Date.now() > end)
      throw new KeyRequestError(
        'Nobody approved Zplane in OctoPrint in time. Select Request Key to try again.',
      )
    const answer = await request(decision, { signal, timeout: 8000 })
    if (answer.status === 202) continue
    if (answer.status === 404)
      throw new KeyRequestError(
        'OctoPrint denied the request, or it expired. Select Request Key to try again.',
      )
    const key = ((await answer.json().catch(() => undefined)) as { api_key?: unknown } | undefined)?.api_key
    if (answer.status === 200 && typeof key === 'string' && key) return key
    throw new KeyRequestError(`OctoPrint sent an unexpected answer (${answer.status}).`)
  }
}
