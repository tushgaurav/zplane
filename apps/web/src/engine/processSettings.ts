import { printerOf } from '../printers'
import { properties } from './materials'
import type { FilamentSettings, Settings } from './types'

export const seams = ['Back', 'Nearest', 'Aligned', 'Random'] as const
export const wallOrders = ['Inner first', 'Outer first'] as const
export const wallGenerators = ['Classic', 'Arachne'] as const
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
  // Quality
  firstLayerHeight: number
  firstLineWidth: number
  scarfSeam: boolean
  scarfLength: number
  ironingSpacing: number
  ironingFlow: number
  ironingSpeed: number
  // Walls
  wallGenerator: (typeof wallGenerators)[number]
  outerLineWidth: number
  innerLineWidth: number
  topLineWidth: number
  sparseLineWidth: number
  solidLineWidth: number
  supportLineWidth: number
  thinWalls: boolean
  oneWallFirstLayer: boolean
  // Infill
  infillOverlap: number
  // Speed
  outerWallSpeed: number
  innerWallSpeed: number
  sparseSpeed: number
  solidSpeed: number
  supportSpeed: number
  gapFillSpeed: number
  firstInfillSpeed: number
  // Travel
  minTravel: number
  avoidCrossing: boolean
  reduceInfillRetraction: boolean
  orderInfill: boolean
  // Supports
  buildPlateOnly: boolean
  supportTopGap: number
  interfaceLayers: number
  supportXY: number
  supportSpacing: number
  interfaceSpacing: number
  treeDensity: number
  // Adhesion
  skirtHeight: number
  brimGap: number
  raftLayers: number
  // Cooling
  fanOffLayers: number
  fullFanLayer: number
  minLayerTime: number
  // Extrusion
  flowRatio: number
  bridgeFlow: number
  pressureAdvance: number
}

export function expertDefaults(
  s: Pick<Settings, 'nozzle' | 'speed'> & Partial<Pick<Settings, 'layerHeight' | 'expert' | 'filament'>>,
): ExpertSettings {
  // A filament's cooling, retraction and pressure advance replace these defaults. Expert overrides still win.
  const f: Partial<FilamentSettings> = s.filament ?? {}
  const lineWidth = +(s.nozzle * 1.05).toFixed(4)
  // Feature widths follow the general line width, as the kernel does when they are unset.
  const width = s.expert?.lineWidth ?? lineWidth
  return {
    lineWidth,
    seam: 'Back',
    wallOrder: 'Inner first',
    infillAngle: 45,
    firstSpeed: Math.min(s.speed, 20),
    bridgeSpeed: 25,
    zHop: f.zHop ?? 0.4,
    retractSpeed: f.retractSpeed ?? 30,
    skirtLoops: 1,
    skirtDistance: 2,
    firstLayerHeight: s.layerHeight ?? 0.2,
    firstLineWidth: width,
    scarfSeam: false,
    scarfLength: 10,
    ironingSpacing: 0.1,
    ironingFlow: 10,
    ironingSpeed: 30,
    wallGenerator: 'Classic',
    outerLineWidth: width,
    innerLineWidth: width,
    topLineWidth: width,
    sparseLineWidth: width,
    solidLineWidth: width,
    supportLineWidth: width,
    thinWalls: false,
    oneWallFirstLayer: false,
    infillOverlap: 15,
    outerWallSpeed: s.speed,
    innerWallSpeed: s.speed,
    sparseSpeed: s.speed,
    solidSpeed: s.speed,
    supportSpeed: s.speed,
    // Unset, these follow the outer wall and first layer speeds in the kernel.
    gapFillSpeed: s.expert?.outerWallSpeed ?? s.speed,
    firstInfillSpeed: s.expert?.firstSpeed ?? Math.min(s.speed, 20),
    minTravel: f.minTravel ?? 2,
    avoidCrossing: false,
    // On in most OrcaSlicer presets.
    reduceInfillRetraction: true,
    orderInfill: true,
    buildPlateOnly: false,
    supportTopGap: 0.2,
    interfaceLayers: 2,
    supportXY: 0.35,
    supportSpacing: 2.5,
    interfaceSpacing: 0.5,
    treeDensity: 15,
    skirtHeight: 1,
    brimGap: 0,
    raftLayers: 0,
    fanOffLayers: f.fanOffLayers ?? 1,
    fullFanLayer: f.fullFanLayer ?? 3,
    minLayerTime: f.minLayerTime ?? 8,
    flowRatio: 1,
    bridgeFlow: 1,
    pressureAdvance: f.pressureAdvance ?? 0,
  }
}

