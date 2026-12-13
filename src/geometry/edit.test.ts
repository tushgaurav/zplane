import assert from 'node:assert/strict'
import { test } from 'node:test'
import init from 'manifold-3d'
import { BoxGeometry, Vector3 } from 'three'
import { samples } from '../models'
import { initial, newPart, outside, overlaps, placement, triangles } from '../project'
import { pack, unpack } from '../io/serialize'
import { prepareMesh } from '../io/mesh'
import { cutSolid } from './editSolid'
import { repairMesh, splitShells } from './edit'
import { cutParts, localPoints, shellParts } from './editParts'

const api = init().then((m) => {
  m.setup()
  return m
})
const cube = (s = 2, x = 0, y = 0, z = 0) =>
  new BoxGeometry(s, s, s).toNonIndexed().translate(x, y, z).attributes.position.array as Float32Array
function reverse(points: Float32Array, face: number) {
  for (let i = face * 9; i < face * 9 + 3; i++) {
    const temp = points[i]
    points[i] = points[i + 3]
    points[i + 3] = temp
  }
}
function volume(points: Float32Array) {
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  let v = 0
  for (let i = 0; i < points.length; i += 9)
    v += a.fromArray(points, i).dot(b.fromArray(points, i + 3).cross(c.fromArray(points, i + 6)))
  return v / 6
}
function closed(points: Float32Array) {
  const { report } = repairMesh(points)
  assert.deepEqual(report, {
    welded: 0,
    collapsed: 0,
    duplicate: 0,
    reoriented: 0,
    filled: 0,
    boundary: 0,
    nonManifold: 0,
    inconsistent: false,
  })
}

test('WASM cut caps a hollow vase without filling its interior and keeps the volume', async () => {
  const project = initial(samples.find((s) => s.id === 'helix'))
  const p = project.parts[0]
  const original = triangles([p])
  const { meshes } = cutSolid(await api, original, 65)
  meshes.forEach(closed)
  const total = meshes.reduce((v, part) => v + volume(part), 0)
  assert.ok(Math.abs(total - volume(original)) < 0.01)
  const pieces = cutParts(p, meshes, true, project.settings.bed)
  assert.ok(pieces.every((q) => !outside(q, project.settings.bed)))
  assert.ok(!overlaps(pieces[0], pieces[1]))
  assert.ok(pieces.every((q) => !q.sample && q.id !== p.id && placement(q).size[2] === 65))
  assert.equal(pieces[0].rotation[0], 180)
  const saved = unpack(pack({ ...project, parts: pieces }))
  assert.deepEqual(triangles(saved.parts), triangles(pieces))
})

test('cut respects the selected position, rotation and asymmetric scaling', async () => {
  const p = newPart('plate', new BoxGeometry(18, 8, 12))
  p.x = 19
  p.y = -25
  p.scale = [1, 2, 3]
  p.rotation = [90, 0, 0]
  const result = cutSolid(await api, triangles([p]), 5)
  const [part] = cutParts(p, result.meshes, false, [220, 220, 250], 'Upper')
  assert.deepEqual(placement(part).size, [18, 36, 11])
  assert.equal(part.x, p.x)
  assert.equal(part.y, p.y)
  closed(triangles([part]))
})

test('cut fails on open or empty meshes, leaving the source unchanged', async () => {
  const m = await api
  const damaged = cube().slice(9)
  const input = damaged.slice()
  assert.throws(() => cutSolid(m, damaged, 0.5), /closed/)
  assert.deepEqual(damaged, input)
  assert.throws(() => cutSolid(m, cube(), 5), /thickness/)
})

test('shell splitting joins shared edges while keeping corner contacts separate', () => {
  const two = new Float32Array([...cube(), ...cube(2, 2, 2, 2)])
  const result = splitShells(two)
  assert.equal(result.meshes.length, 2)
  for (const mesh of result.meshes) closed(mesh)
  assert.throws(() => splitShells(two, 1), /Too many/)
  assert.equal(splitShells(cube()).meshes.length, 0)
})

test('split shells preserve independent geometry, XY, rotation and scale through project save', () => {
  const p = newPart('pair', prepareMesh(new Float32Array([...cube(10, -10), ...cube(10, 10)])))
  p.scale = [2, 3, 1]
  p.rotation = [0, 0, 90]
  p.x = 4
  p.y = 7
  const parts = shellParts(p, splitShells(localPoints(p)).meshes)
  assert.deepEqual(
    parts.map((q) => q.y),
    [-13, 27],
  )
  for (const part of parts) {
    assert.ok(Math.abs(part.x - 4) < 1e-6)
    assert.deepEqual(part.scale, p.scale)
    assert.deepEqual(part.rotation, p.rotation)
  }
  assert.notEqual(parts[0].id, parts[1].id)
  const saved = unpack(pack({ ...initial(), parts }))
  assert.deepEqual(triangles(saved.parts), triangles([p]))
})

