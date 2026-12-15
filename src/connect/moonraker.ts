import { BaseClient } from './base'
import { ConnectError, type Device } from './types'

// Placeholder until the driver lands. Reports the printer as unreachable.
export class MoonrakerClient extends BaseClient {
  constructor(device: Device) {
    super(device)
    queueMicrotask(() =>
      this.emit({ state: 'offline', reason: 'protocol', message: 'Driver not ready yet.' }),
    )
  }
  private fail(): Promise<never> {
    return Promise.reject(new ConnectError('protocol', 'Driver not ready yet.'))
  }
  upload() {
    return this.fail()
  }
  print() {
    return this.fail()
  }
  pause() {
    return this.fail()
  }
  resume() {
    return this.fail()
  }
  cancel() {
    return this.fail()
  }
  files() {
    return this.fail()
  }
}
