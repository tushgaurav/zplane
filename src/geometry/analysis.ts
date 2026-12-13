import { BufferAttribute, BufferGeometry, Matrix3, Vector3 } from 'three'
import { layOnFace, outside, placement, type Part, type Project, type XYZ } from '../project'

type Bounds = Pick<Part, 'x' | 'y'> & { size: XYZ }
export type CheckInput = {
  part: Omit<Part, 'geometry'>
  positions: BufferAttribute['array']
  indices?: BufferAttribute['array']
  bed: XYZ
  angle: number
  neighbors: Bounds[]
  mode: 'orient' | 'check'
}

export function checkInput(
  { parts, settings }: Project,
  selected: Part,
  mode: CheckInput['mode'],
): CheckInput {
  const { geometry, ...part } = selected
  const position = geometry.getAttribute('position')
  if (!position || position.itemSize !== 3 || !(position instanceof BufferAttribute) || position.normalized) {
    throw new Error('Export this mesh as STL and import it again to check it.')
  }
  return {
    part,
    positions: position.array,
    indices: geometry.index?.array,
    bed: settings.bed,
    // Zero selects the slicer's adaptive support test. Show a fixed reference angle in that case.
    angle: settings.supportAngle || 45,
    neighbors: parts
      .filter((p) => p.id !== part.id && !p.hidden)
      .map((p) => ({ x: p.x, y: p.y, size: placement(p).size })),
    mode,
  }
}

function readPart(input: CheckInput): Part {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(input.positions, 3))
  if (input.indices) geometry.setIndex(new BufferAttribute(input.indices, 1))
  return { ...input.part, geometry }
}

// OBJ and STL often split coincident vertices. Weld exact coordinates for analysis
// only. An open-addressed table avoids millions of string and Map allocations.
function canonicalIds(positions: CheckInput['positions']) {
  const count = positions.length / 3
  const slots = new Uint32Array(2 ** Math.ceil(Math.log2(count * 1.5)))
  const mask = slots.length - 1
  const ids = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3],
      y = positions[i * 3 + 1],
      z = positions[i * 3 + 2]
    const hash = Math.imul(x * 1e5, 73856093) ^ Math.imul(y * 1e5, 19349663) ^ Math.imul(z * 1e5, 83492791)
    let h = (hash ^ (hash >>> 16)) & mask
    while (slots[h]) {
      const j = (slots[h] - 1) * 3
      if (positions[j] === x && positions[j + 1] === y && positions[j + 2] === z) break
      h = (h + 1) & mask
    }
    if (!slots[h]) slots[h] = i + 1
    ids[i] = slots[h] - 1
  }
  return ids
}

function topology({ positions, indices }: CheckInput) {
  const ids = canonicalIds(positions)
  const n = ids.length
  const edges = new Float64Array(indices?.length ?? n)
  // Each sorted key retains the traversal direction in its low bit. At the
  // 2M-triangle import limit, 2 * (6M)^2 fits in an exact JS integer.
  for (let i = 0; i < edges.length; i++) {
    const j = i % 3 === 2 ? i - 2 : i + 1
    const a = ids[indices?.[i] ?? i],
      b = ids[indices?.[j] ?? j]
    edges[i] = a < b ? 2 * (a * n + b) : 2 * (b * n + a) + 1
  }
  edges.sort()
  let boundary = 0,
    nonManifold = 0,
    flipped = 0
  for (let i = 0; i < edges.length;) {
    let j = i + 1
    const pair = Math.floor(edges[i] / 2)
    while (j < edges.length && Math.floor(edges[j] / 2) === pair) j++
    if (j - i === 1) boundary++
    else if (j - i > 2) nonManifold++
    else if (edges[i] === edges[i + 1]) flipped++
    i = j
  }
  return { boundary, nonManifold, flipped }
}

function measure(part: Part, input: CheckInput, name: string) {
  const { matrix, size } = placement(part)
  const { positions, indices, angle } = input
  const threshold = -Math.cos((angle * Math.PI) / 180)
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  let contact = 0,
    overhang = 0,
    volume = 0
  const count = indices?.length ?? positions.length / 3
  for (let i = 0; i < count; i += 3) {
    a.fromArray(positions, 3 * (indices?.[i] ?? i)).applyMatrix4(matrix)
    b.fromArray(positions, 3 * (indices?.[i + 1] ?? i + 1)).applyMatrix4(matrix)
    c.fromArray(positions, 3 * (indices?.[i + 2] ?? i + 2)).applyMatrix4(matrix)
    const grounded = Math.max(a.z, b.z, c.z) <= 0.0001
    const normal = b.sub(a).cross(c.sub(a))
    volume += normal.dot(a) / 6
    if (grounded) contact += Math.abs(normal.z) * 0.5
    else if (normal.z < (threshold - 1e-8) * normal.length()) overhang += normal.length() * 0.5
  }
  const fits = !outside(part, input.bed)
  const overlaps = input.neighbors.filter(
    (q) =>
      Math.abs(part.x - q.x) < (size[0] + q.size[0]) / 2 - 0.0001 &&
      Math.abs(part.y - q.y) < (size[1] + q.size[1]) / 2 - 0.0001,
  ).length
  const matrixForPreview = matrix.clone()
  matrixForPreview.elements[12] -= part.x
  matrixForPreview.elements[13] -= part.y
  return {
    name,
    rotation: part.rotation,
    size,
    contact,
    overhang,
    volume,
    fits,
    overlaps,
    matrix: matrixForPreview.toArray(),
  }
}
export type Orientation = ReturnType<typeof measure>

