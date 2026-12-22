// Test helpers: a page wired to a NetService through a stand-in for Electron's IPC, and a
// small WebSocket server that can send text and binary frames.
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { netChannels } from '@zplane/bridge'
import { createNetApi, type Ipc } from './api.ts'
import type { NetService, PageLink } from './service.ts'

/** A page as the preload script sees it. Every message is cloned on the way, as IPC does,
 * and replies arrive later, in order. */
export function connectPage(service: NetService, id = 1) {
  const listeners = new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>()
  const deliver = (channel: string, args: unknown[]) => {
    const copy = structuredClone(args)
    setImmediate(() => {
      for (const listener of listeners.get(channel) ?? []) listener({}, ...copy)
    })
  }
  const page: PageLink = { id, emit: (socket, event) => deliver(netChannels.socketEvent, [socket, event]) }
  const ipc: Ipc = {
    async invoke(channel, ...raw) {
      const args = structuredClone(raw)
      if (channel === netChannels.fetch) return structuredClone(await service.fetch(page, args[0]))
      if (channel === netChannels.body) return service.body(page, args[0], args[1])
      throw new Error('No handler for ' + channel)
    },
    send(channel, ...raw) {
      const args = structuredClone(raw)
      if (channel === netChannels.abort) service.abort(page, args[0])
      else if (channel === netChannels.socketOpen) service.open(page, args[0], args[1], args[2])
      else if (channel === netChannels.socketSend) service.send(page, args[0], args[1])
      else if (channel === netChannels.socketClose) service.close(page, args[0], args[1], args[2])
    },
    on(channel, listener) {
      listeners.set(channel, [...(listeners.get(channel) ?? []), listener])
    },
  }
  return { api: createNetApi(ipc), page, release: () => service.release(id) }
}

export function listen(server: Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  )
}

export function shut(server: Server) {
  return new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}

/** A port nothing listens on. */
export async function closedPort() {
  const server = createServer()
  const port = await listen(server)
  await shut(server)
  return port
}

export interface ServerSocket {
  sendText(text: string): void
  sendBinary(data: Uint8Array): void
  close(code?: number): void
  /** Frames received, in order. Binary ones as Buffers. */
  received: (string | Buffer)[]
  /** Resolves when TCP closes, with the close code the client sent, if any. */
  closed: Promise<number | undefined>
}

/** A WebSocket server that accepts every connection on "/" and records what it receives.
 * With `answerAfter`, it waits that many milliseconds before it answers a handshake. */
export async function startSocketServer({ answerAfter = 0 } = {}) {
  const server = createServer((_req, res) => res.writeHead(404).end())
  const connections: ServerSocket[] = []
  const waiting: ((socket: ServerSocket) => void)[] = []
  const raw = new Set<Socket>()
  let handshakes = 0
  server.on('upgrade', (req: IncomingMessage, socket: Socket) => {
    raw.add(socket)
    handshakes++
    if (answerAfter) setTimeout(() => socket.writable && answer(req, socket), answerAfter)
    else answer(req, socket)
  })
  const answer = (req: IncomingMessage, socket: Socket) => {
    const key = req.headers['sec-websocket-key']
    if (req.url !== '/' || !key) return socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n')
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    const protocol = req.headers['sec-websocket-protocol']?.split(',')[0].trim()
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n${protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : ''}\r\n`,
    )
    const frame = (opcode: number, payload: Buffer) => {
      const n = payload.length
      const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : Buffer.alloc(n < 65536 ? 4 : 10)
      if (n >= 126) {
        head[0] = 0x80 | opcode
        if (n < 65536) {
          head[1] = 126
          head.writeUInt16BE(n, 2)
        } else {
          head[1] = 127
          head.writeBigUInt64BE(BigInt(n), 2)
        }
      }
      if (socket.writable) socket.write(Buffer.concat([head, payload]))
    }
    let closeCode: number | undefined
    const connection: ServerSocket = {
      sendText: (text) => frame(1, Buffer.from(text)),
      sendBinary: (data) => frame(2, Buffer.from(data)),
      close(code = 1000) {
        const payload = Buffer.alloc(2)
        payload.writeUInt16BE(code)
        frame(8, payload)
      },
      received: [],
      closed: new Promise((resolve) => socket.on('close', () => resolve(closeCode))),
    }
    let buffer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        if (buffer.length < 2) return
        const opcode = buffer[0] & 0x0f
        let length = buffer[1] & 0x7f
        let offset = 2
        if (length === 126) {
          if (buffer.length < 4) return
          length = buffer.readUInt16BE(2)
          offset = 4
        } else if (length === 127) {
          if (buffer.length < 10) return
          length = Number(buffer.readBigUInt64BE(2))
          offset = 10
        }
        if (buffer.length < offset + 4 + length) return
        const mask = buffer.subarray(offset, offset + 4)
        const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length))
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
        buffer = buffer.subarray(offset + 4 + length)
        if (opcode === 1) connection.received.push(payload.toString('utf8'))
        else if (opcode === 2) connection.received.push(payload)
        else if (opcode === 8) {
          closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : undefined
          frame(8, payload.subarray(0, 2))
          socket.end()
          return
        } else if (opcode === 9) frame(10, payload)
      }
    })
    socket.on('error', () => socket.destroy())
    connections.push(connection)
    waiting.shift()?.(connection)
  }
  const port = await listen(server)
  return {
    url: `ws://127.0.0.1:${port}/`,
    connections,
    /** Handshakes received, answered or not. */
    get handshakes() {
      return handshakes
    },
    /** The next connection to arrive. Ask before opening it. */
    next: (): Promise<ServerSocket> => new Promise((resolve) => waiting.push(resolve)),
    async close() {
      for (const socket of raw) socket.destroy()
      await shut(server)
    },
  }
}
