import { useCallback, useEffect, useRef, useState } from 'react'
import { connect } from './index'
import { deviceStorageKey, loadDevices, storeDevices } from './store'
import type { ConnectReason, Device, DeviceClient, DeviceStatus } from './types'
import { storageHelp } from '../place'

// Same-tab copies of the list hear about a save through this, since `storage`
// events only reach other tabs.
const changed = 'zplane:devices'

function read(): { devices: Device[]; raw: string | null; error?: string } {
  try {
    return loadDevices(localStorage)
  } catch {
    return {
      devices: [],
      raw: null,
      error: `Network printers are unavailable. ${storageHelp}`,
    }
  }
}

/** The network printers saved in this browser, kept in step with other tabs. */
export function useSavedDevices() {
  const [state, setState] = useState(read)
  const raw = useRef(state.raw)
  raw.current = state.raw
  useEffect(() => {
    const refresh = (e: Event) => {
      if (e instanceof StorageEvent && e.key !== null && e.key !== deviceStorageKey) return
      setState(read())
    }
    window.addEventListener('storage', refresh)
    window.addEventListener(changed, refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener(changed, refresh)
    }
  }, [])
  /** Replaces the list. Throws when another tab changed it since it was read. */
  const save = useCallback((devices: Device[]) => {
    raw.current = storeDevices(localStorage, devices, raw.current)
    setState(read())
    window.dispatchEvent(new Event(changed))
  }, [])
  return { devices: state.devices, error: state.error, save }
}

export type Link = { client?: DeviceClient; status: DeviceStatus }

const offline = (reason: ConnectReason, message: string): DeviceStatus => ({
  state: 'offline',
  reason,
  message,
  updated: Date.now(),
})
const failed = (e: unknown) => offline('protocol', e instanceof Error ? e.message : 'Could not start.')
// Only what the connection depends on. Renaming a printer keeps its link open.
const linkKey = (d: Device, attempt = 0) => JSON.stringify([d.kind, d.host, d.port, d.apiKey, attempt])

/** One live client per device while the caller is mounted. Each reconnects when its address changes. */
export function useDeviceClients(devices: Device[]) {
  const [links, setLinks] = useState<Record<string, Link>>({})
  const [attempts, setAttempts] = useState<Record<string, number>>({})
  const open = useRef(new Map<string, { key: string; client?: DeviceClient; stop: () => void }>())
  const latest = useRef(devices)
  latest.current = devices
  const signature = JSON.stringify(devices.map((d) => [d.id, linkKey(d, attempts[d.id])]))
  useEffect(() => {
    const map = open.current
    const wanted = new Map(latest.current.map((d) => [d.id, d]))
    for (const [id, entry] of map) {
      const d = wanted.get(id)
      if (d && entry.key === linkKey(d, attempts[id])) continue
      entry.stop()
      map.delete(id)
    }
    const next: Record<string, Link> = {}
    for (const d of wanted.values()) {
      if (map.has(d.id)) continue
      let client: DeviceClient
      try {
        client = connect(d)
      } catch (e) {
        map.set(d.id, { key: linkKey(d, attempts[d.id]), stop: () => {} })
        next[d.id] = { status: failed(e) }
        continue
      }
      const entry = { key: linkKey(d, attempts[d.id]), client, stop: () => client.close() }
      map.set(d.id, entry)
      // Subscribing reports the current status at once, so the entry is registered first.
      const off = client.subscribe((status) =>
        setLinks((all) => (map.get(d.id) === entry ? { ...all, [d.id]: { client, status } } : all)),
      )
      entry.stop = () => {
        off()
        client.close()
      }
    }
    setLinks((all) => {
      const kept: Record<string, Link> = {}
      for (const id of map.keys()) if (all[id] || next[id]) kept[id] = next[id] ?? all[id]
      return kept
    })
    // `signature` covers every input that should open or close a link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])
  useEffect(() => {
    const map = open.current
    return () => {
      for (const entry of map.values()) entry.stop()
      map.clear()
    }
  }, [])
  /** Closes the device's client and opens a new one. */
  const retry = useCallback((id: string) => setAttempts((all) => ({ ...all, [id]: (all[id] ?? 0) + 1 })), [])
  return { links, retry }
}

/** A live client for one device, closed on unmount or when the device changes. */
export function useDeviceClient(device: Device | undefined) {
  const { links, retry } = useDeviceClients(device ? [device] : [])
  const link = device ? links[device.id] : undefined
  return {
    client: link?.client,
    status: link?.status,
    retry: () => {
      if (device) retry(device.id)
    },
  }
}

/** Connects once, waits for the printer to answer, then closes. Never rejects. */
export function testConnection(device: Device, signal?: AbortSignal, timeout = 8000) {
  return new Promise<DeviceStatus>((resolve) => {
    let client: DeviceClient
    try {
      client = connect(device)
    } catch (e) {
      return resolve(failed(e))
    }
    let done = false,
      grace: ReturnType<typeof setTimeout> | undefined
    const finish = (status: DeviceStatus) => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(grace)
      signal?.removeEventListener('abort', abort)
      client.close()
      resolve(status)
    }
    const abort = () => finish(client.status)
    const timer = setTimeout(
      () =>
        finish(
          client.status.state === 'connecting'
            ? offline('timeout', `No answer within ${timeout / 1000} seconds.`)
            : client.status,
        ),
      timeout,
    )
    signal?.addEventListener('abort', abort)
    client.subscribe((status) => {
      if (status.state === 'connecting') return
      // Some firmware reports its state before its model name, so give the name a moment to arrive.
      if (status.state === 'offline' || status.model) finish(status)
      else grace ??= setTimeout(() => finish(client.status), 1500)
    })
  })
}
