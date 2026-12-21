// Models for tests, made in code so that no large file sits in the repository.

type Point = [number, number, number]

function stl(triangles: Point[][]): ArrayBuffer {
  const buffer = new ArrayBuffer(84 + 50 * triangles.length)
  const view = new DataView(buffer)
  view.setUint32(80, triangles.length, true)
  let at = 84
  for (const triangle of triangles) {
    // The normal stays zero: OrcaSlicer works it out from the corners.
    at += 12
    for (const point of triangle) for (const v of point) (view.setFloat32(at, v, true), (at += 4))
    at += 2
  }
  return buffer
}

/** A box between two corners, in millimeters. */
export function box(min: Point, max: Point): ArrayBuffer {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const c = (i: number): Point => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0]
  // Two triangles per face, wound so the normals point out.
  const faces = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ]
  return stl(
    faces.flatMap(([a, b, cc, d]) => [
      [c(a), c(b), c(cc)],
      [c(a), c(cc), c(d)],
    ]),
  )
}

/** A rippled torus resting on the bed around (cx, cy): 2 × nu × nv triangles. 900 × 450 makes
 * the 810,000-triangle model the research measured. */
export function torus(nu: number, nv: number, cx = 110, cy = 110, R = 60, r = 25): ArrayBuffer {
  const point = (i: number, j: number): Point => {
    const u = (2 * Math.PI * (i % nu)) / nu
    const v = (2 * Math.PI * (j % nv)) / nv
    // A small ripple, so the mesh cannot be simplified away.
    const rr = r + 0.6 * Math.sin(7 * u) * Math.cos(5 * v)
    return [
      cx + (R + rr * Math.cos(v)) * Math.cos(u),
      cy + (R + rr * Math.cos(v)) * Math.sin(u),
      r + rr * Math.sin(v),
    ]
  }
  const grid: Point[][] = []
  let zmin = Infinity
  for (let i = 0; i < nu; i++) {
    grid.push([])
    for (let j = 0; j < nv; j++) {
      const p = point(i, j)
      grid[i].push(p)
      zmin = Math.min(zmin, p[2])
    }
  }
  // Rest it on the bed. Triangles share corners, so the corners move once, before use.
  for (const row of grid) for (const p of row) p[2] -= zmin
  const at = (i: number, j: number) => grid[i % nu][j % nv]
  const triangles: Point[][] = []
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)])
    }
  }
  return stl(triangles)
}
