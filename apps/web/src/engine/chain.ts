// The kernel prints every line of a fill in the same direction and in the order
// it generated them, so the nozzle travels back along each line, or across a
// hole and back, and retracts before most of them. This reorders the lines of
// each fill by nearest end, the way slicers chain infill, and rewrites the moves
// between them. Walls, the order of features and the place where each fill ends
// are untouched, so everything after a fill is reached as the kernel planned it.

export type ChainOptions = {
  /** Bed centre, the origin of the kernel's path records. */
  center: [number, number]
  /** Travel at or above this length retracts, mm. */
  minTravel: number
  /** Skip the retraction for travel between fill lines that crosses no wall or surface. */
  inside: boolean
  /** For the time model: mm/s, mm/s², the speed a move may start and stop at in mm/s,
   * and the seconds a retraction and its return take. */
  travelSpeed: number
  accel: number
  jerk: number
  retract: number
  /** The layer time the kernel slows small layers down to, s. Chaining never takes a layer below it. */
  minLayerTime?: number
}
/** Totals for a print: seconds from the model below and counts. `saved` is what chaining removed. */
export type ChainStats = { travel: number; retracts: number; savedTravel: number; savedRetracts: number }
export const chainStats = (): ChainStats => ({ travel: 0, retracts: 0, savedTravel: 0, savedRetracts: 0 })

type Path = {
  /** First line of the move that reaches it, and its last extrusion. */
  first: number
  last: number
  retract: boolean
  /** Its travel record and the record of its last extrusion. Records the kernel kept
   * for moves too short to write may sit between them and travel with the path. */
  record: number
  lastRecord: number
  /** "X… Y…" as written, start first. */
  at: string[]
  x: number[]
  y: number[]
  e: string[]
  feed: number[]
  /** Printed at one feed rate, so it may run backwards. */
  even?: boolean
}
type Run = { from: [number, number]; paths: Path[] }
type Template = { before: string[]; after: string[] }

const fills = new Set(['Sparse infill', 'Internal solid infill', 'Gap infill'])
// Paths ordered together. Longer fills are ordered in pieces to bound the search.
const longest = 1500

// A straight move of length d that starts and ends at speed v0 and may reach v.
function ramp(d: number, v: number, a: number, v0: number) {
  if (!(d > 0)) return 0
  if (v0 >= v || !(a > 0)) return d / Math.max(v, 1e-9)
  const peak = Math.sqrt(v0 * v0 + a * d)
  return peak <= v ? (2 * (peak - v0)) / a : (2 * (v - v0)) / a + (d - (v * v - v0 * v0) / a) / v
}
// A travel between two fill lines, as the kernel's estimate times it.
const seconds = (d: number, o: ChainOptions) => ramp(d, o.travelSpeed, o.accel, o.jerk)

/** The kernel's own totals for the pass that was chained, and its limits. */
export type Estimate = {
  time_estimate: number
  time_extrude: number
  time_travel: number
  machine_limits?: {
    max_speed_z: number
    max_accel_z: number
    jerk_z: number
    jerk_xy: number
    accel_travel: number
  }
}
/**
 * Seconds that `saved` takes off the kernel's estimate. The estimate was made before
 * chaining, so the travel model is scaled to the travel time the kernel counted and
 * a retraction costs what it cost in that estimate.
 */
export function savedSeconds(
  saved: Pick<ChainStats, 'savedTravel' | 'savedRetracts'>,
  all: ChainStats,
  kernel: Estimate,
  hop: number,
) {
  const m = kernel.machine_limits
  // The estimate counts a lift and its return as travel.
  const lift = m && hop > 0 ? 2 * ramp(hop, m.max_speed_z, m.max_accel_z, m.jerk_z) : 0
  const flat = kernel.time_travel - all.retracts * lift
  const scale = all.travel > 0 && flat > 0 ? Math.min(1.5, Math.max(0.5, flat / all.travel)) : 1
  // Everything but extrusion and travel is retracting and priming.
  const cycle = all.retracts
    ? Math.max(0, kernel.time_estimate - kernel.time_extrude - kernel.time_travel) / all.retracts
    : 0
  // A retraction also brings the moves on both sides of it to a stop.
  const stop = m && m.accel_travel > 0 ? (2 * m.jerk_xy) / m.accel_travel : 0
  const seconds = saved.savedTravel * scale + saved.savedRetracts * (cycle + lift + stop)
  return Math.max(0, Math.min(seconds, 0.9 * (kernel.time_estimate - kernel.time_extrude)))
}
const far = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by)

