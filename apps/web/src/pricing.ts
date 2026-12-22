import type { Settings } from './engine/types'

/** Typical retail prices for a 1 kg spool and a household electricity rate, as defaults for new projects. */
export type Region = {
  name: string
  currency: string
  locale: string
  /** Per kWh. */
  electricity: number
  /** Per kilogram, by material type. `other` covers anything not listed. */
  filament: Record<string, number> & { other: number }
}

// Typical 1 kg spools of 1.75 mm filament and average household electricity, December 2026.
// India: 3idea.in store-brand PLA, PETG and TPU 95A. ABS, ASA, PA and PC are estimates from the usual
// ratio to PLA. Electricity: EIA (US, September 2026), Eurostat (EU average, first half of 2026) and the
// Ofgem price cap (UK, October to December 2026). They are starting points, edited in the Filament dialog.
export const regions: Region[] = [
  {
    name: 'India',
    currency: 'INR',
    locale: 'en-IN',
    electricity: 9,
    filament: { PLA: 800, PETG: 800, ABS: 900, ASA: 1400, TPU: 1600, PA: 2600, PC: 2400, other: 1000 },
  },
  {
    name: 'United States',
    currency: 'USD',
    locale: 'en-US',
    electricity: 0.18,
    filament: { PLA: 20, PETG: 22, ABS: 22, ASA: 27, TPU: 35, PA: 50, PC: 35, other: 25 },
  },
  {
    name: 'Europe',
    currency: 'EUR',
    locale: 'de-DE',
    electricity: 0.28,
    filament: { PLA: 22, PETG: 24, ABS: 24, ASA: 30, TPU: 35, PA: 50, PC: 45, other: 28 },
  },
  {
    name: 'United Kingdom',
    currency: 'GBP',
    locale: 'en-GB',
    electricity: 0.26,
    filament: { PLA: 18, PETG: 20, ABS: 20, ASA: 25, TPU: 30, PA: 42, PC: 38, other: 23 },
  },
]
export const defaultRegion = regions[0]
export const regionOf = (name?: string) => regions.find((r) => r.name === name) ?? defaultRegion

/** What a project's costs are counted in. `watts` is absent to estimate the draw from the printer. */
export type CostSettings = { region: string; electricity: number; watts?: number }

export const costLimits = {
  electricity: { min: 0, max: 1000 },
  watts: { min: 5, max: 3000 },
}

const storageKey = 'zplane.region'
/** The region last chosen in this browser, for new projects. */
export function preferredRegion() {
  try {
    return regionOf(localStorage.getItem(storageKey) ?? undefined)
  } catch {
    return defaultRegion
  }
}
export function rememberRegion(name: string) {
  try {
    localStorage.setItem(storageKey, name)
  } catch {
    // Storage may be blocked. The project still keeps its own region.
  }
}

export function filamentPrice(region: Region, material: string) {
  const type = material.toUpperCase()
  // Longer names first, so PETG is not read as PET and PA-CF matches PA.
  const key = Object.keys(region.filament)
    .filter((k) => k !== 'other')
    .sort((a, b) => b.length - a.length)
    .find((k) => type.includes(k))
  return region.filament[key ?? 'other']
}

export function defaultCost(region = preferredRegion()): CostSettings {
  return { region: region.name, electricity: region.electricity }
}

/**
 * A rough average draw over a whole print: about 45 W for the electronics, motors, hotend and fans,
 * plus the bed, which needs more the larger and hotter it is. A 220 mm bed at 60 °C comes to about
 * 85 W and a 256 mm bed at 100 °C to about 150 W, in line with plug-in meter readings.
 */
export function estimatedWatts(s: Settings) {
  const [x, y] = s.bed
  const area = (x * y) / 1e6
  const bed = area * Math.max(0, s.bedTemp - 20) * 20
  return Math.round((45 + bed) / 5) * 5
}

type Costed = { settings: Settings; price: number; cost?: CostSettings }

/**
 * The cost settings a project prices with. A project saved before regions existed priced filament in
 * US dollars, so outside the United States it takes the region's price for its material instead.
 */
export function costOf(p: Costed) {
  const cost = p.cost ?? defaultCost()
  const region = regionOf(cost.region)
  const price = p.cost || region.currency === 'USD' ? p.price : filamentPrice(region, p.settings.material)
  return { ...cost, region, price, watts: cost.watts ?? estimatedWatts(p.settings), auto: !cost.watts }
}

export function breakdown(p: Costed, r: { seconds: number; grams: number }) {
  const c = costOf(p)
  const filament = (c.price * r.grams) / 1000
  const kWh = (c.watts * r.seconds) / 3600 / 1000
  const electricity = kWh * c.electricity
  return { ...c, filament, kWh, power: electricity, total: filament + electricity }
}

export function money(region: Region, n: number, digits = 2) {
  return new Intl.NumberFormat(region.locale, {
    style: 'currency',
    currency: region.currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n)
}

/** Total cost of a print, filament and electricity, formatted in the project's currency. */
export const totalCost = (p: Costed, r: { seconds: number; grams: number }) => {
  const b = breakdown(p, r)
  return money(b.region, b.total)
}
