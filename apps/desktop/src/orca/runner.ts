// One OrcaSlicer run: the job's files written to its folder, the program started on them, its
// log followed for progress and warnings, and the way it ended turned into a result.
import { spawn } from 'node:child_process'
import { mkdir, open, readFile, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { fail, ok, type Failure, type OrcaFailureCode, type Result } from '@zplane/bridge'
import { orcaArgs, settingsFile, type RunFiles } from './args.ts'
import { slots, type Slot, type ValidJob } from './job.ts'
import type { Install } from './locate.ts'
import {
  collectWarnings,
  failureOf,
  LogFacts,
  missingParts,
  missingPartsFailure,
  type RunRecord,
} from './outcome.ts'
import { estimateLayers, LineSplitter, ProgressModel, type ProgressState } from './progress.ts'

export interface RunOptions {
  install: Pick<Install, 'command' | 'prefix' | 'kind' | 'executable' | 'can'>
  /** Zplane's own OrcaSlicer data folder. */
  dataDir: string
  /** An empty folder that belongs to this job alone. */
  folder: string
  job: ValidJob
  signal: AbortSignal
  onProgress?: (state: ProgressState) => void
  /** Seconds before the run counts as stuck; worked out from the job when not given. */
  timeLimit?: number
}

export interface RunOutput {
  gcode: string
  statistics?: string
  bytes: number
  warnings: string[]
  /** Seconds from starting OrcaSlicer until it exited. */
  elapsed: number
}

/** Milliseconds spent around OrcaSlicer's own run, to see what Zplane adds to it. */
export interface RunTimings {
  /** Writing the job folder. */
  prepare: number
  /** From asking for the process until it was running. */
  start: number
  /** From its exit until the result was ready. */
  finish: number
}

export type RunResult = { result: Result<RunOutput, Failure<OrcaFailureCode>>; timings: RunTimings }

/** The longest a run may take, in seconds. The heaviest job measured (0.8 million triangles,
 * 833 layers at 0.06 mm, tree supports) took 30 s on a 10-core Mac and is allowed 18 minutes;
 * a small part is allowed about 4. Slicing time grows with the triangles and writing G-code
 * with the layers, so both count. The margin covers slower computers, two jobs at once and
 * other programs, and a stuck OrcaSlicer is still stopped in the end. */
export function timeLimit(triangles: number, layers: number) {
  return Math.min(2 * 60 * 60, Math.round(180 + 60 * (triangles / 100_000) + 0.5 * layers))
}

export const expectedLayers = (job: ValidJob) =>
  job.layers ??
  estimateLayers(
    job.parts.map((p) => p.info.max[2] - p.info.min[2]),
    job.process,
  )

/** The files of a run inside its folder. */
export function layout(folder: string, job: ValidJob) {
  const out = join(folder, 'out')
  return {
    parts: job.parts.map((p) => join(folder, 'parts', p.file)),
    settings: Object.fromEntries(slots.map((slot) => [slot, join(folder, `${slot}.json`)])) as Record<
      Slot,
      string
    >,
    outputDir: out,
    logFile: join(folder, 'orca.log'),
    gcode: join(out, 'plate_1.gcode'),
    statistics: join(out, 'plate_1.statistics.json'),
  }
}

/** Keeps the start and the end of what a process prints, so a chatty one cannot use up memory. */
class Capture {
  private head = ''
  private tail = ''
  private cut = false
  constructor(private readonly limit: number) {}

  add(text: string) {
    if (this.head.length < this.limit) {
      const room = this.limit - this.head.length
      this.head += text.slice(0, room)
      text = text.slice(room)
    }
    if (!text) return
    this.tail = (this.tail + text).slice(-this.limit)
    this.cut ||= this.tail.length === this.limit
  }

  get text() {
    return this.head + (this.cut ? '\n…\n' : '') + this.tail
  }
}

/** Reads what has been added to a file since the last read. The log is followed by polling
 * because OrcaSlicer writes it in 4 KB blocks, often a second or more apart, and a watcher
 * would add nothing but platform differences. */
class Follower {
  private handle?: FileHandle
  private position = 0
  private readonly buffer = Buffer.alloc(1 << 20)
  readonly splitter = new LineSplitter()

  constructor(private readonly path: string) {}

  /** New complete lines, or none when nothing was added. Reads at most `budget` bytes, so a
   * huge log is taken in over several turns. */
  async read(budget = 8 << 20): Promise<string[]> {
    if (!this.handle) {
      // OrcaSlicer creates the log once it starts logging.
      this.handle = await open(this.path, 'r').catch(() => undefined)
      if (!this.handle) return []
    }
    const lines: string[] = []
    let total = 0
    while (total < budget) {
      const { bytesRead } = await this.handle.read(this.buffer, 0, this.buffer.length, this.position)
      if (bytesRead === 0) break
      this.position += bytesRead
      total += bytesRead
      for (const line of this.splitter.push(this.buffer.subarray(0, bytesRead))) lines.push(line)
    }
    return lines
  }

  async close() {
    await this.handle?.close().catch(() => {})
    this.handle = undefined
  }
}

/** The program and arguments that start OrcaSlicer on this run. */
function command(install: RunOptions['install'], files: RunFiles, folder: string) {
  const args = orcaArgs(files, install.can)
  if (install.kind !== 'flatpak') return { file: install.command, args: [...install.prefix, ...args] }
  // A Flatpak sees only the folders it was granted, and has a /tmp of its own, so the job
  // and data folders are granted for this run. Not tested: there is no Linux machine here.
  const [run, id, ...rest] = install.prefix
  return {
    file: install.command,
    args: [run, `--filesystem=${folder}`, `--filesystem=${files.dataDir}`, ...rest, id, ...args],
  }
}

const canceled = () => fail('canceled', 'Slicing was canceled.')

export async function runJob(options: RunOptions): Promise<RunResult> {
  const { install, job, folder, signal } = options
  const timings: RunTimings = { prepare: 0, start: 0, finish: 0 }
  const files = layout(folder, job)
  const done = (result: Result<RunOutput, Failure<OrcaFailureCode>>): RunResult => ({ result, timings })
  if (signal.aborted) return done(canceled())

  const prepared = performance.now()
  try {
    await mkdir(join(folder, 'parts'), { mode: 0o700 })
    await mkdir(files.outputDir, { mode: 0o700 })
    // "wx" refuses to follow anything already at the path; the folder is new and private anyway.
    const write = (path: string, data: string | Uint8Array) =>
      writeFile(path, data, { flag: 'wx', mode: 0o600 })
    await Promise.all([
      ...job.parts.map((part, i) => write(files.parts[i], part.bytes)),
      ...slots.map((slot) => write(files.settings[slot], settingsFile(slot, job[slot]))),
    ])
  } catch (error) {
    const reason =
      (error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'the disk is full' : (error as Error).message
    return done(fail('failed', `Zplane couldn’t prepare the files for OrcaSlicer: ${reason}.`))
  }
  timings.prepare = performance.now() - prepared
  if (signal.aborted) return done(canceled())

  const runFiles: RunFiles = {
    dataDir: options.dataDir,
    machine: files.settings.machine,
    process: files.settings.process,
    filament: files.settings.filament,
    parts: files.parts,
    outputDir: files.outputDir,
    logFile: files.logFile,
  }
  const layers = expectedLayers(job)
  const limit = options.timeLimit ?? timeLimit(job.triangles, layers)
  const progress = new ProgressModel(layers)
  const facts = new LogFacts()
  const follower = new Follower(files.logFile)
  const stdout = new Capture(64 << 10)
  const stderr = new Capture(256 << 10)

  const { file, args } = command(install, runFiles, folder)
  const asked = performance.now()
  const child = spawn(file, args, {
    cwd: folder,
    // OrcaSlicer reads numbers in settings with the C library, which follows the locale.
    env: { ...process.env, LC_NUMERIC: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stdout.setEncoding('utf8').on('data', (text: string) => stdout.add(text))
  child.stderr.setEncoding('utf8').on('data', (text: string) => stderr.add(text))

  let spawnError: NodeJS.ErrnoException | undefined
  let started = 0
  let exitedAt = 0
  let stopped: 'canceled' | 'timeout' | undefined
  let killTimer: NodeJS.Timeout | undefined
  const stop = (why: 'canceled' | 'timeout') => {
    if (stopped || exitedAt) return
    stopped = why
    // OrcaSlicer has no signal handlers, so it ends within a fraction of a second either way;
    // the second signal is for a process that is stuck in the system.
    child.kill('SIGTERM')
    killTimer = setTimeout(() => child.kill('SIGKILL'), 3000)
  }
  const onAbort = () => stop('canceled')
  signal.addEventListener('abort', onAbort, { once: true })
  const limitTimer = setTimeout(() => stop('timeout'), limit * 1000)

  child.once('spawn', () => {
    started = performance.now()
    timings.start = started - asked
  })

  // Read the log and move the bar every tenth of a second.
  let shown: ProgressState = { fraction: 0, stage: '' }
  let last = performance.now()
  let reading: Promise<void> = Promise.resolve()
  const report = () => {
    const state = progress.state
    if (state.stage !== shown.stage || state.fraction - shown.fraction >= 0.004) {
      shown = state
      options.onProgress?.(state)
    }
  }
  const take = (lines: string[]) => {
    for (const line of lines) {
      facts.line(line)
      progress.line(line)
    }
  }
  const poll = setInterval(() => {
    reading = reading.then(async () => {
      if (exitedAt) return
      take(await follower.read().catch(() => []))
      const now = performance.now()
      progress.tick((now - last) / 1000)
      last = now
      report()
    })
  }, 100)
  report()

  const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    // After a start, 'error' only reports a signal that could not be sent; the exit still comes.
    child.on('error', (error) => {
      if (started) return
      spawnError = error as NodeJS.ErrnoException
      resolve({ code: null, signal: null })
    })
    child.once('exit', (code, exitSignal) => {
      exitedAt = performance.now()
      // Something OrcaSlicer started could keep its output open; do not wait for it for long.
      const release = setTimeout(() => {
        child.stdout.destroy()
        child.stderr.destroy()
      }, 2000)
      child.once('close', () => {
        clearTimeout(release)
        resolve({ code, signal: exitSignal })
      })
    })
  })
  clearInterval(poll)
  clearTimeout(limitTimer)
  clearTimeout(killTimer)
  signal.removeEventListener('abort', onAbort)
  const finishing = performance.now()
  await reading
  // The last of the log, whatever its size.
  for (;;) {
    const lines = await follower.read(Infinity).catch(() => [])
    take(lines)
    if (!lines.length) break
  }
  take(follower.splitter.end())
  facts.end()
  await follower.close()
  const finish = (result: Result<RunOutput, Failure<OrcaFailureCode>>) => {
    timings.finish = performance.now() - finishing
    return done(result)
  }

  if (stopped === 'canceled') return finish(canceled())
  const elapsed = Math.round(((exitedAt || performance.now()) - (started || asked)) / 10) / 100
  const record: RunRecord = {
    code: ended.code,
    signal: ended.signal,
    ...(spawnError && { spawnError }),
    ...(stopped === 'timeout' && { timedOut: { seconds: limit } }),
    stdout: stdout.text,
    stderr: stderr.text,
    log: facts,
  }
  const context = {
    parts: job.parts,
    files: files.settings,
    machine: job.machine,
    executable: install.executable,
  }
  if (install.kind === 'flatpak' && ended.code !== 0 && /not installed/i.test(record.stderr)) {
    return finish(
      fail(
        'missing',
        'The OrcaSlicer Flatpak is no longer installed. Reinstall it, or choose another OrcaSlicer.',
      ),
    )
  }
  const failure = failureOf(record, context)
  if (failure) return finish({ ok: false, error: failure })

  // OrcaSlicer writes the G-code under another name and renames it once it is complete, so a
  // file under the final name is a complete one.
  const gcode = await stat(files.gcode).catch(() => undefined)
  if (!gcode?.isFile()) {
    return finish(
      fail('failed', 'OrcaSlicer finished without writing any G-code.', record.stderr.trim() || undefined),
    )
  }
  let statistics: string | undefined
  if (install.can.statistics) {
    const objects = await objectNames(files.statistics)
    if (objects) {
      statistics = files.statistics
      const missing = missingParts(job.parts, objects)
      if (missing.length) return finish({ ok: false, error: missingPartsFailure(missing, context) })
    }
  }
  // The models are no longer needed, and can be large.
  await rm(join(folder, 'parts'), { recursive: true, force: true }).catch(() => {})
  options.onProgress?.({ fraction: 1, stage: 'Done' })
  return finish(
    ok({
      gcode: files.gcode,
      ...(statistics && { statistics }),
      bytes: gcode.size,
      warnings: collectWarnings(record, context),
      elapsed,
    }),
  )
}

/** The objects OrcaSlicer's statistics list, or undefined when it wrote none or they can't be read. */
async function objectNames(path: string): Promise<string[] | undefined> {
  try {
    const info = await stat(path)
    // About 1 KB per layer; a file far larger than any real print's is not read.
    if (!info.isFile() || info.size > 256 << 20) return undefined
    const value: unknown = JSON.parse(await readFile(path, 'utf8'))
    const objects = (value as { objects?: unknown }).objects
    if (!Array.isArray(objects)) return undefined
    return objects
      .map((o: unknown) => (o as { name?: unknown }).name)
      .filter((n): n is string => typeof n === 'string')
  } catch {
    return undefined
  }
}
