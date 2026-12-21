import type { NetFailure, SocketEvent } from '@zplane/bridge'
import { failure, probe } from './failure.ts'
import type { SocketSpec } from './validate.ts'
import type { Limits } from './wire.ts'

export interface SocketHooks {
  /** The page has had the socket's last event. */
  ended(): void
  /** A socket that ended while it was still opening has now opened or failed, so its
   * connection is closed or closing. */
  settled(): void
}

/** One WebSocket to a printer, made with the WebSocket in Electron's Node. It passes the
 * socket's events on in order and always ends with exactly one 'close'. */
export class SocketLink {
  private ws?: WebSocket
  private opened = false
  /** The page or the main process closed it, so its end needs no explaining. */
  private stopping = false
  private ended = false
  /** It ended for the page while still opening, and waits for the printer to answer. */
  private abandoned = false
  private settled = false
  /** A reason decided here before the socket closed, such as a timeout. */
  private reason?: NetFailure
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private spec: SocketSpec,
    private emit: (event: SocketEvent) => void,
    private limits: Limits,
    private hooks: SocketHooks,
  ) {
    // Node has had a WebSocket since version 22, but the app must not crash on a build without one.
    const Socket = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (typeof Socket !== 'function') {
      queueMicrotask(() =>
        this.finish(failure('blocked', 'This version of Zplane cannot open printer connections.')),
      )
      return
    }
    let ws: WebSocket
    try {
      ws = new Socket(spec.url.href, spec.protocols)
    } catch (error) {
      queueMicrotask(() => this.finish(failure('blocked', 'The address is not valid.', String(error))))
      return
    }
    this.ws = ws
    ws.binaryType = 'arraybuffer'
    this.timer = setTimeout(() => {
      this.reason = failure('timeout', 'The printer did not answer in time.')
      this.end()
    }, spec.timeout)
    ws.onopen = () => {
      clearTimeout(this.timer)
      if (this.ended) {
        // Abandoned while opening: close it now that a close reaches the printer.
        this.settle()
        return ws.close()
      }
      this.opened = true
      this.emit({ type: 'open', protocol: ws.protocol })
    }
    ws.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      if (this.ended || this.stopping) return
      const data = event.data
      const size = typeof data === 'string' ? data.length : data.byteLength
      if (size > limits.message) {
        this.reason = failure('too-large', 'The printer sent a message larger than Zplane accepts.')
        return this.end()
      }
      this.emit({ type: 'message', data })
    }
    // A close event always follows an error, and that is where the failure is explained.
    ws.onerror = () => {}
    ws.onclose = (event) => {
      this.settle()
      this.closed(event.code, event.reason, event.wasClean)
    }
  }

  /** True while the socket has ended for the page but its attempt to open is still going. */
  get stray() {
    return this.abandoned && !this.settled
  }

  private settle() {
    if (!this.abandoned || this.settled) return
    this.settled = true
    this.hooks.settled()
  }

  send(data: string | Uint8Array<ArrayBuffer>) {
    const ws = this.ws
    if (!ws || !this.opened || this.ended || this.stopping || ws.readyState !== ws.OPEN) return
    const size = typeof data === 'string' ? data.length : data.byteLength
    if (ws.bufferedAmount + size > this.limits.buffered) {
      this.reason = failure('too-large', 'More data is waiting to go to the printer than Zplane allows.')
      return this.end()
    }
    ws.send(data)
  }

  /** Closes the socket at the page's request. */
  close(code?: number, reason?: string) {
    if (this.stopping || this.ended) return
    this.stopping = true
    this.end(code, reason)
  }

  private end(code?: number, reason?: string) {
    clearTimeout(this.timer)
    const ws = this.ws
    if (!ws) return this.finish(this.reason)
    if (ws.readyState === ws.CONNECTING) {
      // Closing Node's WebSocket while it opens stops nothing: if the printer answers later,
      // the connection stays open for good, with nobody reading it. So the page hears now
      // that the socket ended, and the socket itself is closed once it opens (see onopen),
      // or goes away when the attempt fails.
      this.abandoned = true
      return this.finish(this.reason)
    }
    try {
      ws.close(code, reason)
    } catch {
      ws.close()
    }
    // A server that never answers the closing handshake would keep the socket, and its
    // place among the page's sockets, forever. Give it a few seconds.
    this.timer = setTimeout(() => this.finish(this.reason), 5000)
  }

  private closed(code: number, reason: string, wasClean: boolean) {
    clearTimeout(this.timer)
    if (this.ended) return
    if (this.reason || this.stopping) return this.finish(this.reason, code, reason, wasClean)
    if (this.opened)
      return this.finish(
        wasClean ? undefined : failure('unreachable', 'The connection to the printer dropped.'),
        code,
        reason,
        wasClean,
      )
    // It never opened, and the WebSocket won't say why. Asking the port directly tells a
    // printer that is off from one that answers but not with a WebSocket.
    const { hostname, port, protocol } = this.spec.url
    void probe(hostname, Number(port) || (protocol === 'wss:' ? 443 : 80), 3000).then((found) =>
      this.finish(
        found ?? failure('protocol', 'The printer answered but did not open a WebSocket.'),
        code,
        reason,
        wasClean,
      ),
    )
  }

  private finish(why?: NetFailure, code = 1006, reason = '', wasClean = false) {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.timer)
    if (why) this.emit({ type: 'error', failure: why })
    this.emit({ type: 'close', code, reason, wasClean })
    this.hooks.ended()
  }
}
