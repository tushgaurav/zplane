// Spiral vase output from the kernel needs three repairs before it can be printed:
// it has no floor, each loop sits one layer height too high (and the first one
// overlaps the second when the first layer height differs), and every layer
// change repeats the layer Z as a move whose feed rate the next extrusion inherits.
// This rebuilds the print as a regular floor followed by a spiral that starts on
// top of it with the flow ramping in, and ends with a loop that levels the rim.

export type VaseOptions = {
  /** Regular layer height, mm. */
  height: number
  /** Retraction length, mm. */
  retract: number
  /** Feed rates, mm/min. */
  retractFeed: number
  travelFeed: number
  zFeed: number
  hop: number
}

type XYZ = [number, number, number]
type Move = { g: number; x?: number; y?: number; z?: number; e?: number; f?: number }
type Segment = { from: XYZ; to: XYZ; e: number; feed: number }

// Longest move while the flow changes, mm.
const piece = 1
const firstLayer = /^; LAYER 0 /m

function read(line: string): Move | undefined {
  if (line[0] !== 'G' || (line[1] !== '0' && line[1] !== '1') || line[2] !== ' ') return
  const move: Move = { g: +line[1] }
  for (const word of line.split(' ')) {
    if (word[0] === ';') break
    const key = word[0]
    if (key === 'X') move.x = +word.slice(1)
    else if (key === 'Y') move.y = +word.slice(1)
    else if (key === 'Z') move.z = +word.slice(1)
    else if (key === 'E') move.e = +word.slice(1)
    else if (key === 'F') move.f = +word.slice(1)
  }
  return move
}
const extrudes = (m?: Move): m is Move & { e: number } =>
  !!m && m.e !== undefined && m.e > 0 && (m.x !== undefined || m.y !== undefined)
const span = (s: Segment) => Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
const fan = (lines: string[]) => lines.findLast((line) => /^M10[67]\b/.test(line))
// Where to add lines to a layer: before the empty string its final line break leaves behind.
const tail = (lines: string[]) => (lines.at(-1) === '' ? lines.length - 1 : lines.length)

/** Filament pushed through the nozzle by a file with relative extrusion, mm. */
export function extruded(chunks: string[]) {
  let total = 0
  for (const chunk of chunks)
    for (const line of chunk.split('\n')) {
      const move = read(line)
      if (extrudes(move)) total += move.e
    }
  return total
}

// The moves along `path` with the flow going from `start` to `end` of the full
// amount, cut short enough for the change to be gradual. `lift` shifts Z. With
// `level` the nozzle keeps its height instead of following the spiral.
function ramp(path: Segment[], start: number, end: number, lift: number, travelFeed: number, level = false) {
  const total = path.reduce((sum, s) => sum + span(s), 0) || 1
  const lines: string[] = []
  let done = 0,
    feed = 0,
    [x, y] = path[0].from
  for (const s of path) {
    // Separate outlines in one layer: move between them as the kernel does.
    if (Math.hypot(s.from[0] - x, s.from[1] - y) > 0.01) {
      lines.push(`G0 X${s.from[0].toFixed(3)} Y${s.from[1].toFixed(3)} F${travelFeed}`)
      feed = 0
    }
    const length = span(s),
      count = Math.max(1, Math.ceil(length / piece))
    for (let k = 1; k <= count; k++) {
      const a = (done + (length * (k - 1)) / count) / total,
        b = (done + (length * k) / count) / total,
        flow = start + ((end - start) * (a + b)) / 2
      const at = (axis: number) => s.from[axis] + ((s.to[axis] - s.from[axis]) * k) / count
      lines.push(
        `G1 X${at(0).toFixed(3)} Y${at(1).toFixed(3)}` +
          (level ? '' : ` Z${(at(2) + lift).toFixed(3)}`) +
          ` E${((s.e / count) * flow).toFixed(5)}` +
          (feed === s.feed ? '' : ` F${(feed = s.feed)}`),
      )
    }
    done += length
    ;[x, y] = s.to
  }
  return lines
}

/**
 * `spiral` holds the kernel's vase output, one entry per layer with the footer
 * last. `base` holds the first layers of a regular one-wall print of the same
 * model, which become the floor. Returns the finished print, the share of the
 * spiral's time that is still in it and the filament it uses in mm.
 */