// Bin similarly directed normals, retaining an actual face normal rather than
// averaging. A broad triangulated face can outweigh a single large triangle.
function dominantFaces(part: Part, input: CheckInput) {
  const { positions, indices } = input
  const bins = new Map<number, { total: number; largest: number; normal: Vector3 }>()
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    direction = new Vector3()
  const scale = new Vector3(...part.scale)
  const normals = new Matrix3().getNormalMatrix(placement(part).matrix)
  const count = indices?.length ?? positions.length / 3
  for (let i = 0; i < count; i += 3) {
    a.fromArray(positions, 3 * (indices?.[i] ?? i))
    b.fromArray(positions, 3 * (indices?.[i + 1] ?? i + 1)).sub(a)
    c.fromArray(positions, 3 * (indices?.[i + 2] ?? i + 2)).sub(a)
    const normal = a.crossVectors(b, c)
    direction.copy(normal).applyNormalMatrix(normals)
    const area = b.multiply(scale).cross(c.multiply(scale)).length()
    if (!area) continue
    const key =
      Math.round(direction.x * 32) * 10000 + Math.round(direction.y * 32) * 100 + Math.round(direction.z * 32)
    const bin = bins.get(key)
    if (!bin) bins.set(key, { total: area, largest: area, normal: normal.clone().normalize() })
    else {
      bin.total += area
      if (area > bin.largest) {
        bin.largest = area
        bin.normal.copy(normal).normalize()
      }
    }
  }
  return [...bins.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, 8)
    .map((b) => b.normal)
}

export function analyze(input: CheckInput) {
  const part = readPart(input)
  const current = measure(part, input, 'Current')
  if (input.mode === 'check') return { current, topology: topology(input), alternatives: [] }
  const alternatives: Orientation[] = []
  const down = new Vector3(0, 0, -1)
  const directions = [
    down.clone().applyNormalMatrix(new Matrix3().setFromMatrix4(placement(part).matrix).transpose()),
  ]
  // Try the mesh's native axes even if the object has been rotated manually.
  const base: Part = { ...part, rotation: [0, 0, 0] }
  const names = ['Base Down', 'Top Down', 'Left Down', 'Right Down', 'Front Down', 'Back Down']
  const faces = [
    down,
    new Vector3(0, 0, 1),
    new Vector3(-1, 0, 0),
    new Vector3(1, 0, 0),
    new Vector3(0, -1, 0),
    new Vector3(0, 1, 0),
    ...dominantFaces(part, input),
  ]
  for (const [i, normal] of faces.entries()) {
    const name = names[i] ?? 'Face ' + (i - names.length + 1)
    const aligned = layOnFace(base, normal)
    if (directions.some((q) => q.dot(normal) > 1 - 1e-10)) {
      // Equal down normals may still have different yaw. Try a squared-up
      // placement when the existing yaw causes a bed or clearance problem.
      if (i >= names.length || (current.fits && !current.overlaps)) continue
    }
    directions.push(normal)
    let result = measure(aligned, input, name)
    if (!result.fits || result.overlaps) {
      const [x, y, z] = aligned.rotation
      const turned = measure({ ...aligned, rotation: [x, y, z + 90] }, input, name)
      if (turned.fits && (!result.fits || turned.overlaps < result.overlaps)) result = turned
    }
    if (result.fits && !result.overlaps) alternatives.push(result)
  }
  return { current, alternatives }
}

export type Analysis = ReturnType<typeof analyze>
export const goals = ['Balanced', 'Less Overhang', 'More Contact', 'Lower Height'] as const
export type Goal = (typeof goals)[number]

export function rank(options: Orientation[], goal: Goal) {
  const maxHeight = Math.max(...options.map((o) => o.size[2]), 0.001)
  const maxArea = Math.max(...options.map((o) => o.overhang), 0.001)
  const maxContact = Math.max(...options.map((o) => o.contact), 0.001)
  // The criteria are normalized to the range of these options, not estimates of
  // print time. Whatever the goal, an orientation resting on a tangent point or
  // edge ranks below every one with a flat base, because it cannot start a print.
  const score = (o: Orientation) => {
    const low = o.size[2] / maxHeight
    const area = o.overhang / maxArea
    const contact = 1 - o.contact / maxContact
    const balance = area * 0.5 + contact * 0.3 + low * 0.2
    const primary =
      goal === 'Balanced' ? 0 : goal === 'Less Overhang' ? area : goal === 'More Contact' ? contact : low
    return (o.contact < 0.01 ? 2 : 0) + (goal === 'Balanced' ? balance : primary + balance * 1e-7)
  }
  return [...options].sort((a, b) => {
    const difference = score(a) - score(b)
    return Math.abs(difference) < 1e-12 ? 0 : difference
  })
}
