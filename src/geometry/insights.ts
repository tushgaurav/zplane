import type { Layer, SliceResult } from '../engine'

export type ColorMode = 'feature' | 'speed' | 'layerTime' | 'width' | 'flow'

export const colorModes: { id: ColorMode; label: string; unit: string; digits: number }[] = [
  { id: 'feature', label: 'Feature', unit: '', digits: 0 },
  { id: 'speed', label: 'Speed', unit: 'mm/s', digits: 0 },
  { id: 'layerTime', label: 'Layer Time', unit: 's', digits: 1 },
  { id: 'width', label: 'Line Width', unit: 'mm', digits: 2 },
  { id: 'flow', label: 'Volumetric Flow', unit: 'mm³/s', digits: 1 },
]

/** Feature names by slot: path roles 0 to 6, then 7 for everything that is not an XY move. */
export const featureNames = [
  'Travel',
  'Walls',
  '',
  'Sparse Infill',
  'Solid Infill',
  'Supports',
  'Skirt & Brim',
  'Retract & Z',
]

// A trimmed Turbo ramp: blue through green and yellow to red, like OrcaSlicer's
// legend, without the near-black ends so both light and dark themes keep contrast.
export const ramp = ['#3e5bd8', '#2c9ce6', '#1fc8b8', '#6adb5c', '#d1d93a', '#f7a32c', '#e5482b']

export function rampColor(t: number) {
  const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1)
  const i = Math.min(ramp.length - 2, Math.floor(x)),
    f = x - i
  const rgb = (hex: string) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16))
  const [a, b] = [rgb(ramp[i]), rgb(ramp[i + 1])]
  return (
    '#' +
    a
      .map((v, k) =>
        Math.round(v + (b[k] - v) * f)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

/** Why a mode cannot be shown for this result, or undefined when it can. */
export function unavailable(result: SliceResult, mode: ColorMode) {
  const layer = result.layers.find((l) => l.segments.length)
  if (mode === 'speed' || mode === 'flow') {
    if (!layer?.speeds || !result.layers.some((l) => l.speeds!.some((v) => v > 0)))
      return 'This file sets no feed rates.'
    if (mode === 'flow' && !result.layers.some((l) => l.flows?.some((v) => v > 0)))
      return 'This file has no extrusion amounts.'
  }
  if (mode === 'layerTime' && layer?.seconds === undefined) return 'No layer times for this file.'
  if (mode === 'width' && !result.layers.some((l) => l.widths.some((v) => v > 0)))
    return 'This file states no line widths.'
}

/** The value a move is colored by. NaN when it has none. */
export function moveValue(layer: Layer, i: number, mode: ColorMode) {
  if (mode === 'speed') return layer.speeds?.[i] ?? NaN
  if (mode === 'flow') return layer.flows?.[i] ?? NaN
  if (mode === 'layerTime') return layer.seconds ?? NaN
  if (mode === 'width') return layer.widths[i] > 0 ? layer.widths[i] : NaN
  return NaN
}

/** Lowest and highest value over the extrusion moves of the features shown, across all layers. */
export function valueRange(result: SliceResult, mode: ColorMode, shown: boolean[]) {
  let min = Infinity,
    max = -Infinity
  for (const layer of result.layers) {
    const s = layer.segments
    if (mode === 'layerTime') {
      let any = false
      for (let i = 4; i < s.length && !any; i += 5) any = s[i] > 0 && shown[s[i]]
      if (!any || layer.seconds === undefined) continue
      min = Math.min(min, layer.seconds)
      max = Math.max(max, layer.seconds)
      continue
    }
    for (let i = 0; i < s.length / 5; i++) {
      const role = s[i * 5 + 4]
      if (!role || !shown[role]) continue
      const v = moveValue(layer, i, mode)
      if (!(v > 0)) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  return min <= max ? { min, max } : undefined
}

export type FeatureRow = { slot: number; name: string; seconds: number; grams: number; meters: number }

/** Time, filament and travel per feature, summed over layers. Empty rows are left out. */
export function breakdown(result: SliceResult, gramsPerMm: number) {
  const seconds = new Float64Array(8),
    filament = new Float64Array(8),
    meters = new Float64Array(8)
  for (const layer of result.layers) {
    layer.roleTime?.forEach((t, i) => (seconds[i] += t))
    layer.roleFilament?.forEach((f, i) => (filament[i] += f))
    const s = layer.segments
    for (let i = 0; i < s.length; i += 5) meters[s[i + 4]] += Math.hypot(s[i + 2] - s[i], s[i + 3] - s[i + 1])
  }
  const rows: FeatureRow[] = []
  for (let slot = 0; slot < 8; slot++) {
    if (!featureNames[slot] || (!seconds[slot] && !filament[slot] && !meters[slot])) continue
    rows.push({
      slot,
      name: featureNames[slot],
      seconds: seconds[slot],
      grams: filament[slot] * gramsPerMm,
      meters: meters[slot] / 1000,
    })
  }
  const total = (key: 'seconds' | 'grams') => rows.reduce((sum, row) => sum + row[key], 0)
  return {
    rows,
    seconds: total('seconds'),
    grams: total('grams'),
    timed: result.layers[0]?.roleTime !== undefined,
  }
}

/** The moves of each role among the first `moves` of a layer, for drawing a layer up to one move. */
export function roleCounts(layer: Layer, moves: number) {
  const counts = new Array(7).fill(0)
  for (let i = 0; i < moves; i++) counts[layer.segments[i * 5 + 4]]++
  return counts
}
