import { ipcRenderer } from 'electron'
import { filesChannels, type FilesApi, type OpenedFile } from '@zplane/bridge'

export const filesApi: FilesApi = {
  open: (options) => ipcRenderer.invoke(filesChannels.open, options),
  save: (options) => ipcRenderer.invoke(filesChannels.save, options),
  chooseSavePath: (options) => ipcRenderer.invoke(filesChannels.chooseSavePath, options),
  write: (path, data) => ipcRenderer.invoke(filesChannels.write, path, data),
  reveal: (path) => ipcRenderer.send(filesChannels.reveal, path),
  onOpen(listener) {
    const forward = (_event: unknown, files: OpenedFile[], problems: string[]) => listener(files, problems)
    ipcRenderer.on(filesChannels.opened, forward)
    ipcRenderer.send(filesChannels.ready)
    return () => {
      ipcRenderer.removeListener(filesChannels.opened, forward)
    }
  },
}
