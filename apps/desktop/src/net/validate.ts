// Everything the page sends is checked here before the main process acts on it. The page
// is the security boundary: a script that got into it must not be able to reach other
// schemes, smuggle headers, or make the main process hold unbounded memory.
import type { NetFailure, Result } from '@zplane/bridge'
import { failure } from './failure.ts'
import type { Limits } from './wire.ts'

const ok = <T>(value: T): Result<T, never> => ({ ok: true, value })
const blocked = (message: string): Result<never, NetFailure> => ({
  ok: false,
  error: failure('blocked', message),
})

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** An HTTP token, as header names, methods and WebSocket subprotocols must be. */
const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
/** A header value as Node will send it: Latin-1 text without line breaks. */
const headerValue = /^[\t\x20-\x7e\x80-\xff]*$/

/** Ids are chosen by the page. They only need to be unique among its own requests. */
export const parseId = (value: unknown) =>
  typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : undefined

export function parseUrl(value: unknown, schemes: readonly string[]): Result<URL, NetFailure> {
  if (typeof value !== 'string' || value.length > 4096) return blocked('The address is not valid.')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return blocked('The address is not valid.')
  }
  if (!schemes.includes(url.protocol))
    return blocked(`Only ${schemes.map((s) => s.slice(0, -1)).join(' and ')} addresses can be reached.`)
  // Credentials in an address would be sent to whoever answers. Printers take API keys as headers.
  if (url.username || url.password) return blocked('Addresses with a user name or password are not allowed.')
  if (!url.hostname) return blocked('The address has no host.')
  return ok(url)
}

/** Milliseconds, or the default when the page gave none. */
function parseTimeout(value: unknown, fallback: number, max: number): number | undefined {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return Math.min(Math.ceil(value), max)
}

// Headers a browser does not let a page set: they describe the connection, which is the
// main process's business, or carry cookies. Like a browser, they are left out quietly.
const forbidden = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'access-control-request-private-network',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
])

export function parseHeaders(value: unknown): Result<Record<string, string>, NetFailure> {
  if (value === undefined) return ok({})
  if (!isObject(value)) return blocked('Request headers are not valid.')
  const entries = Object.entries(value)
  if (entries.length > 64) return blocked('A request may have at most 64 headers.')
  const headers: Record<string, string> = {}
  let size = 0
  for (const [name, raw] of entries) {
    if (typeof raw !== 'string' || !token.test(name) || !headerValue.test(raw))
      return blocked(`The header ${name.slice(0, 40)} is not valid.`)
    size += name.length + raw.length
    if (size > 32 * 1024) return blocked('Request headers are too long.')
    const lower = name.toLowerCase()
    if (forbidden.has(lower) || lower.startsWith('proxy-') || lower.startsWith('sec-')) continue
    headers[lower] = raw.trim()
  }
  return ok(headers)
}

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

export interface HttpSpec {
  id: string
  url: URL
  method: string
  headers: Record<string, string>
  /** Bytes of body to expect from the page. Undefined when there is none. */
  bodySize?: number
  timeout: number
}

export function parseRequest(value: unknown, limits: Limits): Result<HttpSpec, NetFailure> {
  if (!isObject(value)) return blocked('The request is not valid.')
  const id = parseId(value.id)
  if (!id) return blocked('The request has no valid id.')
  const url = parseUrl(value.url, ['http:', 'https:'])
  if (!url.ok) return url
  const method = value.method === undefined ? 'GET' : value.method
  if (typeof method !== 'string' || !methods.has(method.toUpperCase()))
    return blocked('The request method is not allowed.')
  const headers = parseHeaders(value.headers)
  if (!headers.ok) return headers
  const timeout = parseTimeout(value.timeout, limits.timeout, limits.maxTimeout)
  if (timeout === undefined) return blocked('The timeout is not valid.')
  const bodySize = value.bodySize
  if (bodySize !== undefined) {
    if (typeof bodySize !== 'number' || !Number.isSafeInteger(bodySize) || bodySize < 0)
      return blocked('The body size is not valid.')
    if (bodySize > limits.upload) return blocked('The file is too large to send.')
    if (method.toUpperCase() === 'GET' || method.toUpperCase() === 'HEAD')
      return blocked('A GET or HEAD request cannot have a body.')
  }
  return ok({
    id,
    url: url.value,
    method: method.toUpperCase(),
    headers: headers.value,
    ...(bodySize !== undefined && { bodySize: bodySize as number }),
    timeout,
  })
}

/** Bytes from a body piece or a binary socket message, without copying. */
export function parseBytes(value: unknown, max: number): Buffer | undefined {
  if (value instanceof ArrayBuffer && value.byteLength <= max) return Buffer.from(value)
  if (ArrayBuffer.isView(value) && value.byteLength <= max)
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return undefined
}

export interface SocketSpec {
  url: URL
  protocols: string[]
  timeout: number
}

export function parseSocket(url: unknown, options: unknown, limits: Limits): Result<SocketSpec, NetFailure> {
  const parsed = parseUrl(url, ['ws:', 'wss:'])
  if (!parsed.ok) return parsed
  const o = options === undefined ? {} : options
  if (!isObject(o)) return blocked('The socket options are not valid.')
  const protocols = o.protocols === undefined ? [] : o.protocols
  if (
    !Array.isArray(protocols) ||
    protocols.length > 16 ||
    !protocols.every((p): p is string => typeof p === 'string' && p.length <= 128 && token.test(p)) ||
    new Set(protocols).size !== protocols.length
  )
    return blocked('The socket protocols are not valid.')
  const timeout = parseTimeout(o.timeout, limits.handshake, limits.maxTimeout)
  if (timeout === undefined) return blocked('The timeout is not valid.')
  return ok({ url: parsed.value, protocols, timeout })
}

/** A close code a page may send: normal closure, or one of the application's own. */
export const parseCloseCode = (value: unknown) =>
  value === undefined
    ? undefined
    : typeof value === 'number' &&
        (value === 1000 || (Number.isInteger(value) && value >= 3000 && value <= 4999))
      ? value
      : null

/** A close reason, which the protocol limits to 123 bytes of UTF-8. */
export const parseCloseReason = (value: unknown) =>
  value === undefined
    ? undefined
    : typeof value === 'string' && Buffer.byteLength(value) <= 123
      ? value
      : null
