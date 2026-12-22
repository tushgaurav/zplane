import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net'
import test, { type TestContext } from 'node:test'
import type { NetProgress } from '@zplane/bridge'
import { NetService } from './service.ts'
import { closedPort, connectPage, listen, shut } from './testing.ts'
import { defaultLimits } from './wire.ts'

// HTTP requests from a page, through the preload's API and the main process's service, to a
// real server. Only Electron's IPC is stood in for.

type Handler = (req: IncomingMessage, res: ServerResponse, body: Buffer) => void

async function server(t: TestContext, handler: Handler) {
  let requests = 0
  const s = createServer((req, res) => {
    requests++
    // Replies that don't wait for the body, so it's read only where a handler needs it.
    if (req.headers['x-early']) return handler(req, res, Buffer.alloc(0))
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => handler(req, res, Buffer.concat(chunks)))
  })
  const port = await listen(s)
  t.after(() => shut(s))
  return { url: `http://127.0.0.1:${port}`, requests: () => requests }
}

const text = (body: ArrayBuffer) => new TextDecoder().decode(body)
let ids = 0
const id = () => 'r' + ++ids

test('a request returns the status, headers and body the server sent', async (t) => {
  const { url } = await server(t, (req, res) => {
    res.setHeader('set-cookie', 'session=1')
    res.writeHead(200, 'Fine', { 'content-type': 'application/json', 'x-printer': 'K1' })
    res.end(JSON.stringify({ method: req.method, path: req.url }))
  })
  const { api } = connectPage(new NetService())
  const result = await api.fetch({ id: id(), url: url + '/printer/info?x=1' })
  assert.ok(result.ok)
  assert.equal(result.value.status, 200)
  assert.equal(result.value.statusText, 'Fine')
  assert.equal(result.value.headers['x-printer'], 'K1')
  assert.equal(result.value.headers['set-cookie'], undefined, 'cookies never reach the page')
  assert.deepEqual(JSON.parse(text(result.value.body)), { method: 'GET', path: '/printer/info?x=1' })
})

test('an error status is a reply, not a failure', async (t) => {
  const { url } = await server(t, (_req, res) => res.writeHead(401, 'Unauthorized').end('{"error":"key"}'))
  const result = await connectPage(new NetService()).api.fetch({ id: id(), url, method: 'POST' })
  assert.ok(result.ok)
  assert.equal(result.value.status, 401)
  assert.equal(text(result.value.body), '{"error":"key"}')
})

test('no cookies, stored credentials or connection headers are sent, and redirects are not followed', async (t) => {
  const { url } = await server(t, (req, res) => {
    if (req.url === '/moved') return res.writeHead(302, { location: '/elsewhere' }).end()
    res.end(JSON.stringify(req.headers))
  })
  const { api } = connectPage(new NetService())
  const result = await api.fetch({
    id: id(),
    url,
    headers: { 'X-Api-Key': 'secret', Cookie: 'a=1', Host: 'evil', Origin: 'zplane://app', 'Sec-Thing': '1' },
  })
  assert.ok(result.ok)
  const sent = JSON.parse(text(result.value.body))
  assert.equal(sent['x-api-key'], 'secret')
  assert.equal(sent.cookie, undefined)
  assert.equal(sent.origin, undefined)
  assert.equal(sent['sec-thing'], undefined)
  assert.equal(sent.host, new URL(url).host)
  assert.equal(sent.authorization, undefined)
  const moved = await api.fetch({ id: id(), url: url + '/moved' })
  assert.ok(moved.ok)
  assert.equal(moved.value.status, 302)
})

test('a request with no answer in time fails as a timeout', async (t) => {
  const { url } = await server(t, () => {})
  const service = new NetService()
  const { api } = connectPage(service)
  const started = Date.now()
  const result = await api.fetch({ id: id(), url, timeout: 300 })
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.error.code, 'timeout')
  assert.ok(Date.now() - started < 2000)
  assert.equal(service.count(1).requests, 0)
})

test('the page can stop a request, and only its own', async (t) => {
  const { url } = await server(t, () => {})
  const service = new NetService()
  const { api } = connectPage(service, 1)
  const other = connectPage(service, 2)
  const pending = api.fetch({ id: 'same', url })
  const theirs = other.api.fetch({ id: 'same', url, timeout: 400 })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(service.count(1).requests, 1)
  api.abort('same')
  const result = await pending
  assert.equal(!result.ok && result.error.code, 'aborted')
  assert.equal(service.count(1).requests, 0)
  // The other page's request with the same id runs on until its own timeout.
  const result2 = await theirs
  assert.equal(!result2.ok && result2.error.code, 'timeout')
})

