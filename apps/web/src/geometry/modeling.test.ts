import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import init from 'manifold-3d'
import { Box3, BoxGeometry, Vector3 } from 'three'
import { samples } from '../models'
import { newPart, placement, triangles } from '../project'
import { prepareMesh } from '../io/mesh'
import { repairMesh } from './edit'
import { booleanSolids, simplifySolid, textSolid } from './editSolid'
import { booleanPart, localPoints, mirrorPart } from './editParts'
import { buildShape, shapeDefaults, shapeKinds, shapeProblem, type ShapeKind } from './shapes'
import type { Typeface } from './text'

const api = init().then((m) => {
  m.setup()
  return m
})
const font: Typeface = JSON.parse(
  readFileSync(new URL('./fonts/helvetiker-bold.typeface.json', import.meta.url), 'utf8'),
)
const cube = (s: number, x = 0, y = 0, z = 0) =>
  new BoxGeometry(s, s, s).toNonIndexed().translate(x, y, z).attributes.position.array as Float32Array
function volume(points: Float32Array) {
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  let v = 0
  for (let i = 0; i < points.length; i += 9)
    v += a.fromArray(points, i).dot(b.fromArray(points, i + 3).cross(c.fromArray(points, i + 6)))
  return v / 6
}
// The volume-weighted center of a closed mesh. A reflection negates one of its parts.
function centroid(points: Float32Array) {
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    sum = new Vector3()
  let v = 0
  for (let i = 0; i < points.length; i += 9) {
    a.fromArray(points, i)
    b.fromArray(points, i + 3)
    c.fromArray(points, i + 6)
    const w = a.dot(b.clone().cross(c))
    v += w
    sum.addScaledVector(a.add(b).add(c), w / 4)
  }
  return sum.divideScalar(v)
}
const bounds = (points: Float32Array) => new Box3().setFromArray(points)
function closed(points: Float32Array) {
  const { report } = repairMesh(points.slice())
  assert.equal(report!.boundary, 0, 'open edges')
  assert.equal(report!.nonManifold, 0, 'non-manifold edges')
  assert.equal(report!.reoriented, 0, 'inverted faces')
  assert.equal(report!.inconsistent, false)
  assert.ok(volume(points) > 0, 'positive volume')
}
const near = (actual: number, expected: number, tolerance: number, what = '') =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what} ${actual} should be ${expected} ± ${tolerance}`,
  )

test('Every shape is a closed outward solid on the bed with the expected size and volume', () => {
  const r = 10,
    { PI } = Math
  const expected: Record<ShapeKind, [number, number, number, number]> = {
    Box: [20, 20, 20, 8000],
    Cylinder: [20, 20, 20, PI * r * r * 20],
    Sphere: [20, 20, 20, (4 / 3) * PI * r ** 3],
    Cone: [20, 20, 20, (PI * r * r * 20) / 3],
    Torus: [30, 30, 8, 2 * PI * PI * 11 * 16],
    Tube: [20, 20, 20, PI * (100 - 49) * 20],
  }
  for (const kind of shapeKinds) {
    const points = buildShape(kind, shapeDefaults(kind))
    closed(points)
    const box = bounds(points),
      size = box.getSize(new Vector3())
    const [x, y, z, v] = expected[kind]
    near(size.x, x, 0.01, kind + ' width')
    near(size.y, y, 0.01, kind + ' depth')
    near(size.z, z, 0.001, kind + ' height')
    near(box.min.z, 0, 1e-6, kind + ' base')
    near(volume(points), v, v * 0.01, kind + ' volume')
    // Every shape must survive the same import path as a file and stay grounded.
    assert.deepEqual(placement(newPart(kind, prepareMesh(points))).size.map(Math.round), [x, y, z])
  }
  const frustum = buildShape('Cone', { bottom: 30, top: 10, height: 12 })
  closed(frustum)
  near(volume(frustum), (Math.PI * 12 * (225 + 75 + 25)) / 3, 15)
  const inverted = buildShape('Cone', { bottom: 0, top: 10, height: 12 })
  closed(inverted)
  assert.match(shapeProblem('Torus', { diameter: 20, thickness: 10 }), /less than half/)
  assert.throws(() => buildShape('Tube', { diameter: 10, inner: 9.5, height: 5 }), /Inner diameter/)
})

test('Text is a closed solid with the requested letter height and depth', async () => {
  const m = await api
  const [points] = textSolid(m, font, 'HELLO 3D', 10, 2).meshes
  closed(points)
  const size = bounds(points).getSize(new Vector3())
  near(size.y, 10, 0.8, 'cap height with round overshoot')
  near(size.z, 2, 1e-5, 'depth')
  assert.ok(size.x > 50 && size.x < 70, 'width ' + size.x)
  // Counters stay open: an O is a ring, not a disc.
  const [o] = textSolid(m, font, 'O', 10, 1).meshes
  const box = bounds(o).getSize(new Vector3())
  assert.ok(volume(o) < box.x * box.y * 0.6)
  assert.throws(() => textSolid(m, font, '   ', 10, 2), /at least one letter/)
})

test('Overlapping glyph outlines are merged into one valid solid', async () => {
  const square = (x: number) => `m ${x} 0 l ${x + 600} 0 l ${x + 600} 600 l ${x} 600 l ${x} 0 `
  // Two squares that overlap by half, like a glyph built from crossing strokes. Without
  // an H the capital height falls back to 0.72 em, so 720 font units become 6 mm.
  const crossing: Typeface = { resolution: 1000, glyphs: { X: { ha: 1000, o: square(0) + square(300) } } }
  const [points] = textSolid(await api, crossing, 'X', 6, 1).meshes
  closed(points)
  near(volume(points), 900 * 600 * (6 / 720) ** 2, 0.01)
})

test('Boolean union, subtraction and intersection of overlapping cubes', async () => {
  const m = await api
  const a = cube(20, 0, 0, 10),
    b = cube(20, 10, 0, 10)
  const result = (op: 'Union' | 'Subtract' | 'Intersect') => {
    const [points] = booleanSolids(m, a.slice(), b.slice(), op).meshes
    closed(points)
    return points
  }
  near(volume(result('Union')), 12000, 0.5)
  near(volume(result('Subtract')), 4000, 0.5)
  near(volume(result('Intersect')), 4000, 0.5)
  assert.deepEqual(bounds(result('Subtract')).max.toArray(), [0, 10, 20])
  assert.throws(() => booleanSolids(m, a.slice(), cube(5, 50, 0, 10), 'Intersect'), /do not overlap/)
  const open = cube(20).slice(9)
  assert.throws(
    () => booleanSolids(m, a.slice(), open, 'Union', ['Box', 'Lid']),
    /Boolean needs closed solids\. Try Mesh Repair on Lid\./,
  )
  // An engraved label: text sunk 1 mm into the top of a box.
  const box = buildShape('Box', { width: 60, depth: 20, height: 10 })
  const [label] = textSolid(m, font, 'ZPLANE', 8, 2).meshes
  for (let i = 2; i < label.length; i += 3) label[i] += 9
  const [engraved] = booleanSolids(m, box, label.slice(), 'Subtract').meshes
  closed(engraved)
  const [embossed] = booleanSolids(m, box, label, 'Union').meshes
  closed(embossed)
  assert.ok(volume(engraved) < 12000 && volume(embossed) > 12000)
  const part = booleanPart(newPart('Box', prepareMesh(box)), embossed)
  assert.deepEqual(
    placement(part).size.map((n) => Math.round(n)),
    [60, 20, 11],
  )
})

test('Mirror keeps the volume and reverses handedness', () => {
  // An L-shaped solid: a cube with a smaller one fused on one side.
  const points = buildShape('Box', { width: 20, depth: 10, height: 10 })
  const extra = cube(10, 15, 0, 5)
  const source = newPart('L', prepareMesh(new Float32Array([...points, ...extra])))
  for (const axis of [0, 1, 2] as const) {
    const mirrored = mirrorPart(source, axis)
    const before = localPoints(source),
      after = localPoints(mirrored)
    near(volume(after), volume(before), 1e-3, 'volume')
    const c0 = centroid(before).sub(bounds(before).getCenter(new Vector3())),
      c1 = centroid(after).sub(bounds(after).getCenter(new Vector3()))
    for (let k = 0; k < 3; k++) near(c1.getComponent(k), (k === axis ? -1 : 1) * c0.getComponent(k), 1e-3)
  }
  // A rotated, scaled object mirrors in plate coordinates and keeps its footprint.
  const turned = {
    ...source,
    rotation: [0, 0, 90] as [number, number, number],
    scale: [2, 1, 1] as [number, number, number],
  }
  const mirrored = mirrorPart(turned, 0)
  assert.deepEqual(mirrored.rotation, [0, 0, 0])
  placement(turned).size.forEach((n, i) => near(placement(mirrored).size[i], n, 1e-3))
  near(volume(triangles([mirrored])), volume(triangles([turned])), 0.01)
  near(centroid(triangles([mirrored])).x, -centroid(triangles([turned])).x, 1e-3)
})

test('Simplify keeps the bundled curved samples closed and close to their volume', async () => {
  const m = await api
  for (const id of ['knot', 'helix']) {
    const part = newPart(id, samples.find((s) => s.id === id)!.create())
    const points = localPoints(part)
    const target = Math.round(points.length / 9 / 4)
    const [out] = simplifySolid(m, points.slice(), target).meshes
    closed(out)
    assert.ok(out.length / 9 <= target, `${id} has ${out.length / 9} of ${target} triangles`)
    near(volume(out), volume(points), Math.abs(volume(points)) * 0.02, id + ' volume')
    const a = bounds(points).getSize(new Vector3()),
      b = bounds(out).getSize(new Vector3())
    assert.ok(a.distanceTo(b) < 0.5, id + ' size changed by ' + a.distanceTo(b))
  }
})
