import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { createServer, type Socket } from 'node:net'
import test, { type TestContext } from 'node:test'
import type { NetApi, NetSocket, NetSocketOptions, SocketEvent } from '@zplane/bridge'
import { NetService } from './service.ts'
import { closedPort, connectPage, listen, shut, startSocketServer } from './testing.ts'
import { defaultLimits } from './wire.ts'

// WebSockets from a page, through the preload's API and the main process's service, to a
// real server. Only Electron's IPC is stood in for.

/** Opens a socket and records its events. */
function open(api: NetApi, url: string, options?: NetSocketOptions) {
  const events: SocketEvent[] = []
  const waiters: { test: (e: SocketEvent) => boolean; resolve: (e: SocketEvent) => void }[] = []
  const socket: NetSocket = api.socket(
    url,
    (event) => {
      events.push(event)
      for (const w of [...waiters])
        if (w.test(event)) {
          waiters.splice(waiters.indexOf(w), 1)
          w.resolve(event)
        }
    },
    options,
  )
  const next = (type: SocketEvent['type'], ms = 5000) =>
    new Promise<SocketEvent>((resolve, reject) => {
      const found = events.find((e) => e.type === type)
      if (found) return resolve(found)
      const timer = setTimeout(() => reject(new Error(`No ${type} event; got ${JSON.stringify(events)}`)), ms)
      waiters.push({
        test: (e) => e.type === type,
        resolve: (e) => {
          clearTimeout(timer)
          resolve(e)
        },
      })
    })
  return { socket, events, next }
}

async function socketServer(t: TestContext) {
  const server = await startSocketServer()
  t.after(() => server.close())
  return server
}

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting')
    await new Promise((r) => setTimeout(r, 10))
  }
}

test('text and binary messages go both ways, in order', async (t) => {
  const server = await socketServer(t)
  const { api } = connectPage(new NetService())
  const arriving = server.next()
  const { socket, events, next } = open(api, server.url, { protocols: ['zplane'] })
  const opened = await next('open')
  assert.deepEqual(opened, { type: 'open', protocol: 'zplane' })
  const remote = await arriving
  for (let i = 0; i < 20; i++) remote.sendText(`{"n":${i}}`)
  remote.sendBinary(new Uint8Array([1, 2, 3, 250]))
  remote.sendText('x'.repeat(200_000))
  await until(() => events.filter((e) => e.type === 'message').length === 22)
  const messages = events.flatMap((e) => (e.type === 'message' ? [e.data] : []))
  assert.deepEqual(
    messages.slice(0, 20),
    Array.from({ length: 20 }, (_, i) => `{"n":${i}}`),
  )
  assert.ok(messages[20] instanceof ArrayBuffer)
  assert.deepEqual([...new Uint8Array(messages[20] as ArrayBuffer)], [1, 2, 3, 250])
  assert.equal((messages[21] as string).length, 200_000)

  socket.send('{"method":"get"}')
  socket.send(new Uint8Array([9, 8, 7]).buffer)
  socket.send('ok')
  await until(() => remote.received.length === 3)
  assert.equal(remote.received[0], '{"method":"get"}')
  assert.deepEqual([...(remote.received[1] as Buffer)], [9, 8, 7])
  assert.equal(remote.received[2], 'ok')

  socket.close(1000, 'done')
  assert.equal(await remote.closed, 1000)
  const closed = await next('close')
  assert.equal(closed.type === 'close' && closed.code, 1000)
  assert.equal(events.at(-1), closed, 'close is the last event')
  assert.ok(!events.some((e) => e.type === 'error'))
})

test('a printer closing the socket is reported, and a dropped connection as a failure', async (t) => {
  const server = await socketServer(t)
  const { api } = connectPage(new NetService())
  let arriving = server.next()
  const first = open(api, server.url)
  await first.next('open')
  ;(await arriving).close(4000)
  const closed = await first.next('close')
  assert.equal(closed.type === 'close' && closed.code, 4000)
  assert.ok(!first.events.some((e) => e.type === 'error'))

  // The K1 drops TCP without a closing handshake after it accepts a print.
  arriving = server.next()
  const second = open(api, server.url)
  await second.next('open')
  await arriving
  for (const s of server.connections) s.sendText('bye')
  await second.next('message')
  await server.close()
  const error = await second.next('error')
  assert.equal(error.type === 'error' && error.failure.code, 'unreachable')
  const dropped = await second.next('close')
  assert.equal(dropped.type === 'close' && dropped.code, 1006)
})

test('a socket that cannot open says why: refused, not found, not a WebSocket, or no answer', async (t) => {
  const { api } = connectPage(new NetService())
  const failureOf = async (url: string, options?: NetSocketOptions) => {
    const { next, events } = open(api, url, options)
    const error = await next('error', 8000)
    await next('close')
    assert.equal(events.length, 2, 'an error, then the close')
    assert.equal(events[1].type === 'close' && events[1].code, 1006)
    return error.type === 'error' ? error.failure : undefined
  }
  assert.equal((await failureOf(`ws://127.0.0.1:${await closedPort()}/`))?.code, 'refused')
  assert.equal((await failureOf('ws://zplane-printer.invalid/'))?.code, 'not-found')

  // An HTTP server that answers the handshake with a page, like a printer's web server.
  const web = createHttpServer((_req, res) => res.end('<p>printer</p>'))
  const webPort = await listen(web)
  t.after(() => shut(web))
  assert.equal((await failureOf(`ws://127.0.0.1:${webPort}/`))?.code, 'protocol')

  // A port that accepts TCP and then says nothing.
  const sockets: Socket[] = []
  const silent = createServer((s) => sockets.push(s))
  silent.listen(0, '127.0.0.1')
  await new Promise((r) => silent.once('listening', r))
  t.after(() => {
    for (const s of sockets) s.destroy()
    silent.close()
  })
  const port = (silent.address() as { port: number }).port
  const started = Date.now()
  assert.equal((await failureOf(`ws://127.0.0.1:${port}/`, { timeout: 300 }))?.code, 'timeout')
  assert.ok(Date.now() - started < 3000)
})