// What the engine uses when an optional process setting is unset. The inspector
// shows these too, so a preset that omits a field never displays a misleading zero.
export function automatic(
  s: Pick<Settings, 'material' | 'printer' | 'machine'> & Pick<Partial<Settings>, 'filament'>,
) {
  return {
    topLayers: 4,
    bottomLayers: 3,
    supportAngle: 45,
    fan: properties(s.material).fan,
    retraction: s.filament?.retraction ?? printerOf(s)?.retraction ?? 0.8,
    brimWidth: 5,
    travelSpeed: 150,
  }
}

export function expertLimits(nozzle: number) {
  const width = (label: string) => ({
    label,
    min: +(nozzle * 0.9).toFixed(3),
    max: +(nozzle * 1.5).toFixed(3),
    unit: 'mm',
    step: 0.01,
    decimals: nozzle === 0.25 ? 4 : 3,
  })
  const speed = (label: string) => ({ label, min: 1, max: 600, unit: 'mm/s', step: 1, decimals: 0 })
  const count = (label: string, min: number, max: number, unit = '') => ({
    label,
    min,
    max,
    unit,
    step: 1,
    decimals: 0,
  })
  return {
    lineWidth: width('Line width'),
    infillAngle: { label: 'Infill angle', min: 0, max: 180, unit: '°', step: 1, decimals: 0 },
    firstSpeed: { label: 'First layer speed', min: 1, max: 250, unit: 'mm/s', step: 1, decimals: 0 },
    bridgeSpeed: { label: 'Bridge speed', min: 1, max: 250, unit: 'mm/s', step: 1, decimals: 0 },
    zHop: { label: 'Z-hop', min: 0, max: 5, unit: 'mm', step: 0.1, decimals: 2 },
    retractSpeed: { label: 'Retraction speed', min: 1, max: 120, unit: 'mm/s', step: 1, decimals: 0 },
    skirtLoops: count('Skirt loops', 1, 10),
    skirtDistance: { label: 'Skirt distance', min: 0, max: 30, unit: 'mm', step: 0.1, decimals: 1 },
    firstLayerHeight: {
      label: 'First layer height',
      min: 0.04,
      max: +(nozzle * 0.8).toFixed(3),
      unit: 'mm',
      step: 0.01,
      decimals: 2,
    },
    firstLineWidth: width('First layer line width'),
    scarfLength: { label: 'Scarf length', min: 1, max: 100, unit: 'mm', step: 1, decimals: 1 },
    ironingSpacing: { label: 'Ironing spacing', min: 0.05, max: 1, unit: 'mm', step: 0.01, decimals: 2 },
    ironingFlow: count('Ironing flow', 1, 100, '%'),
    ironingSpeed: speed('Ironing speed'),
    outerLineWidth: width('Outer wall line width'),
    innerLineWidth: width('Inner wall line width'),
    topLineWidth: width('Top surface line width'),
    sparseLineWidth: width('Sparse infill line width'),
    solidLineWidth: width('Solid infill line width'),
    supportLineWidth: width('Support line width'),
    infillOverlap: count('Infill/wall overlap', 0, 100, '%'),
    outerWallSpeed: speed('Outer wall speed'),
    innerWallSpeed: speed('Inner wall speed'),
    sparseSpeed: speed('Sparse infill speed'),
    solidSpeed: speed('Solid infill speed'),
    supportSpeed: speed('Support speed'),
    gapFillSpeed: speed('Gap fill speed'),
    firstInfillSpeed: {
      label: 'First layer infill speed',
      min: 1,
      max: 250,
      unit: 'mm/s',
      step: 1,
      decimals: 0,
    },
    minTravel: { label: 'Minimum retraction travel', min: 0, max: 20, unit: 'mm', step: 0.5, decimals: 1 },
    supportTopGap: { label: 'Top Z distance', min: 0, max: 2, unit: 'mm', step: 0.05, decimals: 2 },
    interfaceLayers: count('Top interface layers', 0, 10),
    supportXY: { label: 'Support/object XY distance', min: 0, max: 5, unit: 'mm', step: 0.05, decimals: 2 },
    supportSpacing: { label: 'Base pattern spacing', min: 0.2, max: 10, unit: 'mm', step: 0.1, decimals: 1 },
    interfaceSpacing: { label: 'Interface spacing', min: 0, max: 5, unit: 'mm', step: 0.05, decimals: 2 },
    treeDensity: count('Tree density', 5, 100, '%'),
    skirtHeight: count('Skirt height', 1, 20, 'layers'),
    brimGap: { label: 'Brim-object gap', min: 0, max: 5, unit: 'mm', step: 0.05, decimals: 2 },
    raftLayers: count('Raft layers', 0, 10),
    fanOffLayers: count('No cooling for first', 0, 20, 'layers'),
    fullFanLayer: count('Full fan speed at layer', 0, 50),
    minLayerTime: count('Minimum layer time', 0, 60, 's'),
    flowRatio: { label: 'Flow ratio', min: 0.8, max: 1.2, unit: '', step: 0.01, decimals: 3 },
    bridgeFlow: { label: 'Bridge flow ratio', min: 0.5, max: 1.5, unit: '', step: 0.01, decimals: 2 },
    pressureAdvance: { label: 'Pressure advance', min: 0, max: 2, unit: '', step: 0.001, decimals: 3 },
  }
}

