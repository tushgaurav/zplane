import type { WebContents } from 'electron'
import { appChannels, type Command } from '@zplane/bridge'
import { PageQueue } from './pageQueue.ts'

const queue = new PageQueue<[Command]>(appChannels.command)

/** Sends a menu command to the page. With no window open, as on a Mac after its window was
 * closed, the window opens and the command follows once the page has loaded. */
export const dispatch = (command: Command) => queue.push(command)

/** True while the page listens for commands. */
export const pageListening = () => queue.listening

export const commandsReady = (contents: WebContents) => queue.ready(contents)

let dialogs = 0

/** Runs a native file dialog. While one is open, the menu sends the page nothing: a second
 * Save on top of the first would stack another dialog. */
export async function inDialog<T>(show: () => Promise<T>): Promise<T> {
  dialogs++
  try {
    return await show()
  } finally {
    dialogs--
  }
}

export const dialogOpen = () => dialogs > 0
