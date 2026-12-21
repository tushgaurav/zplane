// The jobs the page asked for: a queue that runs a few at a time, the folders their files live
// in, and the addresses their G-code is served from.
import { createHash, randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import {
  fail,
  ok,
  type Failure,
  type OrcaFailureCode,
  type OrcaOutput,
  type OrcaProgress,
  type OrcaStatus,
  type Result,
} from '@zplane/bridge'
import { validateJob, type ValidJob } from './job.ts'
import type { Install } from './locate.ts'
import { runJob, type RunOptions, type RunResult } from './runner.ts'

export type SliceResult = Result<OrcaOutput, Failure<OrcaFailureCode>>

/** How many jobs run at once. Slicing uses every core but writing G-code only one, so a second
 * job can slice while the first writes; a third would only compete for cores and memory (a
 * heavy job needed 6.8 GB). Computers with little memory or few cores run one at a time. */
export function defaultConcurrency(memory = totalmem(), cores = availableParallelism()) {
  return memory >= 16 * 2 ** 30 && cores >= 8 ? 2 : 1
}

/** The folder of this app's job folders. It is named after the app's data folder, so a second
 * copy of Zplane with its own data (as tests use) never clears the folders of the first, and
 * one copy per data folder runs at a time, so what is in it at start is left from a crash. */
export const jobRoot = (userData: string) =>
  join(tmpdir(), `zplane-orca-${createHash('sha256').update(userData).digest('hex').slice(0, 12)}`)

/** Makes the root private, clearing what an earlier run left behind. Returns the folder to use:
 * the root, or when someone else controls it a new folder for this run alone. */
export async function prepareRoot(root: string): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 }).catch(() => {})
  const info = await lstat(root).catch(() => undefined)
  const uid = process.getuid?.()
  // On a shared /tmp another user could have made the folder first, or put a link there.
  const mine =
    !!info &&
    info.isDirectory() &&
    !info.isSymbolicLink() &&
    (uid === undefined || (info.uid === uid && (info.mode & 0o077) === 0))
  if (!mine) return mkdtemp(join(tmpdir(), 'zplane-orca-'))
  const leftovers = await readdir(root).catch(() => [] as string[])
  await Promise.all(leftovers.map((name) => remove(join(root, name))))
  return root
}

const remove = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})

/** The two files of a finished job the page may read, by the names in their addresses. */
const served = { 'plate.gcode': 'gcode', 'plate.statistics.json': 'statistics' } as const

interface Entry<Owner> {
  id: string
  owner: Owner
  job: ValidJob
  state: 'queued' | 'running' | 'done'
  controller: AbortController
  /** Set by cancel or release, or when a newer job with the same id came in. */
  dropped: boolean
  folder?: string
  output?: { token: string; gcode: string; statistics?: string }
  resolve: (result: SliceResult) => void
}

export interface JobsOptions<Owner> {
  /** Where job folders are made: a folder that belongs to Zplane alone. */
  root: Promise<string>
  /** Zplane's own OrcaSlicer data folder. */
  dataDir: string
  locate: () => Promise<{ status: OrcaStatus; install?: Install }>
  /** Called when OrcaSlicer could not be started, so the next search looks again. */
  gone?: () => void
  progress: (owner: Owner, progress: OrcaProgress) => void
  concurrency?: number
  /** Base of the addresses outputs are served from. */
  baseUrl?: string
  run?: (options: RunOptions) => Promise<RunResult>
}

const canceled = () => fail('canceled', 'Slicing was canceled.')

/** What to tell the page when there is no OrcaSlicer to slice with. */
export function missingFailure(status: OrcaStatus): Failure<OrcaFailureCode> {
  if (status.state === 'unusable') return { code: 'missing', message: status.problem }
  return {
    code: 'missing',
    message:
      'OrcaSlicer isn’t installed on this computer. Install it, or choose where it is, and slice again.',
  }
}

export class Jobs<Owner> {
  private readonly entries = new Map<string, Entry<Owner>>()
  private readonly queue: Entry<Owner>[] = []
  private readonly outputs = new Map<string, NonNullable<Entry<Owner>['output']>>()
  /** Folders still to delete: of jobs dropped while running, which go once their run ends, and
   * of ones being deleted right now. Quitting deletes what is left here before it returns. */
  private readonly folders = new Set<string>()
  private running = 0
  private readonly concurrency: number
  private readonly baseUrl: string

  constructor(private readonly options: JobsOptions<Owner>) {
    this.concurrency = Math.max(1, options.concurrency ?? defaultConcurrency())
    this.baseUrl = options.baseUrl ?? 'zplane://data/orca'
  }

  /** Runs a job from the page. Resolves when it ends, however it ends. */
  slice(input: unknown, owner: Owner): Promise<SliceResult> {
    const valid = validateJob(input)
    if (!valid.ok) return Promise.resolve(valid)
    const job = valid.value
    // A job with the id of an earlier one replaces it: the earlier one stops, and its files go.
    this.release(job.id)
    return new Promise((resolve) => {
      const entry: Entry<Owner> = {
        id: job.id,
        owner,
        job,
        state: 'queued',
        controller: new AbortController(),
        dropped: false,
        resolve,
      }
      this.entries.set(job.id, entry)
      this.queue.push(entry)
      if (this.running >= this.concurrency) this.report(entry, 0, 'Waiting for another slice to finish')
      this.pump()
    })
  }

