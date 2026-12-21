import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2, Vector3 } from 'three'

export const MAX_TRIANGLES = 2_000_000
export const MAX_MODEL_SIZE = 128 * 1024 * 1024

export function checkCount(count: number) {
  if (!Number.isInteger(count) || count < 1) throw new Error('This file has no printable triangles.')
  if (count > MAX_TRIANGLES) throw new Error('Simplify this mesh to fewer than 2 million triangles.')
}

export function checkMesh(points: Float32Array) {
  checkCount(points.length / 9)
  for (let i = 0; i < points.length; i++) {
    if (!Number.isFinite(points[i]) || Math.abs(points[i]) > 1e7) {
      throw new Error('The mesh contains invalid coordinates. Check the file units and try exporting again.')
    }
  }
}

// Keep only one compact array after reading a mesh of unknown size.
export class Numbers {
  private values = new Float32Array(96)
  length = 0
  add(x: number, y: number, z: number) {
    if (this.length >= MAX_TRIANGLES * 9)
      throw new Error('The mesh is too large. Simplify it before importing.')
    if (this.length === this.values.length) {
      const next = new Float32Array(this.values.length * 2)
      next.set(this.values)
      this.values = next
    }
    this.values[this.length++] = x
    this.values[this.length++] = y
    this.values[this.length++] = z
  }
  get(index: number, target: Vector3) {
    if (!Number.isInteger(index) || index < 0 || index >= this.length / 3) {
      throw new Error('A face references a missing vertex.')
    }
    return target.fromArray(this.values, index * 3)
  }
  finish() {
    return this.values.slice(0, this.length)
  }
}

export function prepareMesh(points: Float32Array) {
  checkMesh(points)
  const mesh = new BufferGeometry()
  const position = new BufferAttribute(points, 3)
  mesh.setAttribute('position', position)
  mesh.computeVertexNormals()
  const normal = mesh.getAttribute('normal')
  // Remove collapsed faces before finding bounds. An isolated zero-area face
  // far from the part would otherwise move the entire object off the plate.
  let kept = 0
  for (let i = 0; i < position.count; i += 3) {
    if (!normal.getX(i) && !normal.getY(i) && !normal.getZ(i)) continue
    if (kept !== i) {
      position.array.copyWithin(kept * 3, i * 3, i * 3 + 9)
      normal.array.copyWithin(kept * 3, i * 3, i * 3 + 9)
    }
    kept += 3
  }
  if (!kept) throw new Error('The file contains only zero-area faces.')
  if (kept < position.count) {
    mesh.setAttribute('position', new BufferAttribute(points.slice(0, kept * 3), 3))
    mesh.setAttribute('normal', new BufferAttribute(normal.array.slice(0, kept * 3), 3))
  }
  mesh.computeBoundingBox()
  const box = mesh.boundingBox!
  const center = box.getCenter(new Vector3())
  mesh.translate(-center.x, -center.y, -box.min.z)
  return mesh
}

export function readSTL(bytes: ArrayBuffer) {
  const view = new DataView(bytes)
  if (bytes.byteLength >= 84) {
    const count = view.getUint32(80, true)
    const end = 84 + 50 * count
    // Binary STLs may start with "solid" or contain vendor data after the last face.
    if (count && end <= bytes.byteLength) {
      checkCount(count)
      const points = new Float32Array(count * 9)
      for (let face = 0; face < count; face++) {
        const offset = 96 + face * 50
        for (let j = 0; j < 9; j++) points[face * 9 + j] = view.getFloat32(offset + j * 4, true)
      }
      return points
    }
  }
  const text = new TextDecoder().decode(bytes)
  if (!/^\s*solid\b/i.test(text) || text.includes('\0')) throw new Error('Invalid or incomplete STL file.')
  const points = new Numbers()
  let vertices = -1
  const tokens = /\b(facet|endfacet)\b|\bvertex\s+(\S+)\s+(\S+)\s+(\S+)/gi
  for (const match of text.matchAll(tokens)) {
    if (match[1]) {
      const start = match[1].toLowerCase() === 'facet'
      if (vertices !== (start ? -1 : 3)) throw new Error('A triangle in this STL is incomplete.')
      vertices = start ? 0 : -1
    } else {
      if (vertices < 0 || vertices >= 3) throw new Error('Invalid STL triangle.')
      points.add(Number(match[2]), Number(match[3]), Number(match[4]))
      vertices++
    }
  }
  if (vertices !== -1) throw new Error('Incomplete STL file.')
  return points.finish()
}

