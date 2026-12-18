import type { Device, DeviceClient, DeviceStatus, RemoteFile, UploadOptions } from './types'

/** Status bookkeeping shared by every driver. Drivers call `emit` with what changed. */
export abstract class BaseClient implements DeviceClient {
  status: DeviceStatus = { state: 'connecting', updated: 0 }
  protected closed = false
  private listeners = new Set<(status: DeviceStatus) => void>()

  constructor(readonly device: Device) {}

  subscribe(listener: (status: DeviceStatus) => void) {
    this.listeners.add(listener)
    listener(this.status)
    return () => void this.listeners.delete(listener)
  }

  /** Merges `patch` into the status and tells every listener. */
  protected emit(patch: Partial<DeviceStatus>) {
    if (this.closed) return
    this.status = { ...this.status, ...patch }
    for (const listener of [...this.listeners]) listener(this.status)
  }

  /** Replaces the status with a complete new snapshot from the printer. */
  protected replace(status: DeviceStatus) {
    if (this.closed) return
    this.status = status
    for (const listener of [...this.listeners]) listener(this.status)
  }

  close() {
    this.closed = true
    this.listeners.clear()
  }

  abstract upload(file: Blob, name: string, options?: UploadOptions): Promise<string>
  abstract print(name: string): Promise<void>
  abstract pause(): Promise<void>
  abstract resume(): Promise<void>
  abstract cancel(): Promise<void>
  abstract files(): Promise<RemoteFile[]>
}