// Nearest free end from each position in turn. The last path stays last and keeps
// its direction, so the fill ends where it always did. Where a move may stay down
// inside the part, the few nearest ends are compared by time, retraction included.
function order({ from, paths }: Run, o: ChainOptions, cross: Crosses | undefined) {
  const n = paths.length - 1,
    used = new Uint8Array(n),
    out: [number, boolean][] = [],
    // Candidates, nearest first: squared distance, path and whether it runs backwards.
    near = new Float64Array(cross ? 4 : 1),
    pick = new Int32Array(near.length),
    flips = new Uint8Array(near.length)
  let [x, y] = from
  const offer = (d: number, i: number, flip: number) => {
    let k = near.length - 1
    if (d >= near[k]) return
    for (; k > 0 && near[k - 1] > d; k--) {
      near[k] = near[k - 1]
      pick[k] = pick[k - 1]
      flips[k] = flips[k - 1]
    }
    near[k] = d
    pick[k] = i
    flips[k] = flip
  }
  for (let k = 0; k < n; k++) {
    near.fill(Infinity)
    for (let i = 0; i < n; i++) {
      if (used[i]) continue
      const p = paths[i],
        end = p.x.length - 1
      offer((p.x[0] - x) ** 2 + (p.y[0] - y) ** 2, i, 0)
      // Only a path printed at one feed rate can run backwards.
      if ((p.even ??= p.feed.every((f) => f === p.feed[0])))
        offer((p.x[end] - x) ** 2 + (p.y[end] - y) ** 2, i, 1)
    }
    let best = 0
    if (cross && near[0] >= o.minTravel * o.minTravel) {
      let least = Infinity
      for (let c = 0; c < near.length && near[c] < Infinity; c++) {
        const p = paths[pick[c]],
          end = flips[c] ? p.x.length - 1 : 0,
          d = Math.sqrt(near[c])
        const cost = seconds(d, o) + (cross(x, y, p.x[end], p.y[end]) ? o.retract : 0)
        if (cost < least) [best, least] = [c, cost]
        // Nothing further away can beat a move that stays down.
        if (cost === seconds(d, o)) break
      }
    }
    const p = paths[pick[best]],
      flip = !!flips[best],
      end = flip ? 0 : p.x.length - 1
    used[pick[best]] = 1
    out.push([pick[best], flip])
    x = p.x[end]
    y = p.y[end]
  }
  out.push([n, false])
  return out
}

// Whether a straight move crosses a wall, a surface or anything else of the layer that
// is not a fill. A move that crosses none of them stays inside the part.
function barriers(p: Float32Array, records: number[], cx: number, cy: number) {
  const size = 4,
    cells = new Map<number, number[]>(),
    wide: number[] = []
  const span = (ax: number, ay: number, bx: number, by: number) => [
    Math.floor(Math.min(ax, bx) / size),
    Math.floor(Math.max(ax, bx) / size),
    Math.floor(Math.min(ay, by) / size),
    Math.floor(Math.max(ay, by) / size),
  ]
  const key = (ix: number, iy: number) => (ix + 2048) * 4096 + iy + 2048
  for (const r of records) {
    const [x0, x1, y0, y1] = span(p[r * 8] + cx, p[r * 8 + 1] + cy, p[r * 8 + 4] + cx, p[r * 8 + 5] + cy)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) wide.push(r)
    else
      for (let ix = x0; ix <= x1; ix++)
        for (let iy = y0; iy <= y1; iy++) {
          const cell = cells.get(key(ix, iy))
          if (cell) cell.push(r)
          else cells.set(key(ix, iy), [r])
        }
  }
  const side = (ax: number, ay: number, bx: number, by: number, px: number, py: number) =>
    (bx - ax) * (py - ay) - (by - ay) * (px - ax)
  return (ax: number, ay: number, bx: number, by: number) => {
    const hit = (r: number) => {
      const cx0 = p[r * 8] + cx,
        cy0 = p[r * 8 + 1] + cy,
        cx1 = p[r * 8 + 4] + cx,
        cy1 = p[r * 8 + 5] + cy
      // The move has to pass from one side to the other. Passing exactly through an end still counts.
      if (side(cx0, cy0, cx1, cy1, ax, ay) * side(cx0, cy0, cx1, cy1, bx, by) >= 0) return false
      const a = side(ax, ay, bx, by, cx0, cy0),
        b = side(ax, ay, bx, by, cx1, cy1)
      return a * b <= 0 && (a !== 0 || b !== 0)
    }
    if (wide.some(hit)) return true
    const [x0, x1, y0, y1] = span(ax, ay, bx, by)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) return records.some(hit)
    for (let ix = x0; ix <= x1; ix++)
      for (let iy = y0; iy <= y1; iy++) if (cells.get(key(ix, iy))?.some(hit)) return true
    return false
  }
}
type Crosses = ReturnType<typeof barriers>