test('only ws and wss addresses open, and bad input is refused', async (t) => {
  const server = await socketServer(t)
  const service = new NetService()
  const { api } = connectPage(service)
  for (const [url, options] of [
    ['http://127.0.0.1/', undefined],
    ['file:///etc/hosts', undefined],
    [server.url.replace('//', '//user:pw@'), undefined],
    [server.url, { protocols: ['bad protocol'] }],
    [server.url, { protocols: ['a', 'a'] }],
    [server.url, { timeout: 'soon' }],
  ] as const) {
    // @ts-expect-error A misbehaving page can send anything.
    const { next } = open(api, url, options)
    const error = await next('error')
    assert.equal(error.type === 'error' && error.failure.code, 'blocked', url)
    await next('close')
  }
  assert.equal(server.connections.length, 0)
  assert.equal(service.count(1).sockets, 0)
})

test('a page has a limited number of sockets', async (t) => {
  const server = await socketServer(t)
  const service = new NetService({ ...defaultLimits, sockets: 2 })
  const { api } = connectPage(service)
  const a = open(api, server.url)
  const b = open(api, server.url)
  await Promise.all([a.next('open'), b.next('open')])
  const c = open(api, server.url)
  const error = await c.next('error')
  assert.equal(error.type === 'error' && error.failure.code, 'blocked')
  a.socket.close()
  await a.next('close')
  const d = open(api, server.url)
  await d.next('open')
})

test('a message larger than the limit closes the socket', async (t) => {
  const server = await socketServer(t)
  const { api } = connectPage(new NetService({ ...defaultLimits, message: 1000 }))
  const arriving = server.next()
  const { next, events } = open(api, server.url)
  await next('open')
  const remote = await arriving
  remote.sendText('small')
  remote.sendBinary(new Uint8Array(5000))
  const error = await next('error')
  assert.equal(error.type === 'error' && error.failure.code, 'too-large')
  await next('close')
  assert.deepEqual(
    events.filter((e) => e.type === 'message').map((e) => e.type === 'message' && e.data),
    ['small'],
  )
})

test('a page that goes away closes its sockets, even ones still opening', async (t) => {
  const server = await socketServer(t)
  // A printer slow to answer the handshake keeps the second socket opening.
  const slow = await startSocketServer({ answerAfter: 400 })
  t.after(() => slow.close())
  const service = new NetService()
  const { api, release } = connectPage(service)
  const arriving = server.next()
  const live = open(api, server.url)
  await live.next('open')
  const remote = await arriving
  const late = slow.next()
  const opening = open(api, slow.url)
  await until(() => slow.handshakes === 1)
  assert.equal(service.count(1).sockets, 2)

  release()
  assert.equal(service.count(1).sockets, 0)
  await remote.closed
  // The page hears at once that the opening socket ended, without an open.
  await opening.next('close', 200)
  assert.deepEqual(
    opening.events.map((e) => e.type),
    ['close'],
  )
  assert.equal(service.count(1).strays, 1)
  // When the printer answers, the socket is closed properly rather than left open.
  await (
    await late
  ).closed
  assert.equal(service.count(1).strays, 0)
})

test('a page closing a socket that is still opening ends it at once', async (t) => {
  const slow = await startSocketServer({ answerAfter: 300 })
  t.after(() => slow.close())
  const service = new NetService()
  const { api } = connectPage(service)
  const late = slow.next()
  const { socket, events, next } = open(api, slow.url)
  await until(() => slow.handshakes === 1)
  socket.close(1000, 'bye')
  const closed = await next('close', 200)
  assert.equal(closed.type === 'close' && closed.code, 1006)
  assert.deepEqual(
    events.map((e) => e.type),
    ['close'],
  )
  await (
    await late
  ).closed
  assert.equal(service.count(1).strays, 0)
})

test('sockets still opening after their page let go of them are capped', async (t) => {
  // A port that accepts TCP and never answers the handshake.
  const sockets: Socket[] = []
  const silent = createServer((s) => {
    sockets.push(s)
    s.resume()
  })
  silent.listen(0, '127.0.0.1')
  await new Promise((r) => silent.once('listening', r))
  t.after(() => {
    for (const s of sockets) s.destroy()
    silent.close()
  })
  const url = `ws://127.0.0.1:${(silent.address() as { port: number }).port}/`
  const service = new NetService({ ...defaultLimits, strays: 1 })
  const { api } = connectPage(service)

  const first = open(api, url, { timeout: 200 })
  const timedOut = await first.next('error')
  assert.equal(timedOut.type === 'error' && timedOut.failure.code, 'timeout')
  await first.next('close')
  assert.equal(service.count(1).strays, 1)

  const second = open(api, url)
  const refused = await second.next('error')
  assert.equal(refused.type === 'error' && refused.failure.code, 'blocked')
  assert.match(refused.type === 'error' ? refused.failure.message : '', /still closing/)

  // Once the attempt fails, the place is free again.
  for (const s of sockets) s.destroy()
  await until(() => service.count(1).strays === 0)
  const third = open(api, url, { timeout: 200 })
  await third.next('close')
})
