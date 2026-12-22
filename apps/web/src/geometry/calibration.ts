import type { Manifold, ManifoldToplevel } from 'manifold-3d'
import type { LayerAction } from '../engine/layerActions'
import { checkCount } from '../io/mesh'
import { textContours, type Typeface } from './text'

// Calibration towers as closed solids centered on XY with the base at Z = 0, and the
// layer actions that turn each into a test. Heights are in millimetres.

export type TemperatureTower = { kind: 'temperature'; start: number; end: number; step: number }
export type AdvanceTower = { kind: 'advance'; start: number; step: number; height: number }
export type CalibrationRequest = TemperatureTower | AdvanceTower
export type CalibrationResponse = { points: Float32Array } | { error: string }

export const towerBase = 1
export const stepHeight = 10
export const advanceWall = 1.2
const advanceSide = 30

/** The temperatures printed from the bottom up, `start` first. */
export function towerSteps({ start, end, step }: Pick<TemperatureTower, 'start' | 'end' | 'step'>) {
  if (![start, end, step].every(Number.isInteger) || step <= 0 || step > 50)
    throw new Error('Choose whole degrees and a step between 1 and 50 °C.')
  if (start < 150 || end < 150 || start > 450 || end > 450)
    throw new Error('Choose temperatures between 150 and 450 °C.')
  const count = Math.floor(Math.abs(end - start) / step) + 1
  if (count < 2 || count > 16) throw new Error('Choose a range that gives between 2 and 16 steps.')
  return Array.from({ length: count }, (_, i) => start + Math.sign(end - start) * i * step)
}

export const towerHeight = (steps: number) => towerBase + steps * stepHeight

/** One Set Nozzle Temperature action where each step starts. */
export function towerActions(steps: number[], id: () => string): LayerAction[] {
  return steps.map((value, i) => ({ id: id(), z: towerBase + i * stepHeight, kind: 'temperature', value }))
}

export function advanceActions(t: AdvanceTower, id: () => string): LayerAction[] {
  return [{ id: id(), z: 0, kind: 'advance', value: t.start, step: t.step }]
}

function points(solid: Manifold) {
  checkCount(solid.numTri())
  const { vertProperties, triVerts, numProp } = solid.getMesh()
  const out = new Float32Array(triVerts.length * 3)
  for (let i = 0; i < triVerts.length; i++)
    out.set(vertProperties.subarray(triVerts[i] * numProp, triVerts[i] * numProp + 3), i * 3)
  return out
}

// Raised text on the front (-Y) face, reading upright from the front, centered at x, z.
function label(
  api: ManifoldToplevel,
  font: Typeface,
  text: string,
  size: number,
  depth: number,
  front: number,
  x: number,
  z: number,
) {
  const section = new api.CrossSection(textContours(font, text, size))
  const flat = section.extrude(depth + 0.2)
  const solid = flat.rotate([90, 0, 0]).translate([x, front + 0.2, z])
  section.delete()
  flat.delete()
  return solid
}

function union(api: ManifoldToplevel, parts: Manifold[]) {
  const result = api.Manifold.union(parts)
  for (const p of parts) p.delete()
  return result
}

/** A stack of numbered blocks, one per temperature, each with a bridged window. */
export function temperatureTower(api: ManifoldToplevel, font: Typeface, t: TemperatureTower) {
  const steps = towerSteps(t)
  const width = 30,
    depth = 10,
    groove = 0.8
  const parts: Manifold[] = [
    api.Manifold.cube([width + 4, depth + 4, towerBase], true).translate([0, 0, towerBase / 2]),
  ]
  steps.forEach((value, i) => {
    const z = towerBase + i * stepHeight
    // A shallow groove at the foot of each block marks where the temperature changes.
    if (i)
      parts.push(
        api.Manifold.cube([width - 2 * groove, depth - 2 * groove, 1], true).translate([0, 0, z + 0.5]),
      )
    const body = api.Manifold.cube([width, depth, stepHeight - (i ? 1 : 0)], true).translate([
      0,
      0,
      z + (i ? 1 : 0) + (stepHeight - (i ? 1 : 0)) / 2,
    ])
    // An 8 mm bridge through the block, open front to back, shows sagging and stringing.
    const window = api.Manifold.cube([8, depth + 2, 3.5], true).translate([width / 2 - 7, 0, z + 5])
    parts.push(body.subtract(window))
    body.delete()
    window.delete()
    parts.push(
      label(api, font, String(value), 6, 0.8, -depth / 2, -width / 2 + 8.5, z + stepHeight / 2 + 0.4),
    )
  })
  const solid = union(api, parts)
  try {
    return points(solid)
  } finally {
    solid.delete()
  }
}

/** A square tube with a floor, sharp outer corners and height marks every 10 mm. */
export function advanceTower(api: ManifoldToplevel, font: Typeface, t: AdvanceTower) {
  if (!(t.height >= 10 && t.height <= 200)) throw new Error('Choose a tower height between 10 and 200 mm.')
  const outer = api.Manifold.cube([advanceSide, advanceSide, t.height], true).translate([0, 0, t.height / 2])
  const inner = api.Manifold.cube(
    [advanceSide - 2 * advanceWall, advanceSide - 2 * advanceWall, t.height],
    true,
  ).translate([0, 0, t.height / 2 + 0.8])
  const tube = outer.subtract(inner)
  outer.delete()
  inner.delete()
  const marks: Manifold[] = [tube]
  for (let h = 10; h <= t.height - 3; h += 10)
    marks.push(label(api, font, String(h), 4, 0.5, -advanceSide / 2, 0, h))
  const solid = union(api, marks)
  try {
    return points(solid)
  } finally {
    solid.delete()
  }
}
