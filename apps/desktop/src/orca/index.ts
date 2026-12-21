// Connects the OrcaSlicer modules to the page: its channels, the address G-code is served
// from, the dialog for choosing OrcaSlicer, and cleaning up when the app quits.
import { app, dialog, net, type OpenDialogOptions, type WebContents } from 'electron'
import { homedir } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  orcaChannels,
  type OrcaBase,
  type OrcaBaseRequest,
  type OrcaChoices,
  type OrcaStatus,
} from '@zplane/bridge'
import { handle, receive, send } from '../ipc.ts'
import { route } from '../protocol.ts'
import { remember, stored } from '../store.ts'
import { mainWindow } from '../window.ts'
import { jobRoot, Jobs, prepareRoot } from './jobs.ts'
import { Locator, spotlight, type Install, type Platform } from './locate.ts'
import { PresetCatalog } from './presets/catalog.ts'
import { PresetLibrary } from './presets/library.ts'

const platform: Platform =
  process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux'

/** True when `inner` is `outer` or inside it. */
const within = (inner: string, outer: string) => {
  const path = relative(resolve(outer), resolve(inner))
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}

const text = (value: unknown, max = 256) =>
  typeof value === 'string' && value.length > 0 && value.length <= max
const names = (value: unknown) => Array.isArray(value) && value.length <= 32 && value.every((v) => text(v))

/** Checks a request from the page before any preset file is read. */
function baseRequest(value: unknown): OrcaBaseRequest {
  const r = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  if (
    !names(r.machine) ||
    !names(r.filament) ||
    typeof r.layerHeight !== 'number' ||
    !Number.isFinite(r.layerHeight) ||
    (r.process !== undefined && !text(r.process))
  ) {
    throw new Error(
      `${orcaChannels.resolveBase} expects { machine: string[], layerHeight: number, process?: string, filament: string[] }`,
    )
  }
  return {
    machine: r.machine as string[],
    layerHeight: r.layerHeight,
    ...(r.process !== undefined && { process: r.process as string }),
    filament: r.filament as string[],
  }
}

export function registerOrca() {
  const userData = app.getPath('userData')
  // Zplane's own OrcaSlicer data folder, so that running OrcaSlicer never changes the user's.
  const dataDir = join(userData, 'orca-datadir')
  const locator = new Locator({
    platform,
    home: homedir(),
    env: process.env,
    chosen: () => stored().orcaPath,
    ...(platform === 'darwin' && { spotlight: () => spotlight() }),
  })

  // Presets are read from the install in use; a different install gets a fresh catalog.
  let catalog: { key: string; value: PresetCatalog } | undefined
  const catalogFor = (install: Install) => {
    const key = [install.path, install.version, install.profiles, install.dataDir].join('\n')
    if (catalog?.key !== key) {
      const folders = [install.profiles, install.dataDir && join(install.dataDir, 'system')].filter(
        (f): f is string => !!f,
      )
      catalog = {
        key,
        value: new PresetCatalog({ library: new PresetLibrary(folders), dataDir: install.dataDir }),
      }
    }
    return catalog.value
  }

  // Started now, so that what a crashed run left is gone before the first job needs the folder.
  const root = prepareRoot(jobRoot(userData))
  root.catch(() => {})
  const jobs = new Jobs<WebContents>({
    root,
    dataDir,
    locate: async () => {
      const found = await locator.locate()
      // Never point OrcaSlicer's writes at the user's own data folder.
      if (
        found.install?.dataDir &&
        (within(dataDir, found.install.dataDir) || within(found.install.dataDir, dataDir))
      ) {
        return {
          status: {
            state: 'unusable',
            path: found.install.path,
            problem: 'Zplane’s data folder is inside OrcaSlicer’s.',
          },
        }
      }
      return found
    },
    gone: () => locator.forget(),
    progress: (owner, progress) => send(owner, orcaChannels.progress, progress),
  })

  handle(orcaChannels.status, () => locator.status())

  handle(orcaChannels.choose, async (): Promise<OrcaStatus> => {
    const options: OpenDialogOptions = {
      title: 'Choose OrcaSlicer',
      buttonLabel: 'Choose',
      properties: ['openFile'],
      ...(platform === 'darwin' && {
        defaultPath: '/Applications',
        filters: [{ name: 'Applications', extensions: ['app'] }],
      }),
      ...(platform === 'win32' && { filters: [{ name: 'Programs', extensions: ['exe'] }] }),
    }
    const window = mainWindow()
    const picked = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return locator.status()
    const checked = await locator.check(path)
    // Only a copy that works is remembered; the page shows why another one does not.
    if (!checked.ok) return { state: 'unusable', path, problem: checked.problem }
    remember({ orcaPath: checked.install.path })
    return locator.status()
  })

  handle(orcaChannels.resolveBase, async (_event, value: unknown): Promise<OrcaBase> => {
    const request = baseRequest(value)
    const install = await locator.install()
    return install ? catalogFor(install).resolveBase(request) : {}
  })

  handle(orcaChannels.choices, async (_event, value: unknown): Promise<OrcaChoices> => {
    if (!names(value)) throw new Error(`${orcaChannels.choices} expects a list of machine preset names`)
    const install = await locator.install()
    return install ? catalogFor(install).choices(value as string[]) : { process: [], filament: [] }
  })

  // A job belongs to the page that asked for it and ends with it. On a Mac the app stays open
  // after its window closes, and OrcaSlicer would otherwise slice on for nobody, for hours at
  // worst, and leave its G-code on disk until the app quits.
  const watched = new WeakSet<WebContents>()
  const ownerOf = (contents: WebContents) => {
    if (!watched.has(contents)) {
      watched.add(contents)
      const release = () => jobs.releaseOwner(contents)
      // did-navigate fires once a new document, a reload included, has replaced the old one.
      contents.on('did-navigate', release)
      contents.on('render-process-gone', release)
      contents.once('destroyed', release)
    }
    return contents
  }

  handle(orcaChannels.slice, (event, job: unknown) => jobs.slice(job, ownerOf(event.sender)))
  receive(orcaChannels.cancel, (_event, id: unknown) => jobs.cancel(id))
  receive(orcaChannels.release, (_event, id: unknown) => jobs.release(id))

  route('orca', async (request, path) => {
    const file = request.method === 'GET' ? jobs.file(path) : undefined
    if (!file) return new Response('Not found', { status: 404 })
    try {
      const response = await net.fetch(pathToFileURL(file).toString())
      if (!response.ok) return new Response('Not found', { status: 404 })
      const json = file.endsWith('.json')
      return new Response(response.body, {
        headers: {
          'content-type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          ...(response.headers.get('content-length') && {
            'content-length': response.headers.get('content-length')!,
          }),
        },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })

  // Running OrcaSlicers are stopped and every job folder deleted before the app exits.
  app.on('will-quit', () => jobs.releaseAll())
}
