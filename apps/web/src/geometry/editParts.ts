import { Box3, Vector3 } from 'three'
import { prepareMesh } from '../io/mesh'
import { arrange, newPart, placement, type Part, type XYZ } from '../project'

// Give the worker an independent triangle soup. Never detach shared scene buffers.
export function localPoints(part: Part) {
  const {
    index,
    attributes: { position },
  } = part.geometry
  const points = new Float32Array((index ?? position).count * 3)
  const p = new Vector3()
  for (let i = 0; i < points.length / 3; i++)
    p.fromBufferAttribute(position, index ? index.getX(i) : i).toArray(points, i * 3)
  return points
}

// Zplane grounds all objects independently. Compute XY centers before the geometry
// loader recenters each mesh so rotated and nonuniformly scaled shells stay aligned.
function center(points: Float32Array, source?: Part) {
  const box = new Box3(),
    v = new Vector3()
  const matrix = source && placement(source).matrix
  for (let i = 0; i < points.length; i += 3) {
    v.fromArray(points, i)
    if (matrix) v.applyMatrix4(matrix)
    box.expandByPoint(v)
  }
  return box.getCenter(v)
}

export function shellParts(source: Part, meshes: Float32Array[]) {
  return meshes.map((points, i) => {
    const { x, y } = center(points, source)
    return {
      ...newPart(`${source.name.slice(0, 995)} · ${i + 1}`, prepareMesh(points)),
      x,
      y,
      rotation: source.rotation,
      scale: source.scale,
    }
  })
}

export function cutParts(
  source: Part,
  meshes: Float32Array[],
  flip: boolean,
  bed: XYZ,
  keep: 'Both' | 'Upper' | 'Lower' = 'Both',
) {
  const halves = meshes.map((points, i) => {
    const { x, y } = center(points)
    const part = newPart(`${source.name.slice(0, 995)} · ${i ? 'Upper' : 'Lower'}`, prepareMesh(points))
    if (flip && !i) part.rotation = [180, 0, 0]
    return { ...part, x, y }
  })
  if (keep !== 'Both') return [halves[keep === 'Lower' ? 0 : 1]]
  // Prefer adjacent halves centered near the original, clamped to the plate.
  if (halves.length !== 2) return halves
  const result = arrange(halves, bed)
  const xs = result.map((p) => placement(p).size[0] / 2)
  const ys = result.map((p) => placement(p).size[1] / 2)
  const bound = (key: 'x' | 'y', d: number[], n: number) => {
    const lo = Math.max(...result.map((p, i) => -n / 2 + d[i] - p[key]))
    const hi = Math.min(...result.map((p, i) => n / 2 - d[i] - p[key]))
    return hi < lo ? 0 : Math.min(hi, Math.max(lo, source[key]))
  }
  const dx = bound('x', xs, bed[0]),
    dy = bound('y', ys, bed[1])
  return result.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }))
}

// Mirror across a plate axis through the object's center. An unrotated object keeps
// its scale because each axis scales independently. A rotated one bakes its rotation
// and scale into the mesh first. Reversing each triangle keeps the faces outward.
export function mirrorPart(part: Part, axis: 0 | 1 | 2): Part {
  const points = localPoints(part)
  const rotated = part.rotation.some((a) => a % 360 !== 0)
  if (rotated) {
    const matrix = placement(part).matrix.clone().setPosition(0, 0, 0)
    const v = new Vector3()
    for (let i = 0; i < points.length; i += 3) v.fromArray(points, i).applyMatrix4(matrix).toArray(points, i)
  }
  for (let i = 0; i < points.length; i += 9) {
    for (let k = 0; k < 9; k += 3) points[i + k + axis] = -points[i + k + axis]
    for (let k = 3; k < 6; k++) [points[i + k], points[i + k + 3]] = [points[i + k + 3], points[i + k]]
  }
  return {
    ...part,
    sample: undefined,
    geometry: prepareMesh(points),
    ...(rotated && { rotation: [0, 0, 0] as XYZ, scale: [1, 1, 1] as XYZ }),
  }
}

// Combine the target with a tool mesh into one object centered where the result lies.
export function booleanPart(target: Part, points: Float32Array, name = target.name): Part {
  const { x, y } = center(points)
  return { ...newPart(name, prepareMesh(points)), x, y }
}
