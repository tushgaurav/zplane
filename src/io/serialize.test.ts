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
    { cost: { region: 'Atlantis', electricity: 9 } },
    { cost: { region: 'India', electricity: -1 } },
    { cost: { region: 'India', electricity: 9, watts: 0 } },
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

test('an embedded filament survives a project round trip and its absence keeps the generic material', async () => {
  const plain = demo()
  const restored = unpack(await loadProject(saveProject(pack(plain))))
  assert.equal(restored.settings.filament, undefined)
  assert.equal(restored.settings.material, 'PLA')
  const input = demo()
  input.settings = {
    ...input.settings,
    material: 'PA-CF',
    nozzleTemp: 280,
    bedTemp: 100,
    fan: 30,
    filament: {
      name: 'Generic PA-CF',
      vendor: 'Generic',
      diameter: 1.75,
      density: 1.04,
      maxFlow: 8,
      flowRatio: 1,
      pressureAdvance: 0.03,
      fanOffLayers: 3,
      fullFanLayer: 2,
      minLayerTime: 2,
      retraction: 1,
    },
  }
  const output = unpack(await loadProject(saveProject(pack(input))))
  assert.deepEqual(output.settings, input.settings)
  const data = pack(input)
  const state = data.state as { settings: typeof input.settings }
  for (const settings of [
    { ...state.settings, filament: undefined },
    { ...state.settings, filament: { ...state.settings.filament!, density: -1 } },
    { ...state.settings, filament: { ...state.settings.filament!, startGcode: 'M104' } },
    { ...state.settings, material: 'PA-CF\nM104 S999' },
    { ...state.settings, nozzleTemp: 320 },
  ])
    assert.throws(() => unpack({ ...data, state: { ...state, settings } }))
})

test('cost settings survive a project round trip and stay absent in older projects', async () => {
  const input = { ...initial(), cost: { region: 'United Kingdom', electricity: 0.3, watts: 140 }, price: 21 }
  const output = unpack(await loadProject(saveProject(pack(input))))
  assert.deepEqual([output.cost, output.price], [input.cost, 21])
  const { cost: _, ...old } = input
  assert.equal(unpack(await loadProject(saveProject(pack(old)))).cost, undefined)
})
