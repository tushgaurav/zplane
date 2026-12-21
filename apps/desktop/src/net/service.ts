import type { NetFailure, NetResponse, Result, SocketEvent } from '@zplane/bridge'
import { failure } from './failure.ts'
import { HttpCall } from './http.ts'
import { SocketLink } from './socket.ts'
import {
  parseBytes,
  parseCloseCode,
  parseCloseReason,
  parseId,
  parseRequest,
  parseSocket,
} from './validate.ts'
import { defaultLimits, type Limits } from './wire.ts'

/** The page a message came from. Everything it opens is kept under its id, so it can all be
 * closed at once when the page goes away. */
export interface PageLink {
  readonly id: number
  /** Delivers an event for one of the page's sockets. */
  emit(socket: string, event: SocketEvent): void
}

interface Owned {
  requests: Map<string, HttpCall>
  sockets: Map<string, SocketLink>
}

const refuse = (message: string): Result<never, NetFailure> => ({
  ok: false,
  error: failure('blocked', message),
})

/** The main process's side of printer connections, without Electron, so it can be tested
 * against real servers in plain Node. `registerNet` connects it to the page. */
export class NetService {
  private pages = new Map<number, Owned>()
  /** Sockets that ended for their page while still opening. See SocketLink.end. */
  private strays = new Set<SocketLink>()

  constructor(private limits: Limits = defaultLimits) {}

  private owned(page: number) {
    let owned = this.pages.get(page)
    if (!owned) {
      owned = { requests: new Map(), sockets: new Map() }
      this.pages.set(page, owned)
    }
    return owned
  }

  /** Starts a request and resolves when it ends. Its body follows through `body`. */
  async fetch(page: PageLink, request: unknown): Promise<Result<NetResponse, NetFailure>> {
    const spec = parseRequest(request, this.limits)
    if (!spec.ok) return spec
    const { requests } = this.owned(page.id)
    const id = spec.value.id
    if (requests.has(id)) return refuse('Another request is using this id.')
    if (requests.size >= this.limits.requests) return refuse('Too many requests at once.')
    // Registered before anything is awaited: the body's first piece is the next message.
    const call = new HttpCall(spec.value, this.limits)
    requests.set(id, call)
    const result = await call.done
    if (requests.get(id) === call) requests.delete(id)
    return result
  }

  /** The next piece of a request's body. False tells the page to stop sending. */
  body(page: PageLink, id: unknown, chunk: unknown): Promise<boolean> {
    const key = parseId(id)
    const call = key && this.pages.get(page.id)?.requests.get(key)
    if (!call) return Promise.resolve(false)
    const bytes = parseBytes(chunk, this.limits.chunk)
    if (!bytes) {
      call.abort(failure('blocked', 'A piece of the body is not valid.'))
      return Promise.resolve(false)
    }
    return call.write(bytes)
  }

  abort(page: PageLink, id: unknown) {
    const key = parseId(id)
    if (key) this.pages.get(page.id)?.requests.get(key)?.abort()
  }

  open(page: PageLink, id: unknown, url: unknown, options: unknown) {
    const key = parseId(id)
    if (!key) return
    const { sockets } = this.owned(page.id)
    // The page's listener for this id belongs to the socket already open.
    if (sockets.has(key)) return
    const emit = (event: SocketEvent) => page.emit(key, event)
    const refused = (message: string) => {
      emit({ type: 'error', failure: failure('blocked', message) })
      emit({ type: 'close', code: 1006, reason: '', wasClean: false })
    }
    if (sockets.size >= this.limits.sockets) return refused('Too many printer connections are open.')
    if (this.strays.size >= this.limits.strays)
      return refused('Too many printer connections are still closing. Try again in a few minutes.')
    const spec = parseSocket(url, options, this.limits)
    if (!spec.ok) return refused(spec.error.message)
    const link: SocketLink = new SocketLink(spec.value, emit, this.limits, {
      ended: () => {
        if (sockets.get(key) === link) sockets.delete(key)
        if (link.stray) this.strays.add(link)
      },
      settled: () => this.strays.delete(link),
    })
    sockets.set(key, link)
  }

  send(page: PageLink, id: unknown, data: unknown) {
    const key = parseId(id)
    const link = key && this.pages.get(page.id)?.sockets.get(key)
    if (!link) return
    if (typeof data === 'string') {
      if (data.length <= this.limits.message) link.send(data)
      return
    }
    const bytes = parseBytes(data, this.limits.message)
    if (bytes) link.send(new Uint8Array(bytes))
  }

  close(page: PageLink, id: unknown, code: unknown, reason: unknown) {
    const key = parseId(id)
    const link = key && this.pages.get(page.id)?.sockets.get(key)
    if (!link) return
    const c = parseCloseCode(code)
    const r = parseCloseReason(reason)
    // An invalid code or reason still closes the socket, just without them.
    if (c === null || r === null) link.close()
    else link.close(c, r)
  }

  /** Ends everything a page opened. Called when it reloads, navigates away or closes, so
   * nothing outlives it or keeps a printer's connection busy. */
  release(page: number) {
    const owned = this.pages.get(page)
    if (!owned) return
    this.pages.delete(page)
    for (const call of owned.requests.values()) call.abort(failure('aborted', 'The page was closed.'))
    for (const link of owned.sockets.values()) link.close()
  }

  /** Requests in flight and sockets open for a page, and sockets still opening after
   * their page let go of them. */
  count(page: number) {
    const owned = this.pages.get(page)
    return {
      requests: owned?.requests.size ?? 0,
      sockets: owned?.sockets.size ?? 0,
      strays: this.strays.size,
    }
  }
}
