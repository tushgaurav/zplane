import { BrowserWindow } from 'electron'
import { basename } from 'node:path'
import { appChannels } from '@zplane/bridge'
import { openExternal } from './external.ts'
import { handle, receive } from './ipc.ts'
import { documentChanged, updateMenu } from './menu.ts'
import { aboutAnswered } from './shell/about.ts'
import { registerClosing } from './shell/closing.ts'
import { commandsReady } from './shell/commands.ts'
import { grants, setCurrentDocument } from './shell/documents.ts'
import { readMenuState } from './shell/menuState.ts'
import { askToSave } from './shell/unsaved.ts'
import { applyTheme, sendWindowState, setTitleBarHeight } from './window.ts'

const mac = process.platform === 'darwin'

export function registerApp() {
  handle(appChannels.openExternal, (_event, url: string) => openExternal(String(url)))
  receive(appChannels.setDocument, (event, state: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || !state || typeof state !== 'object') return
    const { title, path, edited } = state as Record<string, unknown>
    if (typeof title !== 'string') return
    // Only a file the page may save to can become the window's document.
    const file = path === undefined ? undefined : grants.write(path)
    const name = title.trim().slice(0, 200) || (file ? basename(file) : '')
    // A Mac window is named after its document. Elsewhere the app's name follows, and a dot
    // marks unsaved changes, since only macOS draws one in the close button.
    win.setTitle(mac ? name || 'Zplane' : `${edited && file ? '• ' : ''}${name ? name + ' - ' : ''}Zplane`)
    if (mac) {
      // The file's icon in the title bar and the dot in the close button.
      win.setRepresentedFilename(file ?? '')
      win.setDocumentEdited(!!edited && !!file)
    }
    setCurrentDocument(file)
    documentChanged()
  })
  handle(appChannels.askToSave, (event, name: unknown) =>
    askToSave(BrowserWindow.fromWebContents(event.sender) ?? undefined, name),
  )
  receive(appChannels.setMenuState, (_event, state: unknown) => updateMenu(readMenuState(state)))
  receive(appChannels.commandsReady, (event) => commandsReady(event.sender))
  receive(appChannels.setTitleBar, (event, bar: unknown) =>
    setTitleBarHeight(event.sender, Number((bar as { height?: unknown } | undefined)?.height)),
  )
  receive(appChannels.windowStateReady, (event) => sendWindowState(event.sender))
  receive(appChannels.setTheme, (_event, theme: unknown) => applyTheme(theme))
  receive(appChannels.showAbout, (_event, info: unknown) => aboutAnswered(info))
  registerClosing()
}
