// The contract between the Zplane page and the desktop app's main process.
//
// The page never talks to Electron directly. The preload script puts one object
// on `window.zplane`, shaped like `DesktopApi` below, and every call crosses to
// the main process over the channels named in each file here. Both sides import
// these types, so a change that breaks one side fails the other's type check.
//
// Only types and plain constants live here: the preload script runs sandboxed
// and bundles this package, so it must not pull in Node or Electron code.

import type { AppApi } from './app.ts'
import type { FilesApi } from './files.ts'
import type { NetApi } from './net.ts'
import type { OrcaApi } from './orca.ts'

export * from './app.ts'
export * from './files.ts'
export * from './net.ts'
export * from './orca.ts'
export * from './result.ts'

/** Everything the desktop app offers the page, as found on `window.zplane`. */
export interface DesktopApi {
  app: AppApi
  files: FilesApi
  net: NetApi
  orca: OrcaApi
}

/** The name the preload script exposes the API under. */
export const bridgeKey = 'zplane'
