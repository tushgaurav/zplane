import { Planner } from './motion'
import type { Layer } from './types'

/** Every typed array a layer owns, to transfer it from a worker without copying. */
export const layerBuffers = (l: Layer) =>
  [l.segments, l.widths, l.speeds, l.flows, l.roleTime, l.roleFilament].flatMap((a) =>
    a ? [a.buffer as ArrayBuffer] : [],
  )

/** Feature slots in per-layer totals: the path roles 0 to 6, then 7 for retraction, Z moves and waits. */
export const otherSlot = 7

export interface LayerMotion {
  /** Commanded feed rate in mm/s, one per move. */
  speeds: Float32Array
  /** Volumetric flow in mm³/s at the commanded feed rate, one per move. 0 for travel. */
  flows: Float32Array
  /** Modeled seconds per feature slot. */
  roleTime: Float32Array
  /** Filament in mm per feature slot. */
  roleFilament: Float32Array
  /** Moves that could not be matched to the G-code. 0 when every move has data. */
  unmatched: number
}

export type Cursor = { x: number; y: number; z: number; f: number }

// Read the number after a G-code word without allocating substrings.
function number(text: string, at: number) {
  let i = at + 1,
    sign = 1,
    value = 0,
    scale = 0
  if (text.charCodeAt(i) === 45) {
    sign = -1
    i++
  }
  for (; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 46) scale = 1
    else if (c >= 48 && c <= 57) {
      value = value * 10 + c - 48
      if (scale) scale *= 10
    } else break
  }
  return (sign * value) / (scale || 1)
}

/** Time one layer of the kernel's G-code (absolute XYZ, relative E) and attach
 * feed and flow to each preview move. XY moves follow the preview moves in order. */
export function measureLayer(
  gcode: string,
  segments: Float32Array,
  planner: Planner,
  cursor: Cursor,
  section: number,
): LayerMotion {
  const count = segments.length / 5
  const speeds = new Float32Array(count),
    flows = new Float32Array(count)
  const roleTime = new Float32Array(8),
    roleFilament = new Float32Array(8)
  const owner: number[] = [],
    extruded: number[] = []
  let k = 0,
    unmatched = 0,
    pos = 0
  while (pos < gcode.length) {
    let end = gcode.indexOf('\n', pos)
    if (end < 0) end = gcode.length
    const c0 = gcode.charCodeAt(pos),
      c1 = gcode.charCodeAt(pos + 1),
      c2 = gcode.charCodeAt(pos + 2)
    // G0 and G1 only. The kernel does not emit arcs.
    if (c0 === 71 && (c1 === 48 || c1 === 49) && c2 === 32) {
      let x = cursor.x,
        y = cursor.y,
        z = cursor.z,
        e = 0
      for (let i = pos + 2; i < end; i++) {
        const c = gcode.charCodeAt(i)
        if (c === 59) break
        if (gcode.charCodeAt(i - 1) !== 32) continue
        if (c === 88) x = number(gcode, i)
        else if (c === 89) y = number(gcode, i)
        else if (c === 90) z = number(gcode, i)
        else if (c === 69) e = number(gcode, i)
        else if (c === 70) cursor.f = number(gcode, i) / 60
      }
      const dx = x - cursor.x,
        dy = y - cursor.y
      let slot = -1
      if (dx * dx + dy * dy > 1e-10) {
        // Skip preview moves the G-code merged or dropped, within a short window.
        let match = -1
        for (let j = k; j < Math.min(count, k + 4); j++) {
          if (Math.abs(segments[j * 5 + 2] - x) < 0.003 && Math.abs(segments[j * 5 + 3] - y) < 0.003) {
            match = j
            break
          }
        }
        if (match >= 0) {
          // The preview keeps some zero-length moves. They take the speed of the move they precede.
          for (; k < match; k++) {
            const j = k * 5
            if (Math.abs(segments[j] - segments[j + 2]) + Math.abs(segments[j + 1] - segments[j + 3]) > 1e-4)
              unmatched++
            speeds[k] = cursor.f
          }
          k = match + 1
          slot = match
          const length = Math.sqrt(dx * dx + dy * dy + (z - cursor.z) ** 2)
          speeds[match] = cursor.f
          if (e > 0) flows[match] = (e * section * cursor.f) / length
        }
      }
      owner.push(slot)
      // Retraction and its recovery cancel out. Count filament on XY moves only.
      extruded.push(dx * dx + dy * dy > 1e-10 ? e : 0)
      planner.push(dx, dy, z - cursor.z, e, cursor.f)
      cursor.x = x
      cursor.y = y
      cursor.z = z
    }
    pos = end + 1
  }
  unmatched += count - k
  for (; k < count; k++) speeds[k] = cursor.f
  const times = planner.finish()
  for (let i = 0; i < times.length; i++) {
    const slot = owner[i] >= 0 ? segments[owner[i] * 5 + 4] : otherSlot
    roleTime[slot] += times[i]
    if (extruded[i] > 0) roleFilament[owner[i] >= 0 ? slot : otherSlot] += extruded[i]
  }
  return { speeds, flows, roleTime, roleFilament, unmatched }
}
