import { ipcRenderer } from 'electron'
import { orcaChannels, type OrcaApi, type OrcaProgress } from '@zplane/bridge'

export const orcaApi: OrcaApi = {
  status: () => ipcRenderer.invoke(orcaChannels.status),
  choose: () => ipcRenderer.invoke(orcaChannels.choose),
  resolveBase: (request) => ipcRenderer.invoke(orcaChannels.resolveBase, request),
  choices: (machine) => ipcRenderer.invoke(orcaChannels.choices, machine),
  slice: (job) => ipcRenderer.invoke(orcaChannels.slice, job),
  cancel: (id) => ipcRenderer.send(orcaChannels.cancel, id),
  release: (id) => ipcRenderer.send(orcaChannels.release, id),
  onProgress(listener) {
    const forward = (_event: unknown, progress: OrcaProgress) => listener(progress)
    ipcRenderer.on(orcaChannels.progress, forward)
    return () => ipcRenderer.removeListener(orcaChannels.progress, forward)
  },
}
