import { BufferGeometry, Float32BufferAttribute, ShapeUtils, Vector2, Vector3 } from 'three'

const tau = 2 * Math.PI
const { sin, cos } = Math
const range = <T>(count: number, f: (i: number) => T) => Array.from({ length: count }, (_, i) => f(i))
const polar = (a: number, r: number, z: number) => new Vector3(r * cos(a), r * sin(a), z)
const circle = (n: number, r: number, z: number, phase = 0) =>
  range(n, (i) => polar(phase + (tau * i) / n, r, z))

/** Rings wind CCW as viewed from above, progressing up the outside and down the inside. */
class Surface {
  vertices: number[] = []
  indices: number[] = []

  vertex(v: Vector3) {
    this.vertices.push(v.x, v.y, v.z)
    return this.vertices.length / 3 - 1
  }

  ring(points: Vector3[]) {
    return points.map((v) => this.vertex(v))
  }

  join(a: number[], b: number[]) {
    a.forEach((p, i) => {
      const j = (i + 1) % a.length
      this.indices.push(p, a[j], b[i], b[i], a[j], b[j])
    })
  }

  vessel(rings: Vector3[][]) {
    const strips = rings.map((points) => this.ring(points))
    for (let i = 1; i < strips.length; i++) this.join(strips[i - 1], strips[i])
    const bottom = this.vertex(new Vector3())
    const floor = this.vertex(new Vector3(0, 0, rings.at(-1)![0].z))
    strips[0].forEach((v, i, a) => this.indices.push(bottom, a[(i + 1) % a.length], v))
    strips.at(-1)!.forEach((v, i, a) => this.indices.push(floor, v, a[(i + 1) % a.length]))
    return this
  }

  finish(flat = false) {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(this.vertices, 3))
    geometry.setIndex(this.indices)
    const result = flat ? geometry.toNonIndexed() : geometry
    result.computeBoundingBox()
    const center = result.boundingBox!.getCenter(new Vector3())
    result.translate(-center.x, -center.y, -result.boundingBox!.min.z)
    result.computeVertexNormals()
    result.computeBoundingSphere()
    return result
  }
}

function helix() {
  const n = 320
  const twist = (z: number) => (1.85 * z) / 130
  const profile = (z: number) => {
    // Join the rounded belly, narrow waist and flared neck with continuous slopes.
    if (z <= 36) return 32 + 16 * sin((Math.PI * z) / 72)
    if (z <= 92) return 39 + 9 * cos((Math.PI * (z - 36)) / 56)
    return 30 + 16 * (1 - cos((z - 92) / 29))
  }
  const section = (z: number, inset = 0, depth = 1, sampleZ = z) =>
    range(n, (i) => {
      const a = (tau * i) / n
      const r = profile(sampleZ)
      const wave = cos(20 * a)
      const rib = (wave + 0.22 * (1 - wave * wave)) * r * 0.056 * depth
      return polar(a + twist(sampleZ), r + rib - inset, z)
    })

  const lipRadius = 1.55
  const rimZ = 130 - lipRadius
  const rings = [
    section(0, 0.55),
    section(0),
    section(0.18),
    ...range(64, (i) => section(1 + ((rimZ - 1) * i) / 63)),
    // Carry the fluting continuously over a rolled rim, including the hollow interior.
    ...range(10, (i) => {
      const angle = ((i + 1) * Math.PI) / 10
      return section(
        rimZ + lipRadius * sin(angle),
        lipRadius * (1 - cos(angle)),
        0.91 + 0.09 * cos(angle),
        rimZ,
      )
    }),
    ...range(62, (i) => section(rimZ - ((rimZ - 3.5) * (i + 1)) / 62, 3.1, 0.82)),
    section(2.8, 3.2, 0.82),
    section(2.4, 3.7, 0.82),
    section(2.4, 4.1, 0.82),
  ]
  return new Surface().vessel(rings).finish()
}

