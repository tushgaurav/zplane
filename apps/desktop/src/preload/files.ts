import { ipcRenderer } from 'electron'
import { filesChannels, type FilesApi, type OpenedFile } from '@zplane/bridge'

export const filesApi: FilesApi = {
  open: (options) => ipcRenderer.invoke(filesChannels.open, options),
  save: (options) => ipcRenderer.invoke(filesChannels.save, options),
  onOpen(listener) {
    const forward = (_event: unknown, files: OpenedFile[]) => listener(files)
    ipcRenderer.on(filesChannels.opened, forward)
    ipcRenderer.send(filesChannels.ready)
    return () => ipcRenderer.removeListener(filesChannels.opened, forward)
  },
}
