import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BoxGeometry, Matrix3, Vector3 } from 'three'
import { arrange, layOnFace, newPart, outside, overlaps, placement, triangles, type XYZ } from '../project'

const bed: XYZ = [120, 90, 80]
test('nonuniform scale and rotation preserve the selected center with the bottom on Z zero', () => {
  const p = newPart('box', new BoxGeometry(12, 9, 7))
  p.rotation = [21, 67, 12]
  p.scale = [1, 1.5, 0.5]
  p.x = 14
  p.y = -9
  const points = triangles([p, { ...p, hidden: true }], bed)
  assert.equal(points.length, 108)
  const [x, y, z] = [0, 1, 2].map((i) => points.filter((_, k) => k % 3 === i))
  const center = (xs: Float32Array) => (Math.min(...xs) + Math.max(...xs)) / 2
  assert.ok(Math.abs(center(x) - 74) < 1e-5)
  assert.ok(Math.abs(center(y) - 36) < 1e-5)
  assert.ok(Math.abs(Math.min(...z)) < 1e-5)
  assert.ok(outside({ ...p, x: 61 }, bed))
})
test('lay on face rotates the existing scaled and rotated part so the chosen normal faces down', () => {
  const p = newPart('part', new BoxGeometry(10, 12, 8))
  p.rotation = [12, 23, -25]
  p.scale = [0.5, 1.1, 2]
  const normal = new Vector3(1, 0, 0)
  const next = layOnFace(p, normal)
  assert.ok(Math.abs(placement(next).size[2] - 5) < 1e-5)
  const n = normal.clone().applyNormalMatrix(new Matrix3().getNormalMatrix(placement(next).matrix))
  assert.ok(n.distanceTo(new Vector3(0, 0, -1)) < 1e-5)
})
test('arrangement wraps rows, respects margins between parts and leaves hidden copies alone', () => {
  const parts = Array.from({ length: 6 }, (_, i) => newPart(String(i), new BoxGeometry(33, 30, 5)))
  const hidden = { ...parts[0], id: 'hidden', hidden: true }
  const next = arrange([...parts, hidden], bed)
  assert.equal(next.at(-1), hidden)
  for (const p of next.slice(0, 6)) {
    assert.ok(!outside(p, bed))
    assert.ok(!next.some((q) => q !== p && !q.hidden && overlaps(p, q, 5)))
  }
})
