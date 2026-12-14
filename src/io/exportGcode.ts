import type { SliceResult } from '../engine'
import type { Plate, Project } from '../project'
import { addThumbnails } from './thumbnailExport'

export type ExportContext = { project: Project; plate: Plate; index: number }

/** The G-code written to a file for one sliced plate. Additions made at export go
 * here, in order, so slicing stays independent of them and never has to run again. */
export async function exportGcode(result: SliceResult, context: ExportContext): Promise<string> {
  return addThumbnails(result.gcode, context)
}
