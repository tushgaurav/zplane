// Printer connections made by the main process.
//
// A page served over a secure origin cannot reach a printer on plain http:// or ws://,
// and a printer's web server rarely allows another origin. The main process has neither
// limit, so the desktop app sends printer requests through here.

export interface NetRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: ArrayBuffer | string
  /** Milliseconds before the request is given up. */
  timeout?: number
}

export interface NetResponse {
  status: number
  statusText: string
  headers: Record<string, string>
  body: ArrayBuffer
}

export type NetFailureCode = 'timeout' | 'unreachable' | 'aborted' | 'blocked'

export type SocketEvent =
  | { type: 'open' }
  | { type: 'message'; data: string | ArrayBuffer }
  | { type: 'close'; code: number; reason: string }
  | { type: 'error'; message: string }

export interface NetSocket {
  send(data: string | ArrayBuffer): void
  close(code?: number, reason?: string): void
}

export interface NetApi {
  /** One HTTP request. Rejects with an Error whose `name` is a NetFailureCode. */
  fetch(request: NetRequest, signal?: AbortSignal): Promise<NetResponse>
  /** Opens a WebSocket. Events arrive in order through `listener`. */
  socket(url: string, listener: (event: SocketEvent) => void, protocols?: string[]): NetSocket
}

export const netChannels = {
  fetch: 'net:fetch',
  abort: 'net:abort',
  socketOpen: 'net:socket-open',
  socketSend: 'net:socket-send',
  socketClose: 'net:socket-close',
  socketEvent: 'net:socket-event',
} as const
