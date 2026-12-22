import type { Result } from './result.ts'

/** A file the user picked or opened with Zplane, read whole. */
export interface OpenedFile {
  name: string
  /** Absolute path on this computer. */
  path: string
  data: ArrayBuffer
}

export interface FileFilter {
  name: string
  /** Extensions without the dot, such as ["stl", "3mf"]. */
  extensions: string[]
}

/** What a file is for. The Open and Save dialogs start in the folder last used for the same kind. */
export type FileKind = 'project' | 'model' | 'gcode' | 'archive' | 'settings'

/** Extensions the page opens, by what it does with them. */
export const fileTypes = {
  project: ['zplane'],
  model: ['stl', 'obj', '3mf'],
  gcode: ['gcode', 'gco', 'g'],
} as const

export interface OpenOptions {
  title?: string
  filters?: FileFilter[]
  multiple?: boolean
  kind?: FileKind
}

export interface SaveDialogOptions {
  title?: string
  /** File name offered in the dialog, with its extension. */
  suggestedName: string
  filters?: FileFilter[]
  kind?: FileKind
  /** A file whose folder the dialog starts in, such as the project's own file for Save As. */
  near?: string
}

export interface SaveOptions extends SaveDialogOptions {
  data: ArrayBuffer | string
}

export interface SavedFile {
  /** Absolute path on this computer. */
  path: string
  name: string
}

export interface FilesApi {
  /** Shows the Open dialog and reads the chosen files. Empty when canceled. The files join Open Recent. */
  open(options?: OpenOptions): Promise<Result<OpenedFile[]>>
  /** Shows the Save dialog and writes the file. Undefined when canceled. */
  save(options: SaveOptions): Promise<Result<SavedFile | undefined>>
  /** Shows the Save dialog without writing, for a file `write` saves next. Undefined when canceled. */
  chooseSavePath(options: SaveDialogOptions): Promise<string | undefined>
  /** Replaces a file the user chose in this app: in a dialog, by opening it with Zplane, or from
   * Open Recent. Any other path is refused. */
  write(path: string, data: ArrayBuffer | string): Promise<Result<SavedFile>>
  /** Shows a file the user chose in this app in Finder or the file manager. */
  reveal(path: string): void
  /** Files opened from outside the window: a double-click in the file manager, a drop on
   * the app icon, a path on the command line or Open Recent. `problems` says, in plain
   * sentences, which files could not be read. Returns a function that stops listening. */
  onOpen(listener: (files: OpenedFile[], problems: string[]) => void): () => void
}

export const filesChannels = {
  open: 'files:open',
  save: 'files:save',
  chooseSavePath: 'files:choose-save-path',
  write: 'files:write',
  reveal: 'files:reveal',
  opened: 'files:opened',
  /** The page calls this once it listens, so files that arrived before it loaded are sent. */
  ready: 'files:ready',
} as const
