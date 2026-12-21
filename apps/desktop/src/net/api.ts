// The NetApi the page sees, built on IPC. It runs in the sandboxed preload script, so it may
// use web APIs and nothing from Node.
//
// The page's AbortSignal and callbacks cannot travel to the main process: a request is
// stopped by its id, and progress is reported here as each body piece is taken.
import {
  netChannels,
  type NetApi,
  type NetFailure,
  type NetProgress,
  type NetResponse,
  type Result,
  type SocketEvent,
} from '@zplane/bridge'
import { chunkSize, type WireRequest } from './wire.ts'

/** The part of ipcRenderer this needs, so tests can stand in for it. */
export interface Ipc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown
}

type Reply = Result<NetResponse, NetFailure>

const blocked = (message: string): Reply => ({ ok: false, error: { code: 'blocked', message } })

/** Bytes as an ArrayBuffer of their own. IPC delivers binary data as a Uint8Array that may
 * be a view into a larger buffer. */
function exact(data: unknown): ArrayBuffer | undefined {
  if (data instanceof ArrayBuffer) return data
  if (ArrayBuffer.isView(data))
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  return undefined
}

function toBlob(body: unknown): Blob | undefined {
  if (body === undefined || body === null) return undefined
  if (body instanceof Blob) return body
  if (typeof body === 'string' || body instanceof ArrayBuffer || ArrayBuffer.isView(body))
    return new Blob([body as BlobPart])
  throw new TypeError('A request body must be a string, an ArrayBuffer or a Blob.')
}

/** The Content-Type fetch would send for this body when the page gave none. */
function withType(headers: Record<string, string> | undefined, body: unknown) {
  const given = headers && typeof headers === 'object' ? headers : {}
  if (Object.keys(given).some((name) => name.toLowerCase() === 'content-type')) return given
  const type = typeof body === 'string' ? 'text/plain;charset=UTF-8' : body instanceof Blob ? body.type : ''
  return type ? { ...given, 'content-type': type } : given
}

export function createNetApi(ipc: Ipc): NetApi {
  const invoke = async (channel: string, ...args: unknown[]) => ipc.invoke(channel, ...args)

  /** Sends a body piece by piece, reading the next while the last goes out. */
  async function pump(id: string, body: Blob, onProgress?: (progress: NetProgress) => void) {
    const total = body.size
    const read = (at: number) => {
      const next = body.slice(at, Math.min(total, at + chunkSize)).arrayBuffer()
      next.catch(() => {})
      return next
    }
    let sent = 0
    try {
      let next = read(0)
      while (sent < total) {
        const chunk = await next
        if (!chunk.byteLength) throw new Error('The body ended early.')
        const end = sent + chunk.byteLength
        if (end < total) next = read(end)
        if (!(await invoke(netChannels.body, id, chunk))) return
        sent = end
        try {
          onProgress?.({ sent, total })
        } catch {
          // A mistake in the page's progress display must not stop the upload.
        }
      }
    } catch {
      // The body could not be read, or the main process stopped answering. The request
      // ends as aborted rather than waiting for its timeout.
      ipc.send(netChannels.abort, id)
    }
  }

  const sockets = new Map<string, (event: SocketEvent) => void>()
  let listening = false
  const listen = () => {
    if (listening) return
    listening = true
    ipc.on(netChannels.socketEvent, (_event, id, event) => {
      const listener = typeof id === 'string' ? sockets.get(id) : undefined
      if (!listener || !event || typeof event !== 'object') return
      const e = event as SocketEvent
      if (e.type === 'close') sockets.delete(id as string)
      if (e.type === 'message' && typeof e.data !== 'string') {
        const data = exact(e.data)
        if (data) listener({ type: 'message', data })
      } else listener(e)
    })
  }

  return {
    async fetch(request, options = {}) {
      if (!request || typeof request !== 'object') return blocked('The request is not valid.')
      let body: Blob | undefined
      try {
        body = toBlob(request.body)
      } catch (error) {
        return blocked((error as Error).message)
      }
      const wire: WireRequest = {
        id: request.id,
        url: request.url,
        method: request.method,
        headers: withType(request.headers, request.body),
        timeout: request.timeout,
        ...(body && { bodySize: body.size }),
      }
      const reply = invoke(netChannels.fetch, wire)
      if (body?.size) void pump(request.id, body, options.onProgress)
      try {
        return (await reply) as Reply
      } catch (error) {
        // The main process refused the message itself, for example from a page that isn't Zplane's.
        return blocked(error instanceof Error ? error.message : String(error))
      }
    },
    abort(id) {
      ipc.send(netChannels.abort, id)
    },
    socket(url, listener, options) {
      listen()
      const id = crypto.randomUUID()
      sockets.set(id, listener)
      ipc.send(netChannels.socketOpen, id, url, {
        protocols: options?.protocols,
        timeout: options?.timeout,
      })
      return {
        send: (data) => ipc.send(netChannels.socketSend, id, data),
        close: (code, reason) => ipc.send(netChannels.socketClose, id, code, reason),
      }
    },
  }
}
