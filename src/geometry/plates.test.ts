import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BoxGeometry } from 'three'
import { initial, newPart, outside, overlaps, type Part, type Project } from '../project'
import {
  activeIndex,
  addPlate,
  duplicatePlate,
  fill,
  footprints,
  maxPlates,
  movePart,
  plateAt,
  plateGap,
  plateOffset,
  plateName,
  plateState,
  platesOf,
  removePlate,
  renamePlate,
  reorderPlate,
  seat,
  spread,
  switchPlate,
  transferPart,
  usableBed,
} from '../plates'

const box = (name: string, w = 60, d = 60, h = 20) => newPart(name, new BoxGeometry(w, d, h))
const boxes = (n: number, w = 60, d = 60) => Array.from({ length: n }, (_, i) => box('Box ' + i, w, d))
const project = (parts: Part[] = []): Project => ({ ...initial(), parts })
const clear = (parts: Part[], bed = initial().settings.bed) =>
  parts.every((p) => !outside(p, bed)) &&
  parts.every((p, i) => parts.slice(i + 1).every((q) => !overlaps(p, q)))
const names = (p: Project) => platesOf(p).map((q) => q.parts.map((x) => x.name).join(','))

test('a single plate stays in the version 1 shape and the active plate carries live parts', () => {
  const a = box('A')
  let p = project([a])
  assert.equal(platesOf(p).length, 1)
  assert.equal(p.plates, undefined)
  p = addPlate(p)
  assert.equal(p.plates?.length, 2)
  assert.equal(activeIndex(p), 1)
  assert.deepEqual(p.parts, [])
  // Edits replace `parts` only, the way every existing tool does.
  const b = box('B')
  p = { ...p, parts: [b] }
  assert.deepEqual(names(p), ['A', 'B'])
  p = switchPlate(p, 0)
  assert.equal(p.parts[0], a)
  assert.deepEqual(names(p), ['A', 'B'])
  assert.equal(new Set(platesOf(p).map((q) => q.id)).size, 2)
  assert.ok(!platesOf(p).some((q) => q.id === 'plate'))
  // Removing down to one plate drops the list again.
  p = removePlate(p, 0)
  assert.equal(p.plates, undefined)
  assert.equal(p.active, undefined)
  assert.equal(p.parts[0], b)
  // The last plate can only be emptied.
  assert.deepEqual(removePlate(p, 0).parts, [])
})

test('removing, duplicating, renaming and reordering keep the right plate active', () => {
  let p = project([box('A')])
  p = { ...addPlate(p), parts: [box('B')] }
  p = { ...addPlate(p), parts: [box('C')] }
  assert.deepEqual(names(p), ['A', 'B', 'C'])
  assert.equal(activeIndex(removePlate(p, 0)), 1)
  assert.deepEqual(
    removePlate(p, 0).parts.map((q) => q.name),
    ['C'],
  )
  assert.deepEqual(
    removePlate(p, 2).parts.map((q) => q.name),
    ['B'],
  )
  p = switchPlate(p, 1)
  assert.deepEqual(
    removePlate(p, 2).parts.map((q) => q.name),
    ['B'],
  )
  assert.deepEqual(
    removePlate(p, 1).parts.map((q) => q.name),
    ['C'],
  )

  const copy = duplicatePlate(renamePlate(p, 1, '  Brackets  '), 1)
  assert.deepEqual(names(copy), ['A', 'B', 'B', 'C'])
  assert.equal(activeIndex(copy), 2)
  assert.equal(plateName(platesOf(copy)[1], 1), 'Brackets')
  assert.equal(plateName(platesOf(copy)[2], 2), 'Brackets copy')
  assert.equal(plateName(platesOf(copy)[3], 3), 'Plate 4')
  assert.notEqual(platesOf(copy)[1].parts[0].id, platesOf(copy)[2].parts[0].id)
  assert.equal(platesOf(copy)[1].parts[0].geometry, platesOf(copy)[2].parts[0].geometry)
  assert.equal(plateName(platesOf(renamePlate(copy, 1, ' '))[1], 1), 'Plate 2')

  const moved = reorderPlate(p, 1, 0)
  assert.deepEqual(names(moved), ['B', 'A', 'C'])
  assert.equal(activeIndex(moved), 0)
  assert.deepEqual(names(reorderPlate(p, 0, 2)), ['B', 'C', 'A'])
  assert.equal(activeIndex(reorderPlate(p, 0, 2)), 0)
  assert.equal(reorderPlate(p, 0, 3), p)

  let full = p
  while (platesOf(full).length < maxPlates) full = addPlate(full)
  assert.throws(() => addPlate(full), /24 plates/)
  assert.throws(() => duplicatePlate(full, 0), /24 plates/)
})

