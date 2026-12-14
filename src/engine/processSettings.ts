import { printerOf } from '../printers'
import { properties } from './materials'
import type { Settings } from './types'

export const seams = ['Back', 'Nearest', 'Aligned', 'Random'] as const
export const wallOrders = ['Inner first', 'Outer first'] as const
export interface ExpertSettings {
  lineWidth: number
  seam: (typeof seams)[number]
  wallOrder: (typeof wallOrders)[number]
  infillAngle: number
  firstSpeed: number
  bridgeSpeed: number
  zHop: number
  retractSpeed: number
  skirtLoops: number
  skirtDistance: number
}

export function expertDefaults(s: Pick<Settings, 'nozzle' | 'speed'>): ExpertSettings {
  return {
    lineWidth: +(s.nozzle * 1.05).toFixed(4),
    seam: 'Back',
    wallOrder: 'Inner first',
    infillAngle: 45,
    firstSpeed: Math.min(s.speed, 20),
    bridgeSpeed: 25,
    zHop: 0.4,
    retractSpeed: 30,
    skirtLoops: 1,
    skirtDistance: 2,
  }
}

// What the engine uses when an optional process setting is unset. The inspector
// shows these too, so a preset that omits a field never displays a misleading zero.
export function automatic(s: Pick<Settings, 'material' | 'printer' | 'machine'>) {
  return {
    topLayers: 4,
    bottomLayers: 3,
    supportAngle: 45,
    fan: properties(s.material).fan,
    retraction: printerOf(s)?.retraction ?? 0.8,
    brimWidth: 5,
    travelSpeed: 150,
  }
}

export function expertLimits(nozzle: number) {
  return {
    lineWidth: {
      label: 'Line width',
      min: +(nozzle * 0.9).toFixed(3),
      max: +(nozzle * 1.5).toFixed(3),
      unit: 'mm',
      step: 0.01,
      decimals: nozzle === 0.25 ? 4 : 3,
    },
    infillAngle: { label: 'Infill angle', min: 0, max: 180, unit: '°', step: 1, decimals: 0 },
    firstSpeed: { label: 'First layer speed', min: 1, max: 250, unit: 'mm/s', step: 1, decimals: 0 },
    bridgeSpeed: { label: 'Bridge speed', min: 1, max: 250, unit: 'mm/s', step: 1, decimals: 0 },
    zHop: { label: 'Z-hop', min: 0, max: 5, unit: 'mm', step: 0.1, decimals: 2 },
    retractSpeed: { label: 'Retraction speed', min: 1, max: 120, unit: 'mm/s', step: 1, decimals: 0 },
    skirtLoops: { label: 'Skirt loops', min: 1, max: 10, unit: '', step: 1, decimals: 0 },
    skirtDistance: { label: 'Skirt distance', min: 0, max: 30, unit: 'mm', step: 0.1, decimals: 1 },
  }
}

export function validateExpert(expert: unknown, nozzle: number) {
  if (!expert || typeof expert !== 'object' || Array.isArray(expert))
    throw new Error('Invalid expert settings.')
  const limits = expertLimits(nozzle)
  for (const [key, value] of Object.entries(expert)) {
    if (key === 'seam' || key === 'wallOrder') {
      const allowed: readonly string[] = key === 'seam' ? seams : wallOrders
      if (typeof value !== 'string' || !allowed.includes(value))
        throw new Error('Choose an available seam position and wall order.')
    } else {
      if (!Object.hasOwn(limits, key)) throw new Error('Unknown expert setting.')
      const { min, max, label } = limits[key as keyof typeof limits]
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        (key === 'skirtLoops' && !Number.isInteger(value))
      )
        throw new Error(`${label} must be between ${min} and ${max}.`)
    }
  }
}
