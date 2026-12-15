import { automatic, expertDefaults } from './engine/processSettings'
import type { Settings } from './engine/types'
import {
  arrange,
  outside,
  overlaps,
  partId,
  placement,
  shelves,
  type Part,
  type Plate,
  type Project,
  type XYZ,
} from './project'

export const maxPlates = 24
export const maxParts = 1024

const shown = (p: Part) => !p.hidden
const limit = (n: number, max: number) => Math.max(0, Math.min(n, max))

export function activeIndex(p: Project) {
  return p.plates?.length ? limit(p.active ?? 0, p.plates.length - 1) : 0
}

/** Every plate in order. The active one always carries the project's live parts. */
export function platesOf(p: Project): Plate[] {
  if (!p.plates?.length) return [{ id: 'plate', parts: p.parts, ...(p.actions && { actions: p.actions }) }]
  const active = activeIndex(p)
  return p.plates.map((q, i) =>
    i === active && (q.parts !== p.parts || q.actions !== p.actions)
      ? { ...q, parts: p.parts, actions: p.actions }
      : q,
  )
}

export const plateName = (plate: Plate | undefined, i: number) => plate?.name || 'Plate ' + (i + 1)
export const countParts = (p: Project) => platesOf(p).reduce((n, q) => n + q.parts.length, 0)

/** The project showing plate `active` of `list`. A single plate is stored the way older builds expect. */
export function withPlates(p: Project, list: Plate[], active: number): Project {
  const index = limit(active, list.length - 1)
  const many = list.length > 1
  return {
    ...p,
    parts: list[index].parts,
    actions: list[index].actions,
    plates: many ? list.map((q) => (q.id === 'plate' ? { ...q, id: partId() } : q)) : undefined,
    active: many ? index : undefined,
  }
}

export const switchPlate = (p: Project, i: number) => withPlates(p, platesOf(p), i)

export function addPlate(p: Project, parts: Part[] = []): Project {
  const list = platesOf(p)
  if (list.length >= maxPlates) throw new Error(`A project can hold up to ${maxPlates} plates.`)
  return withPlates(p, [...list, { id: partId(), parts }], list.length)
}

export function removePlate(p: Project, i: number): Project {
  const list = platesOf(p)
  if (list.length < 2) return withPlates(p, [{ ...list[0], parts: [], actions: undefined }], 0)
  const rest = list.filter((_, k) => k !== i)
  const active = activeIndex(p)
  return withPlates(p, rest, i < active ? active - 1 : active)
}

export function duplicatePlate(p: Project, i: number): Project {
  const list = platesOf(p)
  if (list.length >= maxPlates) throw new Error(`A project can hold up to ${maxPlates} plates.`)
  if (countParts(p) + list[i].parts.length > maxParts)
    throw new Error('This copy would exceed the 1,024 object project limit.')
  const copy: Plate = {
    id: partId(),
    name: list[i].name && (list[i].name + ' copy').slice(0, 60),
    parts: list[i].parts.map((q) => ({ ...q, id: partId() })),
    actions: list[i].actions?.map((a) => ({ ...a, id: partId() })),
  }
  return withPlates(p, [...list.slice(0, i + 1), copy, ...list.slice(i + 1)], i + 1)
}

export function renamePlate(p: Project, i: number, name: string): Project {
  const list = platesOf(p)
  const title = name.trim().slice(0, 60)
  return withPlates(
    p,
    list.map((q, k) => (k === i ? { ...q, name: title || undefined } : q)),
    activeIndex(p),
  )
}

export function reorderPlate(p: Project, i: number, to: number): Project {
  const list = platesOf(p)
  if (i === to || !list[i] || !list[to]) return p
  const current = list[activeIndex(p)]
  const next = list.slice()
  next.splice(to, 0, ...next.splice(i, 1))
  return withPlates(p, next, next.indexOf(current))
}

/** The centered bed area arranged objects may cover. The skirt and brim print around
 * them, so packing to the bed edge would push those paths off the plate. */
