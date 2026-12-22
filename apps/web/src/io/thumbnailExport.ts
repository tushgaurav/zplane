import { printerOf } from '../printers'
import type { ExportContext } from './exportGcode'
import { defaultThumbnails, thumbnailBlock, thumbnailSizes, withThumbnails } from './thumbnails'

/** The project's thumbnail sizes. Bambu Lab machines take a 3MF, never this G-code. Without a choice in
 * the project, the sizes the printer's OrcaSlicer preset asks for (`SliceResult.thumbnails`), then
 * Zplane's defaults. */
export const thumbnailSetting = ({ project }: Pick<ExportContext, 'project'>, vendor?: string) =>
  project.thumbnails ?? (printerOf(project.settings)?.output === '3mf' ? '' : (vendor ?? defaultThumbnails))

/** Add the plate's own picture to its G-code header. A failed render keeps the file usable. */
export async function addThumbnails(gcode: string, context: ExportContext, vendor?: string) {
  const sizes = thumbnailSizes(thumbnailSetting(context, vendor))
  if (!sizes.length) return gcode
  try {
    const { renderThumbnails } = await import('../thumbnailRender')
    const pngs = await renderThumbnails(context.plate.parts, context.project.color, sizes)
    return withThumbnails(
      gcode,
      pngs.map((png, i) => thumbnailBlock(png, sizes[i])),
    )
  } catch (error) {
    console.warn('G-code thumbnails were skipped.', error)
    return gcode
  }
}
