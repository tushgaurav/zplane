import type { SliceResult } from '../engine'
import { applyLayerActions } from '../engine/layerActions'
import type { Plate, Project } from '../project'

export type ExportContext = { project: Project; plate: Plate; index: number }

/** The G-code written to a file for one sliced plate. Additions made at export go
 * here, in order, so slicing stays independent of them and never has to run again. */
export async function exportGcode(result: SliceResult, context: ExportContext): Promise<string> {
  let gcode = result.gcode
  gcode = applyLayerActions(gcode, result.layers, context.plate.actions, context.project.settings)
  return gcode
}