function planter() {
  const n = 12
  const ring = (r: number, z: number, step: number) => circle(n, r, z, (step * Math.PI) / n)
  return new Surface()
    .vessel([
      ring(29, 0, 0),
      ring(31, 2, 0),
      ring(38, 19, 1),
      ring(39, 36, 2),
      ring(46, 53, 3),
      ring(46, 70, 4),
      ring(46, 73, 4),
      ring(45, 74, 4),
      ring(42, 74, 4),
      ring(41, 73, 4),
      ring(41, 70, 4),
      ring(41, 53, 3),
      ring(34, 36, 2),
      ring(33, 19, 1),
      ring(26, 4, 0),
    ])
    .finish(true)
}

// A twenty-tooth involute gear with a 20° pressure angle and six lightening holes.
function gear() {
  const n = 20
  const pitch = 40
  const base = pitch * cos(Math.PI / 9)
  const involute = (r: number) => {
    const t = Math.acos(base / r)
    return Math.tan(t) - t
  }
  const half = Math.PI / (2 * n) + involute(pitch)
  const flank = range(8, (i) => base + ((44 - base) * i) / 7)
  const teeth = range(n, (i) => {
    const angle = (tau * i) / n
    return [
      polar(angle - half - 0.018, 35, 0),
      polar(angle - half, 35.65, 0),
      ...flank.map((r) => polar(angle - half + involute(r), r, 0)),
      ...[...flank].reverse().map((r) => polar(angle + half - involute(r), r, 0)),
      polar(angle + half, 35.65, 0),
      polar(angle + half + 0.018, 35, 0),
    ]
  }).flat()
  const bores = [new Vector3(), ...circle(6, 23, 0)]
  const shape = new Surface()
  const layers = [0, 0.55, 11.45, 12].map((z, i) => {
    const edge = i === 0 || i === 3
    const contours = [
      teeth.map((v) =>
        v
          .clone()
          .setLength(v.length() - (edge ? 0.46 : 0))
          .setZ(z),
      ),
      ...bores.map((center, j) =>
        circle(72, (j === 0 ? 9 : 6.5) + (edge ? 0.46 : 0), z).map((p) => p.add(center)),
      ),
    ]
    const rings = contours.map((c) => shape.ring(c))
    if (edge) {
      const [outline, ...holes] = contours.map((c) => c.map((p) => new Vector2(p.x, p.y)))
      const ids = rings.flat()
      for (const [a, b, c] of ShapeUtils.triangulateShape(outline, holes)) {
        if (i === 0) shape.indices.push(ids[a], ids[c], ids[b])
        else shape.indices.push(ids[a], ids[b], ids[c])
      }
    }
    return rings
  })
  for (let i = 1; i < layers.length; i++) {
    const prev = layers[i - 1]
    layers[i].forEach((ring, j) => (j === 0 ? shape.join(prev[j], ring) : shape.join(ring, prev[j])))
  }
  return shape.finish(true)
}

function knot() {
  const shape = new Surface()
  const rings = range(300, (i) => {
    const a = (tau * i) / 300
    const origin = new Vector3(
      16 * (sin(a) + 2 * sin(2 * a)),
      16 * (cos(a) - 2 * cos(2 * a)),
      -16 * sin(3 * a),
    )
    const tangent = new Vector3(
      cos(a) + 4 * cos(2 * a),
      -sin(a) + 4 * sin(2 * a),
      -3 * cos(3 * a),
    ).normalize()
    const normal = new Vector3(tangent.y, -tangent.x, 0).normalize()
    const binormal = tangent.cross(normal)
    return shape.ring(
      range(48, (j) => {
        const angle = (tau * j) / 48
        const p = origin
          .clone()
          .addScaledVector(normal, 8.8 * cos(angle))
          .addScaledVector(binormal, 8.8 * sin(angle))
        // Flatten only the three lowest patches of the tube into contact pads.
        p.z = Math.max(0, p.z + 21.5)
        return p
      }),
    )
  })
  rings.forEach((ring, i) => shape.join(ring, rings[(i + 1) % rings.length]))
  return shape.finish()
}

