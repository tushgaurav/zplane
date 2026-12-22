import type { WebContents } from 'electron'
import { netChannels } from '@zplane/bridge'
import { handle, receive, send } from './ipc.ts'
import { NetService, type PageLink } from './net/service.ts'

const service = new NetService()
const watched = new Set<number>()

/** The page behind a message. What it opens ends when its document goes away. */
function pageOf(contents: WebContents): PageLink {
  const id = contents.id
  if (!watched.has(id)) {
    watched.add(id)
    const release = () => service.release(id)
    // did-navigate fires once a new document has replaced the old one in the main frame,
    // a reload included, and before any message from the new document is handled.
    contents.on('did-navigate', release)
    contents.on('render-process-gone', release)
    contents.once('destroyed', () => {
      release()
      watched.delete(id)
    })
  }
  return { id, emit: (socket, event) => send(contents, netChannels.socketEvent, socket, event) }
}

export function registerNet() {
  handle(netChannels.fetch, (event, request: unknown) => service.fetch(pageOf(event.sender), request))
  handle(netChannels.body, (event, id: unknown, chunk: unknown) =>
    service.body(pageOf(event.sender), id, chunk),
  )
  receive(netChannels.abort, (event, id: unknown) => service.abort(pageOf(event.sender), id))
  receive(netChannels.socketOpen, (event, id: unknown, url: unknown, options: unknown) =>
    service.open(pageOf(event.sender), id, url, options),
  )
  receive(netChannels.socketSend, (event, id: unknown, data: unknown) =>
    service.send(pageOf(event.sender), id, data),
  )
  receive(netChannels.socketClose, (event, id: unknown, code: unknown, reason: unknown) =>
    service.close(pageOf(event.sender), id, code, reason),
  )
}
