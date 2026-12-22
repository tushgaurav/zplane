import type { FilamentSettings, Settings } from './types'

export const filamentDiameter = 1.75
const materials = {
  PLA: { density: 1.24, fan: 100, flow: 12 },
  PETG: { density: 1.27, fan: 40, flow: 8 },
  ABS: { density: 1.04, fan: 0, flow: 11 },
  ASA: { density: 1.07, fan: 10, flow: 10 },
  TPU: { density: 1.21, fan: 70, flow: 3 },
  PA: { density: 1.14, fan: 0, flow: 7 },
}

export function properties(material: string) {
  const id = Object.keys(materials).find((key) => material.toUpperCase().includes(key))
  return materials[id as keyof typeof materials] ?? materials.PLA
}

/** Flexible types print slowly whatever the preset says. */
export const flexible = (material: string) => /TPU|TPE|FLEX|PEBA|SBS/i.test(material)

// Integers are counts. The cooling, retraction and pressure advance ranges match the expert settings.
export const filamentLimits = {
  diameter: { label: 'Filament diameter', min: 1, max: 3.2, unit: 'mm', step: 0.01, decimals: 2 },
  density: { label: 'Density', min: 0.5, max: 3.5, unit: 'g/cm³', step: 0.01, decimals: 2 },
  maxFlow: { label: 'Maximum volumetric speed', min: 0.5, max: 100, unit: 'mm³/s', step: 0.5, decimals: 1 },
  flowRatio: { label: 'Flow ratio', min: 0.5, max: 1.5, unit: '', step: 0.01, decimals: 3 },
  pressureAdvance: { label: 'Pressure advance', min: 0, max: 2, unit: '', step: 0.001, decimals: 3 },
  fanOffLayers: { label: 'No cooling for first', min: 0, max: 20, unit: 'layers', step: 1, decimals: 0 },
  fullFanLayer: { label: 'Full fan speed at layer', min: 0, max: 50, unit: '', step: 1, decimals: 0 },
  minLayerTime: { label: 'Minimum layer time', min: 0, max: 60, unit: 's', step: 1, decimals: 0 },
  retraction: { label: 'Retraction length', min: 0, max: 15, unit: 'mm', step: 0.1, decimals: 2 },
  retractSpeed: { label: 'Retraction speed', min: 1, max: 120, unit: 'mm/s', step: 1, decimals: 0 },
  zHop: { label: 'Z-hop', min: 0, max: 5, unit: 'mm', step: 0.1, decimals: 2 },
  minTravel: { label: 'Minimum retraction travel', min: 0, max: 20, unit: 'mm', step: 0.5, decimals: 1 },
} as const
export type FilamentNumber = keyof typeof filamentLimits
export const requiredNumbers = ['diameter', 'density', 'maxFlow', 'flowRatio'] as const
export const integerNumbers: readonly FilamentNumber[] = ['fanOffLayers', 'fullFanLayer']
const keys = ['name', 'vendor', ...Object.keys(filamentLimits)]

export const textLimit = 80
export function filamentText(value: unknown, label: string, limit = textLimit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x1F\x7F]/.test(value))
    throw new Error(`Enter a ${label} between 1 and ${limit} characters.`)
  return value.trim().normalize('NFC')
}
/** Letters, digits and + - . / space, such as PETG-CF or PLA+. */
export function materialType(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9+\-./ ]{0,23}$/.test(value.trim()))
    throw new Error('Enter a material type of up to 24 letters, digits and + - . /, such as PETG-CF.')
  return value.trim()
}

export function checkNumber(key: FilamentNumber, n: unknown) {
  const { label, min, max } = filamentLimits[key]
  if (
    typeof n !== 'number' ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integerNumbers.includes(key) && !Number.isInteger(n))
  )
    throw new Error(`${label} must be between ${min} and ${max}.`)
  return n
}

export function validateFilament(value: unknown): FilamentSettings {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new Error('Invalid filament settings.')
  const f = value as Record<string, unknown>
  filamentText(f.name, 'filament name')
  if (f.vendor !== undefined) filamentText(f.vendor, 'vendor name', 40)
  for (const key of Object.keys(filamentLimits) as FilamentNumber[])
    if (f[key] !== undefined || (requiredNumbers as readonly string[]).includes(key)) checkNumber(key, f[key])
  return f as unknown as FilamentSettings
}

/** Called from validate(): the material must be a built-in one unless the settings carry a filament. */
export function validateMaterial(s: Pick<Settings, 'material' | 'filament'>) {
  if (s.filament === undefined) return
  validateFilament(s.filament)
  materialType(s.material)
}

/** The values a built-in generic material has always used. */
export function builtInFilament(material: string): FilamentSettings {
  const m = properties(material)
  return {
    name: 'Generic ' + material,
    diameter: filamentDiameter,
    density: m.density,
    maxFlow: m.flow,
    flowRatio: 1,
  }
}

export function filamentOf(s: Pick<Settings, 'material' | 'filament'>): FilamentSettings {
  return s.filament ?? builtInFilament(s.material)
}

export function filamentName(s: Pick<Settings, 'material' | 'filament'>) {
  return filamentOf(s).name
}