test('spread fills each bed in rows and sends the remainder to further plates', () => {
  const bed = initial().settings.bed
  assert.deepEqual(bed.slice(0, 2), [220, 220])
  const groups = spread(boxes(20), bed)
  // Three 60 mm boxes fit across 220 mm with 5 mm gaps, and three rows deep.
  assert.deepEqual(
    groups.map((g) => g.length),
    [9, 9, 2],
  )
  for (const group of groups) assert.ok(clear(group))
  assert.equal(new Set(groups.flat().map((q) => q.id)).size, 20)
  // Everything on one plate matches the plain arrangement.
  assert.equal(spread(boxes(9), bed).length, 1)
  // An object larger than the bed still gets a plate instead of looping forever.
  const huge = spread([box('Huge', 300, 300), ...boxes(2)], bed)
  assert.deepEqual(
    huge.map((g) => g.length),
    [1, 2],
  )
  assert.ok(clear(huge[1]))
  assert.deepEqual(spread([{ ...box('Hidden'), hidden: true }], bed), [])
})

test('fill keeps hidden objects and order, reuses later plates with room and then adds plates', () => {
  const hidden = { ...box('Hidden'), hidden: true, x: 33 }
  const first = boxes(11)
  let p = project([hidden, ...first])
  const one = fill(p, p.parts)
  assert.equal(one.moved, 2)
  assert.deepEqual(one.to, [1])
  assert.equal(activeIndex(one.project), 0)
  assert.deepEqual(
    platesOf(one.project).map((q) => q.parts.length),
    [10, 2],
  )
  assert.equal(one.project.parts[0], hidden)
  const kept = new Set(one.project.parts.map((q) => q.id))
  assert.deepEqual(
    one.project.parts.map((q) => q.id),
    p.parts.filter((q) => kept.has(q.id)).map((q) => q.id),
  )
  for (const plate of platesOf(one.project)) assert.ok(clear(plate.parts.filter((q) => !q.hidden)))
  // One more copy on the full first plate joins the second plate instead of opening a third.
  const again = fill(one.project, [...one.project.parts, box('Extra')])
  assert.deepEqual(
    platesOf(again.project).map((q) => q.parts.length),
    [10, 3],
  )
  assert.deepEqual(again.to, [1])
  assert.ok(clear(platesOf(again.project)[1].parts))
  // Plates before the active one are never touched, and a full later plate is skipped.
  p = switchPlate(again.project, 1)
  const two = fill(p, [...p.parts, ...boxes(16)])
  assert.deepEqual(
    platesOf(two.project).map((q) => q.parts.length),
    [10, 9, 9, 1],
  )
  assert.deepEqual(two.to, [2, 3])
  assert.equal(two.moved, 10)
  assert.equal(platesOf(two.project)[0], platesOf(p)[0])
  assert.equal(activeIndex(two.project), 1)
  for (const plate of platesOf(two.project)) assert.ok(clear(plate.parts.filter((q) => !q.hidden)))
  const none = fill(project(), boxes(3))
  assert.deepEqual([none.moved, none.to], [0, []])
  assert.equal(none.project.plates, undefined)
  // With one plate left it takes the whole remainder.
  let full = project(boxes(1))
  while (platesOf(full).length < maxPlates - 1) full = addPlate(full, spread(boxes(9), full.settings.bed)[0])
  full = switchPlate(full, 0)
  const packed = fill(full, [...full.parts, ...boxes(30)])
  assert.equal(platesOf(packed.project).length, maxPlates)
  assert.equal(platesOf(packed.project).at(-1)!.parts.length, 22)
  assert.equal(packed.moved, 22)
  // With none left the objects stay on the active plate.
  const stuck = fill(packed.project, [...packed.project.parts, ...boxes(3)])
  assert.equal(stuck.project.parts.length, 12)
  assert.deepEqual([stuck.moved, stuck.to], [0, []])
})

test('arranging leaves room for the skirt and brim, so a full plate still slices inside the bed', () => {
  const s = initial().settings
  assert.equal(s.skirt, true)
  // Skirt distance 2 mm, one 0.42 mm loop and 1 mm to spare on each side.
  assert.deepEqual(
    usableBed(s).map((n) => +n.toFixed(2)),
    [213.16, 213.16, 250],
  )
  assert.deepEqual(usableBed({ ...s, skirt: false }), [218, 218, 250])
  assert.deepEqual(
    usableBed({ ...s, brim: true, brimWidth: 8, expert: { skirtLoops: 3, skirtDistance: 4 } }).map(
      (n) => +n.toFixed(2),
    ),
    [191.48, 191.48, 250],
  )
  // A tiny bed never loses more than half of each side.
  assert.deepEqual(usableBed({ ...s, bed: [20, 40, 50], brim: true, brimWidth: 40 }), [10, 30, 50])
  // Nine 20 mm cubes with 5 mm gaps span exactly 220 mm. Only eight go in a row.
  const cubes = Array.from({ length: 9 }, (_, i) => box('Cube ' + i, 20, 20))
  const { project: packed } = fill(project(), cubes)
  const reach = Math.max(...packed.parts.map((q) => Math.abs(q.x) + 10))
  assert.ok(reach <= 213.16 / 2 + 1e-6)
  assert.equal(new Set(packed.parts.map((q) => q.y)).size, 2)
})

