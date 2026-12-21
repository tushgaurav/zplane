import type { NetApi, NetFailure, NetResponse, NetSocket, SocketEvent } from '@zplane/bridge'
import { desktop } from '../desktop'
import { urlHost } from './store'
import { ConnectError, type Device } from './types'

// Every request and socket a driver makes goes through this file. On the website that is
// the browser's fetch, XHR and WebSocket, with the browser's rules about mixed content,
// local network access and CORS. In the desktop app the main process makes the connection,
// none of those rules apply, and a failure says what actually went wrong.

/** The desktop app's connections. Undefined on the website. */
const native = (): NetApi | undefined => desktop?.net

/** True when the printer's reply can always be read. A browser can't read a reply that
 * comes without CORS headers, which is how stock Creality firmware answers. */
export const readsEveryReply = () => native() !== undefined

/** Base URL of a device, such as "http://192.168.1.40:7125". */
export function baseUrl(device: Device, port: number, scheme = 'http') {
  return `${scheme}://${urlHost(device.host)}:${device.port ?? port}`
}

/** True when this page is served over HTTPS, so http:// and ws:// addresses count as mixed content. */
export const securePage = () => typeof location !== 'undefined' && location.protocol === 'https:'

export type AddressSpace = 'loopback' | 'local' | 'public'

/** Where a printer address points, as Chrome's Local Network Access sorts it. Any name
 * that isn't a public IP literal is taken as local: people type printer addresses. */
export function addressSpace(host: string): AddressSpace {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h)) return 'loopback'
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    const local =
      a === 10 ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b < 128)
    return local ? 'local' : 'public'
  }
  if (h.includes(':')) return /^f[cd]|^fe[89ab]/.test(h) ? 'local' : 'public'
  return 'local'
}

/** True for addresses Chrome lets an HTTPS page open over ws:// once local network
 * access is allowed: private IP literals and .local names. Other names stay blocked. */
export const plainSocketAllowed = (host: string) => {
  const h = host.toLowerCase()
  return h.endsWith('.local') || /^[\d.]+$/.test(h) || h.includes(':') || addressSpace(h) === 'loopback'
}

type Init = RequestInit & { timeout?: number }

/** Chrome's Local Network Access lets an HTTPS page reach http:// on the local network
 * once the user allows it. Saying where the request goes also covers names like
 * printer.lan, which Chrome can't place before it resolves them. */
function localInit(url: string, init: RequestInit): RequestInit {
  const space = addressSpace(new URL(url).hostname)
  return space === 'public' ? init : ({ ...init, targetAddressSpace: space } as RequestInit)
}

/** Combines a caller's signal with a timeout. */
function withTimeout(signal: AbortSignal | null | undefined, ms: number) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/** Explains a fetch that failed before any response arrived. A TypeError alone can't
 * tell CORS from an unreachable host, so a second opaque request checks whether
 * anything answered at all. */
export async function explainFailure(
  url: string,
  error: unknown,
  signal?: AbortSignal | null,
  opaque = false,
): Promise<Error> {
  if (error instanceof ConnectError) return error
  // A caller's own cancellation stays an AbortError so the UI can ignore it.
  if (signal?.aborted)
    return signal.reason instanceof Error ? signal.reason : new DOMException('Cancelled', 'AbortError')
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return new ConnectError('timeout', 'The printer did not answer in time.')
  // Chrome reports 'denied' on every plain-HTTP page, so only an HTTPS page can trust it.
  if (securePage() && (await networkPermission(new URL(url).hostname)) === 'denied')
    return new ConnectError('blocked', 'The browser blocked access to the local network.')
  // An opaque request never fails for CORS, so it failed on the way: an address with
  // nothing behind it, or a connection that dropped part way.
  if (opaque) {
    if (securePage() && url.startsWith('http:') && !localNetworkSupported())
      return new ConnectError(
        'mixed-content',
        'This browser does not allow an HTTPS page to reach http:// addresses.',
      )
    return new ConnectError('unreachable', 'The printer didn’t answer, or the connection dropped.')
  }
  try {
    await fetch(url, localInit(url, { mode: 'no-cors', signal: AbortSignal.timeout(4000) }))
    return new ConnectError('cors', 'The printer answered but does not allow requests from this page.')
  } catch {
    if (securePage() && url.startsWith('http:') && !localNetworkSupported())
      return new ConnectError(
        'mixed-content',
        'This browser does not allow an HTTPS page to reach http:// addresses.',
      )
    return new ConnectError('unreachable', 'Nothing answered at this address.')
  }
}

