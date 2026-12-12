import type { BufferGeometry } from 'three'
import { validate } from '../engine/validate'
import { samples } from '../models'
import { printerFor } from '../printers'
import { materials, type Part, type Project, type XYZ } from '../project'
import { prepareMesh } from './mesh'
import type { ProjectData } from './project'

type StoredPart = Omit<Part, 'geometry'> & { mesh?: string }
type StoredProject = Omit<Project, 'parts'> & { version: 1; parts: StoredPart[] }

export function pack(project: Project): ProjectData {
  // Copies share the source mesh. Store it only once, before placement.
  const keys = new Map<BufferGeometry, string>()
  const geometries: ProjectData['geometries'] = {}
  const parts = project.parts.map(({ geometry, ...part }) => {
    if (part.sample) return part
    let mesh = keys.get(geometry)
    if (!mesh) {
      mesh = 'mesh' + keys.size
      keys.set(geometry, mesh)
      const source = geometry.index ? geometry.toNonIndexed() : geometry
      const points = source.getAttribute('position').array
      geometries[mesh] = points instanceof Float32Array ? points : new Float32Array(points)
    }
    return { ...part, mesh }
  })
  const state: StoredProject = { ...project, version: 1, parts }
  return { state, geometries }
}

function validName(text: string) {
  return typeof text === 'string' && text.trim() && text.length <= 1024 && !/[\x00-\x1f]/.test(text)
}

function finite(n: number) {
  return Number.isFinite(n) && Math.abs(n) <= 1e7
}

function triple(v: XYZ) {
  return Array.isArray(v) && v.length === 3 && v.every(finite)
}

function checkState(s: StoredProject) {
  if (!s || s.version !== 1) throw new Error('Unsupported Zplane project version.')
  if (
    !validName(s.name) ||
    typeof s.color !== 'string' ||
    !/^#[0-9a-f]{6}$/i.test(s.color) ||
    !finite(s.price) ||
    s.price < 0 ||
    !Array.isArray(s.parts) ||
    s.parts.length > 1024
  ) {
    throw new Error('Invalid project details.')
  }
  validate(s.settings)
  const printer = printerFor(s.settings.printer)
  if (!printer || (printer.name !== 'Custom Marlin' && printer.bed.some((n, i) => n !== s.settings.bed[i]))) {
    throw new Error('The build volume does not match a known printer.')
  }
  if (!materials.some((m) => m.name === s.settings.material)) throw new Error('Unknown filament material.')
  const ids = new Set<string>()
  for (const item of s.parts) {
    if (!item || !validName(item.id) || ids.has(item.id) || !validName(item.name))
      throw new Error('Invalid object list.')
    ids.add(item.id)
    if (
      !finite(item.x) ||
      !finite(item.y) ||
      !triple(item.rotation) ||
      !triple(item.scale) ||
      item.scale.some((n) => n <= 0) ||
      (item.hidden !== undefined && typeof item.hidden !== 'boolean')
    ) {
      throw new Error('Invalid object placement.')
    }
    if (item.sample !== undefined) {
      if (item.mesh !== undefined || !samples.some((sample) => sample.id === item.sample))
        throw new Error('Unknown sample model.')
    } else if (typeof item.mesh !== 'string') throw new Error('Missing object geometry.')
  }
}

export function unpack(data: ProjectData): Project {
  const state = data.state as StoredProject
  checkState(state)
  const cache = new Map<string, BufferGeometry>()
  const parts = state.parts.map(({ mesh, ...part }) => {
    const key = part.sample ? 'sample:' + part.sample : 'mesh:' + mesh
    let geometry = cache.get(key)
    if (!geometry) {
      if (part.sample) {
        geometry = samples.find((s) => s.id === part.sample)!.create()
      } else {
        const points = data.geometries[mesh!]
        if (!(points instanceof Float32Array))
          throw new Error('An imported mesh is missing from this project.')
        geometry = prepareMesh(points.slice())
      }
      cache.set(key, geometry)
    }
    return { ...part, geometry }
  })
  return { name: state.name, settings: state.settings, color: state.color, price: state.price, parts }
}
