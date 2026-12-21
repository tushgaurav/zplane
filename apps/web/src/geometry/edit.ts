import { Box3, ShapeUtils, Vector2, Vector3 } from 'three'
import { checkMesh, MAX_TRIANGLES } from '../io/mesh'
import type { XYZ } from '../project'
import type { BooleanOp } from './editSolid'

export interface RepairReport {
  welded: number
  duplicate: number
  collapsed: number
  reoriented: number
  filled: number
  boundary: number
  nonManifold: number
  inconsistent: boolean
}

export type EditRequest =
  | { kind: 'repair'; points: Float32Array; fill: boolean; scale: XYZ }
  | { kind: 'split'; points: Float32Array; limit: number }
  | { kind: 'cut'; points: Float32Array; height: number }
  | { kind: 'boolean'; points: Float32Array; tool: Float32Array; op: BooleanOp; names: [string, string] }
  | { kind: 'text'; text: string; size: number; depth: number }
  | { kind: 'simplify'; points: Float32Array; target: number }

export type Edited = { meshes: Float32Array[]; report?: RepairReport }
export type EditResponse = Edited | { error: string }

// Hash tables store an index + 1. Their upper size is bounded by the triangle budget.
// Resolve collisions by comparing all three coordinates or indices, not just the hash.
function table(count: number) {
  return new Uint32Array(2 ** Math.ceil(Math.log2(count * 1.5)))
}
function hash(a: number, b: number, c = 0) {
  // Fold exponent and mantissa bits together for axis-aligned integer meshes.
  const mixed = Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)
  const h = Math.imul(mixed ^ (mixed >>> 16), 0x7feb352d)
  return h ^ (h >>> 15)
}
const next = (edge: number) => (edge % 3 === 2 ? edge - 2 : edge + 1)

// STL has independent vertices per triangle. Share identical corners before finding
// neighbors. Repair additionally snaps each corner to an earlier one within a
// tolerance that follows the model's size, because float32 spacing grows with it.
function indexPoints(points: Float32Array, scale?: XYZ) {
  checkMesh(points)
  const n = points.length / 3
  const slots = table(n)
  const mask = slots.length - 1
  const ids = new Uint32Array(n)
  const bits = new Uint32Array(points.buffer, points.byteOffset, points.length)
  const key = (i: number) => (points[i] === 0 ? 0 : bits[i])
  for (let i = 0; i < n; i++) {
    const a = key(i * 3),
      b = key(i * 3 + 1),
      c = key(i * 3 + 2)
    let slot = hash(a, b, c) & mask
    while (slots[slot]) {
      const j = (slots[slot] - 1) * 3
      if (a === key(j) && b === key(j + 1) && c === key(j + 2)) break
      slot = (slot + 1) & mask
    }
    if (!slots[slot]) slots[slot] = i + 1
    ids[i] = slots[slot] - 1
  }
  if (!scale) return { ids, welded: 0 }
  const [sx, sy, sz] = scale
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < points.length; i++) {
    const value = points[i] * scale[i % 3]
    if (value < low[i % 3]) low[i % 3] = value
    if (value > high[i % 3]) high[i % 3] = value
  }
  const tolerance = Math.max(1e-5, Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]) * 1e-6)
  // Cells are two tolerances wide, so the eight around a corner hold every
  // earlier corner it could snap to, including one just across a cell boundary.
  const cell = tolerance * 2
  slots.fill(0)
  for (let i = 0; i < n; i++) {
    if (ids[i] !== i) continue
    const x = points[i * 3] * sx,
      y = points[i * 3 + 1] * sy,
      z = points[i * 3 + 2] * sz
    const x1 = Math.floor((x + tolerance) / cell),
      y1 = Math.floor((y + tolerance) / cell),
      z1 = Math.floor((z + tolerance) / cell)
    let found = -1
    search: for (let cx = Math.floor((x - tolerance) / cell); cx <= x1; cx++)
      for (let cy = Math.floor((y - tolerance) / cell); cy <= y1; cy++)
        for (let cz = Math.floor((z - tolerance) / cell); cz <= z1; cz++) {
          let slot = hash(cx, cy, cz) & mask
          while (slots[slot]) {
            const j = (slots[slot] - 1) * 3
            if (
              Math.abs(points[j] * sx - x) <= tolerance &&
              Math.abs(points[j + 1] * sy - y) <= tolerance &&
              Math.abs(points[j + 2] * sz - z) <= tolerance
            ) {
              found = slots[slot] - 1
              break search
            }
            slot = (slot + 1) & mask
          }
        }
    if (found >= 0) {
      ids[i] = found
      continue
    }
    let slot = hash(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell)) & mask
    while (slots[slot]) slot = (slot + 1) & mask
    slots[slot] = i + 1
  }
  let welded = 0
  for (let i = 0; i < n; i++) {
    // Earlier entries are already final, so one hop reaches the corner kept.
    const kept = ids[ids[i]]
    ids[i] = kept
    if (
      points[kept * 3] !== points[i * 3] ||
      points[kept * 3 + 1] !== points[i * 3 + 1] ||
      points[kept * 3 + 2] !== points[i * 3 + 2]
    )
      welded++
  }
  return { ids, welded }
}

