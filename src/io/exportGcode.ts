import type { SliceResult } from '../engine'
import type { Plate, Project } from '../project'

export type ExportContext = { project: Project; plate: Plate; index: number }

/** The G-code written to a file for one sliced plate. Additions made at export go
 * here, in order, so slicing stays independent of them and never has to run again. */
export async function exportGcode(result: SliceResult, _context: ExportContext): Promise<string> {
  return result.gcode
}
