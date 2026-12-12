import { Box3, BufferGeometry, Euler, Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import { samples, type Sample } from './models'
import type { Settings } from './engine'

export type XYZ = [number, number, number]
export type Part = {
  id: string
  name: string
  geometry: BufferGeometry
  sample?: string
  x: number
  y: number
  rotation: XYZ
  scale: XYZ
  hidden?: boolean
}
export type Project = {
  name: string
  parts: Part[]
  settings: Settings
  color: string
  price: number
}
export const printers = [
  { name: 'Creality Ender-3 V2', bed: [220, 220, 250] as XYZ },
  { name: 'Creality Ender-3 Pro', bed: [220, 220, 250] as XYZ },
  { name: 'Creality Ender-3 Max', bed: [300, 300, 340] as XYZ },
  { name: 'Creality CR-10', bed: [300, 300, 400] as XYZ },
  { name: 'Custom Marlin', bed: [220, 220, 250] as XYZ },
]
export const materials = [
  { name: 'PLA', nozzleTemp: 205, bedTemp: 60, fan: 100, price: 20 },
  { name: 'PETG', nozzleTemp: 235, bedTemp: 75, fan: 40, price: 24 },
  { name: 'ABS', nozzleTemp: 240, bedTemp: 95, fan: 0, price: 22 },
  { name: 'TPU', nozzleTemp: 220, bedTemp: 50, fan: 70, price: 32 },
]
export const colors = [
  '#365efa',
  '#6098ef',
  '#15a49a',
  '#6fb845',
  '#f3bc36',
  '#ff7138',
  '#ec4252',
  '#ea7eac',
  '#9954f4',
  '#f6f6f5',
  '#9499a2',
  '#30323a',
]
export const presets = [
  { name: 'Draft', factor: 0.7, speed: 60, walls: 2, infill: 10 },
  { name: 'Standard', factor: 0.5, speed: 50, walls: 2, infill: 15 },
  { name: 'Fine', factor: 0.3, speed: 35, walls: 3, infill: 20 },
]
export const partId = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('')
export function newPart(name: string, geometry: BufferGeometry, sample?: string): Part {
  return { name, geometry, sample, id: partId(), x: 0, y: 0, rotation: [0, 0, 0], scale: [1, 1, 1] }
}
export function initial(sample?: Sample): Project {
  return {
    name: sample?.name ?? 'Untitled',
    parts: sample ? [newPart(sample.name, sample.create(), sample.id)] : [],
    settings: {
      printer: printers[0].name,
      bed: printers[0].bed,
      nozzle: 0.4,
      layerHeight: 0.2,
      walls: 2,
      infill: 15,
      pattern: 'grid',
      supports: false,
      brim: false,
      speed: 50,
      nozzleTemp: 205,
      bedTemp: 60,
      skirt: true,
      material: 'PLA',
      topLayers: 4,
      bottomLayers: 4,
      fan: 100,
      retraction: 5,
      supportAngle: 45,
      brimWidth: 5,
      travelSpeed: 120,
    },
    color: colors[0],
    price: 20,
  }
}
export function demo() {
  return initial(samples[0])
}
const transforms = new WeakMap<Part, { matrix: Matrix4; size: XYZ }>()
export function placement(p: Part) {
  const cached = transforms.get(p)
  if (cached) return cached
  const matrix = new Matrix4()
    .makeRotationFromEuler(new Euler(...(p.rotation.map((a) => (a * Math.PI) / 180) as XYZ), 'ZYX'))
    .scale(new Vector3(...p.scale))
  const box = new Box3(),
    v = new Vector3(),
    pos = p.geometry.getAttribute('position')
  for (let i = 0; i < pos.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(matrix))
  const center = box.getCenter(v)
  matrix.setPosition(p.x - center.x, p.y - center.y, -box.min.z)
  const value = { matrix, size: box.getSize(v).toArray() as XYZ }
  transforms.set(p, value)
  return value
}
export function triangles(parts: Part[], bed?: XYZ) {
  const active = parts.filter((p) => !p.hidden)
  const total = active.reduce((n, p) => n + (p.geometry.index ?? p.geometry.attributes.position).count, 0)
  if (total > 6_000_000) throw Error('Simplify the plate to fewer than 2 million triangles.')
  const out = new Float32Array(total * 3)
  const v = new Vector3()
  let offset = 0
  for (const part of active) {
    const { geometry: g } = part,
      { matrix } = placement(part)
    const attr = g.attributes.position
    for (let i = 0; i < (g.index ?? attr).count; i++) {
      v.fromBufferAttribute(attr, g.index ? g.index.getX(i) : i).applyMatrix4(matrix)
      out[offset++] = v.x + (bed ? bed[0] / 2 : 0)
      out[offset++] = v.y + (bed ? bed[1] / 2 : 0)
      out[offset++] = v.z
    }
  }
  return out
}
export function outside(p: Part, bed: XYZ, margin = 0) {
  const [x, y, z] = placement(p).size
  return (
    Math.abs(p.x) + x / 2 + margin > bed[0] / 2 + 0.0001 ||
    Math.abs(p.y) + y / 2 + margin > bed[1] / 2 + 0.0001 ||
    z > bed[2] + 0.0001
  )
}
export function overlaps(p: Part, q: Part, gap = 0) {
  const [x, y] = placement(p).size,
    [w, h] = placement(q).size
  return Math.abs(p.x - q.x) < (x + w) / 2 + gap && Math.abs(p.y - q.y) < (y + h) / 2 + gap
}
export function arrange(parts: Part[], bed: XYZ, gap = 5) {
  const visible = parts.filter((p) => !p.hidden).sort((a, b) => placement(b).size[1] - placement(a).size[1])
  const rows: { p: Part[]; width: number; height: number }[] = []
  for (const part of visible) {
    const [w, h] = placement(part).size
    let row = rows.find((r) => r.width + gap + w <= bed[0])
    if (!row) {
      row = { p: [], width: 0, height: h }
      rows.push(row)
    }
    row.width += w + (row.p.length ? gap : 0)
    row.p.push(part)
  }
  const placed = new Map<string, Part>()
  let y = -(rows.reduce((a, b) => a + b.height + gap, 0) - gap) / 2
  for (const row of rows) {
    let x = -row.width / 2
    for (const p of row.p) {
      const [w] = placement(p).size
      placed.set(p.id, { ...p, x: x + w / 2, y: y + row.height / 2 })
      x += w + gap
    }
    y += row.height + gap
  }
  return parts.map((p) => placed.get(p.id) ?? p)
}
export const fmt = (n: number, d = 1) => Number(n.toFixed(d)).toString()
export function duration(sec: number) {
  const m = Math.max(1, Math.round(sec / 60))
  return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'
}

// A mesh face normal is in object space. Transform its direction with the
// inverse transpose to account for non-uniform scaling before reorienting.
export function layOnFace(part: Part, localNormal: Vector3): Part {
  const { matrix } = placement(part)
  const normal = localNormal.clone().applyNormalMatrix(new Matrix3().getNormalMatrix(matrix))
  const turn = new Quaternion().setFromUnitVectors(normal, new Vector3(0, 0, -1))
  const current = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(matrix))
  const e = new Euler().setFromQuaternion(turn.multiply(current), 'ZYX')
  return { ...part, rotation: [e.x, e.y, e.z].map((a) => (a * 180) / Math.PI) as XYZ }
}