export function finishVase(spiral: string[], base: string[], o: VaseOptions) {
  const head = spiral[0].search(firstLayer),
    cut = base.length ? base[0].search(firstLayer) : 0
  if (head < 0 || cut < 0) throw new Error('No complete printable toolpath was produced.')
  const parsed = spiral.map((chunk) => chunk.split('\n').map((line) => ({ line, move: read(line) })))
  const top = parsed.findLastIndex((steps) => steps.some((s) => extrudes(s.move)))
  // With no floor the first loop is printed level so it holds on the bed, and the spiral starts above it.
  const floor = base.length
    ? [spiral[0].slice(0, head) + base[0].slice(cut), ...base.slice(1)]
    : [spiral[0].replace(/^(G1 X\S+ Y\S+) Z\S+( E)/gm, '$1$2')]
  const out = [...floor]
  // Where the floor leaves the nozzle, and its fan.
  let rest: [number, number] | undefined, floorFan: string | undefined
  for (const chunk of floor) {
    const lines = chunk.split('\n')
    floorFan = fan(lines) ?? floorFan
    for (const line of lines) {
      const m = read(line)
      if (m && (m.x !== undefined || m.y !== undefined)) rest = [m.x ?? rest?.[0] ?? 0, m.y ?? rest?.[1] ?? 0]
    }
  }

  // The nozzle and feed rate as the kernel tracks them through its own output.
  const at: XYZ = [0, 0, 0]
  let feed = 0,
    spiralFan: string | undefined,
    begun = false,
    all = 0,
    used = 0
  parsed.forEach((steps, i) => {
    const kept = i >= floor.length,
      loop = steps.some((s) => extrudes(s.move)),
      entry = kept && loop && !begun,
      lines: string[] = [],
      path: Segment[] = []
    let first = true,
      own = false,
      stale = false,
      broken = false,
      cost = 0
    for (const { line, move } of steps) {
      if (!move) {
        own ||= /^M10[67]\b/.test(line)
        if (kept) lines.push(line)
        continue
      }
      const from: XYZ = [...at]
      at[0] = move.x ?? at[0]
      at[1] = move.y ?? at[1]
      at[2] = move.z ?? at[2]
      if (extrudes(move)) {
        feed = move.f ?? feed
        const segment: Segment = { from, to: [...at], e: move.e, feed }
        cost += feed ? span(segment) / feed : 0
        broken ||= stale && path.length > 0
        path.push(segment)
        // The entry loop is written once its whole length is known.
        if (kept && !entry)
          lines.push(
            line.replace(/ Z[\d.]+/, ` Z${(at[2] - o.height).toFixed(3)}`) +
              (stale && move.f === undefined ? ` F${feed}` : ''),
          )
        stale = false
      } else {
        // The layer change repeats a height the nozzle is already at, and leaves its feed rate behind.
        const repeat = first && move.z !== undefined && move.x === undefined && move.e === undefined
        if (path.length) stale = true
        // The entry loop gets its own approach from the floor.
        if (kept && !repeat && !entry) {
          lines.push(
            move.z === undefined ? line : line.replace(/ Z[\d.]+/, ` Z${(move.z - o.height).toFixed(3)}`),
          )
          stale ||= move.f !== undefined
        }
      }
      first = false
    }
    all += cost
    if (!kept) {
      spiralFan = fan(steps.map((s) => s.line)) ?? spiralFan
      return
    }
    // Empty layers above the print and the footer pass through untouched.
    if (i > top || !loop) return void out.push(spiral[i])
    used += cost
    if (entry) {
      begun = true
      const [x, y, z] = path[0].from,
        far = !rest || Math.hypot(rest[0] - x, rest[1] - y) > 1,
        pull = far && o.retract > 0,
        body = lines.findIndex((line) => line.startsWith(';TYPE:'))
      lines.splice(
        body < 0 ? tail(lines) : body,
        0,
        ...(!own && spiralFan && spiralFan !== floorFan ? [spiralFan] : []),
        ...(pull ? [`G1 E-${o.retract.toFixed(4)} F${o.retractFeed}`] : []),
        ...(far && o.hop > 0 ? [`G1 Z${(z - o.height + o.hop).toFixed(3)} F${o.zFeed}`] : []),
        `G0 X${x.toFixed(3)} Y${y.toFixed(3)} F${o.travelFeed}`,
        `G1 Z${(z - o.height).toFixed(3)} F${o.zFeed}`,
        ...(pull ? [`G1 E${o.retract.toFixed(4)} F${o.retractFeed}`] : []),
      )
      lines.splice(tail(lines), 0, ...ramp(path, 0, 1, -o.height, o.travelFeed))
    }
    // Level the rim: one more loop at the final height while the flow fades out.
    const [start, end] = [path[0].from, path.at(-1)!.to]
    if (i === top && !entry && !broken && Math.hypot(start[0] - end[0], start[1] - end[1]) < 0.5) {
      lines.splice(tail(lines), 0, '; level rim', ...ramp(path, 1, 0, 0, o.travelFeed, true))
      used += cost
    }
    out.push(lines.join('\n'))
  })
  return { chunks: out, share: all ? used / all : 0, filament: extruded(out) }
}