test('repair welds seams, fixes winding and removes duplicate and collapsed faces without mutating input', () => {
  const points = cube()
  reverse(points, 4)
  const broken = new Float32Array([...points, ...points.slice(0, 9), ...new Array(9).fill(0)])
  reverse(broken, 12)
  broken[13] += 1e-6
  const before = broken.slice()
  const { report, meshes } = repairMesh(broken)
  assert.deepEqual(broken, before)
  assert.equal(report?.duplicate, 1)
  assert.equal(report?.reoriented, 1)
  assert.equal(report?.collapsed, 1)
  assert.ok(report?.welded)
  assert.ok(Math.abs(volume(meshes[0]) - 8) < 1e-4)
  closed(meshes[0])
})

test('repair corrects an inverted shell but preserves internal cavity winding', () => {
  const points = cube()
  for (let i = 0; i < 12; i++) reverse(points, i)
  const { report, meshes } = repairMesh(points)
  assert.equal(report?.reoriented, 12)
  closed(meshes[0])
  const hollow = new Float32Array([...cube(10), ...points])
  closed(hollow)
  assert.equal(volume(hollow), 992)
})

test('repair patches small planar openings only by opt-in, respects scale and skips flat sheets', () => {
  const points = cube().slice(18)
  const open = repairMesh(points)
  assert.equal(open.report?.boundary, 4)
  assert.equal(open.report?.filled, 0)
  const fix = repairMesh(points, true)
  assert.equal(fix.report?.filled, 1)
  closed(fix.meshes[0])
  assert.equal(volume(fix.meshes[0]), 8)
  assert.equal(repairMesh(points, true, [3, 3, 3]).report?.filled, 0)
  assert.equal(repairMesh(cube().slice(0, 18), true).report?.filled, 0)
  assert.equal(repairMesh(cube().slice(0, 9), true).report?.filled, 0)
})

test('non-manifold edges remain flagged and prevent automatic patches', () => {
  const text = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1, -1, 1,
  ])
  const { report } = repairMesh(text, true)
  assert.equal(report?.nonManifold, 1)
  assert.equal(report?.filled, 0)
  assert.equal(report?.boundary, 6)
})

test('repair turns a cavity with its body when a hollow model was exported inside out', () => {
  const inverted = new Float32Array([...cube(10), ...cube()])
  for (let i = 0; i < 12; i++) reverse(inverted, i)
  assert.equal(volume(inverted), -992)
  const { report, meshes } = repairMesh(inverted)
  assert.equal(report?.reoriented, 24)
  assert.equal(volume(meshes[0]), 992)
  // An embedded body that already faces outward is left alone. Slicers union it.
  const embedded = new Float32Array([...cube(10), ...cube()])
  assert.equal(repairMesh(embedded).report?.reoriented, 0)
})

test('repair treats a shell inside another bounding box, but outside its surface, as a body', () => {
  // A square ring with a through hole, and an inverted cube resting in the opening.
  const ring: number[] = []
  const quad = (p: number[][]) => ring.push(...p[0], ...p[1], ...p[2], ...p[0], ...p[2], ...p[3])
  const corner = (r: number, i: number, z: number) => [[-r, r, r, -r][i % 4], [-r, -r, r, r][i % 4], z]
  for (let i = 0; i < 4; i++) {
    quad([corner(5, i, 0), corner(5, i + 1, 0), corner(5, i + 1, 2), corner(5, i, 2)])
    quad([corner(3, i + 1, 0), corner(3, i, 0), corner(3, i, 2), corner(3, i + 1, 2)])
    quad([corner(5, i, 2), corner(5, i + 1, 2), corner(3, i + 1, 2), corner(3, i, 2)])
    quad([corner(5, i + 1, 0), corner(5, i, 0), corner(3, i, 0), corner(3, i + 1, 0)])
  }
  closed(new Float32Array(ring))
  const inner = cube(1, 0, 0, 1)
  for (let i = 0; i < 12; i++) reverse(inner, i)
  const { report, meshes } = repairMesh(new Float32Array([...ring, ...inner]))
  assert.equal(report?.reoriented, 12)
  assert.ok(Math.abs(volume(meshes[0]) - (volume(new Float32Array(ring)) + 1)) < 1e-9)
})

test('repair welds corners that differ by float rounding on a large model and across cell borders', () => {
  const large = cube(150)
  const corner = [large[0], large[1], large[2]]
  let moved = 0
  for (let i = 0; i < large.length; i += 3)
    if (large[i] === corner[0] && large[i + 1] === corner[1] && large[i + 2] === corner[2] && moved++ === 1)
      large[i] = Math.fround(large[i] * (1 + 2 ** -23))
  assert.notEqual(splitShells(large).meshes.length, undefined)
  const fixed = repairMesh(large)
  assert.equal(fixed.report?.welded, 1)
  assert.equal(fixed.report?.boundary, 0)
  closed(fixed.meshes[0])
  // A gap much smaller than the tolerance still welds when it straddles a grid line.
  const small = cube(2, 1.00001)
  for (let i = 0, seen = 0; i < small.length; i += 3)
    if (small[i] > 2 && small[i + 1] > 0 && small[i + 2] > 0 && seen++ === 0) small[i] += 4e-7
  assert.equal(repairMesh(small).report?.boundary, 0)
  // Features a hundredth of a millimeter apart are geometry, not rounding.
  const fine = new Float32Array([...cube(2), ...cube(0.01, 5)])
  assert.equal(repairMesh(fine).report?.welded, 0)
})