/**
 * Reorder the fills of one layer. `paths` and `widths` are rewritten in place to
 * match, and the new G-code is returned. A layer or fill that is not laid out as
 * expected is left exactly as it was.
 */
export function chainFills(
  layer: { gcode: string; paths: Float32Array; widths: Float32Array },
  o: ChainOptions,
  stats: ChainStats,
) {
  const lines = layer.gcode.split('\n'),
    runs: Run[] = [],
    // Records of everything extruded outside the fills.
    solid: number[] = [],
    p = layer.paths,
    records = p.length / 8,
    [cx, cy] = o.center
  const reaches = (r: number, px: number, py: number, extruding: boolean) =>
    p[r * 8 + 3] > 0 === extruding &&
    Math.abs(p[r * 8 + 4] + cx - px) < 0.01 &&
    Math.abs(p[r * 8 + 5] + cy - py) < 0.01
  const still = (r: number) =>
    Math.abs(p[r * 8 + 4] - p[r * 8]) < 0.01 && Math.abs(p[r * 8 + 5] - p[r * 8 + 1]) < 0.01
  // A complete retracting approach from this layer, reused when a new travel needs one.
  let template: Template | undefined,
    travelFeed = '',
    x = NaN,
    y = NaN,
    feed = 0,
    // The record of the next XY move, and of the travel in the approach being read.
    record = 0,
    travelRecord = 0,
    odd = false,
    fill = false,
    run: Run | undefined,
    // The approach being read: its lines, where it began and where the nozzle was.
    pending: string[] = [],
    start = 0,
    from: [number, number] = [NaN, NaN],
    target = '',
    // 1 retracted, 2 lifted, 3 travelled, 4 lowered, 5 primed.
    stage = 0,
    // The layer's time at its feed rates alone, which is less than it takes.
    naive = 0
  const end = () => {
    if (run && run.paths.length > 1) runs.push(run)
    run = undefined
    pending = []
    stage = 0
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line[0] !== 'G' || line[2] !== ' ' || (line[1] !== '0' && line[1] !== '1')) {
      if (line.startsWith(';TYPE:')) fill = fills.has(line.slice(6))
      end()
      continue
    }
    const words = line.split(' '),
      [, a, b, c] = words,
      tail = words[words.length - 1],
      f = tail[0] === 'F' ? Number(tail.slice(1)) : undefined
    if (f !== undefined) feed = f
    if (a[0] === 'X' && feed > 0)
      naive += (far(x, y, Number(a.slice(1)), Number(b?.slice(1))) || 0) / (feed / 60)
    if (a[0] === 'X') {
      if (b?.[0] !== 'Y') odd = true
      const nx = Number(a.slice(1)),
        ny = Number(b?.slice(1))
      // A wall that changes height while it prints carries a Z word before its E.
      const third = c?.[0] === 'Z' ? words[4] : c
      const e = third?.[0] === 'E' && third[1] !== '-' ? third : undefined,
        // Nothing but X, Y, an optional E and an optional F.
        plain = words.length === (e ? 4 : 3) + (f === undefined ? 0 : 1)
      // The kernel keeps a record for moves too short to be written. Step over those, and only those.
      while (record < records && !reaches(record, nx, ny, !!e)) if (!still(record++)) odd = true
      if (record >= records) odd = true
      if (!e) {
        stats.travel += seconds(far(x, y, nx, ny) || 0, o)
        if (fill && line[1] === '0' && plain && f !== undefined && stage < 3) {
          if (!stage) {
            start = i
            from = [x, y]
          }
          pending.push(line)
          target = a + ' ' + b
          travelFeed = tail
          travelRecord = record
          stage = 3
        } else end()
      } else if (!fill || !plain) {
        if (!fill && !odd) solid.push(record)
        end()
      } else {
        if (pending.length) {
          const plainTravel = stage === 3 && pending.length === 1
          if (plainTravel || stage === 5) {
            if (!plainTravel && !template) {
              const g0 = pending.findIndex((l) => l[1] === '0')
              template = { before: pending.slice(0, g0), after: pending.slice(g0 + 1) }
            }
            run ??= { from, paths: [] }
            run.paths.push({
              first: start,
              last: i,
              retract: !plainTravel,
              record: travelRecord,
              lastRecord: travelRecord,
              at: [target],
              x: [x],
              y: [y],
              e: [],
              feed: [],
            })
            pending = []
            stage = 0
          } else end()
        }
        const path = run?.paths.at(-1)
        // An extrusion with no approach of its own continues the path, or belongs to no run.
        if (path && path.last >= i - 1) {
          path.at.push(a + ' ' + b)
          path.x.push(nx)
          path.y.push(ny)
          path.e.push(e)
          path.feed.push(feed)
          path.last = i
          path.lastRecord = record
        } else end()
      }
      x = nx
      y = ny
      record++
    } else if (a[0] === 'E' && a[1] === '-') {
      stats.retracts++
      naive += o.retract
      if (fill && words.length === 3 && !stage) {
        start = i
        from = [x, y]
        pending = [line]
        stage = 1
      } else end()
    } else if (a[0] === 'E') {
      // Priming completes a retracting approach, lowered again if it was lifted.
      if (fill && words.length === 3 && ((stage === 3 && pending.length === 2) || stage === 4)) {
        pending.push(line)
        stage = 5
      } else end()
    } else if (
      a[0] === 'Z' &&
      fill &&
      words.length === 3 &&
      (stage === 1 || (stage === 3 && pending.length === 3))
    ) {
      pending.push(line)
      stage++
    } else end()
  }
  end()
  // Every XY move has its record. Anything else means the layer is not laid out as expected.
  while (record < records) if (!still(record++)) odd = true
  if (odd || !runs.length) return layer.gcode
  let changed = false,
    crosses: Crosses | undefined
  // A layer the kernel slowed for cooling must keep its time. The feed-rate time is short of
  // the real one, so this keeps such layers whole and leaves larger layers above the minimum.
  const budget = { seconds: o.minLayerTime ? naive - o.minLayerTime : Infinity }
  // Built for the first fill that needs it. Fills never move these records.
  const cross: Crosses | undefined = o.inside
    ? (ax, ay, bx, by) => (crosses ??= barriers(p, solid, cx, cy))(ax, ay, bx, by)
    : undefined
  for (const whole of runs)
    for (let k = 0; k < whole.paths.length; k += longest) {
      const paths = whole.paths.slice(k, k + longest)
      const before = whole.paths[k - 1]
      const piece: Run = { from: before ? [before.x.at(-1)!, before.y.at(-1)!] : whole.from, paths }
      if (paths.length > 1 && chain(piece, lines, layer, o, stats, template, travelFeed, cross, budget))
        changed = true
    }
  return changed ? lines.flat().join('\n') : layer.gcode
}

