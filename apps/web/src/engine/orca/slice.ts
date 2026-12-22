// Slicing in the desktop app: the plate and complete settings go to the installed OrcaSlicer through
// `desktop.orca`, and its G-code comes back as the same SliceResult the website's engine produces.
//
// Everything that touches the window (fetch, workers) comes in through `OrcaEnvironment`, so tests run
// this whole path in Node against the real OrcaSlicer.
import type { OrcaApi, OrcaJob } from '@zplane/bridge'
import type { GcodeView, ReaderOptions } from '../../io/gcode'
import { filamentOf } from '../materials'
import { printerOf } from '../../printers'
import { binaryStl } from '../stl'
import type { Settings, SliceResult } from '../types'
import { validate } from '../validate'
import { resolveBase } from './base'
import { fillMarkers } from './gcode'
import { orcaFiles } from './settings'
import { applyStatistics, readStatistics, readSummary, scaleModel, type OrcaTotals } from './statistics'
import { orcaError, OrcaError, reportMissing } from './status'

export interface OrcaEnvironment {
  orca: OrcaApi
  /** Reads the G-code at `url` into preview layers without passing its text around. */
  read(
    url: string,
    bytes: number,
    options: ReaderOptions,
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
  ): Promise<GcodeView>
  /** The whole G-code as text, for export. */
  text(url: string, signal: AbortSignal): Promise<string>
  json(url: string, signal: AbortSignal): Promise<unknown>
  /** The last bytes of the G-code, where OrcaSlicer writes its totals. */
  tail(url: string, signal: AbortSignal): Promise<string>
}

/** Fetch-based parts of the environment, shared by the app and tests. */
export function fetchEnvironment(orca: OrcaApi, read: OrcaEnvironment['read']): OrcaEnvironment {
  const get = async (url: string, signal: AbortSignal) => {
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error('The sliced G-code could not be read.')
    return response
  }
  return {
    orca,
    read,
    text: async (url, signal) => (await get(url, signal)).text(),
    json: async (url, signal) => (await get(url, signal)).json(),
    async tail(url, signal) {
      const body = (await get(url, signal)).body
      if (!body) return ''
      // Keep only the end, so a large file is never held whole.
      const reader = body.getReader()
      let last = new Uint8Array(0)
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        const joined = new Uint8Array(Math.min(last.length + r.value.length, 32768))
        const keep = joined.length - r.value.length
        if (keep > 0) joined.set(last.subarray(last.length - keep), 0)
        joined.set(r.value.subarray(Math.max(0, r.value.length - joined.length)), Math.max(0, keep))
        last = joined
      }
      return new TextDecoder().decode(last)
    },
  }
}

// A JavaScript string holds at most about 512 million characters. Export needs the G-code as one string.
const textLimit = 500 * 1024 * 1024
// The website engine's preview limit, with its message.
const moveLimit = 5_000_000

let jobs = 0
const jobId = () => `zplane-${Date.now().toString(36)}-${(++jobs).toString(36)}`

/** Never backwards, and 1 only when the result is complete. */
function steady(onProgress?: (fraction: number) => void) {
  let last = 0
  return (fraction: number, done = false) => {
    const next = done ? 1 : Math.min(0.99, fraction)
    if (next > last) onProgress?.((last = next))
  }
}