// Disjoint sets group faces across shared edges. Touching at one vertex leaves
// two independent objects. A boundary has no mate, a branched edge has many.
function topology(ids: Uint32Array) {
  const count = ids.length / 3
  const roots = Uint32Array.from({ length: count }, (_, i) => i)
  function find(face: number) {
    while (face !== roots[face]) {
      roots[face] = roots[roots[face]]
      face = roots[face]
    }
    return face
  }
  const mates = new Int32Array(ids.length).fill(-1)
  const slots = table(ids.length)
  let nonManifold = 0
  for (let edge = 0; edge < ids.length; edge++) {
    const a = ids[edge],
      b = ids[next(edge)]
    let slot = hash(Math.min(a, b), Math.max(a, b)) & (slots.length - 1)
    while (slots[slot]) {
      const other = slots[slot] - 1,
        x = ids[other],
        y = ids[next(other)]
      if ((a === x && b === y) || (a === y && b === x)) {
        roots[find(Math.floor(edge / 3))] = find(Math.floor(other / 3))
        if (mates[other] === -1) {
          mates[edge] = other
          mates[other] = edge
        } else {
          if (mates[other] >= 0) {
            nonManifold++
            mates[mates[other]] = -2
          }
          mates[edge] = mates[other] = -2
        }
        break
      }
      slot = (slot + 1) & (slots.length - 1)
    }
    if (!slots[slot]) slots[slot] = edge + 1
  }
  return { mates, nonManifold, find }
}

export function splitShells(points: Float32Array, limit = 1024): Edited {
  const { ids } = indexPoints(points)
  const { find } = topology(ids)
  const sizes = new Map<number, number>()
  for (let face = 0; face < points.length / 9; face++) {
    const root = find(face)
    sizes.set(root, (sizes.get(root) ?? 0) + 9)
    if (sizes.size > limit)
      throw new Error('Too many shells for this project. A project can hold 1,024 objects.')
  }
  if (sizes.size === 1) return { meshes: [] }
  const groups = new Map([...sizes].map(([id, size]) => [id, { points: new Float32Array(size), offset: 0 }]))
  for (let face = 0; face < points.length / 9; face++) {
    const group = groups.get(find(face))!
    group.points.set(points.subarray(face * 9, face * 9 + 9), group.offset)
    group.offset += 9
  }
  return { meshes: [...groups.values()].map((g) => g.points) }
}

function cleanFaces(points: Float32Array, ids: Uint32Array, report: RepairReport) {
  const slots = table(ids.length / 3)
  const v = new Vector3(),
    u = new Vector3(),
    w = new Vector3()
  let kept = 0
  for (let i = 0; i < ids.length; i += 3) {
    const a = ids[i],
      b = ids[i + 1],
      c = ids[i + 2]
    v.fromArray(points, 3 * a)
    u.fromArray(points, 3 * b).sub(v)
    w.fromArray(points, 3 * c).sub(v)
    if (!u.cross(w).lengthSq()) {
      report.collapsed++
      continue
    }
    // The same triangle can be repeated in either winding.
    const low = Math.min(a, b, c),
      high = Math.max(a, b, c)
    let slot = hash(low, high, a + b + c - low - high) & (slots.length - 1)
    while (slots[slot]) {
      const j = slots[slot] - 1
      const x = ids[j],
        y = ids[j + 1],
        z = ids[j + 2]
      if (
        (x === a || x === b || x === c) &&
        (y === a || y === b || y === c) &&
        (z === a || z === b || z === c)
      )
        break
      slot = (slot + 1) & (slots.length - 1)
    }
    if (slots[slot]) {
      report.duplicate++
      continue
    }
    slots[slot] = kept + 1
    ids[kept++] = a
    ids[kept++] = b
    ids[kept++] = c
  }
  if (!kept) throw new Error('Repair would remove every triangle. The original is unchanged.')
  return ids.subarray(0, kept)
}

