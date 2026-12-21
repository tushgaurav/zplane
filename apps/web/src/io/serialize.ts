import type { BufferGeometry } from 'three'
import { checkActions, type LayerAction } from '../engine/layerActions'
import { validate } from '../engine/validate'
import { samples } from '../models'
import { activeIndex, maxParts, maxPlates, platesOf } from '../plates'
import { printerOf } from '../printers'
import { materials, type Part, type Project, type XYZ } from '../project'
import { costLimits, regions, type CostSettings } from '../pricing'
import { prepareMesh } from './mesh'
import type { ProjectData } from './project'
import { thumbnailSizes } from './thumbnails'

type StoredPart = Omit<Part, 'geometry'> & { mesh?: string }
type StoredPlate = { id: string; name?: string; parts: StoredPart[]; actions?: LayerAction[] }
type Shared = Pick<Project, 'name' | 'settings' | 'color' | 'price' | 'cost' | 'thumbnails'>
// Version 1 holds one plate in `parts`. Version 2 holds two or more in `plates`,
// so a build that only knows version 1 refuses the file instead of dropping plates.
type StoredProject = Shared &
  (
    | { version: 1; parts: StoredPart[]; actions?: LayerAction[] }
    | { version: 2; plates: StoredPlate[]; active: number }
  )

export function pack(project: Project): ProjectData {
  // Copies share the source mesh. Store it only once, before placement.
  const keys = new Map<BufferGeometry, string>()
  const geometries: ProjectData['geometries'] = {}
  const store = (parts: Part[]) =>
    parts.map(({ geometry, ...part }) => {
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
  const { name, settings, color, price, cost, thumbnails } = project
  const shared = {
    name,
    settings,
    color,
    price,
    ...(cost && { cost }),
    ...(thumbnails !== undefined && { thumbnails }),
  }
  // Layer actions are optional, so a file without any reads the same in older builds.
  const actions = (list?: LayerAction[]) => (list?.length ? { actions: list } : {})
  const state: StoredProject = project.plates
    ? {
        ...shared,
        version: 2,
        active: activeIndex(project),
        plates: platesOf(project).map((q) => ({
          id: q.id,
          name: q.name,
          parts: store(q.parts),
          ...actions(q.actions),
        })),
      }
    : { ...shared, version: 1, parts: store(project.parts), ...actions(project.actions) }
  return { state, geometries }
}

function validThumbnails(value: string) {
  try {
    thumbnailSizes(value)
    return true
  } catch {
    return false
  }
}

function validName(text: string) {
  return typeof text === 'string' && text.trim() && text.length <= 1024 && !/[\x00-\x1f]/.test(text)
}

function finite(n: number) {
  return Number.isFinite(n) && Math.abs(n) <= 1e7
}

function validCost(c: CostSettings) {
  const within = (n: number | undefined, { min, max }: { min: number; max: number }) =>
    n !== undefined && finite(n) && n >= min && n <= max
  return (
    !!c &&
    typeof c === 'object' &&
    regions.some((r) => r.name === c.region) &&
    within(c.electricity, costLimits.electricity) &&
    (c.watts === undefined || within(c.watts, costLimits.watts))
  )
}

function triple(v: XYZ) {
  return Array.isArray(v) && v.length === 3 && v.every(finite)
}

function checkState(s: StoredProject): StoredPlate[] {
  if (!s || (s.version !== 1 && s.version !== 2)) throw new Error('Unsupported Zplane project version.')
  if (
    !validName(s.name) ||
    typeof s.color !== 'string' ||
    !/^#[0-9a-f]{6}$/i.test(s.color) ||
    !finite(s.price) ||
    s.price < 0 ||
    (s.cost !== undefined && !validCost(s.cost)) ||
    (s.thumbnails !== undefined && (typeof s.thumbnails !== 'string' || !validThumbnails(s.thumbnails)))
  ) {
    throw new Error('Invalid project details.')
  }
  const plates: StoredPlate[] =
    s.version === 1 ? [{ id: 'plate', parts: s.parts, actions: s.actions }] : s.plates
  if (
    !Array.isArray(plates) ||
    plates.length > maxPlates ||
    (s.version === 2 &&
      (plates.length < 2 || !Number.isInteger(s.active) || s.active < 0 || s.active >= plates.length))
  )
    throw new Error('Invalid plate list.')
  const names = new Set<string>()
  for (const plate of plates) {
    if (
      !plate ||
      !validName(plate.id) ||
      names.has(plate.id) ||
      (plate.name !== undefined && (!validName(plate.name) || plate.name.length > 60)) ||
      !Array.isArray(plate.parts)
    )
      throw new Error('Invalid plate list.')
    names.add(plate.id)
    plate.actions = checkActions(plate.actions)
  }
  if (plates.reduce((n, q) => n + q.parts.length, 0) > maxParts) throw new Error('Invalid project details.')
  validate(s.settings)
  const printer = printerOf(s.settings)
  if (!printer || (printer.frame !== 'custom' && printer.bed.some((n, i) => n !== s.settings.bed[i]))) {
    throw new Error('The build volume does not match a known printer.')
  }
  // validate() checked a filament's own material type.
  if (!s.settings.filament && !materials.some((m) => m.name === s.settings.material))
    throw new Error('Unknown filament material.')
  const ids = new Set<string>()
  for (const item of plates.flatMap((q) => q.parts)) {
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
  return plates
}

export function unpack(data: ProjectData): Project {
  const state = data.state as StoredProject
  const stored = checkState(state)
  const cache = new Map<string, BufferGeometry>()
  const load = (parts: StoredPart[]) =>
    parts.map(({ mesh, ...part }) => {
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
  const plates = stored.map((q) => ({
    id: q.id,
    name: q.name,
    parts: load(q.parts),
    ...(q.actions && { actions: q.actions }),
  }))
  const active = state.version === 2 ? state.active : 0
  const { name, settings, color, price, cost, thumbnails } = state
  return {
    name,
    settings,
    color,
    price,
    ...(cost && { cost: { region: cost.region, electricity: cost.electricity, watts: cost.watts } }),
    ...(thumbnails !== undefined && { thumbnails }),
    parts: plates[active].parts,
    actions: plates[active].actions,
    plates: state.version === 2 ? plates : undefined,
    active: state.version === 2 ? active : undefined,
  }
}
