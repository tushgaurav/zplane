import type { Layer, SliceResult, Settings } from '../engine'
import { defaultLimits, Planner } from '../engine/motion'
import { largestThumbnail } from './thumbnails'

export type GcodeView = SliceResult & {
  filename: string
  source: string
  bounds: [number, number, number, number]
  moves: number
  timed: boolean
  outside: boolean
  /** Height between the lowest and highest extrusion in mm. */
  rise: number
  /** Pauses, filament changes and other layer actions found in the file, by 1-based layer. */
  actions?: { layer: number; label: string }[]
  /** The file's own preview picture as a data URL, when it embeds one. */
  thumbnail?: string
}

const slicers =
  /(?:generated (?:with|by)\s+|^;\s*)(OrcaSlicer|PrusaSlicer|SuperSlicer|Slic3r|Cura(?:_SteamEngine)?|BambuStudio|Simplify3D|ideaMaker|Creality[_ ]Print|Zplane)\b/im
// Cura, PrusaSlicer and OrcaSlicer, Bambu Studio, KISSlicer, then Zplane and Simplify3D.
const layerMark = /^;\s*(?:LAYER:\s*-?\d+|LAYER_CHANGE|CHANGE_LAYER|BEGIN_LAYER|LAYER\s+\d+)/i
const tag = /^;\s*(TYPE|FEATURE|WIDTH|LINE_WIDTH|HEIGHT|LAYER_HEIGHT|TIME)\s*:\s*(.+)/i
const estimate = /(?:estimated printing time \(normal mode\)|total estimated time)\s*[:=]\s*([^;]+)/i
const weight = /^;\s*(?:total )?filament (?:used|weight) \[g\]\s*[:=]\s*(.+)/i
// Zplane's own action comments, then the OrcaSlicer and PrusaSlicer tags.
const actionTag = /^;\s*(?:ZPLANE_ACTION:(.{1,80})|(PAUSE_PRINT|COLOR_CHANGE|CUSTOM_GCODE)\b)/
const actionLabels: Record<string, string> = {
  PAUSE_PRINT: 'Pause',
  COLOR_CHANGE: 'Filament',
  CUSTOM_GCODE: 'G-code',
}

/** Zplane's preview role for a slicer's feature name, see `Layer.segments`. */
export function roleFor(name: string) {
  if (/support/i.test(name)) return 5
  if (/skirt|brim|raft|prime|purge|wipe tower|custom/i.test(name)) return 6
  if (/skin|solid|top|bottom|bridge|ironing|gap/i.test(name)) return 4
  if (/infill|fill/i.test(name)) return 3
  return 1
}

function clock(text: string) {
  let seconds = 0
  for (const [, n, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi))
    seconds += Number(n) * { d: 86400, h: 3600, m: 60, s: 1 }[unit.toLowerCase() as 'd' | 'h' | 'm' | 's']
  return seconds
}

// Only interpret movement for display. Printer setup, custom macros and firmware
// state are never executed. Layers follow the slicer's own markers when the file
// has them, so spiral vases and scarf seams stay one layer per revolution. Without
// markers a layer starts after a Z-only move, or once extrusion has climbed by a
// first-layer height.
export function parseGcode(text: string, filename: string, bed: Settings['bed']): GcodeView {
  if (text.includes('\0') || text.startsWith('GCDE'))
    throw Error('Choose plain-text G-code. Binary G-code is not supported.')
  const marked = new RegExp(layerMark.source, 'im').test(text)
  const view = parse(text, filename, bed, marked)
  // A stray comment can look like a layer marker. If the whole print landed on
  // one layer, read it again by height.
  const read = marked && view.layers.length === 1 && view.rise > 2 ? parse(text, filename, bed, false) : view
  const thumbnail = text.includes('; thumbnail begin') ? largestThumbnail(text) : undefined
  return thumbnail ? { ...read, thumbnail } : read
}

function parse(text: string, filename: string, bed: Settings['bed'], marked: boolean): GcodeView {
  const typed = /^;\s*(?:TYPE|FEATURE)\s*:/im.test(text)
  const at = text.indexOf('filament_diameter')
  const diameter = at < 0 ? 0 : Number(/[=:]\s*([\d.]+)/.exec(text.slice(at, at + 60))?.[1])
  const source = (slicers.exec(text.slice(0, 15000))?.[1] ?? 'G-code')
    .replace('_SteamEngine', '')
    .replace('BambuStudio', 'Bambu Studio')
    .replace('_', ' ')
  const reader = gcodeReader({ filename, bed, marked, typed, diameter, source })
  let pos = 0
  while (pos < text.length) {
    const end = text.indexOf('\n', pos)
    const raw = text.slice(pos, end < 0 ? undefined : end).trim()
    pos = end < 0 ? text.length : end + 1
    if (raw) reader.line(raw)
  }
  return reader.finish()
}