function cube() {
  const shape = new Surface()
  const letters = [
    [
      [-5, 6],
      [-2.6, 6],
      [0, 1.9],
      [2.6, 6],
      [5, 6],
      [1.3, 0],
      [5, -6],
      [2.6, -6],
      [0, -1.9],
      [-2.6, -6],
      [-5, -6],
      [-1.3, 0],
    ],
    [
      [-5, 6],
      [-2.5, 6],
      [0, 1.25],
      [2.5, 6],
      [5, 6],
      [1.1, -0.9],
      [1.1, -6],
      [-1.1, -6],
      [-1.1, -0.9],
    ],
    [
      [-4.75, 6],
      [4.75, 6],
      [4.75, 4],
      [-2, -4],
      [4.75, -4],
      [4.75, -6],
      [-4.75, -6],
      [-4.75, -4],
      [2, 4],
      [-4.75, 4],
    ],
  ]
  const faces = [
    (u: number, v: number, w: number) => new Vector3(w, u, v),
    (u: number, v: number, w: number) => new Vector3(u, -w, v),
    (u: number, v: number, w: number) => new Vector3(u, v, w),
  ]
  faces.forEach((project, i) => {
    const corners = [new Vector2(-10, -10), new Vector2(10, -10), new Vector2(10, 10), new Vector2(-10, 10)]
    const letter = letters[i].map(([x, y]) => new Vector2(x, y)).reverse()
    const ring = (points: Vector2[], w: number) => shape.ring(points.map((v) => project(v.x, v.y, w)))
    const front = ring(corners, 10)
    const rim = ring(letter, 10)
    const recess = ring(letter, 9.2)
    const back = ring(corners, -10)
    const ids = [...front, ...rim]
    for (const [a, b, c] of ShapeUtils.triangulateShape(corners, [letter]))
      shape.indices.push(ids[a], ids[b], ids[c])
    shape.join(rim, recess)
    for (const [a, b, c] of ShapeUtils.triangulateShape(letter, []))
      shape.indices.push(recess[a], recess[b], recess[c])
    shape.indices.push(back[0], back[2], back[1], back[0], back[3], back[2])
  })
  return shape.finish(true)
}

function bowl() {
  const rings: Vector3[][] = []
  const section = (r: number, z: number, t: number) =>
    range(240, (i) => {
      const a = (tau * i) / 240
      const petal = cos(12 * a)
      return polar(a + t * 0.36, r + t * (3.3 * petal - 0.65 * cos(24 * a)), z + t * t * 3 * petal)
    })
  const wall = (t: number, inner: boolean) => {
    const r = 28 + 34 * t
    const z = 2 + 38 * t + 7 * t * t
    return section(inner ? r - 3.8 : r, z, t)
  }
  rings.push(section(26, 0, 0), section(27, 1, 0))
  rings.push(...range(33, (i) => wall(i / 32, false)))
  rings.push(
    ...range(11, (i) => {
      const a = (Math.PI * (i + 1)) / 12
      return section(60.1 + 1.9 * cos(a), 47 + 1.9 * sin(a), 1)
    }),
  )
  rings.push(...range(32, (i) => wall(1 - i / 32, true)), section(23.5, 3, 0))
  return new Surface().vessel(rings).finish()
}

export interface Sample {
  id: string
  name: string
  create: () => BufferGeometry
}

export const samples: Sample[] = [
  { id: 'helix', name: 'Helix Vase', create: helix },
  { id: 'planter', name: 'Facet Planter', create: planter },
  { id: 'gear', name: 'Spur Gear', create: gear },
  { id: 'knot', name: 'Trefoil Knot', create: knot },
  { id: 'cube', name: 'Calibration Cube', create: cube },
  { id: 'bowl', name: 'Petal Bowl', create: bowl },
]
