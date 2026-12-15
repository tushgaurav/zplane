/** Machine limits for the time model, in mm/s and mm/s². */
export interface MotionLimits {
  accelPrint: number
  accelTravel: number
  accelRetract: number
  maxAccelXY: number
  maxAccelZ: number
  maxSpeedXY: number
  maxSpeedZ: number
  maxSpeedE: number
  jerkXY: number
  jerkZ: number
  jerkE: number
}

/** Typical Marlin defaults, used for imported files that state no limits. */
export const defaultLimits: MotionLimits = {
  accelPrint: 1000,
  accelTravel: 1000,
  accelRetract: 1000,
  maxAccelXY: 1000,
  maxAccelZ: 100,
  maxSpeedXY: 500,
  maxSpeedZ: 12,
  maxSpeedE: 120,
  jerkXY: 8,
  jerkZ: 0.4,
  jerkE: 5,
}

/** The kernel reports the limits its own estimator applied. */
export function kernelLimits(l: Record<string, number>): MotionLimits {
  return {
    accelPrint: l.accel_print,
    accelTravel: l.accel_travel,
    accelRetract: l.accel_retract,
    maxAccelXY: l.max_accel_xy,
    maxAccelZ: l.max_accel_z,
    maxSpeedXY: l.max_speed_xy,
    maxSpeedZ: l.max_speed_z,
    maxSpeedE: l.max_speed_e,
    jerkXY: l.jerk_xy,
    jerkZ: l.jerk_z,
    jerkE: l.jerk_e,
  }
}

// Classic-jerk trapezoid planner in the style of Marlin and the OrcaSlicer
// estimator: per-axis speed, acceleration and jerk limits, a reverse pass so
// every block can stop in time and a forward pass so it can reach its speed.
// Blocks are queued for one layer, then timed together.
export class Planner {
  private n = 0
  private data = new Float64Array(0)
  constructor(readonly limits: MotionLimits) {}

  /** Queue a move by its axis deltas in mm and its feed rate in mm/s. Returns its index. */
  push(dx: number, dy: number, dz: number, de: number, feed: number) {
    const { limits: l } = this
    const xyz = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const length = xyz > 1e-6 ? xyz : Math.abs(de)
    if (this.n * 8 + 8 > this.data.length) {
      const grown = new Float64Array(Math.max(1024, this.data.length * 2))
      grown.set(this.data)
      this.data = grown
    }
    const d = this.data,
      j = this.n * 8
    d[j] = length
    if (length <= 1e-6) {
      d[j + 1] = d[j + 2] = d[j + 3] = d[j + 4] = d[j + 5] = 0
      d[j + 6] = 1
      d[j + 7] = 0
      return this.n++
    }
    const ux = dx / length,
      uy = dy / length,
      uz = dz / length,
      ue = de / length
    const ax = Math.abs(ux),
      ay = Math.abs(uy),
      az = Math.abs(uz),
      ae = Math.abs(ue)
    // Cap the feed and acceleration so no axis exceeds its own limit.
    let v = feed > 0 ? feed : l.maxSpeedXY
    if (ax * v > l.maxSpeedXY) v = l.maxSpeedXY / ax
    if (ay * v > l.maxSpeedXY) v = l.maxSpeedXY / ay
    if (az * v > l.maxSpeedZ) v = l.maxSpeedZ / az
    if (ae * v > l.maxSpeedE) v = l.maxSpeedE / ae
    let accel = xyz <= 1e-6 ? l.accelRetract : de > 0 ? l.accelPrint : l.accelTravel
    if (ax * accel > l.maxAccelXY) accel = l.maxAccelXY / ax
    if (ay * accel > l.maxAccelXY) accel = l.maxAccelXY / ay
    if (az * accel > l.maxAccelZ) accel = l.maxAccelZ / az
    // The highest speed it can start from or stop at without exceeding any axis jerk.
    let safe = v
    if (ax * safe > l.jerkXY) safe = l.jerkXY / ax
    if (ay * safe > l.jerkXY) safe = l.jerkXY / ay
    if (az * safe > l.jerkZ) safe = l.jerkZ / az
    if (ae * safe > l.jerkE) safe = l.jerkE / ae
    d[j + 1] = ux * v
    d[j + 2] = uy * v
    d[j + 3] = uz * v
    d[j + 4] = ue * v
    d[j + 5] = v
    d[j + 6] = accel > 0 ? accel : 1
    d[j + 7] = safe
    return this.n++
  }

  /** Time each queued move in seconds, starting and ending at rest, then clear the queue. */
  finish(): Float64Array {
    const n = this.n,
      d = this.data,
      l = this.limits
    this.n = 0
    const out = new Float64Array(n)
    if (!n) return out
    const jerks = [l.jerkXY, l.jerkXY, l.jerkZ, l.jerkE]
    // Highest entry speed from the junction with the previous move.
    const entry = new Float64Array(n + 1)
    for (let i = 0; i < n; i++) {
      const j = i * 8,
        v = d[j + 5]
      if (!v) continue
      let k = i - 1
      while (k >= 0 && !d[k * 8 + 5]) k--
      if (k < 0 || k < i - 1) {
        entry[i] = d[j + 7]
        continue
      }
      const p = k * 8,
        pv = d[p + 5]
      const junction = Math.min(pv, v)
      let factor = 1
      for (let a = 0; a < 4; a++) {
        const exit = (d[p + 1 + a] / pv) * junction,
          start = (d[j + 1 + a] / v) * junction
        const jerk =
          exit > start
            ? start > 0 || exit < 0
              ? exit - start
              : Math.max(exit, -start)
            : start < 0 || exit > 0
              ? start - exit
              : Math.max(-exit, start)
        if (jerk * factor > jerks[a]) factor = jerks[a] / jerk
      }
      entry[i] = Math.max(junction * factor, Math.min(d[j + 7], d[p + 7]))
    }
    // Reverse pass: each move must be able to slow to the next entry.
    for (let i = n - 1; i >= 0; i--) {
      const j = i * 8
      entry[i] = Math.min(entry[i], Math.sqrt(entry[i + 1] ** 2 + 2 * d[j + 6] * d[j]), d[j + 5] || 0)
    }
    // Forward pass: each move can only reach what it accelerates to.
    for (let i = 0; i < n; i++) {
      const j = i * 8
      entry[i + 1] = Math.min(entry[i + 1], Math.sqrt(entry[i] ** 2 + 2 * d[j + 6] * d[j]))
    }
    for (let i = 0; i < n; i++) {
      const j = i * 8,
        length = d[j],
        v = d[j + 5],
        a = d[j + 6]
      if (!v) continue
      const v0 = entry[i],
        v1 = entry[i + 1]
      const up = (v * v - v0 * v0) / (2 * a),
        down = (v * v - v1 * v1) / (2 * a)
      if (up + down <= length) out[i] = (v - v0) / a + (v - v1) / a + (length - up - down) / v
      else {
        const peak = Math.sqrt(Math.max(v0 * v0, v1 * v1, (2 * a * length + v0 * v0 + v1 * v1) / 2))
        out[i] = (2 * peak - v0 - v1) / a
      }
    }
    return out
  }
}
