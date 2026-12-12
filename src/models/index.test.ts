import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vector3 } from 'three'
import { samples } from './index'

for (const sample of samples) {
  test(`${sample.name} is a closed, outward-facing solid on the build plane`, () => {
    const geometry = sample.create()
    const bounds = geometry.boundingBox!
    const center = bounds.getCenter(new Vector3())
    assert.equal(bounds.min.z, 0)
    assert.ok(Math.abs(center.x) + Math.abs(center.y) < 1e-4)
    const positions = geometry.getAttribute('position')
    const vertices = new Map<string, number>()
    const edges = new Map<number, number>()
    // Faceted samples deliberately split vertices at edges for separate shading normals.
    const ids = Array.from({ length: positions.count }, (_, i) => {
      const key = new Vector3().fromBufferAttribute(positions, i).toArray().join(',')
      if (!vertices.has(key)) vertices.set(key, vertices.size)
      return vertices.get(key)!
    })
    const p = new Vector3(),
      q = new Vector3(),
      r = new Vector3()
    // The knot needs support and the cube has short bridges across its lettering.
    const checkSlope = sample.id !== 'knot' && sample.id !== 'cube'
    let volume = 0
    let contactArea = 0
    for (let i = 0; i < (geometry.index?.count ?? positions.count); i += 3) {
      const face = [0, 1, 2].map((j) => geometry.index?.getX(i + j) ?? i + j)
      p.fromBufferAttribute(positions, face[0])
      q.fromBufferAttribute(positions, face[1])
      r.fromBufferAttribute(positions, face[2])
      const contact = p.z === 0 && q.z === 0 && r.z === 0
      const normal = q.sub(p).cross(r.sub(p))
      assert.ok(normal.lengthSq() > 1e-14, 'invalid or collapsed triangle')
      volume += normal.dot(p) / 6
      if (contact) {
        assert.ok(normal.z < 0, 'bottom face folded over')
        contactArea -= normal.z / 2
      } else if (checkSlope) {
        assert.ok(normal.z >= -Math.SQRT1_2 * normal.length(), 'overhang angle exceeds 45°')
      }
      for (let j = 0; j < 3; j++) {
        const edge = ids[face[j]] * vertices.size + ids[face[(j + 1) % 3]]
        edges.set(edge, (edges.get(edge) ?? 0) + 1)
      }
    }
    assert.ok(volume > 0)
    assert.ok(contactArea > 100)
    for (const [edge, count] of edges) {
      const reverse = (edge % vertices.size) * vertices.size + Math.floor(edge / vertices.size)
      assert.equal(count, 1, 'edge used multiple times in the same direction')
      assert.equal(edges.get(reverse), 1, 'open edge')
    }
    geometry.dispose()
  })
}
