// What travels between the preload script and the main process for printer connections.
// The page hands the preload a NetRequest with its body. The body stays in the renderer and
// follows the request in pieces, each answered once the network has taken it, so a large
// upload never sits whole in one message and its progress is the network's own.

export interface WireRequest {
  id: string
  url: string
  method?: string
  headers?: Record<string, string>
  /** Bytes of body that follow on netChannels.body. Undefined when there is no body. */
  bodySize?: number
  timeout?: number
}

/** Size of each body piece. Small enough to keep a few in memory, large enough that a
 * 100 MB upload takes only a hundred round trips. */
export const chunkSize = 1 << 20

/** How much the main process holds and allows. A page could be made to misbehave, so
 * every size and count that arrives from it has a ceiling. */
export interface Limits {
  /** Requests one page may have in flight. */
  requests: number
  /** Sockets one page may have open. */
  sockets: number
  /** Sockets, across all pages, that ended while still opening and wait for the printer
   * to answer before they can close. Each goes within minutes; the cap keeps a page that
   * opens and drops sockets in a loop from piling them up. */
  strays: number
  /** Largest reply body. Printer replies are short JSON or text. */
  response: number
  /** Largest request body. */
  upload: number
  /** Largest body piece accepted in one message. */
  chunk: number
  /** Largest WebSocket message passed either way. */
  message: number
  /** Most data a socket may have waiting to go out. */
  buffered: number
  /** Request timeout when the page gives none, and the most it may ask for. */
  timeout: number
  maxTimeout: number
  /** Time allowed for a WebSocket to open when the page gives none. */
  handshake: number
  /** An upload whose last piece has not gone out in this long has stalled. */
  stall: number
}

const MiB = 1 << 20

export const defaultLimits: Limits = {
  // Together these bound what replies can hold in memory at once: 256 MiB.
  requests: 32,
  sockets: 16,
  strays: 128,
  response: 8 * MiB,
  upload: 4096 * MiB,
  chunk: 4 * MiB,
  message: 16 * MiB,
  buffered: 64 * MiB,
  timeout: 30_000,
  maxTimeout: 3_600_000,
  handshake: 10_000,
  stall: 60_000,
}
