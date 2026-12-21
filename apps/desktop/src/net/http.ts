import http from 'node:http'
import https from 'node:https'
import type { NetFailure, NetResponse, Result } from '@zplane/bridge'
import { failure, failureOf } from './failure.ts'
import type { HttpSpec } from './validate.ts'
import type { Limits } from './wire.ts'

// Node's own HTTP client rather than Electron's net module: it has no cookie jar, no proxy
// and no cache, reports how much of a body has gone out, and says why a connection failed.

// Connections stay open between requests, as in a browser, so polling a printer every few
// seconds does not connect each time. Six per printer is a browser's limit too. An idle
// connection closes after five seconds.
const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 6, timeout: 5000 }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 6, timeout: 5000 }),
}

/** What a reply's status line may hold, as a browser's Response accepts it. */
const statusText = /^[\t\x20-\x7e\x80-\xff]{0,200}$/

/** One request to a printer. The body, if any, arrives through `write` in pieces. */
export class HttpCall {
  readonly done: Promise<Result<NetResponse, NetFailure>>
  private resolve!: (result: Result<NetResponse, NetFailure>) => void
  private request?: http.ClientRequest
  private settled = false
  private responded = false
  private sent = 0
  private writes = new Set<(accepted: boolean) => void>()
  private deadline: ReturnType<typeof setTimeout>
  private stall?: ReturnType<typeof setTimeout>

  constructor(
    private spec: HttpSpec,
    private limits: Limits,
  ) {
    this.done = new Promise((resolve) => (this.resolve = resolve))
    this.deadline = setTimeout(
      () => this.fail(failure('timeout', 'The printer did not answer in time.')),
      spec.timeout,
    )
    this.start(false)
  }

  private start(retry: boolean) {
    const { url, method, headers, bodySize } = this.spec
    const outgoing: Record<string, string> = { accept: '*/*', ...headers }
    // A browser sends Content-Length: 0 with an empty POST. Some servers want it.
    if (bodySize !== undefined) outgoing['content-length'] = String(bodySize)
    else if (method === 'POST' || method === 'PUT' || method === 'PATCH') outgoing['content-length'] = '0'
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method,
      headers: outgoing,
      // An upload gets a connection of its own: a kept-alive one the printer has quietly
      // closed would fail it part way, and its pieces are gone by then, so it can't be sent again.
      agent: bodySize ? false : agents[url.protocol as 'http:' | 'https:'],
    })
    this.request = request
    request.on('response', (response) => this.receive(response))
    request.on('error', (error) => {
      // Once a reply has begun, it decides the outcome: a server may answer and close
      // before the rest of an upload went out.
      if (this.settled || this.responded) return
      // A printer may close an idle connection just as it is reused. Node's advice is to try
      // once more on a fresh one, which is safe for a request without a body.
      const code = (error as Error & { code?: string }).code
      if (!retry && !bodySize && request.reusedSocket && code === 'ECONNRESET') return this.start(true)
      // A server that refuses an upload before reading it, such as one that is too large,
      // answers and resets the connection. The reset usually destroys the answer with it.
      if (this.sent && (code === 'EPIPE' || code === 'ECONNRESET'))
        return this.fail(
          failure('unreachable', 'The printer closed the connection during the upload.', error.message),
        )
      this.fail(failureOf(error))
    })
    if (!bodySize) request.end()
  }

  /** Sends the next piece of the body. Resolves true once the network has taken it, false
   * when the request is over and wants no more. */
  write(chunk: Buffer): Promise<boolean> {
    const size = this.spec.bodySize ?? 0
    const request = this.request
    if (this.settled || !request || this.sent >= size) return Promise.resolve(false)
    if (this.sent + chunk.length > size) {
      this.fail(failure('blocked', 'The body is longer than the request said.'))
      return Promise.resolve(false)
    }
    this.sent += chunk.length
    const last = this.sent === size
    return new Promise((resolve) => {
      this.writes.add(resolve)
      const taken = (error?: Error | null) => {
        this.writes.delete(resolve)
        if (!error && !this.settled) this.watchStall(last)
        resolve(!error && !this.settled)
      }
      if (last) request.end(chunk, () => taken())
      else request.write(chunk, taken)
    })
  }

  /** A printer that stops taking an upload part way, for example when its Wi-Fi drops, would
   * otherwise hold it until the whole time allowed runs out. The timer starts once the first
   * piece has gone out, so a slow connection is the deadline's business, not this one's. */
  private watchStall(finished: boolean) {
    clearTimeout(this.stall)
    if (!finished)
      this.stall = setTimeout(
        () => this.fail(failure('timeout', 'The printer stopped taking the upload.')),
        this.limits.stall,
      )
  }

  abort(reason = failure('aborted', 'The request was stopped.')) {
    this.fail(reason)
  }

  private receive(response: http.IncomingMessage) {
    this.responded = true
    const limit = this.limits.response
    const tooLarge = () => {
      response.destroy()
      this.fail(failure('too-large', 'The printer’s reply was larger than Zplane accepts.'))
    }
    if (Number(response.headers['content-length']) > limit) return tooLarge()
    const chunks: Buffer[] = []
    let size = 0
    response.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) tooLarge()
      else chunks.push(chunk)
    })
    response.on('error', () => {})
    response.on('close', () => {
      if (!response.complete)
        return this.fail(
          failure('unreachable', 'The connection to the printer dropped before its reply was complete.'),
        )
      const body = new Uint8Array(size)
      let at = 0
      for (const chunk of chunks) {
        body.set(chunk, at)
        at += chunk.length
      }
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(response.headers)) {
        if (name === 'set-cookie' || value === undefined) continue
        headers[name] = Array.isArray(value) ? value.join(', ') : value
      }
      const text = response.statusMessage ?? ''
      this.finish({
        ok: true,
        value: {
          status: response.statusCode ?? 0,
          statusText: statusText.test(text) ? text : '',
          headers,
          body: body.buffer,
        },
      })
    })
  }

  private fail(reason: NetFailure) {
    if (this.settled) return
    this.request?.destroy()
    this.finish({ ok: false, error: reason })
  }

  private finish(result: Result<NetResponse, NetFailure>) {
    if (this.settled) return
    this.settled = true
    clearTimeout(this.deadline)
    clearTimeout(this.stall)
    // A reply can come before the whole body went out, such as a refusal. Stop sending it.
    if (result.ok && this.request && !this.request.writableFinished) this.request.destroy()
    for (const resolve of this.writes) resolve(false)
    this.writes.clear()
    this.resolve(result)
  }
}
