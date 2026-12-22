import { Box3, BufferGeometry, Euler, Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import { printers } from './printers'
import { samples, type Sample } from './models'
import type { Settings } from './engine'
import type { LayerAction } from './engine/layerActions'
import { defaultCost, filamentPrice, regionOf, type CostSettings } from './pricing'

export { printers }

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
export type Plate = { id: string; name?: string; parts: Part[]; actions?: LayerAction[] }
export type Project = {
  name: string
  /** Objects on the active plate. */
  parts: Part[]
  /** Layer actions of the active plate, live like `parts`. */
  actions?: LayerAction[]
  settings: Settings
  color: string
  /** Filament price per kilogram, in the currency of `cost.region`. */
  price: number
  /** Region, electricity rate and printer power. Absent in projects saved before regions, see costOf. */
  cost?: CostSettings
  /** Every plate in order, present once a project has more than one. The active
   * entry's own `parts` may be stale: `parts` above is the live list. See plates.ts. */
  plates?: Plate[]
  active?: number
  /** G-code thumbnail sizes such as '32x32,400x300', '' for none. Absent uses the printer's default. */
  thumbnails?: string
}
export const materials = [
  { name: 'PLA', nozzleTemp: 205, bedTemp: 60, fan: 100 },
  { name: 'PETG', nozzleTemp: 235, bedTemp: 75, fan: 40 },
  { name: 'ABS', nozzleTemp: 240, bedTemp: 95, fan: 0 },
  { name: 'TPU', nozzleTemp: 220, bedTemp: 50, fan: 70 },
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
  const cost = defaultCost()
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
      retraction: printers[0].retraction,
      supportAngle: 45,
      brimWidth: 5,
      travelSpeed: 120,
    },
    color: colors[0],
    price: filamentPrice(regionOf(cost.region), 'PLA'),
    cost,
  }
}
export function demo() {
  return initial(samples[0])
}
// Bounds depend on the mesh, rotation and scale only. Sharing them lets copies,
// moves and plate arrangement skip the pass over every vertex.
type Oriented = { turn: Matrix4; x: number; y: number; z: number; size: XYZ }
const oriented = new WeakMap<BufferGeometry, Map<string, Oriented>>()
function orient(p: Part) {
  let cache = oriented.get(p.geometry)
  if (!cache) oriented.set(p.geometry, (cache = new Map()))
  const key = p.rotation.join() + '|' + p.scale.join()
  let hit = cache.get(key)
  if (!hit) {
    const turn = new Matrix4()
      .makeRotationFromEuler(new Euler(...(p.rotation.map((a) => (a * Math.PI) / 180) as XYZ), 'ZYX'))
      .scale(new Vector3(...p.scale))
    const box = new Box3(),
      v = new Vector3(),
      pos = p.geometry.getAttribute('position')
    for (let i = 0; i < pos.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(turn))
    const center = box.getCenter(v)
    hit = { turn, x: center.x, y: center.y, z: box.min.z, size: box.getSize(new Vector3()).toArray() }
    // A rotate or scale drag passes through many values. Keep the recent ones only.
    if (cache.size > 31) cache.clear()
    cache.set(key, hit)
  }
  return hit
}
const transforms = new WeakMap<Part, { matrix: Matrix4; size: XYZ }>()
export function placement(p: Part) {
  const cached = transforms.get(p)
  if (cached) return cached
  const { turn, x, y, z, size } = orient(p)
  const value = { matrix: turn.clone().setPosition(p.x - x, p.y - y, -z), size: [...size] as XYZ }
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
// Deepest parts first, each in the first row that still has room across the bed.
export function shelves(parts: Part[], bed: XYZ, gap = 5) {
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
  return rows
}
export function arrange(parts: Part[], bed: XYZ, gap = 5) {
  const rows = shelves(parts, bed, gap)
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
