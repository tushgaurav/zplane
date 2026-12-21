import { ipcRenderer } from 'electron'
import { appChannels, type AppApi, type Platform } from '@zplane/bridge'

export const appApi = (version: string): AppApi => ({
  platform: process.platform as Platform,
  version,
  openExternal: (url) => ipcRenderer.invoke(appChannels.openExternal, url),
  setDocument: (state) => ipcRenderer.send(appChannels.setDocument, state),
})