export interface ReaderOptions {
  filename: string
  bed: Settings['bed']
  /** The file has layer markers, see `layerMark`. */
  marked: boolean
  /** The file tags features with ;TYPE: or ; FEATURE:. */
  typed: boolean
  /** Filament diameter in mm. 0 when unknown. */
  diameter: number
  /** The slicer that wrote the file. */
  source: string
  /** Moves the preview keeps, and the error when there are more. */
  maxMoves?: number
  tooMany?: string
}

/**
 * Reads G-code one line at a time, so a file can be read while it streams in. `line` takes one trimmed,
 * non-empty line and `finish` returns the result. The whole-file reader above uses it too.
 */
export function gcodeReader({
  filename,
  bed,
  marked,
  typed,
  diameter,
  source,
  maxMoves = 2000000,
  tooMany = 'This G-code exceeds the two million move preview limit.',
}: ReaderOptions) {
  const section = Math.PI * ((diameter > 1 && diameter < 4 ? diameter : 1.75) / 2) ** 2
  const layers: Layer[] = []
  const warnings = new Set<string>()
  let x = 0,
    y = 0,
    z = 0,
    e = 0,
    relative = false,
    relativeE: boolean | undefined,
    feed = 0
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity
  let role = 1,
    width = 0,
    tagged = 0,
    height = 0.2,
    band = 0,
    moves = 0,
    total = 0,
    reported = 0,
    grams = 0,
    outside = false,
    low = Infinity,
    high = -Infinity
  const actions: { layer: number; label: string }[] = []
  // Start-up purge lines come before the first layer or feature marker. Skip them
  // so they are not drawn as a wall, counted as a layer or framed as the footprint.
  let started = !marked && !typed,
    pending = false,
    lifted = false
  let level: number | undefined
  let segments: number[] = [],
    widths: number[] = [],
    speeds: number[] = [],
    flows: number[] = [],
    travel: number[] = []
  // Time every move with a trapezoid planner and the limits the file sets, if any.
  const limits = { ...defaultLimits }
  const planner = new Planner(limits)
  let slots: number[] = [],
    filament = new Float32Array(8)
  const layerTimes = () => {
    const times = planner.finish(),
      roleTime = new Float32Array(8)
    for (let i = 0; i < times.length; i++) roleTime[slots[i]] += times[i]
    slots = []
    return roleTime
  }
  let carried = new Float32Array(8)
  function open(plane: number) {
    if (level !== undefined) {
      if (layers.length >= 10000) throw Error('This G-code exceeds the 10,000 layer preview limit.')
      layers.push(close())
      segments = []
      widths = []
      speeds = []
      flows = []
    } else {
      // Startup before the first layer counts toward it.
      carried = layerTimes()
    }
    // Bead height is the rise since the previous layer. Sequential prints and
    // rafts can step down or jump, so fall back to the slicer's tag.
    const rise = plane - (level ?? 0)
    height = rise >= 0.02 && rise <= 1.2 ? rise : tagged || height
    level = plane
    band ||= Math.min(1, Math.max(0.05, plane))
  }
  function close(): Layer {
    const roleTime = layerTimes().map((t, i) => t + carried[i])
    carried = new Float32Array(8)
    const roleFilament = filament
    filament = new Float32Array(8)
    return {
      z: level!,
      height,
      segments: new Float32Array(segments),
      widths: new Float32Array(widths),
      speeds: new Float32Array(speeds),
      flows: new Float32Array(flows),
      roleTime,
      roleFilament,
      seconds: roleTime.reduce((sum, t) => sum + t, 0),
    }
  }
  // Queue a move for timing once its layer is known.
  function plan(dx: number, dy: number, dz: number, de: number) {
    const xy = dx * dx + dy * dy > 1e-10
    planner.push(dx, dy, dz, de, feed / 60)
    slots.push(!xy || !started ? 7 : de > 0 ? role : 0)
  }
  function line(x1: number, y1: number, x2: number, y2: number, extrusion: number) {
    const length = Math.hypot(x2 - x1, y2 - y1)
    if (length < 0.00001) return
    const deposit = extrusion > 0
    if (deposit) total += extrusion
    if (!started) return
    if (++moves > maxMoves) throw Error(tooMany)
    if (deposit) {
      const plane = Number(z.toFixed(4))
      const drift = level === undefined ? Infinity : Math.abs(plane - level)
      if (level === undefined || (marked ? pending : (lifted && drift > 0.0001) || drift > band - 1e-6))
        open(plane)
      pending = lifted = false
      minX = Math.min(minX, x1, x2)
      minY = Math.min(minY, y1, y2)
      maxX = Math.max(maxX, x1, x2)
      maxY = Math.max(maxY, y1, y2)
      low = Math.min(low, z)
      high = Math.max(high, z)
      if (z < 0 || z > bed[2]) outside = true
    }
    // Hold travel until the next extrusion shows which layer it leads into.
    if (!deposit) {
      if (level !== undefined) travel.push(x1, y1, x2, y2, feed / 60)
      return
    }
    for (let i = 0; i < travel.length; i += 5) {
      segments.push(travel[i], travel[i + 1], travel[i + 2], travel[i + 3], 0)
      widths.push(0)
      speeds.push(travel[i + 4])
      flows.push(0)
    }
    travel = []
    segments.push(x1, y1, x2, y2, role)
    speeds.push(feed / 60)
    flows.push(feed > 0 ? (extrusion * section * feed) / 60 / length : 0)
    filament[role] += extrusion
    // Without a width tag, size the bead from the filament it consumed.
    const bead = width || (extrusion * section) / (length * height) + height * (1 - Math.PI / 4)
    widths.push(bead > 0.05 && bead < 3 ? bead : 0)
  }
  function read(raw: string) {
    if (raw[0] === ';') {
      const match = tag.exec(raw)
      if (match) {
        const key = match[1].toUpperCase()
        if (key === 'TIME') reported = Number(match[2]) || reported
        else if (key.endsWith('WIDTH')) width = Number(match[2]) || 0
        else if (key.endsWith('HEIGHT')) tagged = Number(match[2]) || tagged
        else {
          role = roleFor(match[2])
          if (!marked && !/custom/i.test(match[2])) started = true
        }
      } else if (layerMark.test(raw)) started = pending = true
      else if (actionTag.test(raw) && actions.length < 10000) {
        // Actions sit between a layer marker and that layer's first extrusion.
        const [, own, other] = actionTag.exec(raw)!
        const layer = layers.length + (level === undefined ? 1 : pending ? 2 : 1)
        actions.push({ layer, label: own?.trim() ?? actionLabels[other] })
      } else if (raw.includes('time')) reported = clock(estimate.exec(raw)?.[1] ?? '') || reported
      else if (raw.includes('[g]'))
        grams ||= (weight.exec(raw)?.[1] ?? '').split(',').reduce((sum, n) => sum + (Number(n) || 0), 0)
      return
    }
    if (raw.length > 4096) throw Error('G-code line too long.')
    const command = raw
      .split(';', 1)[0]
      .replace(/\([^)]*\)/g, '')
      .toUpperCase()
    if (command.startsWith('SET_VELOCITY_LIMIT')) {
      const accel = Number(/ACCEL=([\d.]+)/.exec(command)?.[1])
      if (accel > 0) limits.accelPrint = limits.accelTravel = limits.maxAccelXY = accel
      return
    }
    const m = /^(?:N\d+\s*)?([GM])0*(\d+)(?![\d.])/.exec(command)
    if (!m) return
    const id = m[1] + m[2]
    if (id === 'M201' || id === 'M203' || id === 'M204' || id === 'M205') {
      const value = (letter: string) =>
        Number(new RegExp(letter + '\\s*([\\d.]+)').exec(command.slice(4))?.[1])
      const set = (key: keyof typeof limits, n: number) => {
        if (n > 0 && n < 1e6) limits[key] = n
      }
      if (id === 'M201') set('maxAccelXY', value('X'))
      if (id === 'M203') {
        set('maxSpeedXY', value('X'))
        set('maxSpeedZ', value('Z'))
        set('maxSpeedE', value('E'))
      }
      if (id === 'M204') {
        set('accelPrint', value('P') || value('S'))
        set('accelTravel', value('T') || value('S'))
        set('accelRetract', value('R'))
      }
      if (id === 'M205') set('jerkXY', value('X'))
      return
    }
    // Klipper and RepRapFirmware keep M83 across G90. Slicers targeting Marlin
    // repeat it, so an explicit extruder mode always wins.
    if (id === 'M82' || id === 'M83') {
      relativeE = id === 'M83'
      return
    }
    if (id === 'G90' || id === 'G91') {
      relative = id === 'G91'
      return
    }
    if (id === 'G20') throw Error('Inch-mode G-code is not supported. Use millimeters.')
    if (id === 'G18' || id === 'G19') throw Error('Only XY arcs are supported in this preview.')
    if (!['G0', 'G1', 'G2', 'G3', 'G92'].includes(id)) return
    const args: Record<string, number> = {}
    for (const [, letter, value] of command.matchAll(/([XYZEFIJR])\s*([+-]?(?:\d+\.?\d*|\.\d+))/g)) {
      args[letter] = Number(value)
      if (Math.abs(args[letter]) > 1e8) throw Error('G-code value out of range.')
    }
    if (id === 'G92') {
      x = args.X ?? x
      y = args.Y ?? y
      z = args.Z ?? z
      e = args.E ?? e
      return
    }
    const next = (axis: string, now: number, rel: boolean) =>
      args[axis] === undefined ? now : args[axis] + (rel ? now : 0)
    const nx = next('X', x, relative),
      ny = next('Y', y, relative),
      nz = next('Z', z, relative),
      ne = next('E', e, relativeE ?? relative)
    if (nz !== z && !(ne > e && (nx !== x || ny !== y))) lifted = true
    const rise = nz - z
    z = nz
    if (Math.max(Math.abs(nx), Math.abs(ny), Math.abs(z)) > 10000)
      throw Error('Path coordinates exceed the preview range.')
    if (args.F > 0) feed = args.F
    if (id === 'G2' || id === 'G3') {
      // Approximate center-offset XY arcs with short chords.
      if (args.I === undefined && args.J === undefined) {
        warnings.add('Radius-only arcs appear as straight lines.')
        line(x, y, nx, ny, ne - e)
        plan(nx - x, ny - y, rise, ne - e)
      } else {
        const cx = x + (args.I ?? 0),
          cy = y + (args.J ?? 0),
          radius = Math.hypot(cx - x, cy - y)
        if (radius > 10000) throw Error('Arc radius exceeds the preview range.')
        const start = Math.atan2(y - cy, x - cx)
        let sweep = Math.atan2(ny - cy, nx - cx) - start
        if (id === 'G2' && sweep >= 0) sweep -= 2 * Math.PI
        if (id === 'G3' && sweep <= 0) sweep += 2 * Math.PI
        const steps = Math.min(2048, Math.max(2, Math.ceil(Math.abs(sweep) * Math.sqrt(radius / 0.12))))
        for (let k = 1; k <= steps; k++) {
          const angle = start + (k * sweep) / steps
          const px = k === steps ? nx : cx + radius * Math.cos(angle),
            py = k === steps ? ny : cy + radius * Math.sin(angle)
          line(x, y, px, py, (ne - e) / steps)
          plan(px - x, py - y, rise / steps, (ne - e) / steps)
          x = px
          y = py
        }
      }
    } else {
      line(x, y, nx, ny, ne - e)
      plan(nx - x, ny - y, rise, ne - e)
    }
    x = nx
    y = ny
    e = ne
  }
  function finish(): GcodeView {
    for (let i = 0; i < travel.length; i += 5) {
      segments.push(travel[i], travel[i + 1], travel[i + 2], travel[i + 3], 0)
      widths.push(0)
      speeds.push(travel[i + 4])
      flows.push(0)
    }
    if (level !== undefined) layers.push(close())
    if (!layers.length) throw Error('No extrusion paths found. Choose a plain-text FDM G-code file.')
    if (minX < 0 || minY < 0 || maxX > bed[0] || maxY > bed[1]) outside = true
    const timed = reported > 0 && Number.isFinite(reported)
    return {
      filename,
      source,
      bounds: [minX, minY, maxX, maxY],
      moves,
      timed,
      outside,
      rise: high - low,
      gcode: '',
      grams,
      meters: total / 1000,
      seconds: timed ? reported : Math.round(layers.reduce((sum, l) => sum + l.seconds!, 0)),
      layers,
      warnings: [...warnings],
      ...(actions.length && { actions: actions.filter((a) => a.layer <= layers.length) }),
    }
  }
  return { line: read, finish }
}

/**
 * Reads G-code as it arrives, without holding the whole text: lines are read as each chunk is decoded.
 * `onBytes` is told how many bytes have been read so far.
 */
export async function readGcodeStream(
  body: ReadableStream<Uint8Array>,
  options: ReaderOptions,
  onBytes?: (bytes: number) => void,
) {
  const reader = gcodeReader(options)
  const decoder = new TextDecoder()
  const chunks = body.getReader()
  let rest = '',
    bytes = 0
  for (;;) {
    const { done, value } = await chunks.read()
    if (done) break
    bytes += value.byteLength
    const text = rest + decoder.decode(value, { stream: true })
    let pos = 0
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', pos)) {
      const raw = text.slice(pos, end).trim()
      if (raw) reader.line(raw)
      pos = end + 1
    }
    rest = text.slice(pos)
    if (rest.length > 65536) throw Error('G-code line too long.')
    onBytes?.(bytes)
  }
  const last = (rest + decoder.decode()).trim()
  if (last) reader.line(last)
  return reader.finish()
}
