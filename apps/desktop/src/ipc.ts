import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { ownPage } from './paths.ts'

/** True when a message comes from the top frame of Zplane's own page. Anything else,
 * such as a frame that was navigated elsewhere, gets no access to the main process. */
export function trusted(event: IpcMainEvent | IpcMainInvokeEvent) {
  const frame = event.senderFrame
  return !!frame && frame === event.sender.mainFrame && ownPage(frame.url)
}

/** Answers `invoke` calls on a channel, from trusted frames only. */
export function handle<Args extends unknown[], Value>(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: Args) => Value | Promise<Value>,
) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('This page may not use ' + channel)
    return listener(event, ...(args as Args))
  })
}

/** Receives one-way messages on a channel, from trusted frames only. */
export function receive<Args extends unknown[]>(
  channel: string,
  listener: (event: IpcMainEvent, ...args: Args) => void,
) {
  ipcMain.on(channel, (event, ...args) => {
    if (trusted(event)) listener(event, ...(args as Args))
  })
}

/** Sends to a page if it is still there. A window can close while work for it finishes. */
export function send(target: WebContents | undefined | null, channel: string, ...args: unknown[]) {
  if (target && !target.isDestroyed()) target.send(channel, ...args)
}