export function usableBed(s: Settings): XYZ {
  const expert = { ...expertDefaults(s), ...s.expert }
  const brim = s.brim ? (s.brimWidth ?? automatic(s).brimWidth) : 0
  const skirt = s.skirt ? expert.skirtDistance + expert.skirtLoops * expert.lineWidth : 0
  const margin = Math.min(brim + skirt + 1, Math.min(s.bed[0], s.bed[1]) / 4)
  return [s.bed[0] - 2 * margin, s.bed[1] - 2 * margin, s.bed[2]]
}

/** Where `part` can sit among `others` without touching them: where it is, or the
 * closest clear spot on a 5 mm grid. Returns undefined when the plate has no room. */
export function seat(part: Part, others: Part[], bed: XYZ, gap = 5): Part | undefined {
  const [w, h, z] = placement(part).size
  if (z > bed[2] + 0.0001) return
  const boxes = others.filter(shown).map((o) => [o.x, o.y, ...placement(o).size] as number[])
  const spanX = (bed[0] - w) / 2,
    spanY = (bed[1] - h) / 2
  if (spanX < -0.0001 || spanY < -0.0001) return
  const free = (x: number, y: number) =>
    boxes.every(
      ([ox, oy, ow, oh]) => Math.abs(x - ox) >= (w + ow) / 2 + gap || Math.abs(y - oy) >= (h + oh) / 2 + gap,
    )
  const inside = Math.abs(part.x) <= spanX + 0.0001 && Math.abs(part.y) <= spanY + 0.0001
  if (inside && free(part.x, part.y)) return part
  let best: [number, number] | undefined,
    nearest = Infinity
  const steps = (span: number) => Math.max(1, Math.ceil((span * 2) / 5))
  const nx = steps(spanX),
    ny = steps(spanY)
  for (let i = 0; i <= nx; i++) {
    const x = -spanX + (2 * spanX * i) / nx
    for (let j = 0; j <= ny; j++) {
      const y = -spanY + (2 * spanY * j) / ny
      const distance = (x - part.x) ** 2 + (y - part.y) ** 2
      if (distance < nearest && free(x, y)) {
        nearest = distance
        best = [x, y]
      }
    }
  }
  return best && { ...part, x: best[0], y: best[1] }
}

/** Move an object from the active plate to plate `to`. `to` one past the end makes a new plate. */
export function movePart(p: Project, id: string, to: number): Project {
  const list = platesOf(p),
    from = activeIndex(p)
  const part = p.parts.find((q) => q.id === id)
  if (!part || to === from || to < 0 || to > list.length) return p
  if (to === list.length && list.length >= maxPlates)
    throw new Error(`A project can hold up to ${maxPlates} plates.`)
  const target = list[to] ?? { id: partId(), parts: [] }
  const moved = seat(part, target.parts, usableBed(p.settings)) ?? part
  const next = list.map((q, i) => (i === from ? { ...q, parts: q.parts.filter((x) => x.id !== id) } : q))
  next[to] = { ...target, parts: [...target.parts, moved] }
  return withPlates(p, next, from)
}

/** Arranged groups of visible parts, one per plate. Rows fill the bed depth, the rest
 * moves on to the next plate. A part too large for the bed still gets a plate. */
export function spread(parts: Part[], bed: XYZ, gap = 5): Part[][] {
  const groups: Part[][] = []
  let rest = parts.filter(shown)
  while (rest.length) {
    const rows = shelves(rest, bed, gap)
    let depth = rows[0].height,
      count = 1
    while (count < rows.length && depth + gap + rows[count].height <= bed[1] + 0.0001)
      depth += gap + rows[count++].height
    const taken = new Set(rows.slice(0, count).flatMap((r) => r.p))
    groups.push(
      arrange(
        rest.filter((q) => taken.has(q)),
        bed,
        gap,
      ),
    )
    rest = rest.filter((q) => !taken.has(q))
  }
  return groups
}

/** Arrange `parts` as the content of the active plate. Whatever does not fit moves to a
 * later plate with room, then to new plates. `to` lists the plates that received objects. */
