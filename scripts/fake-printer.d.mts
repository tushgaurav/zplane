// Types for fake-printer.mjs, so TypeScript tests can start the simulator in-process.

/** Klipper's print_stats.state. The K1 side derives its numeric state codes from it. */
export type FakePrintState = 'standby' | 'printing' | 'paused' | 'complete' | 'cancelled' | 'error'

export type FakeFile = {
  data: Buffer
  /** Unix seconds. */
  modified: number
}

/** The simulated machine. Read it freely; change it through `setState`. */
export type FakePrinterState = {
  printState: FakePrintState
  /** A command still running. The K1 reports state 0 meanwhile, Moonraker the previous state. */
  transition: 'pausing' | 'resuming' | 'cancelling' | null
  /** A finished print whose K1 state has gone from 2 back to 0. */
  settled: boolean
  /** Path inside the gcodes folder, such as "cube.gcode". Empty after boot. */
  file: string
  /** 0 to 1, by file position. */
  progress: number
  /** Simulated seconds spent printing, excluding pauses. */
  printDuration: number
  /** Simulated seconds since the print started. */
  totalDuration: number
  /** Simulated seconds the current print takes: file bytes / 500, at least 20. */
  duration: number
  /** Unix seconds. */
  startTime: number
  printId: string
  layer: number
  totalLayers: number
  /** Filament for the whole print, in mm. */
  filament: number
  /** The K1's withSelfTest: 0 none, 1 to 99 while calibrating, 100 done. */
  selfTest: number
  nozzle: number
  nozzleTarget: number
  bed: number
  bedTarget: number
  chamber: number
  /** The K1's err object. A non-zero errcode stops K1 prints from starting. */
  error: { errcode: number; key: number }
  /** print_stats.message, and Klipper's state message when it isn't ready. */
  message: string
  klippyState: 'ready' | 'startup' | 'shutdown' | 'error'
  /** OctoPrint's serial link to the printer. False makes OctoPrint report Offline and answer
   * 409 on /api/printer, as when nobody selected Connect. */
  octoprintConnected: boolean
  hostname: string
  model: string
  modelVersion: string
  mac: string
  light: number
  modelFan: number
  auxiliaryFan: number
  caseFan: number
  feedrate: number
  position: [number, number, number]
  homed: boolean
  /** Keyed by path inside the gcodes folder. Moonraker can add sub-folders; the K1 lists only the top. */
  files: Map<string, FakeFile>
}

export type FakePrinterOptions = {
  /** Default 127.0.0.1. */
  host?: string
  /** Port for the K1's HTTP and WebSocket. Default 0 picks a free one. */
  k1Port?: number
  /** Default 0 picks a free one. */
  moonrakerPort?: number
  /** Default 0 picks a free one. */
  octoprintPort?: number
  /** Simulated time runs this many times faster: printing, heating and command delays. Default 1. */
  speed?: number
  /** Moonraker sends no CORS headers and refuses preflights, like an empty cors_domains.
   * OctoPrint sends none either, like its CORS setting left off. */
  strictCors?: boolean
  /** Moonraker answers 401 to requests without this X-Api-Key. */
  apiKey?: string
  /** The API key OctoPrint accepts, besides keys handed out through Request Key. Default "zplane-test-key". */
  octoprintKey?: string
  /** How OctoPrint's Application Keys plugin answers a key request: allow or deny it after
   * `octoprintApproveMs`, wait for `octoprint.decide` or the approval page, or "off" when the
   * plugin is missing. Default "approve". */
  octoprintAppKeys?: 'approve' | 'deny' | 'wait' | 'off'
  /** Real milliseconds before an automatic answer to a key request. Default 1000. */
  octoprintApproveMs?: number
  /** How often the simulation advances and the K1 pushes deltas. Default 1000. */
  tickMs?: number
  /** How often the K1 sends {"ModeCode":"heart_beat"}. Default 5000. */
  heartbeatMs?: number
  /** The K1 stops pushing deltas to a client silent this long. Default 180000. */
  quietAfterMs?: number
  /** Files already on the printer, by name inside the gcodes folder. */
  files?: Record<string, string | Uint8Array>
  /** Receives one line per request, command and state change. Silent by default. */
  log?: (line: string) => void
}

export type FakePrinter = {
  /** Stock Creality K1 Max: HTTP and the status WebSocket on one port. */
  k1: { port: number; url: string; ws: string }
  /** Moonraker HTTP API. */
  moonraker: { port: number; url: string }
  /** OctoPrint REST API and the Application Keys plugin. */
  octoprint: {
    port: number
    url: string
    /** The configured API key. */
    key: string
    /** Answers every open key request. Returns how many there were. */
    decide(allow: boolean): number
  }
  state: FakePrinterState
  /** Merges `patch` into the state and pushes the change to K1 clients. */
  setState(patch: Partial<FakePrinterState>): void
  close(): Promise<void>
}

export function startFakePrinter(options?: FakePrinterOptions): Promise<FakePrinter>
