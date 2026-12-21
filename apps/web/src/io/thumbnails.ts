/** G-code preview pictures in the PrusaSlicer comment format, which Moonraker (Mainsail,
 * Fluidd), OctoPrint's Slicer Thumbnails plugin and many printer screens read. */

export type Size = [number, number]

/** Sizes written when a project states none. Mainsail's documentation asks for 32x32 for
 * its file list and 400x300 for the print dialog. Moonraker makes a 32x32 itself if absent. */
export const defaultThumbnails = '32x32,400x300'
export const thumbnailChoices = ['32x32,400x300', '32x32,300x300', '300x300', '']

const pattern = /^(?:[1-9]\d{1,2}x[1-9]\d{1,2})(?:,[1-9]\d{1,2}x[1-9]\d{1,2}){0,3}$/

/** Parse '32x32,300x300'. Empty means no thumbnails. Throws on anything else. */
export function thumbnailSizes(value: string): Size[] {
  if (!value) return []
  if (!pattern.test(value)) throw new Error('Invalid thumbnail sizes.')
  const sizes = value.split(',').map((s) => s.split('x').map(Number) as Size)
  if (sizes.some(([w, h]) => w < 16 || h < 16 || w > 512 || h > 512))
    throw new Error('Invalid thumbnail sizes.')
  return sizes
}

export const sizeLabel = (value: string) =>
  value ? value.replaceAll('x', '×').replaceAll(',', ' + ') : 'Off'

function base64(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** One block: the size field is the base64 length, rows of 78 characters like PrusaSlicer. */
export function thumbnailBlock(png: Uint8Array, [w, h]: Size) {
  const data = base64(png)
  const rows = [`; thumbnail begin ${w}x${h} ${data.length}`]
  for (let i = 0; i < data.length; i += 78) rows.push('; ' + data.slice(i, i + 78))
  rows.push('; thumbnail end', ';')
  return rows.join('\n')
}

/** Insert blocks after the summary comments at the very top, before any command,
 * so hosts that only scan the start of a file find them. OrcaSlicer's own files put them in a
 * thumbnail block right after its header block, so its G-code gets the same layout. */
export function withThumbnails(gcode: string, blocks: string[]) {
  if (!blocks.length) return gcode
  let at = 0
  while (at < gcode.length && gcode[at] === ';') {
    const end = gcode.indexOf('\n', at)
    if (end < 0) break
    at = end + 1
  }
  if (gcode.slice(0, at).includes('; HEADER_BLOCK_END\n'))
    return (
      gcode.slice(0, at) +
      '\n; THUMBNAIL_BLOCK_START\n;\n' +
      blocks.join('\n') +
      '\n; THUMBNAIL_BLOCK_END\n' +
      gcode.slice(at)
    )
  return gcode.slice(0, at) + ';\n' + blocks.join('\n') + '\n' + gcode.slice(at)
}

/** Read every PNG thumbnail block back. Blocks whose size field disagrees are skipped. */
export function readThumbnails(gcode: string) {
  const found: { width: number; height: number; png: Uint8Array }[] = []
  const head = gcode.slice(0, 4 * 1024 * 1024)
  for (const m of head.matchAll(/^; thumbnail begin (\d+)x(\d+) (\d+)\n([\s\S]*?)^; thumbnail end$/gm)) {
    const data = m[4].replace(/^; ?/gm, '').replace(/\s/g, '')
    if (data.length !== Number(m[3])) continue
    const binary = atob(data)
    const png = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) png[i] = binary.charCodeAt(i)
    found.push({ width: Number(m[1]), height: Number(m[2]), png })
  }
  return found
}

/** The largest embedded PNG as a data URL, for the G-code viewer. */
export function largestThumbnail(gcode: string) {
  const best = readThumbnails(gcode).sort((a, b) => b.width * b.height - a.width * a.height)[0]
  return best && pngSize(best.png) ? 'data:image/png;base64,' + base64(best.png) : undefined
}

/** Width and height from a PNG's IHDR chunk, or undefined if it is not a PNG. */
export function pngSize(png: Uint8Array): Size | undefined {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (png.length < 24 || signature.some((b, i) => png[i] !== b)) return
  if (String.fromCharCode(...png.subarray(12, 16)) !== 'IHDR') return
  const view = new DataView(png.buffer, png.byteOffset)
  return [view.getUint32(16), view.getUint32(20)]
}
