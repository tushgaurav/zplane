import type { Device, DeviceKind } from './types'

export const deviceStorageKey = 'zplane.devices'
export const maxDevices = 32
const kinds: DeviceKind[] = ['creality', 'moonraker', 'octoprint']

type Store = Pick<Storage, 'getItem' | 'setItem'>

/** Normalizes what a person types as a printer address: "http://192.168.1.4:7125/" → host and port. */
export function parseAddress(text: string): { host: string; port?: number } | undefined {
  let value = text.trim()
  if (!value) return undefined
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'http://' + value
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.username || url.password)
    return undefined
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!/^[a-z0-9.:-]+$/i.test(host) || host.length > 253) return undefined
  return url.port ? { host, port: Number(url.port) } : { host }
}

/** The host as it goes into a URL, with brackets around an IPv6 address. */
export const urlHost = (host: string) => (host.includes(':') ? `[${host}]` : host)

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : undefined

/** One saved device, or undefined when the entry is damaged. */
export function parseDevice(value: unknown): Device | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  const id = text(v.id, 64),
    name = text(v.name, 80),
    host = text(v.host, 253)
  if (!id || !name || !host || !kinds.includes(v.kind as DeviceKind)) return undefined
  // An IPv6 address is stored without brackets, so it goes back into URL form to check.
  if (parseAddress(urlHost(host))?.host !== host) return undefined
  const device: Device = {
    id,
    name,
    kind: v.kind as DeviceKind,
    host,
    added: typeof v.added === 'number' && Number.isFinite(v.added) ? v.added : 0,
  }
  if (Number.isInteger(v.port) && (v.port as number) > 0 && (v.port as number) < 65536)
    device.port = v.port as number
  const apiKey = text(v.apiKey, 128),
    model = text(v.model, 80),
    profile = text(v.profile, 120)
  if (apiKey) device.apiKey = apiKey
  if (model) device.model = model
  if (profile) device.profile = profile
  return device
}

export function parseDevices(value: unknown): Device[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const devices: Device[] = []
  for (const entry of value) {
    const device = parseDevice(entry)
    if (!device || seen.has(device.id) || devices.length >= maxDevices) continue
    seen.add(device.id)
    devices.push(device)
  }
  return devices
}

export function loadDevices(store: Store) {
  const raw = store.getItem(deviceStorageKey)
  let devices: Device[] = []
  try {
    devices = parseDevices(JSON.parse(raw ?? '[]'))
  } catch {
    devices = []
  }
  return { raw, devices }
}

/** Writes the list unless another tab changed it since `raw` was read. Returns the new raw value. */
export function storeDevices(store: Store, devices: Device[], raw: string | null) {
  if (store.getItem(deviceStorageKey) !== raw)
    throw new Error('Network printers changed in another tab. Reopen Device to see them.')
  const json = JSON.stringify(parseDevices(devices))
  store.setItem(deviceStorageKey, json)
  return json
}
