import { BrowserWindow, nativeTheme, screen, session } from 'electron'
import { join } from 'node:path'
import { openExternal } from './external.ts'
import { devUrl, ownPage } from './paths.ts'
import { remember, stored } from './store.ts'

let main: BrowserWindow | undefined
/** The one Zplane window, when it is open. */
export const mainWindow = () => (main && !main.isDestroyed() ? main : undefined)

/** Saved bounds, unless the display they were on is gone. */
function savedBounds() {
  const saved = stored().window
  if (!saved) return {}
  const { x, y, width, height } = saved
  if (x === undefined || y === undefined) return { width, height }
  const visible = screen.getAllDisplays().some(({ workArea: a }) => {
    return x < a.x + a.width - 80 && x + width > a.x + 80 && y >= a.y - 10 && y < a.y + a.height - 80
  })
  return visible ? { x, y, width, height } : { width, height }
}

/** The page may use these browser features. Everything else it asks for is refused. */
const allowed = new Set(['fullscreen', 'clipboard-sanitized-write'])

export function lockDownSession() {
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
    callback(allowed.has(permission) && ownPage(contents.getURL())),
  )
  session.defaultSession.setPermissionCheckHandler(
    (_contents, permission, origin) => allowed.has(permission) && ownPage(origin),
  )
}

export function createWindow() {
  const existing = mainWindow()
  if (existing) return existing
  const mac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    ...savedBounds(),
    minWidth: 480,
    minHeight: 560,
    show: false,
    title: 'Zplane',
    // Close to the page's own background in each theme, so resizing shows no flash.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181c' : '#ffffff',
    // The page draws its own top bar. On a Mac the window buttons sit inside it.
    ...(mac && { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 25 } }),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  })
  main = win
  if (stored().window?.maximized) win.maximize()

  // Zplane is one page. A link to anywhere else opens in the browser instead of replacing it.
  win.webContents.on('will-navigate', (event, url) => {
    if (ownPage(url)) return
    event.preventDefault()
    void openExternal(url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternal(url)
    return { action: 'deny' }
  })

  const save = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    remember({ window: { ...win.getNormalBounds(), maximized: win.isMaximized() } })
  }
  win.on('close', save)
  win.on('closed', () => {
    if (main === win) main = undefined
  })
  win.once('ready-to-show', () => win.show())

  void win.loadURL(devUrl ?? 'zplane://app/')
  return win
}
