import { urlHost } from './store'
import { ConnectError, type Device } from './types'

/** Base URL of a device, such as "http://192.168.1.40:7125". */
export function baseUrl(device: Device, port: number, scheme = 'http') {
  return `${scheme}://${urlHost(device.host)}:${device.port ?? port}`
}

/** True when this page is served over HTTPS, so http:// and ws:// addresses count as mixed content. */
export const securePage = () => typeof location !== 'undefined' && location.protocol === 'https:'

/** True for loopback, private and link-local IP literals and .local names. */
export function localHost(host: string) {
  const h = host.toLowerCase()
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    )
  }
  return h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h)
}

type Init = RequestInit & { timeout?: number }

/** Chrome's Local Network Access lets an HTTPS page reach http:// on the local network
 * once the user allows it, but only when the request says where it is going. */
function localInit(url: string, init: RequestInit): RequestInit {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  if (!localHost(host)) return init
  const space = host === 'localhost' || host === '127.0.0.1' || host === '::1' ? 'loopback' : 'local'
  return { ...init, targetAddressSpace: space } as RequestInit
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
): Promise<Error> {
  if (error instanceof ConnectError) return error
  // A caller's own cancellation stays an AbortError so the UI can ignore it.
  if (signal?.aborted)
    return signal.reason instanceof Error ? signal.reason : new DOMException('Cancelled', 'AbortError')
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return new ConnectError('timeout', 'The printer did not answer in time.')
  if (securePage() && url.startsWith('http:') && !(await localNetworkAllowed()))
    return new ConnectError('blocked', 'The browser blocked access to the local network.')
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

/** False when the person denied Local Network Access for this site. */
async function localNetworkAllowed() {
  for (const name of ['local-network-access', 'local-network']) {
    try {
      const status = await navigator.permissions.query({ name } as unknown as PermissionDescriptor)
      return status.state !== 'denied'
    } catch {
      // This browser doesn't know that permission name.
    }
  }
  return true
}

/** Chrome 142 and newer let HTTPS pages reach the local network after a permission prompt. */
export function localNetworkSupported() {
  return typeof Request !== 'undefined' && 'targetAddressSpace' in Request.prototype
}

/** fetch with a timeout, Local Network Access and failures turned into ConnectErrors. */
export async function request(url: string, init: Init = {}) {
  const { timeout = 8000, ...rest } = init
  const signal = withTimeout(rest.signal, timeout)
  let response: Response
  try {
    response = await fetch(url, localInit(url, { ...rest, signal }))
  } catch (error) {
    throw await explainFailure(url, error, rest.signal)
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
    const reason = response.status === 401 || response.status === 403 ? 'refused' : 'protocol'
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
      else {
        const reason =
          xhr.status === 401 || xhr.status === 403 ? 'refused' : xhr.status === 409 ? 'busy' : 'protocol'
        reject(
          new ConnectError(
            reason,
            `Upload failed: ${xhr.status} ${xhr.statusText} ${xhr.responseText.slice(0, 200)}`.trim(),
          ),
        )
      }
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
