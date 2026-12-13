import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BoxGeometry, BufferGeometry, Float32BufferAttribute } from 'three'
import { initial, newPart, outside, overlaps, placement, type Part } from '../project'
import { analyze, checkInput, rank } from './analysis'

function box() {
  return newPart('Test', new BoxGeometry(10, 20, 30))
}
function analyzedMesh(positions: number[]) {
  const mesh = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3))
  return analyze(checkInput(initial(), newPart('Soup', mesh), 'check'))
}

test('Print Check welds split coordinates and measures scaled surfaces in print space', () => {
  const part = box()
  part.scale = [2, 1.5, 0.5]
  part.rotation = [90, 0, 0]
  const { current, topology } = analyze(checkInput(initial(), part, 'check'))
  assert.deepEqual(topology, { boundary: 0, nonManifold: 0, flipped: 0 })
  assert.ok(Math.abs(current.contact - 300) < 1e-5)
  assert.ok(Math.abs(current.volume - 9000) < 1e-5)
  assert.equal(current.overhang, 0)
  assert.ok(Math.abs(current.size[2] - 30) < 1e-5)
})

test('Print Check separates open, non-manifold, and inconsistent edges on unindexed meshes', () => {
  const a = [0, 0, 0],
    b = [10, 0, 0],
    c = [0, 10, 0],
    d = [10, 10, 0]
  const open = analyzedMesh([...a, ...b, ...c, ...c, ...b, ...d])
  assert.deepEqual(open.topology, { boundary: 4, nonManifold: 0, flipped: 0 })
  const flipped = analyzedMesh([...a, ...b, ...c, ...b, ...c, ...d])
  assert.equal(flipped.topology?.flipped, 1)
  const extra = analyzedMesh([...a, ...b, ...c, ...b, ...c, ...d, ...c, ...b, 0, 0, 10])
  assert.deepEqual(extra.topology, { boundary: 6, nonManifold: 1, flipped: 0 })
})

test('Print Check excludes the base and respects the configured overhang slope', () => {
  const p = initial()
  const part = box()
  part.rotation = [30, 0, 0]
  p.settings.supportAngle = 20
  assert.equal(analyze(checkInput(p, part, 'check')).current.overhang, 0)
  p.settings.supportAngle = 45
  const { current } = analyze(checkInput(p, part, 'check'))
  assert.ok(Math.abs(current.overhang - 200) < 1e-5)
  assert.equal(current.contact, 0)
})

test('Auto Orient compares rotated faces of a mesh baked at an arbitrary tilt, preserving scale and XY', () => {
  const p = initial()
  const part = box()
  part.geometry.rotateX(0.4).rotateZ(0.8)
  part.x = 20
  part.y = 17
  part.scale = [1.7, 0.4, 1.2]
  part.rotation = [45, 40, 30]
  const { current, alternatives } = analyze(checkInput(p, part, 'orient'))
  const top = rank([current, ...alternatives], 'Balanced')[0]
  assert.ok(top.contact > 0)
  // Nonuniform scaling after the baked tilt skews this box, so the
  // largest base and the least overhang need different orientations.
  assert.ok(top.contact > 900)
  assert.ok(top.overhang > 0)
  assert.equal(rank(alternatives, 'Less Overhang')[0].overhang, 0)
  assert.ok(Math.abs(top.volume - current.volume) < 1e-5)
  const candidate = { ...part, rotation: top.rotation }
  assert.deepEqual(placement(candidate).size, top.size)
  assert.deepEqual(part.rotation, [45, 40, 30])
  assert.equal(outside(candidate, p.settings.bed), false)
  assert.ok(top.name.startsWith('Face '))
})

test('Auto Orient tests yaw on narrow beds and avoids visible neighbors', () => {
  const p = initial()
  p.settings.bed = [31, 15, 40]
  const part = box()
  const other = { ...box(), x: 14 }
  p.parts = [part, { ...other, hidden: true }]
  const alone = analyze(checkInput(p, part, 'orient'))
  assert.equal(alone.current.fits, false)
  assert.ok(alone.alternatives.length > 0)
  p.parts = [part, other]
  const crowded = analyze(checkInput(p, part, 'orient'))
  assert.ok(crowded.alternatives.length < alone.alternatives.length)
  for (const o of crowded.alternatives) {
    const placed: Part = { ...part, rotation: o.rotation }
    assert.ok(!outside(placed, p.settings.bed))
    assert.ok(!overlaps(placed, other))
  }
  p.settings.bed = [80, 80, 80]
  assert.equal(analyze(checkInput(p, part, 'check')).current.overlaps, 0)
  other.x = 7
  assert.equal(analyze(checkInput(p, part, 'check')).current.overlaps, 1)
})

test('Orientation priorities compare actual height, contact and unsupported slope area', () => {
  const part = box()
  part.rotation = [19, 11, 5]
  const { current, alternatives } = analyze(checkInput(initial(), part, 'orient'))
  const all = [current, ...alternatives]
  assert.ok(Math.abs(rank(all, 'More Contact')[0].contact - 600) < 1e-5)
  assert.ok(Math.abs(rank(all, 'Lower Height')[0].size[2] - 10) < 1e-5)
  assert.equal(rank(all, 'Less Overhang')[0].overhang, 0)
  assert.equal(all[0], current)
})