// Rewrites one run in `lines` (its first line takes the new text as an array, the rest
// become empty arrays) and in the records. Returns false when the run is left alone.
function chain(
  run: Run,
  lines: (string | string[])[],
  layer: { paths: Float32Array; widths: Float32Array },
  o: ChainOptions,
  stats: ChainStats,
  template: Template | undefined,
  travelFeed: string,
  cross: Crosses | undefined,
  budget: { seconds: number },
) {
  const { paths } = run,
    p = layer.paths,
    w = layer.widths
  // How the kernel decided to retract inside this fill: by travel length, or never.
  let byLength = true,
    never = true,
    was = 0,
    wasRetracts = 0
  let [x, y] = run.from
  paths.forEach((q, i) => {
    const d = far(x, y, q.x[0], q.y[0])
    was += seconds(d, o)
    if (q.retract) wasRetracts++
    if (i) {
      if (q.retract) never = false
      if (Math.abs(d - o.minTravel) > 0.05 && q.retract !== d >= o.minTravel) byLength = false
    }
    x = q.x.at(-1)!
    y = q.y.at(-1)!
  })
  if (!byLength && !never) return false
  let now = 0,
    nowRetracts = 0
  ;[x, y] = run.from
  const plan = order(run, o, cross).map(([i, flip], k) => {
    const q = paths[i],
      head = flip ? q.x.length - 1 : 0,
      foot = flip ? 0 : q.x.length - 1,
      d = far(x, y, q.x[head], q.y[head])
    // A long move retracts, unless it may stay down while it crosses nothing but fill.
    const need = byLength && d >= o.minTravel && (!cross || cross(x, y, q.x[head], q.y[head]))
    // The way in keeps the retraction it had.
    const retract = need || (!k && paths[0].retract)
    now += seconds(d, o)
    if (retract) nowRetracts++
    x = q.x[foot]
    y = q.y[foot]
    return { q, flip, retract }
  })
  // Also true of a fill that comes out as it went in.
  const saving = was + wasRetracts * o.retract - (now + nowRetracts * o.retract)
  if (saving <= 0 || saving > budget.seconds || (nowRetracts && !template)) return false
  budget.seconds -= saving

  const text: string[] = []
  // Each path owns the records from its travel up to the next path's travel.
  const first = paths[0].record,
    end = paths.at(-1)!.lastRecord + 1,
    old = p.slice(first * 8, end * 8),
    oldWidths = w.slice(first, end),
    ends = new Map(paths.map((q, i) => [q, (paths[i + 1]?.record ?? end) - first]))
  // Where the nozzle is: the three floats that end the last record written.
  let here = old.subarray(0, 3),
    at = first
  for (const { q, flip, retract } of plan) {
    const segments = q.e.length,
      go = `G0 ${q.at[flip ? segments : 0]} ${travelFeed}`
    text.push(...(retract ? [...template!.before, go, ...template!.after] : [go]))
    for (let n = 0; n < segments; n++) {
      const j = flip ? segments - 1 - n : n,
        speed = !n || (!flip && q.feed[j] !== q.feed[j - 1]) ? ` F${q.feed[j]}` : ''
      text.push(`G1 ${q.at[flip ? j : j + 1]} ${q.e[j]}${speed}`)
    }
    const travel = q.record - first,
      last = ends.get(q)! - 1,
      // The travel ends where the path now begins.
      entry = flip ? last * 8 + 4 : travel * 8 + 4
    p.set(here, at * 8)
    p[at * 8 + 3] = 0
    p.set(old.subarray(entry, entry + 3), at * 8 + 4)
    p[at * 8 + 7] = 0
    w[at++] = oldWidths[travel]
    for (let n = travel + 1; n <= last; n++) {
      const j = flip ? last + travel + 1 - n : n,
        from = j * 8 + (flip ? 4 : 0),
        to = j * 8 + (flip ? 0 : 4)
      p.set(old.subarray(from, from + 3), at * 8)
      p[at * 8 + 3] = old[j * 8 + 3]
      p.set(old.subarray(to, to + 3), at * 8 + 4)
      p[at * 8 + 7] = old[j * 8 + 7]
      w[at++] = oldWidths[j]
      here = old.subarray(to, to + 3)
    }
  }
  if (at !== end) throw new Error('Toolpath records went out of step.')
  for (let i = paths[0].first; i <= paths.at(-1)!.last; i++) lines[i] = []
  lines[paths[0].first] = text
  stats.savedTravel += was - now
  stats.savedRetracts += wasRetracts - nowRetracts
  return true
}
