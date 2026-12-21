import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectStl } from './stl.ts'
import { box } from './testing/meshes.ts'

test('reads the triangle count and bounds of a binary STL', () => {
  const check = inspectStl(new Uint8Array(box([10, 20, 0], [30, 25, 4])))
  assert.ok(check.ok)
  assert.equal(check.info.triangles, 12)
  assert.deepEqual(check.info.min, [10, 20, 0])
  assert.deepEqual(check.info.max, [30, 25, 4])
})

test('reads a model that sits inside a larger buffer', () => {
  const model = new Uint8Array(box([0, 0, 0], [1, 1, 1]))
  const big = new Uint8Array(model.length + 16)
  big.set(model, 8)
  assert.ok(inspectStl(big.subarray(8, 8 + model.length)).ok)
})

test('refuses files of the wrong size, empty models and impossible coordinates', () => {
  const model = new Uint8Array(box([0, 0, 0], [1, 1, 1]))
  assert.deepEqual(inspectStl(model.subarray(0, model.length - 1)), { ok: false, problem: 'format' })
  assert.deepEqual(inspectStl(new Uint8Array(10)), { ok: false, problem: 'format' })
  assert.deepEqual(inspectStl(new TextEncoder().encode('solid x\nendsolid x\n'.padEnd(100))), {
    ok: false,
    problem: 'format',
  })
  assert.deepEqual(inspectStl(new Uint8Array(84)), { ok: false, problem: 'empty' })
  const broken = model.slice()
  new DataView(broken.buffer).setFloat32(84 + 12, Number.NaN, true)
  assert.deepEqual(inspectStl(broken), { ok: false, problem: 'coordinates' })
  new DataView(broken.buffer).setFloat32(84 + 12, Infinity, true)
  assert.deepEqual(inspectStl(broken), { ok: false, problem: 'coordinates' })
})

test('a binary STL whose header starts with "solid" is still binary', () => {
  const model = new Uint8Array(box([0, 0, 0], [1, 1, 1]))
  model.set(new TextEncoder().encode('solid cube'), 0)
  assert.ok(inspectStl(model).ok)
})
