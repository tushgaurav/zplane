import { BaseClient } from './base'
import { baseUrl, plainSocketAllowed, request, requestJson, securePage, uploadForm } from './net'
import {
  ConnectError,
  type Device,
  type DeviceState,
  type DeviceStatus,
  type RemoteFile,
  type UploadOptions,
} from './types'

// Moonraker's HTTP API: https://moonraker.readthedocs.io/en/latest/web_api/
// Status is polled, which needs nothing beyond the CORS setting that uploads need anyway.

export const moonrakerPort = 7125
const pollMs = 2000,
  idleMs = 5000

type Query = {
  result: {
    status: {
      print_stats?: {
        state?: string
        filename?: string
        print_duration?: number
        total_duration?: number
        message?: string
        info?: { current_layer?: number | null; total_layer?: number | null }
      }
      virtual_sdcard?: { progress?: number; is_active?: boolean }
      display_status?: { progress?: number; message?: string | null }
      extruder?: { temperature?: number; target?: number }
      heater_bed?: { temperature?: number; target?: number }
      [chamber: string]: { temperature?: number; target?: number } | undefined | object
    }
  }
}
type PrinterInfo = {
  result: {
    state: string
    state_message?: string
    hostname?: string
    software_version?: string
    app?: string
  }
}

const states: Record<string, DeviceState> = {
  standby: 'idle',
  printing: 'printing',
  paused: 'paused',
  complete: 'finished',
  cancelled: 'cancelled',
  error: 'error',
}

const round = (n: number | undefined) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : 0
const heat = (h?: { temperature?: number; target?: number }) =>
  h && typeof h.temperature === 'number'
    ? { actual: round(h.temperature), target: round(h.target) }
    : undefined

/** Chamber sensors as Klipper names them on a K1 and common Voron configs. */
export function chamberObject(objects: string[]) {
  return (
    objects.find((o) => /^heater_generic\s+chamber/i.test(o)) ??
    objects.find((o) => /^temperature_sensor\s+chamber/i.test(o)) ??
    objects.find((o) => /^temperature_sensor\s+.*chamber/i.test(o))
  )
}

/** Turns Klipper's printer objects into a device status. */
export function moonrakerStatus(
  info: PrinterInfo['result'],
  status: Query['result']['status'],
  chamber?: string,
) {
  const stats = status.print_stats ?? {}
  const next: Omit<DeviceStatus, 'updated'> = {
    state: 'idle',
    hostname: info.hostname,
    firmware: info.software_version
      ? 'Klipper ' + info.software_version.replace(/-g?[0-9a-f]{7,}.*$/, '')
      : undefined,
    nozzle: heat(status.extruder),
    bed: heat(status.heater_bed),
    chamber: chamber ? heat(status[chamber] as { temperature?: number; target?: number }) : undefined,
  }
  if (info.state !== 'ready') {
    // startup, shutdown or error: Klipper itself isn't running prints.
    next.state = info.state === 'startup' ? 'busy' : 'error'
    next.message = info.state_message?.trim() || 'Klipper is not ready.'
    return next
  }
  next.state = states[stats.state ?? 'standby'] ?? 'idle'
  if (stats.filename) next.file = stats.filename
  if (stats.message) next.message = stats.message
  // print_stats reports a failed print as error while Klipper itself stays ready.
  if (next.state === 'error') next.failed = true
  if (next.state === 'printing' || next.state === 'paused' || next.state === 'finished') {
    const progress = status.virtual_sdcard?.progress ?? status.display_status?.progress ?? 0
    const elapsed = stats.print_duration ?? 0
    next.progress = next.state === 'finished' ? 1 : Math.min(1, Math.max(0, progress))
    next.elapsed = Math.round(stats.total_duration ?? elapsed)
    // The same file-progress estimate Fluidd and Mainsail show when metadata is missing.
    if (next.state !== 'finished' && progress > 0.01 && elapsed > 0)
      next.remaining = Math.max(0, Math.round(elapsed / progress - elapsed))
    if (stats.info?.current_layer != null) next.layer = stats.info.current_layer
    if (stats.info?.total_layer != null) next.layers = stats.info.total_layer
  }
  return next
}

/** Moonraker keeps files in folders. The display name is the path inside the gcodes root. */
export function moonrakerFiles(list: { path: string; modified?: number; size?: number }[]): RemoteFile[] {
  return list
    .filter((f) => /\.(gcode|gco|g)$/i.test(f.path))
    .map((f) => ({
      name: f.path,
      size: f.size,
      modified: typeof f.modified === 'number' ? Math.round(f.modified * 1000) : undefined,
    }))
    .sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0))
}

