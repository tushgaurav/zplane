import { filesChannels } from '@zplane/bridge'
import { handle, receive } from './ipc.ts'

// Placeholder until native file handling lands: the page falls back to its browser behavior.
export function registerFiles() {
  handle(filesChannels.open, () => [])
  handle(filesChannels.save, () => undefined)
  receive(filesChannels.ready, () => {})
}
