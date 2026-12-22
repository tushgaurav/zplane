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

/** Everything the application menu asks the page to do. Each one runs the same function as
 * the page's own button or shortcut for it. */
export const commands = [
  'about',
  'new-project',
  'open',
  'import',
  'open-gcode',
  'project-library',
  'sample-library',
  'save',
  'save-as',
  'rename-project',
  'export-stl',
  'export-3mf',
  'export',
  'undo',
  'redo',
  'select-all',
  'duplicate',
  'delete',
  'arrange',
  'prepare',
  'preview',
  'device',
  'frame',
  'reset-view',
  'view-home',
  'view-top',
  'view-front',
  'view-right',
  'view-back',
  'view-left',
  'view-bottom',
  'grid',
  'overhangs',
  'themes',
  'tool-select',
  'tool-move',
  'tool-rotate',
  'tool-scale',
  'print-check',
  'auto-orient',
  'measure',
  'cut',
  'split',
  'repair',
  'boolean',
  'mirror',
  'simplify',
  'copies',
  'move-to-plate',
  'add-shape',
  'add-text',
  'previous-plate',
  'next-plate',
  'add-plate',
  'duplicate-plate',
  'rename-plate',
  'delete-plate',
  'all-plates',
  'slice',
  'slice-all',
  'calibration',
  'orca',
  'guide',
] as const

export type Command = (typeof commands)[number]

/** What the page tells the application menu after each change that matters to it. */
export interface MenuState {
  /** Commands that can run now. The rest are disabled. */
  enabled: Command[]
  /** Toggles and choices that are on, such as the bed grid or the current tab. */
  checked: Command[]
  /** Labels that follow the project, such as "Export 3MF…" for printers that take 3MF. */
  labels?: Partial<Record<Command, string>>
}

/** What the window tells the page about its frame. */
export interface WindowState {
  /** True in full screen, where macOS hides the window buttons. */
  fullScreen: boolean
  /** CSS pixels at the left of the top bar that the window buttons cover. 0 when they are elsewhere. */
  buttonsInset: number
}

export interface ThemeState {
  /** The color scheme of the page's theme, or 'system' when it follows the computer's. */
  scheme: 'light' | 'dark' | 'system'
  /** The page's background color, as a CSS hex color. The window fills with it while resizing. */
  background: string
}

/** What the user chose to do with a project's unsaved changes. */
export type SaveAnswer = 'save' | 'discard' | 'cancel'

export interface AppApi {
  platform: Platform
  /** The desktop app's version, such as "0.1.0". */
  version: string
  /** Opens a web address in the default browser. Only http, https and mailto are allowed. */
  openExternal(url: string): Promise<void>
  /** Updates the window title, the proxy icon and the unsaved-changes mark. */
  setDocument(state: DocumentState): void
  /** Asks whether to save the changes to the project called `name` before another project
   * takes its place in the window. */
  askToSave(name: string): Promise<SaveAnswer>
  /** Enables, disables and checks the application menu's items. */
  setMenuState(state: MenuState): void
  /** Menu commands. Returns a function that stops listening. Commands chosen before the page
   * listens, such as File → Open with no window open, arrive once it does. */
  onCommand(listener: (command: Command) => void): () => void
  /** The height of the page's top bar in CSS pixels, so macOS can center its window buttons in it. */
  setTitleBar(bar: { height: number }): void
  /** Full screen and window button changes. Calls `listener` with the current state right away. */
  onWindowState(listener: (state: WindowState) => void): () => void
  /** Follows the page's theme in native menus, dialogs and the window background. */
  setTheme(theme: ThemeState): void
  /** Shows the About panel. `orca` describes the OrcaSlicer this app slices with. */
  showAbout(info: { orca?: string }): void
  /** Called when the window is about to close. The window waits, for a moment at most, until
   * the returned promise settles, so the page can finish saving its work. */
  onClose(listener: () => Promise<void>): () => void
}

export const appChannels = {
  openExternal: 'app:open-external',
  setDocument: 'app:set-document',
  askToSave: 'app:ask-to-save',
  setMenuState: 'app:set-menu-state',
  command: 'app:command',
  /** The page calls this once it listens for commands, so queued ones are sent. */
  commandsReady: 'app:commands-ready',
  setTitleBar: 'app:set-title-bar',
  windowState: 'app:window-state',
  /** The page asks for the current window state when it starts listening. */
  windowStateReady: 'app:window-state-ready',
  setTheme: 'app:set-theme',
  showAbout: 'app:show-about',
  /** The page says it wants to hear `closing`. Pages that never say so close at once. */
  closeListen: 'app:close-listen',
  /** Main asks the page to finish its work before the window closes. */
  closing: 'app:closing',
  /** The page answers `closing` with the same id once it is done. */
  closeReady: 'app:close-ready',
} as const
