import { desktop } from '../desktop'
import type { ExpertSettings } from './processSettings'

export type Engine = 'zplane' | 'orca'
/** The slicer `slice()` runs: OrcaSlicer in the desktop app, Zplane's own engine on the website. */
export const activeEngine: Engine = desktop ? 'orca' : 'zplane'

// Settings OrcaSlicer has no equivalent for, so changing them would do nothing. Zplane's "Tree" support
// style is OrcaSlicer's slim tree, which has no density, and OrcaSlicer always orders infill lines itself.
// Everything else has an OrcaSlicer setting, see orca/settings.ts.
const orcaIgnores: Partial<Record<keyof ExpertSettings, string>> = {
  orderInfill: 'OrcaSlicer orders infill lines itself.',
  treeDensity: 'OrcaSlicer sets the density of tree supports itself.',
}

/** Why a setting does nothing with this slicer, to show in its place, or false when the slicer uses it. */
export function unsupported(key: string, engine: Engine = activeEngine): string | false {
  if (engine !== 'orca' || !Object.hasOwn(orcaIgnores, key)) return false
  return orcaIgnores[key as keyof ExpertSettings]!
}
