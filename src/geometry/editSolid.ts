import type { Manifold, ManifoldToplevel } from 'manifold-3d'
import { checkCount, checkMesh } from '../io/mesh'
import type { Edited } from './edit'

function positions(half: Manifold) {
  if (half.isEmpty() || half.volume() <= 0)
    throw new Error('Both pieces need some thickness. Move the cut through the model.')
  checkCount(half.numTri())
  const { vertProperties, triVerts, numProp } = half.getMesh()
  const result = new Float32Array(triVerts.length * 3)
  for (let i = 0; i < triVerts.length; i++) {
    const start = triVerts[i] * numProp
    result[i * 3] = vertProperties[start]
    result[i * 3 + 1] = vertProperties[start + 1]
    result[i * 3 + 2] = vertProperties[start + 2]
  }
  return result
}

// The WASM half-space boolean closes nested contours as well as simple solids.
// Input is already transformed and grounded. Return bottom first, top second.
export function cutSolid(api: ManifoldToplevel, points: Float32Array, height: number): Edited {
  checkMesh(points)
  if (!Number.isFinite(height) || height <= 0) throw new Error('Choose a cut height inside the model.')
  const mesh = new api.Mesh({
    numProp: 3,
    vertProperties: points,
    triVerts: Uint32Array.from({ length: points.length / 3 }, (_, i) => i),
  })
  let solid: Manifold | undefined
  let halves: Manifold[] = []
  try {
    solid = new api.Manifold(mesh.merge())
    if (solid.volume() <= 0) throw new Error('Check the surface orientation with Mesh Repair before cutting.')
    halves = solid.splitByPlane([0, 0, 1], height)
    return { meshes: [positions(halves[1]), positions(halves[0])] }
  } catch (error) {
    if (error instanceof api.ManifoldError)
      throw new Error('Cut needs a closed solid. Try Mesh Repair or a different cut height.')
    throw error
  } finally {
    for (const half of halves) half.delete()
    solid?.delete()
  }
}