test('a port with nothing listening fails as refused, and a name nobody knows as not found', async () => {
  const { api } = connectPage(new NetService())
  const refused = await api.fetch({ id: id(), url: `http://127.0.0.1:${await closedPort()}/` })
  assert.equal(!refused.ok && refused.error.code, 'refused')
  assert.match((!refused.ok && refused.error.detail) || '', /ECONNREFUSED/)
  const unknown = await api.fetch({ id: id(), url: 'http://zplane-printer.invalid/', timeout: 8000 })
  assert.equal(!unknown.ok && unknown.error.code, 'not-found')
})

test('a large upload goes out in pieces and reports its progress', async (t) => {
  const { url } = await server(t, (req, res, body) => {
    res.end(
      JSON.stringify({
        size: body.length,
        sha: createHash('sha256').update(body).digest('hex'),
        type: req.headers['content-type'],
        length: req.headers['content-length'],
      }),
    )
  })
  const data = randomBytes(24 * 1024 * 1024 + 123)
  const progress: NetProgress[] = []
  const { api } = connectPage(new NetService())
  const result = await api.fetch(
    {
      id: id(),
      url,
      method: 'POST',
      body: new Blob([data], { type: 'application/octet-stream' }),
      timeout: 60_000,
    },
    { onProgress: (p) => progress.push(p) },
  )
  assert.ok(result.ok)
  const echo = JSON.parse(text(result.value.body))
  assert.equal(echo.size, data.length)
  assert.equal(echo.sha, createHash('sha256').update(data).digest('hex'))
  assert.equal(echo.type, 'application/octet-stream')
  assert.equal(echo.length, String(data.length))
  assert.ok(progress.length >= 24, 'one report per piece')
  assert.ok(progress.every((p, i) => p.total === data.length && (i === 0 || p.sent > progress[i - 1].sent)))
  assert.equal(progress.at(-1)?.sent, data.length)
})

test('a string body is sent as UTF-8 text', async (t) => {
  const { url } = await server(t, (req, res, body) =>
    res.end(JSON.stringify({ type: req.headers['content-type'], body: body.toString('utf8') })),
  )
  const result = await connectPage(new NetService()).api.fetch({
    id: id(),
    url,
    method: 'POST',
    body: 'G28 ; home – all axes',
  })
  assert.ok(result.ok)
  assert.deepEqual(JSON.parse(text(result.value.body)), {
    type: 'text/plain;charset=UTF-8',
    body: 'G28 ; home – all axes',
  })
})

