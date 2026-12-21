import { CrealityClient } from './creality'
import { MoonrakerClient } from './moonraker'
import type { Device, DeviceClient, DeviceKind } from './types'

export * from './types'

/** What the Add Printer form offers for each protocol. */
export const deviceKinds: Record<
  DeviceKind,
  { label: string; description: string; port: number; profile?: string }
> = {
  creality: {
    label: 'Creality K1 Series',
    description: 'K1, K1C and K1 Max on stock Creality firmware.',
    port: 9999,
    profile: 'Creality K1',
  },
  moonraker: {
    label: 'Klipper (Moonraker)',
    description: 'A rooted K1 or any Klipper printer with Moonraker, Fluidd or Mainsail.',
    port: 7125,
  },
}

/** Opens a live link to a printer. Close it when it is no longer shown. */
export function connect(device: Device): DeviceClient {
  return device.kind === 'creality' ? new CrealityClient(device) : new MoonrakerClient(device)
}
