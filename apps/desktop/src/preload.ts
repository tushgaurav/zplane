// Runs in the page before any of its scripts, sandboxed: it can reach the main process
// through ipcRenderer and nothing else. It hands the page one object, shaped like
// DesktopApi, and keeps ipcRenderer itself out of the page's reach.
import { contextBridge } from 'electron'
import { bridgeKey, type DesktopApi } from '@zplane/bridge'
import { appApi } from './preload/app.ts'
import { filesApi } from './preload/files.ts'
import { netApi } from './preload/net.ts'
import { orcaApi } from './preload/orca.ts'

declare const __APP_VERSION__: string

const api: DesktopApi = {
  app: appApi(__APP_VERSION__),
  files: filesApi,
  net: netApi,
  orca: orcaApi,
}
contextBridge.exposeInMainWorld(bridgeKey, api)