  /** Stops a job that is waiting or running; its slice resolves as canceled. Does nothing
   * for a job that has ended or that was never there. */
  cancel(id: unknown) {
    const entry = typeof id === 'string' ? this.entries.get(id) : undefined
    if (!entry || entry.state === 'done') return
    this.drop(entry)
  }

  /** Deletes a job's files, stopping it first if it is still going. */
  release(id: unknown) {
    const entry = typeof id === 'string' ? this.entries.get(id) : undefined
    if (!entry) return
    if (entry.state !== 'done') return this.drop(entry)
    this.entries.delete(entry.id)
    if (entry.output) this.outputs.delete(entry.output.token)
    if (entry.folder) this.forget(entry.folder)
  }

  /** Stops and deletes every job `owner` started. Its page has gone, by closing, reloading or
   * crashing, so nobody is left to cancel a slice or to read and release its G-code. */
  releaseOwner(owner: Owner) {
    for (const entry of [...this.entries.values()]) if (entry.owner === owner) this.release(entry.id)
  }

  /** Stops everything and deletes every job's files before the app quits. Runs to the end
   * before returning, since the app exits right after. */
  releaseAll() {
    const folders = new Set(this.folders)
    for (const entry of [...this.entries.values()]) {
      if (entry.folder) folders.add(entry.folder)
      if (entry.state !== 'done') this.drop(entry)
      this.entries.delete(entry.id)
    }
    this.outputs.clear()
    for (const folder of folders) {
      try {
        rmSync(folder, { recursive: true, force: true, maxRetries: 2 })
      } catch {
        // Left for the next start to clear.
      }
    }
  }

  /** The file behind an output address's path, `<token>/<name>`, if it is still there. */
  file(path: string): string | undefined {
    const [token, name, ...rest] = path.split('/')
    const output = this.outputs.get(token)
    if (!output || rest.length || !Object.hasOwn(served, name)) return undefined
    return output[served[name as keyof typeof served]]
  }

  /** Jobs waiting or running that have not been canceled, for tests. */
  get active() {
    return [...this.entries.values()].filter((e) => e.state !== 'done').length
  }

  private drop(entry: Entry<Owner>) {
    if (entry.dropped) return
    entry.dropped = true
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id)
    if (entry.state === 'queued') {
      this.queue.splice(this.queue.indexOf(entry), 1)
      entry.state = 'done'
      entry.resolve(canceled())
    } else {
      // The run ends at once and its folder is deleted when it does.
      entry.controller.abort()
    }
  }

  private report(entry: Entry<Owner>, fraction: number, stage: string) {
    if (entry.dropped) return
    this.options.progress(entry.owner, { id: entry.id, fraction, stage })
  }

  private pump() {
    while (this.running < this.concurrency && this.queue.length) {
      const entry = this.queue.shift()!
      entry.state = 'running'
      this.running++
      void this.start(entry)
        .catch((error: unknown): SliceResult =>
          fail('failed', 'Slicing stopped unexpectedly.', String(error)),
        )
        .then((result) => {
          this.running--
          entry.state = 'done'
          // Only a finished job keeps its folder, until it is released.
          if ((entry.dropped || !result.ok) && entry.folder) this.forget(entry.folder)
          if (entry.dropped) {
            entry.resolve(canceled())
          } else {
            if (!result.ok) this.entries.delete(entry.id)
            entry.resolve(result)
          }
          this.pump()
        })
    }
  }

  private forget(folder: string) {
    // Deleting takes a moment. The folder stays listed until it is gone, so the app quitting
    // meanwhile, as it does right after its window closes, still deletes it.
    this.folders.add(folder)
    void remove(folder).then(() => this.folders.delete(folder))
  }

  private async start(entry: Entry<Owner>): Promise<SliceResult> {
    const { status, install } = await this.options.locate()
    if (!install) return { ok: false, error: missingFailure(status) }
    if (entry.dropped) return canceled()
    const root = await this.options.root
    const folder = await mkdtemp(join(root, 'job-'))
    entry.folder = folder
    this.folders.add(folder)
    await mkdir(this.options.dataDir, { recursive: true })
    const run = this.options.run ?? runJob
    const { result } = await run({
      install,
      dataDir: this.options.dataDir,
      folder,
      job: entry.job,
      signal: entry.controller.signal,
      onProgress: (state) => this.report(entry, state.fraction, state.stage),
    })
    if (!result.ok && result.error.code === 'missing') this.options.gone?.()
    if (!result.ok || entry.dropped) return result.ok ? canceled() : result
    this.folders.delete(folder)
    const token = randomBytes(18).toString('base64url')
    const output = {
      token,
      gcode: result.value.gcode,
      ...(result.value.statistics && { statistics: result.value.statistics }),
    }
    entry.output = output
    this.outputs.set(token, output)
    const base = `${this.baseUrl}/${token}`
    return ok({
      gcodeUrl: `${base}/plate.gcode`,
      bytes: result.value.bytes,
      ...(output.statistics && { statisticsUrl: `${base}/plate.statistics.json` }),
      warnings: result.value.warnings,
      elapsed: result.value.elapsed,
    })
  }
}
