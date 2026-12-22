// Shared shapes for printers reached over the local network. Each firmware has its
// own driver that turns these calls into that firmware's protocol.

/** The firmware protocol a network printer speaks. */
export type DeviceKind = 'creality' | 'moonraker'

/** A network printer saved in this browser. */
export type Device = {
  id: string
  /** The user's label, such as "K1 Max in the garage". */
  name: string
  kind: DeviceKind
  /** IP address or host name without a scheme or port, such as "192.168.1.40". */
  host: string
  /** Overrides the driver's default port. */
  port?: number
  /** Moonraker or OctoPrint API key, when the printer requires one. */
  apiKey?: string
  /** Model the printer reported when it was added, such as "K1 Max". */
  model?: string
  /** Zplane printer profile used for this machine, such as "Creality K1". */
  profile?: string
  added: number
}

export type DeviceState =
  'connecting' | 'idle' | 'printing' | 'paused' | 'finished' | 'cancelled' | 'error' | 'busy' | 'offline'

export type Temperature = { actual: number; target: number }

/** A snapshot of a printer. Fields the firmware doesn't report stay undefined. */
export type DeviceStatus = {
  state: DeviceState
  /** Firmware message or error text worth showing as is. */
  message?: string
  /** Why the printer is `offline`, when the driver could tell. */
  reason?: ConnectReason
  /** With state `error`: the last print failed, and the printer takes a new one.
   * Unset, the printer has a fault that must be cleared before it prints again. */
  failed?: boolean
  nozzle?: Temperature
  bed?: Temperature
  chamber?: Temperature
  /** File being printed, or the last one printed. */
  file?: string
  /** Print progress from 0 to 1. */
  progress?: number
  /** Seconds printed so far. */
  elapsed?: number
  /** Seconds left, as the printer estimates it. */
  remaining?: number
  layer?: number
  layers?: number
  model?: string
  firmware?: string
  hostname?: string
  /** Time of the last message from the printer, in ms since the epoch. */
  updated: number
}

export type RemoteFile = {
  name: string
  /** Bytes. */
  size?: number
  /** ms since the epoch. */
  modified?: number
}

export type UploadOptions = {
  signal?: AbortSignal
  /** Fraction from 0 to 1, when the transport can measure it. */
  onProgress?: (fraction: number) => void
}

/** Why a printer could not be reached. The UI explains each case differently. */
export type ConnectReason =
  /** An HTTPS page asked for an http:// or ws:// address and the browser refused. */
  | 'mixed-content'
  /** The browser blocked local network access, or the user denied the permission prompt. */
  | 'blocked'
  /** The printer answered without CORS headers for this origin. */
  | 'cors'
  /** Nothing answered at that address and port. */
  | 'unreachable'
  | 'timeout'
  // The desktop app can tell why a connection failed, where a browser can't:
  /** The address answered, but nothing accepts connections on the port. */
  | 'port-closed'
  /** The host name is not known on the network. */
  | 'not-found'
  /** This computer has no route to the address, which on a Mac is also what happens while
   * Zplane isn't allowed on the local network. */
  | 'no-route'
  /** The printer answered with something this driver doesn't understand. */
  | 'protocol'
  /** The printer refused a request, for example a missing API key. */
  | 'refused'
  /** The printer is busy, for example already printing. */
  | 'busy'

export class ConnectError extends Error {
  constructor(
    readonly reason: ConnectReason,
    message: string,
  ) {
    super(message)
    this.name = 'ConnectError'
  }
}

/** A live link to one printer. Create one with `connect` from `./index`. */
export interface DeviceClient {
  readonly device: Device
  /** The latest snapshot. Starts as `connecting`. */
  readonly status: DeviceStatus
  /** Calls `listener` on every change. Returns a function that removes it. */
  subscribe(listener: (status: DeviceStatus) => void): () => void
  /** Copies a G-code file to the printer's storage. Resolves with the name the printer
   * stored it under, which can differ from `name` when the firmware limits characters. */
  upload(file: Blob, name: string, options?: UploadOptions): Promise<string>
  /** Starts printing a file already on the printer. */
  print(name: string): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  cancel(): Promise<void>
  /** Acknowledges a printer fault, for firmware that lets a fault be cleared remotely. */
  clearError?(): Promise<void>
  /** G-code files stored on the printer, newest first. */
  files(): Promise<RemoteFile[]>
  /** Closes sockets and timers. The client can't be used afterwards. */
  close(): void
}
