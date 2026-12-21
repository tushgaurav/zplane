// Node only, for tests (orcaCli.test.ts, orcaSlice.test.ts): runs the OrcaSlicer installed on this computer the way the desktop app's main
// process does (the recipe in the research notes), and a stand-in for `desktop.orca` built on it, so the
// page's whole slice path runs for real without Electron. Never imported by the app.
//
// Every run passes command-line arguments, a private data folder in the system temp folder and a time
// limit: started without arguments OrcaSlicer opens its window, and the user's own data folder must never
// be read or written.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaApi, OrcaBase, OrcaBaseRequest, OrcaJob, OrcaOutput, OrcaProgress } from '@zplane/bridge'
import { readGcodeStream } from '../../io/gcode'
import { fetchEnvironment, type OrcaEnvironment } from './slice'

export const orcaPath =
  process.env.ZPLANE_ORCA_PATH ?? '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer'
/** Tests that need OrcaSlicer skip when this is false. */
export const orcaInstalled = existsSync(orcaPath)
/** Other tests may run OrcaSlicer on every core at the same time, so this is generous. */
export const orcaTimeout = 300_000

let datadir: Promise<string> | undefined
const privateDatadir = () => (datadir ??= mkdtemp(join(tmpdir(), 'zplane-orca-data-')))

export interface CliRun {
  /** Exit code, or null when a signal ended it. */
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  /** The job's folder. Delete it with `rm` when done. */
  dir: string
  gcode?: string
  statistics?: string
}

/** Writes the job's files and slices them. `onLine` sees each complete line of the log. */
export async function runOrca(
  job: Pick<OrcaJob, 'parts' | 'machine' | 'process' | 'filament'>,
  { onLine, signal }: { onLine?: (line: string) => void; signal?: AbortSignal } = {},
): Promise<CliRun> {
  const dir = await mkdtemp(join(tmpdir(), 'zplane-orca-job-'))
  const out = join(dir, 'out')
  await mkdir(out)
  const file = (name: string) => join(dir, name)
  await Promise.all([
    writeFile(file('machine.json'), JSON.stringify(job.machine)),
    writeFile(file('process.json'), JSON.stringify(job.process)),
    writeFile(file('filament.json'), JSON.stringify(job.filament)),
    ...job.parts.map((part, i) => writeFile(file(`part_${i + 1}.stl`), new Uint8Array(part.stl))),
  ])
  const args = [
    '--datadir',
    await privateDatadir(),
    '--load-settings',
    `${file('machine.json')};${file('process.json')}`,
    '--load-filaments',
    file('filament.json'),
    '--arrange',
    '0',
    '--slice',
    '0',
    '--export-statistics',
    '--debug',
    '4',
    '--logfile',
    '/dev/stdout',
    '--outputdir',
    out,
    ...job.parts.map((_, i) => file(`part_${i + 1}.stl`)),
  ]
  const child = spawn(orcaPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: orcaTimeout,
    killSignal: 'SIGTERM',
  })
  const abort = () => child.kill('SIGTERM')
  signal?.addEventListener('abort', abort, { once: true })
  let stdout = '',
    stderr = '',
    partial = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
    const lines = (partial + chunk).split('\n')
    partial = lines.pop() ?? ''
    for (const line of lines) onLine?.(line)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
  const [code, ended] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (c, s) => resolve([c, s]))
  }).finally(() => signal?.removeEventListener('abort', abort))
  const found = async (name: string) => {
    const path = join(out, name)
    return existsSync(path) ? path : undefined
  }
  return {
    code,
    signal: ended,
    stdout,
    stderr,
    dir,
    gcode: code === 0 ? await found('plate_1.gcode') : undefined,
    statistics: code === 0 ? await found('plate_1.statistics.json') : undefined,
  }
}

// The codes the desktop app's main process reports, from OrcaSlicer's exit codes (research section 5).
function failure(run: CliRun) {
  const signed = run.code === null ? null : run.code > 127 ? run.code - 256 : run.code
  const reason =
    run.stderr.trim().split('\n').pop() ||
    /\[error\][^\n]*/i.exec(run.stdout)?.[0] ||
    'OrcaSlicer stopped with an error.'
  if (run.signal) return { code: 'canceled' as const, message: 'Slicing was canceled.' }
  if (signed === -5 || signed === -18 || signed === -51)
    return {
      code: 'settings' as const,
      message: reason || 'OrcaSlicer rejected the settings.',
      detail: run.stdout,
    }
  if (signed === -50)
    return { code: 'placement' as const, message: 'The model is outside the bed.', detail: run.stdout }
  if (signed === -6) return { code: 'empty' as const, message: 'Nothing printable.', detail: run.stdout }
  return { code: 'failed' as const, message: reason, detail: run.stderr + run.stdout }
}

/**
 * A stand-in for `desktop.orca` that slices with `runOrca` and serves the output over a local HTTP server.
 * `bases` answers `resolveBase` by the first machine, process or filament name it has. Call `close()`.
 */
