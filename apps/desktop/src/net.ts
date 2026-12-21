import { fail, netChannels } from '@zplane/bridge'
import { handle } from './ipc.ts'

// Placeholder until printer connections move to the main process.
export function registerNet() {
  handle(netChannels.fetch, () => fail('blocked', 'Printer connections are not available yet.'))
}
