import { connect } from 'node:net'
import type { NetFailure, NetFailureCode } from '@zplane/bridge'

export const failure = (code: NetFailureCode, message: string, detail?: string): NetFailure => ({
  code,
  message,
  ...(detail && { detail }),
})

// The system's error codes, sorted by what the user can do about them. A Mac that has not
// allowed Zplane on the local network fails a connection with EHOSTUNREACH, so that code
// stays apart from a printer that is simply off (EHOSTDOWN, or no answer at all).
const systemCodes: Record<string, [NetFailureCode, string]> = {
  ECONNREFUSED: ['refused', 'The address answered, but nothing accepts connections on that port.'],
  ENOTFOUND: ['not-found', 'That name is not known on this network.'],
  EAI_AGAIN: ['not-found', 'That name could not be looked up.'],
  EAI_FAIL: ['not-found', 'That name could not be looked up.'],
  EAI_NONAME: ['not-found', 'That name is not known on this network.'],
  EHOSTUNREACH: ['no-route', 'This computer has no route to that address.'],
  ENETUNREACH: ['no-route', 'This computer has no route to that network.'],
  EADDRNOTAVAIL: ['no-route', 'This computer has no route to that address.'],
  ENETDOWN: ['no-route', 'This computer is not connected to a network.'],
  EHOSTDOWN: ['unreachable', 'Nothing answered at that address.'],
  ETIMEDOUT: ['timeout', 'Nothing answered in time.'],
  ECONNRESET: ['unreachable', 'The connection dropped.'],
  ECONNABORTED: ['unreachable', 'The connection dropped.'],
  EPIPE: ['unreachable', 'The connection dropped.'],
}

/** Turns an error from Node's network modules into a failure the page can act on. */
export function failureOf(error: unknown): NetFailure {
  const e = error instanceof Error ? (error as Error & { code?: unknown }) : undefined
  const code = typeof e?.code === 'string' ? e.code : ''
  const detail = e?.message || String(error)
  const known = systemCodes[code]
  if (known) return failure(known[0], known[1], detail)
  if (code.startsWith('HPE_')) return failure('protocol', 'The reply was not valid HTTP.', detail)
  if (code.startsWith('ERR_TLS_') || code.startsWith('CERT_') || /certificate|SSL|TLS/i.test(detail))
    return failure('unreachable', 'The secure connection could not be verified.', detail)
  if (detail === 'socket hang up') return failure('unreachable', 'The connection dropped.', detail)
  return failure('unreachable', 'The connection failed.', detail)
}

/** Opens and closes a plain TCP connection to learn why a connection failed. A WebSocket,
 * like a browser's, reports no reason of its own. Undefined when the port accepts. */
export function probe(host: string, port: number, ms: number): Promise<NetFailure | undefined> {
  return new Promise((resolve) => {
    const socket = connect({ host: host.replace(/^\[|\]$/g, ''), port })
    const done = (result: NetFailure | undefined) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const timer = setTimeout(() => done(failure('timeout', 'Nothing answered in time.')), ms)
    socket.once('connect', () => done(undefined))
    socket.once('error', (error) => done(failureOf(error)))
  })
}
