// Progress of a running slice, read from OrcaSlicer's debug log.
//
// On macOS and Windows the log is the only progress OrcaSlicer gives (--pipe works on Linux
// only). Every status is logged as
//   default_status_callback: percent=80, warning_step=-1, message=Generating G-code: layer 12, message_type=0
// The percent is not monotonic (71 then 70), stays at 80 for the whole G-code phase, which can
// be over half of a heavy job, and the log reaches the disk in 4 KB blocks that can end in the
// middle of a line. So the fraction shown is built from the stages, the layer the G-code has
// reached against the layer count, and a gentle creep between blocks, and it never goes back.
import { StringDecoder } from 'node:string_decoder'

/** Splits a byte stream into complete lines, holding back a line until its end arrives. */
export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8')
  private rest = ''

  /** Lines completed by `chunk`. A line longer than `maxLine` is cut, so a log without line
   * breaks cannot grow without bound. */
  push(chunk: Uint8Array, maxLine = 64 * 1024): string[] {
    const text = this.rest + this.decoder.write(chunk as Buffer)
    const lines = text.split('\n')
    this.rest = lines.pop() ?? ''
    if (this.rest.length > maxLine) {
      lines.push(this.rest.slice(0, maxLine))
      this.rest = ''
    }
    return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
  }

  /** Whatever is left once the stream has ended. */
  end(): string[] {
    const last = this.rest + this.decoder.end()
    this.rest = ''
    return last ? [last.replace(/\r$/, '')] : []
  }
}

export type LogEvent =
  | { kind: 'status'; percent: number; message: string; layer?: number }
  | { kind: 'finishing' }
  | { kind: 'other' }

const statusLine =
  /default_status_callback: percent=(-?\d+), warning_step=-?\d+, message=(.*?), message_type=-?\d+/
const layerMessage = /^Generating G-code: layer (\d+)/

export function parseLogLine(line: string): LogEvent {
  const status = statusLine.exec(line)
  if (status) {
    const layer = layerMessage.exec(status[2])
    return {
      kind: 'status',
      percent: Number(status[1]),
      message: status[2],
      ...(layer && { layer: Number(layer[1]) }),
    }
  }
  // After the last layer OrcaSlicer works out print times and writes the file.
  if (line.startsWith('Start processing gcode') || line.startsWith('Exporting G-code finished'))
    return { kind: 'finishing' }
  return { kind: 'other' }
}

const stageNames: [RegExp, string][] = [
  [/^Slicing/i, 'Slicing'],
  [/walls|perimeters/i, 'Generating walls'],
  [/infill/i, 'Generating infill'],
  [/support/i, 'Generating supports'],
  [/overhang/i, 'Detecting overhangs'],
  [/skirt|brim/i, 'Generating skirt and brim'],
  [/toolpath/i, 'Optimizing toolpaths'],
  [/G-code/i, 'Generating G-code'],
]

/** A short label in plain words for one of OrcaSlicer's status messages. */
export function stageLabel(message: string): string | undefined {
  for (const [pattern, label] of stageNames) if (pattern.test(message)) return label
  // Pass on other messages only when they read as plain words.
  return /^[A-Z][A-Za-z ,&'’-]{2,48}$/.test(message) ? message.replace(/&/g, 'and') : undefined
}

/** About how many layers a plate will have: OrcaSlicer rests each part on the bed, so the
 * tallest part decides, with a first layer of its own height and any raft below. */
export function estimateLayers(heights: readonly number[], process: Record<string, string | string[]>) {
  const number = (key: string) => {
    const value = process[key]
    const n = parseFloat(Array.isArray(value) ? (value[0] ?? '') : (value ?? ''))
    return Number.isFinite(n) ? n : undefined
  }
  const layer = number('layer_height') ?? 0.2
  const first = number('initial_layer_print_height') ?? layer
  const raft = Math.max(0, Math.round(number('raft_layers') ?? 0))
  const tallest = Math.max(0, ...heights)
  if (!(layer > 0) || tallest <= first) return 1 + raft
  return Math.ceil((tallest - first) / layer - 1e-6) + 1 + raft
}

// Where each part of the work sits on the bar. Measured on a 10-core Mac: slicing up to the
// G-code phase takes 40% of a heavy job and 85% of a small one, G-code takes the rest.
const sliceEnd = 0.55
const layersEnd = 0.92
const finishEnd = 0.99
const start = 0.03
// Steps OrcaSlicer reports before G-code, in percent. The bar creeps toward the next one.
const steps = [5, 15, 25, 35, 50, 60, 70, 75, 80]

const slicingFraction = (percent: number) =>
  start + (Math.min(80, Math.max(0, percent)) / 80) * (sliceEnd - start)

export interface ProgressState {
  fraction: number
  stage: string
}

export class ProgressModel {
  private reached = 0
  private shown = 0
  // The first log block can take seconds to reach the disk on a heavy model, so the bar starts
  // moving toward the first steps of slicing at once.
  private ceiling = slicingFraction(25)
  private pace = 5
  private stage = 'Starting OrcaSlicer'
  private layers: number

  constructor(expectedLayers: number) {
    this.layers = Math.max(1, expectedLayers)
  }

  /** Takes in one log line. Returns true when it changed what is shown. */
  line(line: string) {
    const event = parseLogLine(line)
    // A percent of -1 carries a slicing warning, not progress.
    if (event.kind === 'other' || (event.kind === 'status' && event.percent < 0)) return false
    if (event.kind === 'finishing') return this.raise(layersEnd, finishEnd, 'Finishing G-code', 4)
    // While the G-code is written the bar creeps only a little ahead of the layer reached, so
    // that it never runs far ahead of the work and then sits still.
    const lead = 0.1 * (layersEnd - sliceEnd)
    if (event.layer !== undefined) {
      // A layer count that turns out too low is stretched, so the bar slows rather than stops.
      if (event.layer > this.layers) this.layers = Math.ceil(event.layer * 1.05)
      const done = event.layer / this.layers
      if (done >= 1) return this.raise(layersEnd, finishEnd, 'Finishing G-code', 4)
      const fraction = sliceEnd + done * (layersEnd - sliceEnd)
      return this.raise(fraction, Math.min(layersEnd, fraction + lead), 'Generating G-code', 4)
    }
    const label = stageLabel(event.message) ?? this.stage
    if (event.percent >= 80) return this.raise(sliceEnd, sliceEnd + lead, label, 4)
    const next = steps.find((s) => s > event.percent) ?? 80
    return this.raise(slicingFraction(event.percent), slicingFraction(next), label, 2)
  }

  private raise(fraction: number, ceiling: number, stage: string, pace: number) {
    // Later stages only ever move the bar forward; OrcaSlicer reports some steps out of order.
    if (fraction < this.reached) return false
    this.reached = fraction
    this.ceiling = Math.max(ceiling, fraction)
    this.stage = stage
    this.pace = pace
    this.shown = Math.max(this.shown, fraction)
    return true
  }

  /** Moves the bar a little toward the end of the current stage, as time passes with no news. */
  tick(seconds: number) {
    if (seconds <= 0 || this.shown >= this.ceiling) return
    this.shown += (this.ceiling - this.shown) * (1 - Math.exp(-seconds / this.pace))
  }

  get state(): ProgressState {
    return { fraction: Math.min(finishEnd, this.shown), stage: this.stage }
  }
}
