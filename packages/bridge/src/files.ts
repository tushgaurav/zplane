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

export interface OpenOptions {
  title?: string
  filters?: FileFilter[]
  multiple?: boolean
}

export interface SaveOptions {
  title?: string
  /** File name offered in the dialog, with its extension. */
  suggestedName: string
  filters?: FileFilter[]
  data: ArrayBuffer | string
}

export interface FilesApi {
  /** Shows the Open dialog and reads the chosen files. Empty when canceled. */
  open(options?: OpenOptions): Promise<OpenedFile[]>
  /** Shows the Save dialog and writes the file. Undefined when canceled. */
  save(options: SaveOptions): Promise<{ path: string; name: string } | undefined>
  /** Files opened from outside the window: a double-click in the file manager, a drop on
   * the app icon or a path on the command line. Returns a function that stops listening. */
  onOpen(listener: (files: OpenedFile[]) => void): () => void
}

export const filesChannels = {
  open: 'files:open',
  save: 'files:save',
  opened: 'files:opened',
  /** The page calls this once it listens, so files that arrived before it loaded are sent. */
  ready: 'files:ready',
} as const
