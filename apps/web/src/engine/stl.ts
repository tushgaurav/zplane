import type { Settings } from './types'

/**
 * The plate as binary STL, checked against the build volume. `centered` moves XY so the bed's center is
 * the origin, as the website's engine expects. Otherwise the origin is the bed's front-left corner.
 */
export function binaryStl(points: Float32Array, [width, depth, height]: Settings['bed'], centered: boolean) {
  const count = points.length / 9
  if (!Number.isInteger(count) || !count) throw new Error('Add a mesh before slicing.')
  if (count > 2_000_000) throw new Error('Simplify the plate to fewer than 2 million triangles.')
  const dx = centered ? width / 2 : 0,
    dy = centered ? depth / 2 : 0
  const data = new DataView(new ArrayBuffer(84 + count * 50))
  data.setUint32(80, count, true)
  let minZ = Infinity,
    maxZ = -Infinity
  for (let i = 0, offset = 96; i < points.length; i += 3) {
    const x = points[i],
      y = points[i + 1],
      z = points[i + 2]
    if (!Number.isFinite(x + y + z)) throw new Error('The mesh has invalid coordinates.')
    if (
      x < -0.001 ||
      y < -0.001 ||
      x > width + 0.001 ||
      y > depth + 0.001 ||
      z < -0.001 ||
      z > height + 0.001
    ) {
      throw new Error('Move or scale the model to fit the build volume.')
    }
    minZ = Math.min(z, minZ)
    maxZ = Math.max(z, maxZ)
    data.setFloat32(offset, x - dx, true)
    data.setFloat32(offset + 4, y - dy, true)
    data.setFloat32(offset + 8, z, true)
    offset += i % 9 === 6 ? 26 : 12
  }
  if (minZ > 0.001) throw new Error('Place the model on the bed before slicing.')
  return { stl: data.buffer, maxZ }
}