/** The page's Local Network Access permission for a host: granted, prompt or denied.
 * Undefined in browsers without it. Chrome 145 split the permission in two and kept
 * the old name as an alias. */
export async function networkPermission(host: string): Promise<PermissionState | undefined> {
  if (typeof navigator === 'undefined' || !navigator.permissions) return undefined
  const names =
    addressSpace(host) === 'loopback'
      ? ['loopback-network', 'local-network-access']
      : ['local-network', 'local-network-access']
  for (const name of names) {
    try {
      return (await navigator.permissions.query({ name } as unknown as PermissionDescriptor)).state
    } catch {
      // This browser doesn't know that permission name.
    }
  }
  return undefined
}

/** The Chromium major version, or 0 in other engines. */
export function chromium() {
  if (typeof navigator === 'undefined') return 0
  const brands = (
    navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }
  ).userAgentData?.brands
  const brand = brands?.find((b) => b.brand === 'Chromium')
  if (brand) return Number(brand.version) || 0
  return Number(navigator.userAgent.match(/(?:Chrome|Chromium)\/(\d+)/)?.[1] ?? 0)
}

/** Chrome 142 and newer let HTTPS pages reach the local network after a permission prompt. */
export function localNetworkSupported() {
  return typeof Request !== 'undefined' && 'targetAddressSpace' in Request.prototype
}

/** fetch with a timeout, Local Network Access and failures turned into ConnectErrors. */
export async function request(url: string, init: Init = {}) {
  const { timeout = 8000, ...rest } = init
  const net = native()
  if (net) return nativeFetch(net, url, { ...rest, timeout })
  const signal = withTimeout(rest.signal, timeout)
  let response: Response
  try {
    response = await fetch(url, localInit(url, { ...rest, signal }))
  } catch (error) {
    throw await explainFailure(url, error, rest.signal, rest.mode === 'no-cors')
  }
  return response
}

/** request() that expects a JSON body and a 2xx status. */
export async function requestJson<T>(url: string, init: Init = {}): Promise<T> {
  const response = await request(url, init)
  const body = await response.text()
  if (!response.ok) {
    let message = body.slice(0, 200)
    try {
      const parsed = JSON.parse(body)
      message = parsed?.error?.message ?? parsed?.error ?? parsed?.message ?? message
    } catch {
      // Not JSON. Keep the text.
    }
    // Moonraker answers 503 while Klipper isn't connected to it.
    const reason =
      response.status === 401 || response.status === 403
        ? 'refused'
        : response.status === 503 || response.status === 409
          ? 'busy'
          : 'protocol'
    throw new ConnectError(
      reason,
      `${response.status} ${response.statusText}${message ? ': ' + message : ''}`,
    )
  }
  try {
    return JSON.parse(body) as T
  } catch {
    throw new ConnectError('protocol', 'The printer sent a response that is not JSON.')
  }
}

