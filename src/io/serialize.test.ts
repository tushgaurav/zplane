import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry } from 'three'
import { demo, initial, newPart, triangles } from '../project'
import { loadProject, saveProject } from './project'
import { pack, unpack } from './serialize'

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

test('a project with a user printer and custom G-code opens the same without saved printers', async () => {
  const input = initial()
  input.settings = {
    ...input.settings,
    printer: 'Workshop Voron 0.2',
    bed: [120, 120, 120],
    nozzle: 0.4,
    machine: {
      definition: { flavor: 'klipper', nozzles: [0.4, 0.6], retraction: 0.5, maxNozzle: 300, maxBed: 110 },
      start: 'PRINT_START BED=[bed_temperature_initial_layer_single]\nG28',
      end: 'PRINT_END',
    },
  }
  input.parts = [newPart('Cube', new BoxGeometry(10, 10, 10))]
  const output = unpack(await loadProject(saveProject(pack(input))))
  assert.deepEqual(output.settings, input.settings)
  // Overrides on a built-in printer also travel with the project.
  const ender = { ...initial(), parts: input.parts }
  ender.settings = { ...ender.settings, machine: { end: 'M84' } }
  assert.deepEqual(unpack(await loadProject(saveProject(pack(ender)))).settings.machine, { end: 'M84' })
  const state = Object(pack(input).state)
  const reject = (settings: object) =>
    assert.throws(() =>
      unpack({ ...pack(input), state: { ...state, settings: { ...state.settings, ...settings } } }),
    )
  reject({ machine: undefined })
  reject({ machine: { ...input.settings.machine, start: 'G28\x1b' } })
  reject({ printer: 'Creality Ender-3 V2' })
  reject({ printer: 'Creality Ender-3 V2', bed: [220, 220, 250] })
  reject({ nozzle: 0.8 })
})
