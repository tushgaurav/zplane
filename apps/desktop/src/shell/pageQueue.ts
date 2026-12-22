import { app, type WebContents } from 'electron'
import { send } from '../ipc.ts'
import { createWindow } from '../window.ts'

/** Messages for the page that wait until it listens for them. A file double-clicked in Finder
 * can arrive before the app is ready, before the window exists or while the page is still
 * loading; it is held here and delivered once the page says it is listening. A reload makes
 * the page deaf again until it says so anew. */
export class PageQueue<Args extends unknown[]> {
  private target: WebContents | undefined
  private pending: Args[] = []

  constructor(private channel: string) {}

  /** True while a page listens. */
  get listening() {
    return !!this.target && !this.target.isDestroyed()
  }

  /** Sends now if the page listens, otherwise opens the window if needed and holds the message. */
  push(...args: Args) {
    const target = this.target
    if (target && !target.isDestroyed()) {
      send(target, this.channel, ...args)
      return
    }
    this.pending.push(args)
    // Before the app is ready, main.ts opens the window as soon as it can.
    if (app.isReady()) createWindow()
  }

  /** Called when `contents` reports that it listens. */
  ready(contents: WebContents) {
    if (this.target !== contents) {
      this.target = contents
      const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (!details.isMainFrame || details.isSameDocument) return
        if (this.target === contents) this.target = undefined
        contents.off('did-start-navigation', navigated)
      }
      contents.on('did-start-navigation', navigated)
      contents.once('destroyed', () => {
        if (this.target === contents) this.target = undefined
      })
    }
    const queued = this.pending
    this.pending = []
    for (const args of queued) send(contents, this.channel, ...args)
  }
}