// Propagate relative winding across pairs of edges. For closed connected solids,
// use signed volume to fix a fully inverted shell. Preserve nested shell polarity.
function orient(points: Float32Array, ids: Uint32Array, mates: Int32Array, report: RepairReport) {
  const flip = new Int8Array(ids.length / 3).fill(-1)
  const queue = new Uint32Array(flip.length)
  const start = new Vector3(),
    a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  const groups: {
    begin: number
    end: number
    bounds: Box3
    negative: boolean
    majority: boolean
    closed: boolean
  }[] = []
  let tail = 0
  for (let seed = 0; seed < flip.length; seed++) {
    if (flip[seed] !== -1) continue
    if (mates[seed * 3] < 0 && mates[seed * 3 + 1] < 0 && mates[seed * 3 + 2] < 0) continue
    const begin = tail
    flip[seed] = 0
    queue[tail++] = seed
    let volume = 0,
      changes = 0,
      closed = true,
      conflict = false
    const bounds = new Box3()
    start.fromArray(points, ids[seed * 3] * 3)
    for (let head = begin; head < tail; head++) {
      const face = queue[head]
      const i = face * 3
      changes += flip[face]
      a.fromArray(points, ids[i] * 3)
      b.fromArray(points, ids[i + 1] * 3)
      c.fromArray(points, ids[i + 2] * 3)
      bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c)
      volume += a.sub(start).dot(b.sub(start).cross(c.sub(start))) * (flip[face] ? -1 : 1)
      for (let e = i; e < i + 3; e++) {
        const other = mates[e]
        if (other < 0) {
          closed = false
          continue
        }
        const neighbor = Math.floor(other / 3)
        const turn = flip[face] ^ Number(ids[e] === ids[other])
        if (flip[neighbor] === -1) {
          flip[neighbor] = turn
          queue[tail++] = neighbor
        } else if (flip[neighbor] !== turn) conflict = true
      }
    }
    if (conflict) {
      report.inconsistent = true
      continue
    }
    groups.push({
      begin,
      end: tail,
      bounds,
      negative: volume < 0,
      majority: changes * 2 > tail - begin,
      closed,
    })
  }
  // Bounding boxes only shortlist. A ray from one corner settles whether a closed
  // shell really sits inside another, so a part resting in a ring's opening is
  // still a body. The work is capped; past the cap a shell keeps its winding.
  const direction = new Vector3(0.5773, 0.7071, 0.4082)
  const edge1 = new Vector3(),
    edge2 = new Vector3(),
    p = new Vector3(),
    q = new Vector3()
  const encloses = (shell: (typeof groups)[number], origin: Vector3) => {
    let hits = 0
    for (let j = shell.begin; j < shell.end; j++) {
      const i = queue[j] * 3
      a.fromArray(points, ids[i] * 3)
      edge1.fromArray(points, ids[i + 1] * 3).sub(a)
      edge2.fromArray(points, ids[i + 2] * 3).sub(a)
      const det = edge1.dot(p.crossVectors(direction, edge2))
      if (Math.abs(det) < 1e-18) continue
      b.subVectors(origin, a)
      const u = b.dot(p) / det
      if (u < 0 || u > 1) continue
      const v = direction.dot(q.crossVectors(b, edge1)) / det
      if (v < 0 || u + v > 1) continue
      if (edge2.dot(q) / det > 0) hits++
    }
    return hits % 2 === 1
  }
  const extent = (group: (typeof groups)[number]) => {
    const { x, y, z } = group.bounds.getSize(c)
    return x * y * z
  }
  let budget = 3e7
  const nesting = groups.map((group) => {
    let parent: (typeof groups)[number] | undefined
    let depth = 0,
      known = groups.length <= 1024
    if (known && group.closed) {
      start.fromArray(points, ids[queue[group.begin] * 3] * 3)
      for (const other of groups) {
        if (other === group || !other.closed || !other.bounds.containsBox(group.bounds)) continue
        budget -= other.end - other.begin
        if (budget < 0) {
          known = false
          break
        }
        if (!encloses(other, start)) continue
        depth++
        if (!parent || extent(other) < extent(parent)) parent = other
      }
    }
    return { group, parent, depth, known }
  })
  // A top-level solid faces outward. A shell inside another keeps its relation to
  // that parent: a cavity stays a cavity and an embedded body stays a body, and
  // both turn with the parent when a whole model was exported inside out.
  const turned = new Set<(typeof groups)[number]>()
  for (const { group, parent, known } of nesting.sort((x, y) => x.depth - y.depth)) {
    const reverse =
      !group.closed || !known
        ? group.majority
        : parent
          ? turned.has(parent) !== group.majority
          : group.negative
    if (group.closed && reverse !== group.majority) turned.add(group)
    for (let j = group.begin; j < group.end; j++) {
      const face = queue[j]
      if (Boolean(flip[face]) === reverse) continue
      report.reoriented++
      const i = face * 3
      const temp = ids[i + 1]
      ids[i + 1] = ids[i + 2]
      ids[i + 2] = temp
      // Reorder boundary flags along with the face. Mate indices are no longer needed.
      const first = mates[i]
      mates[i] = mates[i + 2]
      mates[i + 2] = first
    }
  }
}

