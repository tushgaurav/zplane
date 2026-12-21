// Read typeface.json glyph outlines into flat contours for Manifold. Outlines from a
// font may overlap within and between glyphs, so the caller unions them as a
// cross-section before extruding.

export type Typeface = {
  resolution: number
  glyphs: Record<string, { ha: number; o?: string } | undefined>
}
type Point = [number, number]

const area = (c: Point[]) =>
  c.reduce((a, [x, y], i) => a + x * c[(i + 1) % c.length][1] - c[(i + 1) % c.length][0] * y, 0) / 2

function outline(o: string, scale: number, dx: number, steps: number) {
  const contours: Point[][] = []
  const t = o.trim().split(/\s+/)
  let current: Point[] = []
  const at = (i: number): Point => [Number(t[i]) * scale + dx, Number(t[i + 1]) * scale]
  for (let i = 0; i < t.length;) {
    const cmd = t[i++]
    if (cmd === 'm') {
      current = [at(i)]
      contours.push(current)
      i += 2
    } else if (cmd === 'l') {
      current.push(at(i))
      i += 2
    } else if (cmd === 'q' || cmd === 'b') {
      // The end point comes first, then the control points.
      const end = at(i),
        c1 = at(i + 2),
        c2 = cmd === 'b' ? at(i + 4) : c1
      const start = current.at(-1)!
      for (let s = 1; s <= steps; s++) {
        const u = s / steps,
          v = 1 - u
        current.push(
          cmd === 'q'
            ? [
                v * v * start[0] + 2 * v * u * c1[0] + u * u * end[0],
                v * v * start[1] + 2 * v * u * c1[1] + u * u * end[1],
              ]
            : [
                v ** 3 * start[0] + 3 * v * v * u * c1[0] + 3 * v * u * u * c2[0] + u ** 3 * end[0],
                v ** 3 * start[1] + 3 * v * v * u * c1[1] + 3 * v * u * u * c2[1] + u ** 3 * end[1],
              ],
        )
      }
      i += cmd === 'q' ? 4 : 6
    } else throw new Error('This font has an outline that cannot be read.')
  }
  return contours.map((c) => {
    // Drop repeated points, including a closing point equal to the first.
    const kept = c.filter((p, k) => {
      const q = c[(k + 1) % c.length]
      return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6
    })
    return kept
  })
}

// Contours of one line of text, outer boundaries counterclockwise, centered on the
// origin. Size is the capital letter height in millimeters.
export function textContours(font: Typeface, text: string, size: number) {
  const h = font.glyphs.H?.o
  const cap = h
    ? Math.max(
        ...outline(h, 1, 0, 1)
          .flat()
          .map(([, y]) => y),
      )
    : font.resolution * 0.72
  const scale = size / cap
  const steps = Math.min(12, Math.max(3, Math.ceil(size / 2)))
  const contours: Point[][] = []
  let x = 0
  for (const char of text.replace(/\s/g, ' ')) {
    const glyph = font.glyphs[char] ?? font.glyphs['?']
    if (!glyph) continue
    const shapes = glyph.o ? outline(glyph.o, scale, x, steps).filter((c) => c.length > 2) : []
    // Fonts wind outer contours either way. Holes have the opposite sign and less area.
    if (shapes.reduce((a, c) => a + area(c), 0) < 0) shapes.forEach((c) => c.reverse())
    contours.push(...shapes)
    x += glyph.ha * scale
  }
  if (!contours.length) throw new Error('Type at least one letter or number.')
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity
  for (const c of contours)
    for (const [px, py] of c) {
      minX = Math.min(minX, px)
      maxX = Math.max(maxX, px)
      minY = Math.min(minY, py)
      maxY = Math.max(maxY, py)
    }
  const cx = (minX + maxX) / 2,
    cy = (minY + maxY) / 2
  return contours.map((c) => c.map(([px, py]) => [px - cx, py - cy] as Point))
}