export function standInOrca(
  bases: {
    machine?: OrcaBase['machine'][]
    process?: OrcaBase['process'][]
    filament?: OrcaBase['filament'][]
  } = {},
) {
  const jobs = new Map<string, { controller: AbortController; dir?: string }>()
  const files = new Map<string, string>()
  const listeners = new Set<(p: OrcaProgress) => void>()
  const requests: OrcaBaseRequest[] = []
  let server: Server | undefined
  let origin: Promise<string> | undefined
  const serve = () =>
    (origin ??= new Promise<string>((resolve) => {
      server = createServer(async (req, res) => {
        const path = files.get(req.url ?? '')
        if (!path || !existsSync(path)) return res.writeHead(404).end()
        res.writeHead(200, { 'content-length': (await stat(path)).size })
        const { createReadStream } = await import('node:fs')
        createReadStream(path).pipe(res)
      })
      server.listen(0, '127.0.0.1', () =>
        resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`),
      )
    }))
  const find = <T extends { name: string }>(
    list: (T | undefined)[] | undefined,
    names: (string | undefined)[],
  ) => names.map((n) => list?.find((p) => p?.name === n)).find(Boolean)
  const api: OrcaApi = {
    status: async () =>
      orcaInstalled ? { state: 'ready', path: orcaPath, version: '2.5.3' } : { state: 'missing' },
    choose: async () => api.status(),
    async resolveBase(request) {
      requests.push(request)
      return {
        machine: find(bases.machine, request.machine),
        process: find(bases.process, [request.process, ...(bases.process ?? []).map((p) => p?.name)]),
        filament: find(bases.filament, request.filament),
      }
    },
    choices: async () => ({ process: [], filament: [] }),
    async slice(job) {
      if (!orcaInstalled)
        return { ok: false, error: { code: 'missing', message: 'OrcaSlicer is not installed.' } }
      const controller = new AbortController()
      const entry: { controller: AbortController; dir?: string } = { controller }
      jobs.set(job.id, entry)
      const started = performance.now()
      const warnings: string[] = []
      let layer = 0
      const run = await runOrca(job, {
        signal: controller.signal,
        onLine(line) {
          const status = /default_status_callback: percent=(\d+), .*?message=([^,]*)/.exec(line)
          const warning = /found NON_CRITICAL slicing warnings: (.*)$/.exec(line)
          if (warning) warnings.push(warning[1].trim())
          if (!status) return
          const g = /Generating G-code: layer (\d+)/.exec(status[2])
          if (g) layer = +g[1]
          const fraction =
            g && job.layers ? 0.8 + (0.2 * Math.min(layer, job.layers)) / job.layers : +status[1] / 100
          for (const l of listeners) l({ id: job.id, fraction: Math.min(1, fraction), stage: status[2] })
        },
      })
      entry.dir = run.dir
      if (controller.signal.aborted || !run.gcode) {
        await rm(run.dir, { recursive: true, force: true })
        return {
          ok: false,
          error: controller.signal.aborted
            ? { code: 'canceled', message: 'Slicing was canceled.' }
            : failure(run),
        }
      }
      const base = await serve()
      files.set(`/${job.id}/plate_1.gcode`, run.gcode)
      if (run.statistics) files.set(`/${job.id}/plate_1.statistics.json`, run.statistics)
      const output: OrcaOutput = {
        gcodeUrl: `${base}/${job.id}/plate_1.gcode`,
        bytes: (await stat(run.gcode)).size,
        ...(run.statistics && { statisticsUrl: `${base}/${job.id}/plate_1.statistics.json` }),
        warnings,
        elapsed: (performance.now() - started) / 1000,
      }
      return { ok: true, value: output }
    },
    cancel(id) {
      jobs.get(id)?.controller.abort()
    },
    release(id) {
      const entry = jobs.get(id)
      jobs.delete(id)
      for (const key of files.keys()) if (key.startsWith(`/${id}/`)) files.delete(key)
      if (entry?.dir) void rm(entry.dir, { recursive: true, force: true })
    },
    onProgress(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    api,
    /** Every `resolveBase` request, in order. */
    requests,
    /** Jobs not released yet. */
    pending: () => [...jobs.keys()],
    async close() {
      for (const id of [...jobs.keys()]) api.release(id)
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    },
  }
}

/** Reads a finished run's G-code and deletes its folder. */
export async function takeGcode(run: CliRun) {
  try {
    return run.gcode ? await readFile(run.gcode, 'utf8') : undefined
  } finally {
    await rm(run.dir, { recursive: true, force: true })
  }
}

/** Removes the private data folder. Call once after all tests. */
export async function cleanUp() {
  if (datadir) await rm(await datadir, { recursive: true, force: true })
  datadir = undefined
}

/** The app's slice environment, with its worker replaced by the same reader running here. */
export const nodeEnvironment = (api: OrcaApi): OrcaEnvironment =>
  fetchEnvironment(api, async (url, bytes, options, signal, onProgress) => {
    const response = await fetch(url, { signal })
    return readGcodeStream(response.body!, options, (n) => onProgress(n / bytes))
  })