export function fill(p: Project, parts: Part[]): { project: Project; moved: number; to: number[] } {
  const bed = usableBed(p.settings)
  const list = platesOf(p).slice(),
    active = activeIndex(p)
  const groups = spread(parts, bed)
  const placed = new Map((groups[0] ?? []).map((q) => [q.id, q]))
  const overflow = groups.slice(1).flat()
  const to = new Set<number>()
  const rest: Part[] = []
  for (const part of overflow) {
    let i = active + 1
    let spot: Part | undefined
    while (i < list.length && !(spot = seat(part, list[i].parts, bed))) i++
    if (spot) {
      list[i] = { ...list[i], parts: [...list[i].parts, spot] }
      to.add(i)
    } else rest.push(part)
  }
  let extra = spread(rest, bed)
  const room = maxPlates - list.length
  // Out of plates: the last new one takes the remainder, or it stays where it was.
  const stuck = room ? [] : rest
  if (room && extra.length > room)
    extra = [...extra.slice(0, room - 1), arrange(extra.slice(room - 1).flat(), bed)]
  for (const q of stuck) placed.set(q.id, q)
  list[active] = {
    ...list[active],
    parts: parts.filter((q) => q.hidden || placed.has(q.id)).map((q) => placed.get(q.id) ?? q),
  }
  if (room)
    for (const group of extra) {
      to.add(list.length)
      list.push({ id: partId(), parts: group })
    }
  return {
    project: withPlates(p, list, active),
    moved: overflow.length - stuck.length,
    to: [...to].sort((a, b) => a - b),
  }
}

export type PlateState = 'empty' | 'outside' | 'overlap' | 'ready'
export function plateState(parts: Part[], bed: XYZ): PlateState {
  const visible = parts.filter(shown)
  if (!visible.length) return 'empty'
  if (visible.some((q) => outside(q, bed))) return 'outside'
  return visible.some((q, i) => visible.slice(i + 1).some((b) => overlaps(q, b))) ? 'overlap' : 'ready'
}

/** Top-down footprints for a plate thumbnail: [left, front, width, depth] in bed millimetres. */
export function footprints(parts: Part[], bed: XYZ) {
  return parts.filter(shown).map((q) => {
    const [w, h] = placement(q).size
    return [q.x + bed[0] / 2 - w / 2, bed[1] / 2 - q.y - h / 2, w, h]
  })
}

/** Where plate `i` of `count` sits in the shared workspace, in mm from plate 1's centre.
 * Plates fill rows left to right, then go back, like a grid of print beds on a table. */
export function plateOffset(i: number, count: number, bed: XYZ): [number, number] {
  const columns = Math.ceil(Math.sqrt(count)),
    gap = plateGap(bed)
  return [(i % columns) * (bed[0] + gap), Math.floor(i / columns) * (bed[1] + gap)]
}
export const plateGap = (bed: XYZ) => Math.max(20, 0.18 * Math.max(bed[0], bed[1]))

/** The plate whose bed, gap included, holds this workspace point. */
export function plateAt(x: number, y: number, count: number, bed: XYZ) {
  const gap = plateGap(bed)
  for (let i = 0; i < count; i++) {
    const [ox, oy] = plateOffset(i, count, bed)
    if (Math.abs(x - ox) <= (bed[0] + gap) / 2 && Math.abs(y - oy) <= (bed[1] + gap) / 2) return i
  }
  return -1
}

/** Move an object from the active plate onto plate `to` at `x`, `y` on that plate, and show that plate. */
export function transferPart(p: Project, part: Part, to: number): Project {
  const list = platesOf(p),
    from = activeIndex(p)
  if (to === from || !list[to] || !p.parts.some((q) => q.id === part.id)) return p
  const next = list.map((q, i) => (i === from ? { ...q, parts: q.parts.filter((x) => x.id !== part.id) } : q))
  next[to] = { ...next[to], parts: [...next[to].parts, part] }
  return withPlates(p, next, to)
}