test('a refusal before the upload finishes is the reply, and the rest is not sent', async (t) => {
  // A server that answers as soon as it has the headers and keeps reading what follows.
  const sockets: Socket[] = []
  const s = createNetServer((socket) => {
    sockets.push(socket)
    socket.once('data', () => socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 4\r\n\r\nnope'))
    socket.resume()
  })
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    s.close()
  })
  const progress: NetProgress[] = []
  const size = 256 * 1024 * 1024
  const result = await connectPage(new NetService()).api.fetch(
    {
      id: id(),
      url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/`,
      method: 'POST',
      body: new Blob([new Uint8Array(size)]),
      timeout: 20_000,
    },
    { onProgress: (p) => progress.push(p) },
  )
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(result.value.status, 401)
  assert.equal(text(result.value.body), 'nope')
  assert.ok((progress.at(-1)?.sent ?? 0) < size, 'the rest of the body was not sent')
})

test('a server that refuses an upload and drops the connection fails it plainly', async (t) => {
  const { url } = await server(t, (_req, res) => res.writeHead(413, { connection: 'close' }).end('too big'))
  const result = await connectPage(new NetService()).api.fetch({
    id: id(),
    url,
    method: 'POST',
    headers: { 'x-early': '1' },
    body: new Blob([new Uint8Array(64 * 1024 * 1024)]),
    timeout: 20_000,
  })
  // Which comes first, the reply or the reset, is up to the operating system.
  if (result.ok) assert.equal(result.value.status, 413)
  else {
    assert.equal(result.error.code, 'unreachable')
    assert.equal(result.error.message, 'The printer closed the connection during the upload.')
  }
})

test('an upload the server stops taking fails as a timeout', async (t) => {
  // The server never reads, so once the socket buffers fill nothing more goes out.
  const { url } = await server(t, () => {})
  const service = new NetService({ ...defaultLimits, stall: 500 })
  const result = await connectPage(service).api.fetch({
    id: id(),
    url,
    method: 'POST',
    headers: { 'x-early': '1' },
    body: new Blob([new Uint8Array(64 * 1024 * 1024)]),
    timeout: 30_000,
  })
  assert.equal(!result.ok && result.error.code, 'timeout')
  assert.equal(!result.ok && result.error.message, 'The printer stopped taking the upload.')
})

test('a reply larger than the limit fails as too large', async (t) => {
  const { url } = await server(t, (req, res) => {
    // One reply says how long it is, the other streams without saying.
    if (req.url === '/declared') res.writeHead(200, { 'content-length': 4096 })
    res.end(Buffer.alloc(4096))
  })
  const { api } = connectPage(new NetService({ ...defaultLimits, response: 1024 }))
  for (const path of ['/declared', '/streamed']) {
    const result = await api.fetch({ id: id(), url: url + path })
    assert.equal(!result.ok && result.error.code, 'too-large', path)
  }
})

test('other schemes and malformed requests are refused before anything is sent', async (t) => {
  const { url, requests } = await server(t, (_req, res) => res.end('ok'))
  const { api } = connectPage(new NetService())
  const bad: unknown[] = [
    { id: id(), url: 'file:///etc/passwd' },
    { id: id(), url: 'ftp://127.0.0.1/' },
    { id: id(), url: 'javascript:alert(1)' },
    { id: id(), url: url.replace('http', 'ws') },
    { id: id(), url: url.replace('//', '//user:pass@') },
    { id: id(), url: 'not an address' },
    { id: id(), url, method: 'CONNECT' },
    { id: id(), url, headers: { 'x-a': 'one\r\nx-b: two' } },
    { id: id(), url, headers: { 'bad name': 'x' } },
    { id: id(), url, body: 'x' },
    { id: id(), url, timeout: -1 },
    { id: id(), url, timeout: '5' },
    { id: '../../x', url },
    { id: 7, url },
    { id: id(), url: 42 },
    'GET ' + url,
  ]
  for (const request of bad) {
    // @ts-expect-error A misbehaving page can send anything.
    const result = await api.fetch(request)
    assert.equal(!result.ok && result.error.code, 'blocked', JSON.stringify(request))
  }
  assert.equal(requests(), 0)
})

test('a page has a limited number of requests in flight', async (t) => {
  const { url } = await server(t, () => {})
  const service = new NetService({ ...defaultLimits, requests: 2 })
  const { api, release } = connectPage(service)
  const held = [api.fetch({ id: 'a', url }), api.fetch({ id: 'b', url })]
  const third = await api.fetch({ id: 'c', url })
  assert.equal(!third.ok && third.error.code, 'blocked')
  const reused = await api.fetch({ id: 'a', url })
  assert.equal(!reused.ok && reused.error.code, 'blocked', 'an id in use is refused')
  release()
  for (const result of await Promise.all(held)) assert.equal(!result.ok && result.error.code, 'aborted')
})

test('a page that goes away stops its requests, uploads included', async (t) => {
  // The server reads nothing, so the upload is still going out when the page leaves.
  const { url } = await server(t, () => {})
  const service = new NetService()
  const { api, release } = connectPage(service)
  const progress: NetProgress[] = []
  const upload = api.fetch(
    {
      id: id(),
      url,
      method: 'POST',
      headers: { 'x-early': '1' },
      body: new Blob([new Uint8Array(64 * 1024 * 1024)]),
      timeout: 60_000,
    },
    { onProgress: (p) => progress.push(p) },
  )
  const poll = api.fetch({ id: id(), url })
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(service.count(1).requests, 2)
  release()
  assert.equal(service.count(1).requests, 0)
  for (const result of await Promise.all([upload, poll]))
    assert.equal(!result.ok && result.error.code, 'aborted')
  const sent = progress.at(-1)?.sent ?? 0
  assert.ok(sent < 64 * 1024 * 1024)
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(progress.at(-1)?.sent ?? 0, sent, 'nothing more is sent')
})