// Only patch simple, small planar openings. Leave ambiguous boundaries and
// intersections for a dedicated mesh editor. A patch must face the opposite
// direction along every boundary edge and introduce no existing diagonals.
function patchHoles(
  points: Float32Array,
  ids: Uint32Array,
  mates: Int32Array,
  scale: XYZ,
  report: RepairReport,
) {
  const out = new Map<number, number>()
  const adjacent = new Map<number, number>()
  for (let e = 0; e < mates.length; e++) {
    if (mates[e] !== -1) continue
    const a = ids[e],
      b = ids[next(e)]
    if (out.has(b) || adjacent.has(a)) return []
    out.set(b, a)
    adjacent.set(a, ids[next(next(e))])
  }
  const patches: number[] = []
  const stride = points.length / 3
  const edgeKey = (a: number, b: number) => Math.min(a, b) * stride + Math.max(a, b)
  const forbidden = new Set<number>()
  for (let e = 0; e < ids.length; e++) {
    const a = ids[e],
      b = ids[next(e)]
    if (mates[e] !== -1 && out.has(a) && out.has(b)) forbidden.add(edgeKey(a, b))
  }
  const scaling = new Vector3(...scale)
  for (const start of out.keys()) {
    let cur = start
    const loop: number[] = []
    while (out.has(cur)) {
      if (loop.length <= 16) loop.push(cur)
      const following = out.get(cur)!
      out.delete(cur)
      cur = following
    }
    if (cur !== start || loop.length < 3 || loop.length > 16) continue
    const vertices = loop.map((i) => new Vector3().fromArray(points, i * 3).multiply(scaling))
    if (new Box3().setFromPoints(vertices).getSize(new Vector3()).length() > 3) continue
    const normal = new Vector3()
    vertices.forEach((v, i) => normal.add(v.clone().cross(vertices[(i + 1) % loop.length])))
    if (normal.lengthSq() < 1e-16) continue
    normal.normalize()
    const base = vertices[0]
    if (vertices.some((v) => Math.abs(normal.dot(v.clone().sub(base))) > 1e-4)) continue
    // A flat sheet can have a small, perfectly planar outline. Do not overlap
    // it with an opposing copy just because its boundary forms a closed loop.
    if (
      loop.every(
        (i) =>
          Math.abs(
            normal.dot(
              new Vector3()
                .fromArray(points, adjacent.get(i)! * 3)
                .multiply(scaling)
                .sub(base),
            ),
          ) <= 1e-4,
      )
    )
      continue
    const u = vertices[1].clone().sub(base).normalize(),
      v = normal.clone().cross(u)
    const ring = vertices.map((p) => new Vector2(p.dot(u), p.dot(v)))
    const faces = ShapeUtils.triangulateShape(ring, [])
    if (faces.length !== loop.length - 2) continue
    const cap = faces.flat().map((i) => loop[i])
    if (cap.some((a, i) => forbidden.has(edgeKey(a, cap[next(i)])))) continue
    if (faces.some(([a, b, c]) => ring[b].clone().sub(ring[a]).cross(ring[c].clone().sub(ring[a])) <= 1e-10))
      continue
    patches.push(...cap)
    report.filled++
    report.boundary -= loop.length
  }
  return patches
}

export function repairMesh(points: Float32Array, fill = false, scale: XYZ = [1, 1, 1]): Edited {
  const indexed = indexPoints(points, scale)
  const report: RepairReport = {
    welded: indexed.welded,
    duplicate: 0,
    collapsed: 0,
    reoriented: 0,
    filled: 0,
    boundary: 0,
    nonManifold: 0,
    inconsistent: false,
  }
  const ids = cleanFaces(points, indexed.ids, report)
  const { mates, nonManifold } = topology(ids)
  report.nonManifold = nonManifold
  orient(points, ids, mates, report)
  for (const mate of mates) if (mate === -1) report.boundary++
  const patches =
    fill && report.boundary && !nonManifold && !report.inconsistent
      ? patchHoles(points, ids, mates, scale, report)
      : []
  if ((ids.length + patches.length) / 3 > MAX_TRIANGLES)
    throw new Error('The repaired model would exceed 2 million triangles.')
  let repaired = ids
  if (patches.length) {
    repaired = new Uint32Array(ids.length + patches.length)
    repaired.set(ids)
    repaired.set(patches, ids.length)
    const final = topology(repaired)
    if (final.nonManifold) throw new Error('Patches would add a non-manifold edge. Disable hole patching.')
    // Re-evaluate closed shells once a new patch supplies the missing faces.
    orient(points, repaired, final.mates, report)
  }
  const fixed = new Float32Array(repaired.length * 3)
  for (let i = 0; i < fixed.length / 3; i++) {
    const j = repaired[i] * 3
    fixed[i * 3] = points[j]
    fixed[i * 3 + 1] = points[j + 1]
    fixed[i * 3 + 2] = points[j + 2]
  }
  return { meshes: [fixed], report }
}
