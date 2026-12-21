import { app } from 'electron'
import { registerApp } from './app.ts'
import { registerFiles } from './files.ts'
import { registerMenu } from './menu.ts'
import { registerNet } from './net.ts'
import { registerOrca } from './orca/index.ts'
import { registerScheme, serveApp } from './protocol.ts'
import { createWindow, lockDownSession, mainWindow } from './window.ts'

// A test run or a second checkout can keep its own settings and single-instance lock.
if (process.env.ZPLANE_USER_DATA) app.setPath('userData', process.env.ZPLANE_USER_DATA)

registerScheme()

if (!app.requestSingleInstanceLock()) {
  // Another Zplane is running. It gets this launch's arguments through 'second-instance'.
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = mainWindow() ?? createWindow()
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  // Each module answers its own channels from @zplane/bridge.
  registerApp()
  registerFiles()
  registerNet()
  registerOrca()

  void app.whenReady().then(() => {
    lockDownSession()
    serveApp()
    registerMenu()
    createWindow()
    // On a Mac the app stays in the Dock with no window. Clicking it opens one again.
    app.on('activate', () => createWindow())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
