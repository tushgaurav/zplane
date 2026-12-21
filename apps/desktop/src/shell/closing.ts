import type { WebContents } from 'electron'
import { appChannels } from '@zplane/bridge'
import { receive, send } from '../ipc.ts'

/** How long a closing window waits for its page. Storing a large project takes a moment;
 * a page that hangs must not keep the window open. */
const patience = 3000

const listening = new WeakSet<WebContents>()
const waiting = new Map<number, () => void>()
let next = 1

export function registerClosing() {
  receive(appChannels.closeListen, (event) => {
    const contents = event.sender
    if (listening.has(contents)) return
    listening.add(contents)
    // A reload or a crash leaves a page that no longer listens until it says so again.
    const forget = () => {
      listening.delete(contents)
      contents.off('did-start-navigation', navigated)
      contents.off('render-process-gone', forget)
    }
    const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (details.isMainFrame && !details.isSameDocument) forget()
    }
    contents.on('did-start-navigation', navigated)
    contents.on('render-process-gone', forget)
  })
  receive(appChannels.closeReady, (_event, id: unknown) => {
    if (typeof id === 'number') waiting.get(id)?.()
  })
}

/** Asks the page to finish its work and resolves when it has, or after a few seconds. */
export function finishPage(contents: WebContents): Promise<void> {
  if (contents.isDestroyed() || contents.isCrashed() || !listening.has(contents)) return Promise.resolve()
  return new Promise((resolve) => {
    const id = next++
    const done = () => {
      clearTimeout(timer)
      waiting.delete(id)
      resolve()
    }
    const timer = setTimeout(done, patience)
    waiting.set(id, done)
    contents.once('destroyed', done)
    send(contents, appChannels.closing, id)
  })
}
