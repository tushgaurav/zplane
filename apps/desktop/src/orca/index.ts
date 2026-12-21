import { fail, orcaChannels, type OrcaStatus } from '@zplane/bridge'
import { handle, receive } from '../ipc.ts'

// Placeholder until the OrcaSlicer runner is written.
export function registerOrca() {
  const missing: OrcaStatus = { state: 'missing' }
  handle(orcaChannels.status, () => missing)
  handle(orcaChannels.choose, () => missing)
  handle(orcaChannels.resolveBase, () => ({}))
  handle(orcaChannels.choices, () => ({ process: [], filament: [] }))
  handle(orcaChannels.slice, () => fail('missing', 'Slicing with OrcaSlicer is not available yet.'))
  receive(orcaChannels.cancel, () => {})
  receive(orcaChannels.release, () => {})
}