test('moving an object seats it in a clear spot on the target plate', () => {
  const bed = initial().settings.bed
  const a = { ...box('A'), x: 0, y: 0 }
  const b = { ...box('B'), x: 0, y: 0 }
  let p = { ...addPlate(project([a])), parts: [b] }
  p = movePart(p, b.id, 0)
  assert.equal(activeIndex(p), 1)
  assert.deepEqual(p.parts, [])
  const target = platesOf(p)[0].parts
  assert.deepEqual(
    target.map((q) => q.name),
    ['A', 'B'],
  )
  assert.equal(target[0], a)
  assert.ok(clear(target))
  // The closest free position is one object width plus the gap away.
  assert.ok(Math.abs(Math.hypot(target[1].x, target[1].y) - 65) < 5)
  // A free position is kept exactly.
  const c = { ...box('C'), x: -70, y: 70 }
  assert.equal(seat(c, target, bed), c)
  // One past the end creates a plate. Unknown ids and the current plate change nothing.
  const fresh = movePart(switchPlate(p, 0), a.id, 2)
  assert.deepEqual(names(fresh), ['B', '', 'A'])
  assert.equal(activeIndex(fresh), 0)
  assert.equal(movePart(p, 'missing', 0), p)
  assert.equal(movePart(switchPlate(p, 0), a.id, 0).parts.length, 2)
  // A full plate reports no seat and the object keeps its position.
  const crowded = spread(boxes(9), bed)[0]
  assert.equal(seat(box('Late'), crowded, bed), undefined)
  assert.equal(seat(box('Tall', 10, 10, 400), [], bed), undefined)
  assert.equal(seat(box('Wide', 400, 10), [], bed), undefined)
})

test('plate state and footprints describe what the thumbnail shows', () => {
  const bed = initial().settings.bed
  const a = { ...box('A', 20, 10), x: 50, y: -40 }
  assert.equal(plateState([], bed), 'empty')
  assert.equal(plateState([{ ...a, hidden: true }], bed), 'empty')
  assert.equal(plateState([a], bed), 'ready')
  assert.equal(plateState([a, { ...a, id: 'b', x: 55 }], bed), 'overlap')
  assert.equal(plateState([{ ...a, x: 105 }], bed), 'outside')
  // Bed coordinates start front-left; the thumbnail draws the back of the bed at the top.
  assert.deepEqual(footprints([a], bed), [[150, 145, 20, 10]])
})

test('plates share one workspace in a grid with a gap, and every point finds its plate', () => {
  const bed = initial().settings.bed
  const gap = plateGap(bed)
  assert.deepEqual(plateOffset(0, 1, bed), [0, 0])
  // Two and three plates sit in a row of two, the third behind the first.
  assert.deepEqual(plateOffset(1, 2, bed), [bed[0] + gap, 0])
  assert.deepEqual(plateOffset(2, 3, bed), [0, bed[1] + gap])
  // Nine plates make a square of three by three.
  assert.deepEqual(plateOffset(8, 9, bed), [2 * (bed[0] + gap), 2 * (bed[1] + gap)])
  for (let i = 0; i < 9; i++) {
    const [x, y] = plateOffset(i, 9, bed)
    assert.equal(plateAt(x, y, 9, bed), i)
    // The near half of the gap belongs to the plate.
    assert.equal(plateAt(x + bed[0] / 2 + gap / 2 - 0.1, y, 9, bed), i)
  }
  assert.equal(plateAt(-bed[0], 0, 9, bed), -1)
})

test('an object dropped on another plate moves there at that spot and the view follows it', () => {
  const [a, b, c] = boxes(3)
  const p = switchPlate(addPlate(project([a, b]), [c]), 0)
  const moved = transferPart(p, { ...a, x: 30, y: -40 }, 1)
  assert.equal(activeIndex(moved), 1)
  assert.equal(names(moved).join('|'), 'Box 1|Box 2,Box 0')
  const dropped = moved.parts.find((q) => q.id === a.id)!
  assert.deepEqual([dropped.x, dropped.y], [30, -40])
  // Unknown objects and the active plate itself change nothing.
  assert.equal(transferPart(p, box('X'), 1), p)
  assert.equal(transferPart(p, a, 0), p)
})
