import { unzipSync, type Unzipped } from 'fflate'
import { SaxesParser } from 'saxes'
import { Matrix4, Vector3 } from 'three'
import { Numbers } from './mesh'

type Reference = { id: string; file: string; matrix: Matrix4 }
type Part = { points: Numbers; faces: Numbers; children: Reference[] }
type Model = { parts: Map<string, Part>; build: Reference[] }

const units = new Map(
  Object.entries({
    micron: 0.001,
    millimeter: 1,
    centimeter: 10,
    inch: 25.4,
    foot: 304.8,
    meter: 1000,
  }),
)

// A package may use the 3MF production extension, with meshes in other ZIP entries.
// Resolve these entirely within the archive. Never request textures or external URLs.
function path(name: string, relativeTo = '') {
  const base = relativeTo.slice(0, relativeTo.lastIndexOf('/') + 1)
  const parts: string[] = []
  for (const part of (name.startsWith('/') ? name : base + name).replaceAll('\\', '/').split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/').toLowerCase()
}

function readXML(
  bytes: Uint8Array,
  onOpen: (name: string, attrs: Record<string, string>) => void,
  onClose?: (name: string) => void,
) {
  const parser = new SaxesParser({ xmlns: false })
  parser.on('doctype', () => {
    throw new Error('Unsupported XML declaration in the 3MF file.')
  })
  parser.on('opentag', ({ name, attributes }) => onOpen(name.slice(name.indexOf(':') + 1), attributes))
  if (onClose) parser.on('closetag', ({ name }) => onClose(name.slice(name.indexOf(':') + 1)))
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (let i = 0; i < bytes.length; i += 65536) {
    parser.write(decoder.decode(bytes.subarray(i, i + 65536), { stream: true }))
  }
  parser.write(decoder.decode()).close()
}

function transform(value: string | undefined, unit: number) {
  if (value === undefined) return new Matrix4()
  const m = value.trim().split(/\s+/).map(Number)
  if (m.length !== 12 || !m.every(Number.isFinite)) throw new Error('Invalid 3MF transform.')
  return new Matrix4().set(
    m[0],
    m[3],
    m[6],
    unit * m[9],
    m[1],
    m[4],
    m[7],
    unit * m[10],
    m[2],
    m[5],
    m[8],
    unit * m[11],
    0,
    0,
    0,
    1,
  )
}

function readModel(bytes: Uint8Array, file: string): Model {
  const model: Model = { parts: new Map(), build: [] }
  let part: Part | undefined
  let unit = 1
  readXML(
    bytes,
    (name, a) => {
      switch (name) {
        case 'model': {
          const scale = units.get(a.unit || 'millimeter')
          if (scale === undefined) throw new Error('Unknown 3MF measurement unit.')
          unit = scale
          break
        }
        case 'object':
          if (!a.id || model.parts.has(a.id) || model.parts.size >= 10000)
            throw new Error('Invalid 3MF object list.')
          part = { points: new Numbers(), faces: new Numbers(), children: [] }
          model.parts.set(a.id, part)
          break
        case 'vertex':
          if (part) part.points.add(+a.x * unit, +a.y * unit, +a.z * unit)
          break
        case 'triangle':
          if (part) part.faces.add(+a.v1, +a.v2, +a.v3)
          break
        case 'item':
        case 'component': {
          if (a.printable === '0' || a.printable === 'false') break
          const ref = Object.keys(a).find((key) => key === 'path' || key.endsWith(':path'))
          const target = name === 'item' ? model.build : part?.children
          if (!target || !a.objectid || target.length >= 10000) throw new Error('Invalid 3MF assembly.')
          target.push({
            file: ref ? path(a[ref], file) : file,
            id: a.objectid,
            matrix: transform(a.transform, unit),
          })
          break
        }
      }
    },
    (name) => {
      if (name === 'object') part = undefined
    },
  )
  return model
}

export function read3MF(bytes: ArrayBuffer) {
  let size = 0
  let files: Unzipped
  try {
    files = unzipSync(new Uint8Array(bytes), {
      filter(entry) {
        if (!entry.name.toLowerCase().endsWith('.model') && path(entry.name) !== '_rels/.rels') return false
        size += entry.originalSize
        if (size > 256 * 1024 * 1024) throw new Error('Oversized 3MF file.')
        return true
      },
    })
  } catch {
    throw new Error('Cannot unpack this 3MF. Check that it is a valid archive under 256 MB uncompressed.')
  }
  const entries = new Map(Object.entries(files).map(([name, data]) => [path(name), data]))
  let root = entries.has('3d/3dmodel.model')
    ? '3d/3dmodel.model'
    : [...entries.keys()].find((key) => key.endsWith('.model'))
  const rels = entries.get('_rels/.rels')
  if (rels)
    readXML(rels, (name, a) => {
      if (name === 'Relationship' && a.Type?.endsWith('/3dmodel') && a.Target) root = path(a.Target)
    })
  if (!root) throw new Error('No 3D model found in the 3MF archive.')
  const models = new Map<string, Model>()
  function get(file: string) {
    const cached = models.get(file)
    if (cached) return cached
    const bytes = entries.get(file)
    if (!bytes) throw new Error('A linked model is missing from this 3MF archive.')
    const model = readModel(bytes, file)
    models.set(file, model)
    return model
  }
  const output = new Numbers()
  const v = new Vector3(),
    indices = new Vector3()
  let instances = 0
  function expand(ref: Reference, parent: Matrix4, depth: number) {
    if (depth > 64 || ++instances > 100000)
      throw new Error('This 3MF assembly is too complex or contains a loop.')
    const part = get(ref.file).parts.get(ref.id)
    if (!part) throw new Error('A component is missing from the 3MF file.')
    const matrix = parent.clone().multiply(ref.matrix)
    const mirrored = matrix.determinant() < 0
    for (let i = 0; i < part.faces.length / 3; i++) {
      part.faces.get(i, indices)
      for (let j = 0; j < 3; j++) {
        const index = indices.getComponent(mirrored ? 2 - j : j)
        part.points.get(index, v).applyMatrix4(matrix)
        output.add(v.x, v.y, v.z)
      }
    }
    for (const child of part.children) expand(child, matrix, depth + 1)
  }
  for (const item of get(root).build) expand(item, new Matrix4(), 0)
  return output.finish()
}
