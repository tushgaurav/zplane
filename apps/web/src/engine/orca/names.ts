// Which OrcaSlicer presets a Zplane project builds on. Zplane's printer and filament libraries come from the
// same upstream profiles, so the names line up: a machine preset is "<model> <nozzle> nozzle" or
// "<model> (<nozzle> nozzle)", and a filament preset is "<filament> @<where>", where <where> names a printer
// model, a vendor or OrcaSlicer's own library ("@System").
import type { OrcaBaseRequest } from '@zplane/bridge'
import { filamentOf } from '../materials'
import { printerOf } from '../../printers'
import type { Settings } from '../types'

/** Zplane's built-in printers and the OrcaSlicer machine model each one is. */
export const orcaModels: Record<string, string> = {
  'Creality Ender-3 V2': 'Creality Ender-3 V2',
  'Creality Ender-3 Pro': 'Creality Ender-3 Pro',
  'Creality Ender-5 Pro': 'Creality Ender-5 Pro (2019)',
  'Creality K1': 'Creality K1',
  'Bambu Lab A1': 'Bambu Lab A1',
  'Bambu Lab A1 mini': 'Bambu Lab A1 mini',
}

// Bambu Lab names its filament variants by a short code per printer.
const bambuCodes: Record<string, string> = { 'Bambu Lab A1': 'A1', 'Bambu Lab A1 mini': 'A1M' }

/** "0.4", "0.40": upstream spells nozzle sizes both ways. */
const nozzleNames = (n: number) => [...new Set([String(n), n.toFixed(1), n.toFixed(2)])]

/** OrcaSlicer machine models a Zplane printer may be, most likely first. Empty for "Custom Marlin". */
function modelsOf(s: Settings) {
  const printer = printerOf(s)
  if (!printer || !s.printer) return []
  if (!printer.user) return printer.frame === 'custom' ? [] : [orcaModels[s.printer] ?? s.printer]
  // A user printer added from the library is named "<vendor> <model>", with " (OrcaSlicer)" when that
  // clashed with a built-in printer. Upstream model names often start with the vendor already.
  const name = s.printer.replace(/ \(OrcaSlicer\)$/, '').trim()
  const words = name.split(' ')
  return [...new Set([name, ...(words.length > 1 ? [words.slice(1).join(' ')] : [])])]
}

/** What to ask `desktop.orca.resolveBase` for. */
export function baseRequest(s: Settings): OrcaBaseRequest {
  const models = modelsOf(s)
  const machine = models.flatMap((model) => [
    ...nozzleNames(s.nozzle).flatMap((n) => [`${model} (${n} nozzle)`, `${model} ${n} nozzle`]),
    // A user printer named exactly like a preset.
    ...(printerOf(s)?.user ? [model] : []),
  ])
  const name = filamentOf(s).name
  const model = models[0]
  const bambu = s.printer && bambuCodes[s.printer]
  const vendor = model?.split(' ')[0]
  const short = model?.split(' ').slice(1).join(' ')
  const filament = [
    ...(bambu
      ? [...(s.nozzle === 0.2 ? [`${name} @BBL ${bambu} 0.2 nozzle`] : []), `${name} @BBL ${bambu}`]
      : []),
    ...(model ? [`${name} @${model}-all`, ...(short ? [`${name} @${short}-all`] : [])] : []),
    ...(vendor && !bambu ? [`${name} @${vendor}`] : []),
    `${name} @System`,
    name,
  ]
  return {
    machine: [...new Set(machine)],
    layerHeight: s.layerHeight,
    ...(s.orcaProcess && { process: s.orcaProcess }),
    filament: [...new Set(filament)],
  }
}

/** Bambu Lab's own presets carry its printers' filament routines. On another printer a bare filament name
 * would match one of them ("Generic PLA" is Bambu Lab's), so only the user's own presets match by bare name. */
export function usableFilament(s: Settings, preset: { name: string; source: string } | undefined) {
  if (!preset) return false
  return (
    preset.source === 'user' || preset.name !== filamentOf(s).name || !!(s.printer && bambuCodes[s.printer])
  )
}
