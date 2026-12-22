// Printer connections made by the main process.
//
// A page served over a secure origin cannot reach a printer on plain http:// or ws://,
// and a printer's web server rarely allows another origin. The main process has neither
// limit, so the desktop app sends printer requests through here. It sends no cookies or
// stored credentials, follows no redirects and reaches only http(s) and ws(s) addresses.

import type { Failure, Result } from './result.ts'

export interface NetRequest {
  /** Chosen by the page, so `abort` can stop the request. Unique among the page's requests in flight. */
  id: string
  /** An http: or https: address. */
  url: string
  /** GET unless given. */
  method?: string
  /** Headers a browser would not let a page set, such as Cookie or Host, are left out. */
  headers?: Record<string, string>
  /** Sent in pieces as the network takes them, so a Blob of any size is never copied whole.
   * Without a Content-Type header, a string is sent as text/plain and a Blob as its own type. */
  body?: ArrayBuffer | string | Blob
  /** Milliseconds from the start until the whole reply has arrived. Default 30 seconds. */
  timeout?: number
}

export interface NetResponse {
  status: number
  statusText: string
  /** Lowercase names. Set-Cookie is left out. */
  headers: Record<string, string>
  body: ArrayBuffer
}

export type NetFailureCode =
  /** Nothing answered in the time allowed. */
  | 'timeout'
  /** The address answered, but nothing accepts connections on that port. */
  | 'refused'
  /** The host name is not known on this network. */
  | 'not-found'
  /** This computer has no route to the address. On a Mac it is also how a connection fails
   * while Zplane is not allowed to reach the local network. */
  | 'no-route'
  /** The connection failed or dropped for another reason. `detail` says which. */
  | 'unreachable'
  /** The other side answered with something that is not valid HTTP, or refused to open a WebSocket. */
  | 'protocol'
  /** The reply was larger than the desktop app accepts. */
  | 'too-large'
  /** The page stopped the request, or went away. */
  | 'aborted'
  /** Refused before anything was sent: an address that is not http(s) or ws(s), or a malformed request. */
  | 'blocked'

/** `detail` holds the system's own words, such as "connect ECONNREFUSED 192.168.1.40:7125". */
export type NetFailure = Failure<NetFailureCode>

export interface NetProgress {
  /** Bytes of the body handed to the network so far. */
  sent: number
  total: number
}

export interface NetFetchOptions {
  /** Called as the body goes out, after each piece the network has taken. */
  onProgress?: (progress: NetProgress) => void
}

export interface NetSocketOptions {
  protocols?: string[]
  /** Milliseconds allowed for the connection to open. Default 10 seconds. */
  timeout?: number
}

export type SocketEvent =
  | { type: 'open'; protocol: string }
  | { type: 'message'; data: string | ArrayBuffer }
  /** Why the socket failed. A 'close' event always follows. */
  | { type: 'error'; failure: NetFailure }
  /** Always the last event. */
  | { type: 'close'; code: number; reason: string; wasClean: boolean }

export interface NetSocket {
  /** Ignored unless the socket is open. */
  send(data: string | ArrayBuffer): void
  close(code?: number, reason?: string): void
}

export interface NetApi {
  /** One HTTP request. Resolves however it ends: with any status the server sent, or with a
   * failure the page can tell apart. Requests and sockets end when the page that made them
   * reloads, navigates or closes. */
  fetch(request: NetRequest, options?: NetFetchOptions): Promise<Result<NetResponse, NetFailure>>
  /** Stops a request. Its `fetch` resolves with code 'aborted'. */
  abort(id: string): void
  /** Opens a WebSocket. Events arrive in order through `listener`. */
  socket(url: string, listener: (event: SocketEvent) => void, options?: NetSocketOptions): NetSocket
}

export const netChannels = {
  fetch: 'net:fetch',
  /** The next piece of a request body. Answers once the network has taken it. */
  body: 'net:body',
  abort: 'net:abort',
  socketOpen: 'net:socket-open',
  socketSend: 'net:socket-send',
  socketClose: 'net:socket-close',
  socketEvent: 'net:socket-event',
} as const