export class MoonrakerClient extends BaseClient {
  private timer?: ReturnType<typeof setTimeout>
  private chamber?: string
  private objectsKnown = false
  private failures = 0
  private turn = 0

  constructor(device: Device) {
    super(device)
    void this.poll()
  }

  private url(path: string) {
    return baseUrl(this.device, moonrakerPort) + path
  }
  private get headers(): Record<string, string> {
    return this.device.apiKey ? { 'X-Api-Key': this.device.apiKey } : {}
  }
  private get<T>(path: string, timeout = 6000) {
    return requestJson<T>(this.url(path), { headers: this.headers, timeout })
  }
  private async post(path: string) {
    await requestJson(this.url(path), { method: 'POST', headers: this.headers, timeout: 10000 })
    void this.poll()
  }

  private async poll() {
    clearTimeout(this.timer)
    if (this.closed) return
    // A command starts a poll of its own. Only the newest one may report.
    const turn = ++this.turn
    try {
      const info = (await this.get<PrinterInfo>('/printer/info')).result
      if (info.state === 'ready' && !this.objectsKnown) {
        const list = await this.get<{ result: { objects: string[] } }>('/printer/objects/list')
        this.chamber = chamberObject(list.result.objects)
        this.objectsKnown = true
      }
      let status: Query['result']['status'] = {}
      if (info.state === 'ready') {
        const objects = ['print_stats', 'virtual_sdcard', 'display_status', 'extruder', 'heater_bed']
        if (this.chamber) objects.push(this.chamber)
        const query = objects.map(encodeURIComponent).join('&')
        status = (await this.get<Query>('/printer/objects/query?' + query)).result.status
      } else this.objectsKnown = false
      this.failures = 0
      if (this.closed || turn !== this.turn) return
      this.replace({ ...moonrakerStatus(info, status, this.chamber), updated: Date.now() })
    } catch (error) {
      if (this.closed || turn !== this.turn) return
      const e = error instanceof ConnectError ? error : new ConnectError('unreachable', String(error))
      if (e.reason === 'busy') {
        // Moonraker is up but Klipper isn't connected to it.
        this.failures = 0
        this.objectsKnown = false
        this.replace({
          state: 'error',
          message: 'Klipper isn’t connected to Moonraker. ' + e.message,
          updated: Date.now(),
        })
      } else if (++this.failures > 1 || this.status.state === 'connecting') {
        // One dropped poll on Wi-Fi isn't worth flashing the printer offline.
        this.emit({ ...lapsed, state: 'offline', reason: e.reason, message: e.message })
      }
    }
    if (this.closed || turn !== this.turn) return
    const busy = this.status.state === 'printing' || this.status.state === 'paused'
    // A command can start a poll while another is waiting. Keep only one timer.
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.poll(), busy || this.status.state === 'offline' ? pollMs : idleMs)
  }

  async upload(file: Blob, name: string, options: UploadOptions = {}) {
    const { state, file: printing } = this.status
    if ((state === 'printing' || state === 'paused') && printing === name)
      throw new ConnectError(
        'busy',
        `The printer is printing ${name}. Rename the project, or wait for the print to end.`,
      )
    const form = new FormData()
    form.append('root', 'gcodes')
    form.append('file', file, name)
    const url = this.url('/server/files/upload')
    // XHR reports progress but can't say where a request goes, so on an HTTPS page Chrome
    // only lets it reach IP addresses and .local names. Other names upload through fetch.
    const reply =
      securePage() && !plainSocketAllowed(this.device.host)
        ? await (
            await request(url, {
              method: 'POST',
              body: form,
              headers: this.headers,
              signal: options.signal,
              timeout: 15 * 60_000,
            }).then(async (r) => {
              if (!r.ok)
                throw new ConnectError(
                  r.status === 401 ? 'refused' : 'protocol',
                  `Upload failed: ${r.status}`,
                )
              return r
            })
          ).text()
        : await uploadForm(url, form, { ...options, headers: this.headers })
    void this.poll()
    try {
      const parsed = JSON.parse(reply)
      const path = (parsed.result ?? parsed)?.item?.path
      if (typeof path === 'string' && path) return path
    } catch {
      // Older Moonraker versions answer with less. The name sent is the name stored.
    }
    return name
  }
  print(name: string) {
    return this.post('/printer/print/start?filename=' + encodeURIComponent(name))
  }
  pause() {
    return this.post('/printer/print/pause')
  }
  resume() {
    return this.post('/printer/print/resume')
  }
  cancel() {
    return this.post('/printer/print/cancel')
  }
  async files() {
    const list = await this.get<{ result: { path: string; modified?: number; size?: number }[] }>(
      '/server/files/list?root=gcodes',
      10000,
    )
    return moonrakerFiles(list.result)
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
  layer: undefined,
  layers: undefined,
}