/** Uploads multipart form data with XHR, which unlike fetch reports upload progress. */
export function uploadForm(
  url: string,
  form: FormData,
  options: {
    headers?: Record<string, string>
    signal?: AbortSignal
    onProgress?: (f: number) => void
    timeout?: number
  } = {},
): Promise<string> {
  const net = native()
  if (net) return nativeUpload(net, url, form, options)
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.timeout = options.timeout ?? 10 * 60_000
    for (const [k, v] of Object.entries(options.headers ?? {})) xhr.setRequestHeader(k, v)
    if (options.onProgress) {
      const report = options.onProgress
      xhr.upload.onprogress = (e) => e.lengthComputable && report(e.loaded / e.total)
    }
    const abort = () => xhr.abort()
    options.signal?.addEventListener('abort', abort)
    const done = () => options.signal?.removeEventListener('abort', abort)
    xhr.onload = () => {
      done()
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.responseText)
      else reject(uploadRefused(xhr.status, xhr.statusText, xhr.responseText))
    }
    xhr.onerror = () => {
      done()
      void explainFailure(url, new TypeError('upload failed'), options.signal).then(reject)
    }
    xhr.ontimeout = () => {
      done()
      reject(new ConnectError('timeout', 'The upload took too long.'))
    }
    xhr.onabort = () => {
      done()
      reject(new DOMException('The upload was cancelled.', 'AbortError'))
    }
    xhr.send(form)
  })
}

/** Says why an upload was refused, the same way on either transport. */
function uploadRefused(status: number, statusText: string, text: string) {
  const reason = status === 401 || status === 403 ? 'refused' : status === 409 ? 'busy' : 'protocol'
  return new ConnectError(reason, `Upload failed: ${status} ${statusText} ${text.slice(0, 200)}`.trim())
}

// --- The desktop app ---

const abortError = (signal: AbortSignal) =>
  signal.reason instanceof Error ? signal.reason : new DOMException('Cancelled', 'AbortError')

/** A failure from the desktop app's main process, as the drivers report it. */
export function nativeError(failure: NetFailure, url: string): ConnectError {
  const address = new URL(url)
  const host = address.hostname.replace(/^\[|\]$/g, '')
  const port =
    Number(address.port) || (address.protocol === 'https:' || address.protocol === 'wss:' ? 443 : 80)
  switch (failure.code) {
    case 'timeout':
      return new ConnectError('timeout', failure.message)
    case 'refused':
      return new ConnectError('port-closed', `${host} refused the connection on port ${port}.`)
    case 'not-found':
      return new ConnectError('not-found', `No device called ${host} was found on the network.`)
    case 'no-route':
      return new ConnectError('no-route', failure.message)
    case 'unreachable':
    case 'aborted':
      return new ConnectError('unreachable', failure.message)
    case 'protocol':
    case 'too-large':
    case 'blocked':
      return new ConnectError('protocol', failure.message)
  }
}

/** FormData as a multipart body, the way a browser encodes it. The files stay Blobs, so a
 * large G-code file is never read into memory here. */
export function formBody(form: FormData): { body: Blob; type: string } {
  const random = crypto.getRandomValues(new Uint8Array(12))
  const boundary = '----ZplaneFormBoundary' + [...random].map((b) => b.toString(16).padStart(2, '0')).join('')
  // As the HTML standard says: line breaks in names and text values become CRLF, then
  // names and file names escape quotes and line breaks.
  const lines = (text: string) => text.replace(/\r\n|\r|\n/g, '\r\n')
  const quote = (text: string) => text.replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22')
  const parts: BlobPart[] = []
  for (const [name, value] of form) {
    const disposition = `--${boundary}\r\nContent-Disposition: form-data; name="${quote(lines(name))}"`
    if (typeof value === 'string') parts.push(`${disposition}\r\n\r\n${lines(value)}\r\n`)
    else
      parts.push(
        `${disposition}; filename="${quote(value.name)}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n`,
        value,
        '\r\n',
      )
  }
  parts.push(`--${boundary}--\r\n`)
  return { body: new Blob(parts), type: `multipart/form-data; boundary=${boundary}` }
}

/** A request body in a form the desktop app can send, with the type fetch would give it. */
function nativeBody(body: BodyInit | null | undefined): {
  body?: string | ArrayBuffer | Blob
  type?: string
} {
  if (body === undefined || body === null) return {}
  if (typeof body === 'string' || body instanceof Blob || body instanceof ArrayBuffer) return { body }
  if (ArrayBuffer.isView(body)) return { body: new Blob([body as ArrayBufferView<ArrayBuffer>]) }
  if (body instanceof FormData) return formBody(body)
  if (body instanceof URLSearchParams)
    return { body: body.toString(), type: 'application/x-www-form-urlencoded;charset=UTF-8' }
  throw new TypeError('This kind of request body is not supported.')
}

