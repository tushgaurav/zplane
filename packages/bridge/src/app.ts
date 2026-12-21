export type Platform = 'darwin' | 'win32' | 'linux'

/** What the page tells the window about the open project, for the title bar and menus. */
export interface DocumentState {
  /** Project name shown in the title bar. */
  title: string
  /** File the project was opened from or last saved to. */
  path?: string
  /** True while there are changes that are not in that file. */
  edited: boolean
}

export interface AppApi {
  platform: Platform
  /** The desktop app's version, such as "0.1.0". */
  version: string
  /** Opens a web address in the default browser. Only http, https and mailto are allowed. */
  openExternal(url: string): Promise<void>
  /** Updates the window title, the proxy icon and the unsaved-changes mark. */
  setDocument(state: DocumentState): void
}

export const appChannels = {
  openExternal: 'app:open-external',
  setDocument: 'app:set-document',
} as const
