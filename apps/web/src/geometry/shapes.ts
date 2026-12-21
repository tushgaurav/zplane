// Parametric primitives in millimeters. Each one is a closed, outward-wound, Z-up
// triangle soup centered on XY with its base at Z = 0, ready for prepareMesh.

export type ShapeField = { key: string; label: string; value: number; min: number; max: number }
export type ShapeKind = 'Box' | 'Cylinder' | 'Sphere' | 'Cone' | 'Torus' | 'Tube'
export type ShapeParams = Record<string, number>

const field = (key: string, label: string, value: number, min = 0.4, max = 500): ShapeField => ({
  key,
  label,
  value,
  min,
  max,
})
export const shapeFields: Record<ShapeKind, ShapeField[]> = {
  Box: [field('width', 'Width', 20), field('depth', 'Depth', 20), field('height', 'Height', 20)],
  Cylinder: [field('diameter', 'Diameter', 20), field('height', 'Height', 20)],
  Sphere: [field('diameter', 'Diameter', 20)],
  Cone: [
    field('bottom', 'Bottom diameter', 20),
    field('top', 'Top diameter', 0, 0),
    field('height', 'Height', 20),
  ],
  Torus: [field('diameter', 'Outer diameter', 30), field('thickness', 'Ring thickness', 8)],
  Tube: [
    field('diameter', 'Outer diameter', 20),
    field('inner', 'Inner diameter', 14),
    field('height', 'Height', 20),
  ],
}
export const shapeKinds = Object.keys(shapeFields) as ShapeKind[]
export const shapeDefaults = (kind: ShapeKind) =>
  Object.fromEntries(shapeFields[kind].map((f) => [f.key, f.value])) as ShapeParams

// Explain a parameter combination that has no solid. Empty means it can be built.
export function shapeProblem(kind: ShapeKind, p: ShapeParams) {
  if (kind === 'Torus' && p.thickness >= p.diameter / 2)
    return 'Ring thickness must be less than half the outer diameter.'
  if (kind === 'Tube' && p.inner > p.diameter - 0.8)
    return 'Inner diameter must be at least 0.8 mm smaller than the outer diameter.'
  return ''
}

// Keep the chord sag at or below 0.01 mm, the same order as a fine STL export.
export const segments = (radius: number) =>
  Math.min(256, Math.max(32, 4 * Math.ceil(Math.PI / Math.acos(1 - Math.min(0.01 / radius, 1)) / 4)))

function soup(vertices: number[], faces: number[]) {
  const out = new Float32Array(faces.length * 3)
  faces.forEach((v, i) => out.set(vertices.slice(v * 3, v * 3 + 3), i * 3))
  return out
}

function box(w: number, d: number, h: number) {
  const v = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [
    i & 1 ? w / 2 : -w / 2,
    i & 2 ? d / 2 : -d / 2,
    i & 4 ? h : 0,
  ])
  const f = [
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7,
    5,
  ]
  return soup(v, f)
}

// Revolve a profile of [radius, z] points around Z. The profile runs counterclockwise
// in the radius-height plane: outward along the bottom, up the outside, inward on top.
// Points on the axis become single poles. A loop profile has no poles and closes on itself.
function lathe(profile: [number, number][], n: number, loop = false) {
  const vertices: number[] = [],
    faces: number[] = []
  const rings = profile.map(([r, z]) => {
    if (r === 0) {
      vertices.push(0, 0, z)
      return Array(n).fill(vertices.length / 3 - 1) as number[]
    }
    return Array.from({ length: n }, (_, j) => {
      const a = (2 * Math.PI * j) / n
      vertices.push(r * Math.cos(a), r * Math.sin(a), z)
      return vertices.length / 3 - 1
    })
  })
  for (let i = 0; i < (loop ? rings.length : rings.length - 1); i++) {
    const lo = rings[i],
      hi = rings[(i + 1) % rings.length]
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n
      if (lo[j] !== lo[k]) faces.push(lo[j], lo[k], hi[k])
      if (hi[j] !== hi[k]) faces.push(lo[j], hi[k], hi[j])
    }
  }
  return soup(vertices, faces)
}

export function buildShape(kind: ShapeKind, p: ShapeParams) {
  const problem = shapeProblem(kind, p)
  if (problem) throw new Error(problem)
  if (kind === 'Box') return box(p.width, p.depth, p.height)
  if (kind === 'Cylinder' || kind === 'Cone') {
    const [r0, r1] = kind === 'Cone' ? [p.bottom / 2, p.top / 2] : [p.diameter / 2, p.diameter / 2]
    const profile: [number, number][] = [
      [0, 0],
      [r0, 0],
      [r1, p.height],
      [0, p.height],
    ]
    return lathe(
      profile.filter((q, i) => i === 0 || i === 3 || q[0] > 0),
      segments(Math.max(r0, r1)),
    )
  }
  if (kind === 'Sphere') {
    const r = p.diameter / 2,
      n = segments(r),
      rows = n / 2
    return lathe(
      Array.from({ length: rows + 1 }, (_, i) => {
        const a = Math.PI * (i / rows - 0.5)
        return [i === 0 || i === rows ? 0 : r * Math.cos(a), r + r * Math.sin(a)]
      }),
      n,
    )
  }
  if (kind === 'Tube') {
    const ro = p.diameter / 2,
      ri = p.inner / 2
    const profile: [number, number][] = [
      [ri, 0],
      [ro, 0],
      [ro, p.height],
      [ri, p.height],
    ]
    return lathe(profile, segments(ro), true)
  }
  const t = p.thickness / 2,
    major = p.diameter / 2 - t,
    m = segments(t)
  return lathe(
    Array.from({ length: m }, (_, i) => {
      const a = (2 * Math.PI * i) / m - Math.PI / 2
      return [major + t * Math.cos(a), t + t * Math.sin(a)]
    }),
    segments(p.diameter / 2),
    true,
  )
}
