import { ipcRenderer } from 'electron'
import { appChannels, type AppApi, type Command, type Platform, type WindowState } from '@zplane/bridge'

/** Adds an IPC listener and returns the function that removes it. */
function listen<T>(channel: string, listener: (value: T) => void) {
  const forward = (_event: unknown, value: T) => listener(value)
  ipcRenderer.on(channel, forward)
  return () => {
    ipcRenderer.removeListener(channel, forward)
  }
}

export const appApi = (version: string): AppApi => ({
  platform: process.platform as Platform,
  version,
  openExternal: (url) => ipcRenderer.invoke(appChannels.openExternal, url),
  setDocument: (state) => ipcRenderer.send(appChannels.setDocument, state),
  askToSave: (name) => ipcRenderer.invoke(appChannels.askToSave, name),
  setMenuState: (state) => ipcRenderer.send(appChannels.setMenuState, state),
  onCommand(listener) {
    const stop = listen<Command>(appChannels.command, listener)
    ipcRenderer.send(appChannels.commandsReady)
    return stop
  },
  setTitleBar: (bar) => ipcRenderer.send(appChannels.setTitleBar, bar),
  onWindowState(listener) {
    const stop = listen<WindowState>(appChannels.windowState, listener)
    ipcRenderer.send(appChannels.windowStateReady)
    return stop
  },
  setTheme: (theme) => ipcRenderer.send(appChannels.setTheme, theme),
  showAbout: (info) => ipcRenderer.send(appChannels.showAbout, info),
  onClose(listener) {
    const stop = listen<number>(appChannels.closing, (id) => {
      const done = () => ipcRenderer.send(appChannels.closeReady, id)
      listener().then(done, done)
    })
    ipcRenderer.send(appChannels.closeListen)
    return stop
  },
})
