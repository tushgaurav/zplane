// OrcaSlicer's own figures for a print, from the statistics file it writes next to the G-code (or the
// summary at the end of the G-code when there is none), turned into the totals and per-layer times the
// Preview shows.
import { roleFor } from '../../io/gcode'
import type { Layer } from '../types'

export interface OrcaTotals {
  seconds: number
  grams: number
  meters: number
}
interface StatsLayer {
  z: number
  time: number
  travel: number
  features: [string, number][]
}
export interface OrcaStatistics extends OrcaTotals {
  layers: StatsLayer[]
}

const finite = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined)
const record = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/** Reads `plate_1.statistics.json`. Undefined when it is not in the expected shape. */
export function readStatistics(json: unknown): OrcaStatistics | undefined {
  const summary = record(record(json)?.summary)
  const time = finite(summary?.time)
  const filaments = Array.isArray(summary?.filaments) ? summary.filaments.map(record) : []
  const length = filaments.reduce((sum, f) => sum + (finite(f?.length) ?? 0), 0)
  const weight = finite(summary?.weight) ?? filaments.reduce((sum, f) => sum + (finite(f?.weight) ?? 0), 0)
  if (time === undefined) return
  const raw = record(json)?.layers
  const layers: StatsLayer[] = (Array.isArray(raw) ? raw : []).map((entry) => {
    const l = record(entry)
    return {
      z: finite(l?.z) ?? 0,
      time: finite(l?.time) ?? 0,
      travel: finite(l?.travel_time) ?? 0,
      features: Object.entries(record(l?.features) ?? {}).map(([name, f]) => [
        name,
        finite(record(f)?.time) ?? 0,
      ]),
    }
  })
  return { seconds: time, grams: weight, meters: length / 1000, layers }
}

const clock = (text: string) => {
  let seconds = 0
  for (const [, n, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g))
    seconds += Number(n) * { d: 86400, h: 3600, m: 60, s: 1 }[unit as 'd' | 'h' | 'm' | 's']
  return seconds
}

/** The totals from the summary OrcaSlicer writes at the end of its G-code. */
export function readSummary(tail: string): OrcaTotals | undefined {
  const value = (pattern: RegExp) => pattern.exec(tail)?.[1]
  const time = value(/^; estimated printing time \(normal mode\) = (.+)$/m)
  const length = Number(value(/^; filament used \[mm\] = ([\d.]+)/m))
  const weight = Number(
    value(/^; total filament used \[g\] = ([\d.]+)/m) ?? value(/^; filament used \[g\] = ([\d.]+)/m),
  )
  if (time === undefined || !Number.isFinite(length)) return
  return { seconds: clock(time), grams: Number.isFinite(weight) ? weight : 0, meters: length / 1000 }
}

// Preview slots: roles 0 to 6, then 7 for retraction, Z moves and waits. "Custom" is the start and end
// G-code: mostly heating waits.
const slotOf = (feature: string) => (feature === 'Custom' ? 7 : roleFor(feature))

/**
 * Gives each preview layer OrcaSlicer's own time per feature, scaled so the layers add up to `total`.
 * Layers line up by order when the counts match, otherwise by height. A statistics layer without a
 * preview layer adds its time to the one before, so nothing is lost.
 */
export function applyStatistics(layers: Layer[], stats: OrcaStatistics, total: number) {
  if (!layers.length || !stats.layers.length) return false
  const times = layers.map(() => new Float32Array(8))
  const byOrder = layers.length === stats.layers.length
  let j = 0
  stats.layers.forEach((s, i) => {
    if (byOrder) j = i
    else while (j + 1 < layers.length && layers[j + 1].z <= s.z + 1e-3) j++
    const slots = times[j]
    let counted = s.travel
    slots[0] += s.travel
    for (const [name, time] of s.features) {
      slots[slotOf(name)] += time
      counted += time
    }
    // Retractions, Z moves and waits are in the layer time but in no feature.
    if (s.time > counted) slots[7] += s.time - counted
  })
  const sum = times.reduce((a, t) => a + t.reduce((b, x) => b + x, 0), 0)
  const scale = sum > 0 ? total / sum : 0
  layers.forEach((layer, i) => {
    layer.roleTime = times[i].map((t) => t * scale)
    layer.seconds = layer.roleTime.reduce((a, t) => a + t, 0)
  })
  return true
}

/** Without statistics: Zplane's own motion model of each layer, scaled to OrcaSlicer's total. */
export function scaleModel(layers: Layer[], total: number) {
  const modeled = layers.reduce((sum, l) => sum + (l.seconds ?? 0), 0)
  const scale = modeled > 0 ? total / modeled : 0
  for (const layer of layers) {
    layer.roleTime = layer.roleTime?.map((t) => t * scale)
    layer.seconds = (layer.seconds ?? 0) * scale
  }
  return modeled
}