function projectFace(face: Vector3[]) {
  // Newell's normal identifies the most stable plane for concave n-gons.
  const normal = new Vector3()
  for (let i = 0; i < face.length; i++) {
    const a = face[i]
    const b = face[(i + 1) % face.length]
    normal.x += (a.y - b.y) * (a.z + b.z)
    normal.y += (a.z - b.z) * (a.x + b.x)
    normal.z += (a.x - b.x) * (a.y + b.y)
  }
  const { x, y, z } = normal
  const axis = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
  const plane = face.map((p) => {
    if (axis === Math.abs(x)) return new Vector2(p.y, p.z)
    if (axis === Math.abs(y)) return new Vector2(p.z, p.x)
    return new Vector2(p.x, p.y)
  })
  const clockwise = ShapeUtils.isClockWise(plane)
  const triangles = ShapeUtils.triangulateShape(plane, [])
  if (!triangles.length) throw new Error('Cannot triangulate an OBJ face.')
  if (clockwise) for (const triangle of triangles) triangle.reverse()
  return triangles
}

export function readOBJ(bytes: ArrayBuffer) {
  const text = new TextDecoder().decode(bytes).replace(/\\\r?\n/g, ' ')
  const vertices = new Numbers()
  const points = new Numbers()
  const v = new Vector3()
  for (const [line] of text.matchAll(/^[ \t]*[vf][ \t]+[^#\r\n]*/gm)) {
    const [type, ...fields] = line.trim().split(/\s+/)
    if (fields.length < 3) throw new Error('Incomplete vertex or face in OBJ.')
    if (type === 'v') {
      vertices.add(Number(fields[0]), Number(fields[1]), Number(fields[2]))
      continue
    }
    if (fields.length > 16_384) throw new Error('Triangulate large OBJ polygons before importing.')
    const vertex = (token: string, target: Vector3) => {
      const index = Number(token.split('/', 1)[0])
      return vertices.get(index < 0 ? vertices.length / 3 + index : index - 1, target)
    }
    if (fields.length === 3) {
      for (const field of fields) {
        vertex(field, v)
        points.add(v.x, v.y, v.z)
      }
    } else {
      const face = fields.map((field) => vertex(field, new Vector3()))
      for (const triangle of projectFace(face)) {
        for (const i of triangle) points.add(face[i].x, face[i].y, face[i].z)
      }
    }
  }
  return points.finish()
}

export function exportSTL(triangles: Float32Array): Blob {
  checkMesh(triangles)
  const count = triangles.length / 9
  const bytes = new ArrayBuffer(84 + count * 50)
  new Uint8Array(bytes).set(new TextEncoder().encode('Zplane | millimeters'))
  const view = new DataView(bytes)
  view.setUint32(80, count, true)
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  for (let i = 0; i < count; i++) {
    const offset = 84 + i * 50
    a.fromArray(triangles, i * 9)
    b.fromArray(triangles, i * 9 + 3).sub(a)
    c.fromArray(triangles, i * 9 + 6).sub(a)
    const n = b.cross(c).normalize()
    view.setFloat32(offset, n.x, true)
    view.setFloat32(offset + 4, n.y, true)
    view.setFloat32(offset + 8, n.z, true)
    for (let j = 0; j < 9; j++) view.setFloat32(offset + 12 + j * 4, triangles[i * 9 + j], true)
  }
  return new Blob([bytes], { type: 'model/stl' })
}