export const expertNames = {
  seam: 'Seam position',
  wallOrder: 'Wall order',
  wallGenerator: 'Wall generator',
  scarfSeam: 'Scarf seam',
  thinWalls: 'Detect thin walls',
  oneWallFirstLayer: 'One wall on first layer',
  avoidCrossing: 'Avoid crossing walls',
  reduceInfillRetraction: 'Reduce infill retraction',
  orderInfill: 'Shorten infill travel',
  buildPlateOnly: 'On build plate only',
} as const

const choices = { seam: seams, wallOrder: wallOrders, wallGenerator: wallGenerators } as const
export const expertSwitches = [
  'scarfSeam',
  'thinWalls',
  'oneWallFirstLayer',
  'avoidCrossing',
  'reduceInfillRetraction',
  'orderInfill',
  'buildPlateOnly',
] as const
export const integers = [
  'skirtLoops',
  'skirtHeight',
  'interfaceLayers',
  'raftLayers',
  'fanOffLayers',
  'fullFanLayer',
] as const
// Line widths and the first layer height are limited by the nozzle, so they are dropped when it changes.
export const nozzleBound = [
  'lineWidth',
  'firstLineWidth',
  'outerLineWidth',
  'innerLineWidth',
  'topLineWidth',
  'sparseLineWidth',
  'solidLineWidth',
  'supportLineWidth',
  'firstLayerHeight',
] as const

export function validateExpert(expert: unknown, nozzle: number) {
  if (!expert || typeof expert !== 'object' || Array.isArray(expert))
    throw new Error('Invalid expert settings.')
  const limits = expertLimits(nozzle)
  for (const [key, value] of Object.entries(expert)) {
    if (Object.hasOwn(choices, key)) {
      const allowed: readonly string[] = choices[key as keyof typeof choices]
      if (typeof value !== 'string' || !allowed.includes(value))
        throw new Error('Choose an available seam position, wall order and wall generator.')
    } else if ((expertSwitches as readonly string[]).includes(key)) {
      if (typeof value !== 'boolean') throw new Error('Invalid expert option: ' + key)
    } else {
      if (!Object.hasOwn(limits, key)) throw new Error('Unknown expert setting.')
      const { min, max, label } = limits[key as keyof typeof limits]
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        ((integers as readonly string[]).includes(key) && !Number.isInteger(value))
      )
        throw new Error(`${label} must be between ${min} and ${max}.`)
    }
  }
}