/** The one-part job: the plate in bed coordinates, OrcaSlicer's origin at the bed's front-left corner. */
export async function sliceWithOrca(
  points: Float32Array,
  settings: Settings,
  env: OrcaEnvironment,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
  estimatesOnly = false,
): Promise<SliceResult> {
  signal?.throwIfAborted()
  const report = steady(onProgress)
  validate(settings)
  const { stl, maxZ } = binaryStl(points, settings.bed, false)
  if (maxZ < settings.layerHeight / 2) throw new Error('The model is too thin for this layer height.')
  if (maxZ / settings.layerHeight > 5000)
    throw new Error('Choose a taller layer height to stay below 5,000 layers.')
  report(0.01)
  const canceled = () => signal?.reason ?? new DOMException('Slice canceled', 'AbortError')
  const abortable = <T>(work: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const stop = () => reject(canceled())
      if (signal?.aborted) return stop()
      signal?.addEventListener('abort', stop, { once: true })
      work.then(resolve, reject).finally(() => signal?.removeEventListener('abort', stop))
    })
  const base = await abortable(resolveBase(env.orca, settings))
  const files = orcaFiles(settings, base, { parts: 1 })
  report(0.02)
  const first = settings.expert?.firstLayerHeight ?? settings.layerHeight
  const job: OrcaJob = {
    id: jobId(),
    parts: [{ name: 'Plate', stl }],
    machine: files.machine,
    process: files.process,
    filament: files.filament,
    layers:
      Math.max(1, Math.ceil((maxZ - first) / settings.layerHeight) + 1) + (settings.expert?.raftLayers ?? 0),
  }
  // Bambu Lab printers take a 3MF from Bambu Studio. Their G-code here is for the preview only.
  const exportCode = !estimatesOnly && printerOf(settings)?.output !== '3mf'
  // OrcaSlicer's share of the bar. Reading the G-code into the preview takes the rest.
  const share = estimatesOnly ? 0.97 : 0.8
  const unlisten = env.orca.onProgress((p) => {
    if (p.id === job.id) report(0.02 + (share - 0.02) * Math.min(1, Math.max(0, p.fraction)))
  })
  const reading = new AbortController()
  const abort = () => {
    env.orca.cancel(job.id)
    reading.abort(canceled())
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    // Canceling sends `cancel` at once. The job's own answer may come a moment later.
    const outcome = await abortable(env.orca.slice(job))
    if (!outcome.ok) {
      if (outcome.error.code === 'missing') reportMissing()
      throw orcaError(outcome.error)
    }
    const output = outcome.value
    if (exportCode && output.bytes > textLimit)
      throw new OrcaError(
        'failed',
        'This G-code is over 500 MB, more than Zplane can hold. Choose a taller layer height or less infill.',
      )
    const stats = output.statisticsUrl
      ? readStatistics(await env.json(output.statisticsUrl, reading.signal).catch(() => undefined))
      : undefined
    let view: GcodeView | undefined,
      gcode = ''
    if (!estimatesOnly) {
      const options: ReaderOptions = {
        filename: 'plate.gcode',
        bed: settings.bed,
        marked: true,
        typed: true,
        diameter: filamentOf(settings).diameter,
        source: 'OrcaSlicer',
        maxMoves: moveLimit,
        tooMany: 'Too many moves for this preview. Increase the layer height or reduce infill.',
      }
      // The text for export and the preview stream at the same time. Neither passes through the other.
      const [read, text] = await Promise.all([
        env.read(output.gcodeUrl, output.bytes, options, reading.signal, (f) =>
          report(share + (0.99 - share) * f),
        ),
        exportCode ? env.text(output.gcodeUrl, reading.signal) : '',
      ])
      view = read
      gcode = exportCode ? fillMarkers(text, settings.bed[2]) : ''
    }
    const totals: OrcaTotals | undefined =
      stats ??
      (view?.timed ? { seconds: view.seconds, grams: view.grams, meters: view.meters } : undefined) ??
      readSummary(await env.tail(output.gcodeUrl, reading.signal))
    if (!totals || !(totals.seconds > 0))
      throw new OrcaError('empty', 'No printable layers found. Check the mesh and layer height.')
    const seconds = Math.round(totals.seconds)
    const layers = view?.layers ?? []
    // OrcaSlicer's own time per layer and feature when it wrote them. Otherwise Zplane's motion model
    // of the file, scaled to OrcaSlicer's total, as on the website.
    const modelSeconds =
      stats && applyStatistics(layers, stats, seconds) ? undefined : scaleModel(layers, seconds)
    report(1, true)
    return {
      gcode,
      seconds,
      grams: totals.grams,
      meters: totals.meters,
      layers,
      warnings: output.warnings,
      ...(modelSeconds !== undefined && layers.length && { modelSeconds }),
      ...(files.thumbnails && { thumbnails: files.thumbnails }),
    }
  } catch (error) {
    if (signal?.aborted) throw canceled()
    throw error
  } finally {
    unlisten()
    signal?.removeEventListener('abort', abort)
    // The result holds everything it needs, so OrcaSlicer's files can go now.
    env.orca.release(job.id)
  }
}
