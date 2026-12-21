import { app } from 'electron'
import { registerApp } from './app.ts'
import { registerFiles } from './files.ts'
import { registerMenu } from './menu.ts'
import { registerNet } from './net.ts'
import { registerOrca } from './orca/index.ts'
import { registerScheme, serveApp } from './protocol.ts'
import { filesFromArgs } from './shell/args.ts'
import { openPaths } from './shell/opener.ts'
import { createWindow, lockDownSession, mainWindow } from './window.ts'

// A test run or a second checkout can keep its own settings and single-instance lock.
if (process.env.ZPLANE_USER_DATA) app.setPath('userData', process.env.ZPLANE_USER_DATA)

registerScheme()

if (!app.requestSingleInstanceLock()) {
  // Another Zplane is running. It gets this launch's arguments through 'second-instance'.
  app.quit()
} else {
  // A file opened in Finder or dropped on the Dock icon. The first one can come before the
  // app is ready, so this listens from the start; the files wait until the page can take them.
  app.on('open-file', (event, path) => {
    event.preventDefault()
    openPaths([path])
  })

  app.on('second-instance', (_event, argv, workingDirectory) => {
    const win = mainWindow() ?? createWindow()
    if (win.isMinimized()) win.restore()
    win.focus()
    // Windows and Linux start a second copy to open a file with Zplane. It quits at once and
    // passes its command line here.
    const files = filesFromArgs(argv, workingDirectory, 1)
    if (files.length) openPaths(files)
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
    const files = filesFromArgs(process.argv, process.cwd(), 1)
    if (files.length) openPaths(files)
    // On a Mac the app stays in the Dock with no window. Clicking it opens one again.
    app.on('activate', () => createWindow())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
