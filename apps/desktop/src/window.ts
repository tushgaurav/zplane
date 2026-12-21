import { app, BrowserWindow, Menu, nativeTheme, screen, session, type WebContents } from 'electron'
import { join } from 'node:path'
import { appChannels, type ThemeState, type WindowState } from '@zplane/bridge'
import { openExternal } from './external.ts'
import { send } from './ipc.ts'
import { devUrl, ownPage } from './paths.ts'
import { finishPage } from './shell/closing.ts'
import { restoreBounds } from './shell/bounds.ts'
import { buttonPosition, buttonsInset, defaultBarHeight } from './shell/titlebar.ts'
import { remember, stored } from './store.ts'

const mac = process.platform === 'darwin'
const minSize = { width: 480, height: 560 }

let main: BrowserWindow | undefined
/** The one Zplane window, when it is open. */
export const mainWindow = () => (main && !main.isDestroyed() ? main : undefined)

/** The top bar's height in CSS pixels, as the page last reported it. */
let barHeight = defaultBarHeight

/** Set once the app starts quitting, so a window that waits for its page knows to quit after. */
let quitting = false
app.on('before-quit', () => {
  quitting = true
})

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

/** Work areas of the displays there are now, the primary one first. */
function workAreas() {
  const primary = screen.getPrimaryDisplay()
  return [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea)
}

export function createWindow() {
  const existing = mainWindow()
  if (existing) return existing
  const saved = stored()
  // The page's theme from last time, so menus, dialogs and the first frame match it. The
  // settings file can hold anything, so it is read as strictly as what the page sends.
  const theme = readTheme(saved.theme)
  nativeTheme.themeSource = theme?.scheme ?? 'system'
  const zoom = Number.isFinite(saved.zoom) ? (saved.zoom as number) : 0
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    ...restoreBounds(saved.window, workAreas(), minSize),
    minWidth: minSize.width,
    minHeight: minSize.height,
    show: false,
    title: 'Zplane',
    // The page's background, so opening and resizing show no flash. Studio, the page's
    // default theme, is white.
    backgroundColor: theme?.background ?? '#ffffff',
    // On a Mac the page's top bar is the title bar, with the window buttons inside it.
    // Windows and Linux keep the standard frame and menu bar. An overlay title bar there
    // would need the page to make room for buttons whose size depends on the desktop
    // environment, scaling and theme, none of which can be tested here. The standard frame
    // always works and is what those users expect from a document app.
    ...(mac && {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: buttonPosition(barHeight, Math.pow(1.2, zoom)),
    }),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      // Chromium zoom levels are powers of 1.2.
      zoomFactor: Math.pow(1.2, zoom),
    },
  })
  main = win
  const contents = win.webContents

  // The title follows the open project (see app.ts), not the page's <title>.
  win.on('page-title-updated', (event) => event.preventDefault())

  // Zplane is one page. A link to anywhere else opens in the browser instead of replacing it.
  contents.on('will-navigate', (event, url) => {
    if (ownPage(url)) return
    event.preventDefault()
    void openExternal(url)
  })
  contents.setWindowOpenHandler(({ url }) => {
    void openExternal(url)
    return { action: 'deny' }
  })

  // Electron has no context menu of its own. Text fields get the usual one, nothing else does:
  // the page shows its own menu on the plate.
  contents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return
    const flags = params.editFlags
    Menu.buildFromTemplate([
      { role: 'cut', enabled: flags.canCut },
      { role: 'copy', enabled: flags.canCopy },
      { role: 'paste', enabled: flags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: flags.canSelectAll },
    ]).popup({ window: win })
  })

  win.on('enter-full-screen', () => sendWindowState(contents))
  win.on('leave-full-screen', () => sendWindowState(contents))

  // Remember the size and place as they change, not only on close, so a crash keeps them too.
  let timer: NodeJS.Timeout | undefined
  const saveBounds = () => {
    clearTimeout(timer)
    if (win.isDestroyed()) return
    // Normal bounds are the window's size outside full screen, maximized or minimized states.
    // A full screen window fills the display whether or not it was maximized before, so it
    // keeps what was stored.
    const maximized = win.isFullScreen() ? !!stored().window?.maximized : win.isMaximized()
    remember({ window: { ...win.getNormalBounds(), maximized } })
  }
  const saveSoon = () => {
    clearTimeout(timer)
    timer = setTimeout(saveBounds, 500)
  }
  win.on('resize', saveSoon)
  win.on('move', saveSoon)
  win.on('maximize', saveSoon)
  win.on('unmaximize', saveSoon)

  // The page keeps the working project in its own storage a moment after each change. Before
  // the window closes, it gets a chance to store the very last change.
  let finished = false
  let finishing = false
  win.on('close', (event) => {
    saveBounds()
    if (finished) return
    event.preventDefault()
    if (finishing) return
    finishing = true
    void finishPage(contents).then(() => {
      finished = true
      if (win.isDestroyed()) return
      if (quitting) app.quit()
      else win.close()
    })
  })
  win.on('closed', () => {
    clearTimeout(timer)
    if (main === win) main = undefined
  })
  win.once('ready-to-show', () => {
    if (saved.window?.maximized) win.maximize()
    win.show()
  })

  void win.loadURL(devUrl ?? 'zplane://app/')
  return win
}

function windowOf(contents: WebContents) {
  const win = BrowserWindow.fromWebContents(contents)
  return win && !win.isDestroyed() ? win : undefined
}

function windowState(win: BrowserWindow): WindowState {
  const fullScreen = win.isFullScreen()
  return {
    fullScreen,
    buttonsInset: mac && !fullScreen ? buttonsInset(win.webContents.getZoomFactor()) : 0,
  }
}

/** Tells the page about full screen and the window buttons. */
export function sendWindowState(contents: WebContents) {
  const win = windowOf(contents)
  if (win) send(contents, appChannels.windowState, windowState(win))
}

function placeButtons(win: BrowserWindow) {
  if (mac) win.setWindowButtonPosition(buttonPosition(barHeight, win.webContents.getZoomFactor()))
}

/** The page reports its top bar's height, which changes with the window's height. */
export function setTitleBarHeight(contents: WebContents, height: number) {
  const win = windowOf(contents)
  if (!win || !Number.isFinite(height) || height <= 0 || height > 400) return
  barHeight = height
  placeButtons(win)
}

/** Steps the page zoom up or down, or back to 100% with 0. */
export function zoom(step: -1 | 0 | 1) {
  const win = mainWindow()
  if (!win) return
  const contents = win.webContents
  const level = step ? Math.max(-3, Math.min(3, contents.getZoomLevel() + step * 0.5)) : 0
  contents.setZoomLevel(level)
  remember({ zoom: level })
  placeButtons(win)
  sendWindowState(contents)
}

const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/** A theme as the page sent it or as it was stored, when it is well formed. */
function readTheme(value: unknown): ThemeState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { scheme, background } = value as Partial<ThemeState>
  if (scheme !== 'light' && scheme !== 'dark' && scheme !== 'system') return undefined
  if (typeof background !== 'string' || !hex.test(background)) return undefined
  return { scheme, background }
}

/** Follows the page's theme: native menus and dialogs in its scheme, the window in its color. */
export function applyTheme(value: unknown) {
  const theme = readTheme(value)
  if (!theme) return
  const { scheme, background } = theme
  if (nativeTheme.themeSource !== scheme) nativeTheme.themeSource = scheme
  mainWindow()?.setBackgroundColor(background)
  const last = readTheme(stored().theme)
  if (last?.scheme !== scheme || last.background !== background) remember({ theme: { scheme, background } })
}
