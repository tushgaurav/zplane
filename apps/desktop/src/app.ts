import { BrowserWindow } from 'electron'
import { appChannels, type DocumentState } from '@zplane/bridge'
import { openExternal } from './external.ts'
import { handle, receive } from './ipc.ts'

export function registerApp() {
  handle(appChannels.openExternal, (_event, url: string) => openExternal(String(url)))
  receive(appChannels.setDocument, (event, state: DocumentState) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || !state || typeof state.title !== 'string') return
    const title = state.title.slice(0, 200)
    win.setTitle(title ? `${title} - Zplane` : 'Zplane')
    // macOS shows the file's icon in the title bar and a dot in the close button.
    win.setRepresentedFilename(typeof state.path === 'string' ? state.path : '')
    win.setDocumentEdited(!!state.edited)
  })
}
