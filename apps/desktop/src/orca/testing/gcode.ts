// Reading back what OrcaSlicer wrote, for tests.

export interface Bounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

/** The XY extent of every extruding move, and the objects the G-code names. */
export function readGcode(text: string) {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
  let x = 0
  let y = 0
  let relative = false
  const objects: { name: string; center?: [number, number] }[] = []
  const printing = new Set<string>()
  for (const line of text.split('\n')) {
    if (line.startsWith('EXCLUDE_OBJECT_DEFINE')) {
      const name = / NAME=(\S+)/.exec(line)?.[1] ?? ''
      const center = / CENTER=([-\d.]+),([-\d.]+)/.exec(line)
      objects.push({
        name,
        ...(center && { center: [Number(center[1]), Number(center[2])] as [number, number] }),
      })
      continue
    }
    const named = /^; printing object (.*) id:\d+ copy \d+$/.exec(line)
    if (named) printing.add(named[1])
    if (line.startsWith('G91')) relative = true
    if (line.startsWith('G90')) relative = false
    if (!/^G[0123] /.test(line)) continue
    const value = (axis: string) => {
      const match = new RegExp(` ${axis}(-?[\\d.]+)`).exec(line.split(';')[0])
      return match ? Number(match[1]) : undefined
    }
    const nx = value('X')
    const ny = value('Y')
    if (nx !== undefined) x = relative ? x + nx : nx
    if (ny !== undefined) y = relative ? y + ny : ny
    const e = value('E')
    if (e !== undefined && e > 0 && (nx !== undefined || ny !== undefined)) {
      bounds.minX = Math.min(bounds.minX, x)
      bounds.maxX = Math.max(bounds.maxX, x)
      bounds.minY = Math.min(bounds.minY, y)
      bounds.maxY = Math.max(bounds.maxY, y)
    }
  }
  return { bounds, objects, printing: [...printing] }
}
