import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry } from 'three'
import { demo, initial, newPart, triangles } from '../project'
import { loadProject, saveProject } from './project'
import { pack, unpack } from './serialize'
import { activeIndex, addPlate, platesOf, switchPlate } from '../plates'

test('sample parts regenerate original smooth vertex normals from a small project', async () => {
  const input = demo()
  const file = saveProject(pack(input))
  assert.ok(file.size < 2048)
  const output = unpack(await loadProject(file))
  assert.deepEqual(
    output.parts[0].geometry.getAttribute('normal').array,
    input.parts[0].geometry.getAttribute('normal').array,
  )
  assert.deepEqual(output.settings, input.settings)
})

test('imported instances share geometry and retain transforms after project round trip', async () => {
  const input = initial()
  input.settings.printer = 'Custom Marlin'
  input.settings.bed = [260, 300, 220]
  const part = newPart('Cube', new BoxGeometry(10, 20, 30))
  input.parts = [part, { ...part, id: 'copy', rotation: [10, 20, 30], x: 12, scale: [0.5, 0.7, 0.4] }]
  const data = pack(input)
  assert.equal(Object.keys(data.geometries).length, 1)
  const output = unpack(await loadProject(saveProject(data)))
  assert.equal(output.parts[0].geometry, output.parts[1].geometry)
  assert.deepEqual(triangles(output.parts), triangles(input.parts))
})

test('unpack rejects invalid machine settings, mesh references and malformed parts', () => {
  const project = initial()
  const data = pack(project)
  const part = { ...newPart('Cube', new BoxGeometry()), sample: 'cube' }
  const invalid = [
    { name: '' },
    { color: 'url(' },
    { price: NaN },
    { parts: [part, part] },
    { parts: [{ ...part, sample: 'missing' }] },
    { parts: [{ ...part, scale: [0, 1, 1] }] },
    { parts: [{ ...part, rotation: [0, 0, Infinity] }] },
    { parts: [{ ...part, sample: undefined, mesh: 'missing' }] },
    ...[
      { nozzleTemp: 400 },
      { material: 'UNKNOWN' },
      { pattern: 'bad' },
      { supports: 0 },
      { bed: [400, 400, 400] },
    ].map((values) => ({ settings: { ...project.settings, ...values } })),
  ]
  for (const values of invalid)
    assert.throws(() => unpack({ ...data, state: { ...Object(data.state), ...values } }))
})

test('plates, their names, shared meshes and the active plate survive a project round trip', async () => {
  const cube = newPart('Cube', new BoxGeometry(10, 20, 30))
  let input = { ...initial(), parts: [cube] }
  // One plate keeps the version 1 layout that older builds open.
  assert.equal(Object(pack(input).state).version, 1)
  assert.ok(!('plates' in Object(pack(input).state)))
  input = {
    ...addPlate(input),
    parts: [{ ...cube, id: 'copy', x: 30 }, newPart('Vase', demo().parts[0].geometry, 'helix')],
  }
  input = { ...addPlate(input) }
  input = switchPlate(
    { ...input, plates: input.plates!.map((q, i) => (i === 1 ? { ...q, name: 'Spares' } : q)) },
    1,
  )
  const data = pack(input)
  const state = Object(data.state)
  assert.equal(state.version, 2)
  assert.ok(!('parts' in state))
  assert.equal(Object.keys(data.geometries).length, 1)
  const output = unpack(await loadProject(saveProject(data)))
  assert.equal(activeIndex(output), 1)
  assert.deepEqual(
    platesOf(output).map((q) => [q.name, q.parts.map((x) => x.name)]),
    [
      [undefined, ['Cube']],
      ['Spares', ['Cube', 'Vase']],
      [undefined, []],
    ],
  )
  assert.equal(output.parts, platesOf(output)[1].parts)
  assert.equal(platesOf(output)[0].parts[0].geometry, output.parts[0].geometry)
  assert.deepEqual(triangles(output.parts), triangles(input.parts))
  // A version 1 file opens as a single plate.
  const old = unpack(pack({ ...initial(), parts: [cube] }))
  assert.equal(old.plates, undefined)
  assert.equal(old.parts.length, 1)

  const part = { ...newPart('Cube', new BoxGeometry()), sample: 'cube' }
  const plate = (id: string, parts: unknown[] = []) => ({ id, parts })
  const invalid = [
    { version: 3 },
    { plates: [plate('a', [part])] },
    { plates: [plate('a'), plate('a')] },
    { plates: [plate('a', [part]), plate('b', [part])] },
    { plates: [plate('a'), { ...plate('b'), name: 'x'.repeat(61) }] },
    { plates: [plate('a'), { id: 'b' }] },
    { plates: Array.from({ length: 25 }, (_, i) => plate('p' + i)) },
    {
      plates: [
        plate('a'),
        plate(
          'b',
          Array.from({ length: 1025 }, (_, i) => ({ ...part, id: 'p' + i })),
        ),
      ],
    },
    { active: 3 },
    { active: 0.5 },
    { active: -1 },
    { plates: undefined },
  ]
  for (const values of invalid) assert.throws(() => unpack({ ...data, state: { ...state, ...values } }))
})
