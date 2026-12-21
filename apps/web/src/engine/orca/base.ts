// The vendor presets a job builds on, asked for once per printer, filament and layer height.
import type { OrcaApi, OrcaBase } from '@zplane/bridge'
import type { Settings } from '../types'
import { baseRequest, usableFilament } from './names'
import { onOrcaChange } from './status'

const cache = new Map<string, Promise<OrcaBase>>()
// Presets come from the installed OrcaSlicer, so a different one may have different presets.
onOrcaChange(() => cache.clear())

/** The base for these settings, from the cache when it was asked for before. */
export function resolveBase(orca: OrcaApi, s: Settings): Promise<OrcaBase> {
  const request = baseRequest(s)
  const key = JSON.stringify(request)
  let found = cache.get(key)
  if (!found) {
    found = orca.resolveBase(request).then((base) => {
      const { filament, ...rest } = base
      return usableFilament(s, filament) ? base : rest
    })
    // A failed request is asked again next time.
    found.catch(() => cache.delete(key))
    cache.set(key, found)
    // A project rarely uses more than a few combinations. Keep the newest.
    if (cache.size > 24) cache.delete(cache.keys().next().value!)
  }
  return found
}

/** Forgets every base, for example after the user changes their own OrcaSlicer presets. */
export const forgetBases = () => cache.clear()