function nativeResponse(value: NetResponse, method = 'GET') {
  const { status, statusText, headers, body } = value
  if (status < 200 || status > 599)
    throw new ConnectError('protocol', `The printer answered with status ${status}.`)
  const empty = method.toUpperCase() === 'HEAD' || status === 204 || status === 205 || status === 304
  try {
    return new Response(empty ? null : body, { status, statusText, headers })
  } catch {
    return new Response(empty ? null : body, { status })
  }
}

type NativeInit = Omit<RequestInit, 'body'> & {
  body?: BodyInit | null
  timeout: number
  onProgress?: (fraction: number) => void
}

/** A request made by the desktop app's main process, answered as a Response like fetch. */
async function nativeFetch(net: NetApi, url: string, init: NativeInit): Promise<Response> {
  const { signal, timeout, onProgress } = init
  if (signal?.aborted) throw abortError(signal)
  const { body, type } = nativeBody(init.body)
  const headers = Object.fromEntries(new Headers(init.headers))
  if (type && !headers['content-type']) headers['content-type'] = type
  const id = crypto.randomUUID()
  const abort = () => net.abort(id)
  signal?.addEventListener('abort', abort)
  try {
    const result = await net.fetch(
      { id, url, method: init.method, headers, body, timeout },
      onProgress && { onProgress: ({ sent, total }) => onProgress(total ? sent / total : 1) },
    )
    if (signal?.aborted) throw abortError(signal)
    if (!result.ok) throw nativeError(result.error, url)
    return nativeResponse(result.value, init.method)
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

async function nativeUpload(
  net: NetApi,
  url: string,
  form: FormData,
  options: Parameters<typeof uploadForm>[2] = {},
) {
  const response = await nativeFetch(net, url, {
    method: 'POST',
    body: form,
    headers: options.headers,
    signal: options.signal,
    timeout: options.timeout ?? 10 * 60_000,
    onProgress: options.onProgress,
  })
  const text = await response.text()
  if (response.ok) return text
  throw uploadRefused(response.status, response.statusText, text)
}

/** What the drivers use of a WebSocket. The browser's WebSocket is one. */
export interface PrinterSocket {
  readonly readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  send(data: string): void
  close(): void
}

const socketFailures = new WeakMap<Event, ConnectError>()

/** Why a socket closed without opening, when the transport could tell. The desktop app
 * can. A browser says nothing, so a driver has to find out another way. */
export const closeFailure = (event: Event) => socketFailures.get(event)

/** Opens a WebSocket to a printer. Throws, as `new WebSocket` does, when the browser
 * refuses the address outright. */
export function openSocket(url: string): PrinterSocket {
  const net = native()
  return net ? new NativeSocket(net, url) : new WebSocket(url)
}

/** A WebSocket made by the desktop app's main process, with the browser's readyState values. */
class NativeSocket implements PrinterSocket {
  readyState = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  private link: NetSocket
  private failure?: ConnectError

  constructor(
    net: NetApi,
    private url: string,
  ) {
    this.link = net.socket(url, (event) => this.receive(event))
  }

  private receive(event: SocketEvent) {
    if (event.type === 'open') {
      this.readyState = 1
      this.onopen?.(new Event('open'))
    } else if (event.type === 'message') this.onmessage?.(new MessageEvent('message', { data: event.data }))
    else if (event.type === 'error') this.failure = nativeError(event.failure, this.url)
    else {
      this.readyState = 3
      const { code, reason, wasClean } = event
      const closed = new CloseEvent('close', { code, reason, wasClean })
      if (this.failure) socketFailures.set(closed, this.failure)
      this.onclose?.(closed)
    }
  }

  send(data: string) {
    if (this.readyState === 0) throw new DOMException('The connection is still opening.', 'InvalidStateError')
    if (this.readyState === 1) this.link.send(data)
  }

  close() {
    if (this.readyState >= 2) return
    this.readyState = 2
    this.link.close()
  }
}
