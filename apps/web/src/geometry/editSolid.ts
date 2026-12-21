import type { Manifold, ManifoldToplevel } from 'manifold-3d'
import { checkCount, checkMesh } from '../io/mesh'
import type { Edited } from './edit'
import { textContours, type Typeface } from './text'

export type BooleanOp = 'Union' | 'Subtract' | 'Intersect'

function positions(
  half: Manifold,
  empty = 'Both pieces need some thickness. Move the cut through the model.',
) {
  if (half.isEmpty() || half.volume() <= 0) throw new Error(empty)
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

// Read a closed, outward-wound triangle soup. Return undefined for anything else.
function solid(api: ManifoldToplevel, points: Float32Array) {
  checkMesh(points)
  const mesh = new api.Mesh({
    numProp: 3,
    vertProperties: points,
    triVerts: Uint32Array.from({ length: points.length / 3 }, (_, i) => i),
  })
  let result: Manifold
  try {
    result = new api.Manifold(mesh.merge())
  } catch (error) {
    if (error instanceof api.ManifoldError) return
    throw error
  }
  if (result.volume() > 0) return result
  result.delete()
}

// Both inputs are triangle soups in plate coordinates. The names identify which input
// is not a closed solid, so the message can point to the right object.
export function booleanSolids(
  api: ManifoldToplevel,
  target: Float32Array,
  tool: Float32Array,
  op: BooleanOp,
  names: [string, string] = ['the selected object', 'the tool object'],
): Edited {
  const inputs: Manifold[] = []
  let result: Manifold | undefined
  try {
    for (const [i, points] of [target, tool].entries()) {
      const input = solid(api, points)
      if (!input) throw new Error(`Boolean needs closed solids. Try Mesh Repair on ${names[i]}.`)
      inputs.push(input)
    }
    const [a, b] = inputs
    result = op === 'Union' ? a.add(b) : op === 'Subtract' ? a.subtract(b) : a.intersect(b)
    return {
      meshes: [
        positions(
          result,
          op === 'Intersect'
            ? 'The objects do not overlap. Move the tool object or change its height.'
            : 'Nothing is left. Move the tool object or change its height.',
        ),
      ],
    }
  } finally {
    result?.delete()
    for (const m of inputs) m.delete()
  }
}

// One line of text as a solid. Overlapping glyph outlines are merged by the
// cross-section union before extrusion, so the result is a single valid solid.
export function textSolid(api: ManifoldToplevel, font: Typeface, text: string, size: number, depth: number) {
  if (!(size >= 0.5 && size <= 500) || !(depth >= 0.2 && depth <= 500))
    throw new Error('Choose a letter height and depth between 0.5 and 500 mm.')
  if (text.length > 200) throw new Error('Use up to 200 characters on one line.')
  const section = new api.CrossSection(textContours(font, text, size))
  const result = section.extrude(depth)
  try {
    return { meshes: [positions(result, 'Type at least one letter or number.')] }
  } finally {
    result.delete()
    section.delete()
  }
}

// Manifold collapses edges only where the surface stays within the tolerance, so
// the result stays closed. Search the tolerance for the largest mesh within target.
export function simplifySolid(api: ManifoldToplevel, points: Float32Array, target: number): Edited {
  const input = solid(api, points)
  if (!input) throw new Error('Simplify needs a closed solid. Try Mesh Repair first.')
  let best: Manifold | undefined
  try {
    const box = input.boundingBox()
    const size = Math.hypot(...box.max.map((v, i) => v - box.min[i]))
    // Bisect on a log scale: each step costs a full simplify of the input.
    let lo = size * 1e-7,
      hi = size * 0.05
    for (let i = 0; i < 10; i++) {
      const tolerance = Math.sqrt(lo * hi)
      const next = input.simplify(tolerance)
      if (next.numTri() <= target) {
        best?.delete()
        best = next
        hi = tolerance
      } else {
        next.delete()
        lo = tolerance
      }
    }
    if (!best) throw new Error('This target is too low for the model. Choose more triangles.')
    return { meshes: [positions(best, 'Simplify removed the whole model. Choose more triangles.')] }
  } finally {
    best?.delete()
    input.delete()
  }
}
