import assert from 'node:assert/strict'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isVendorIndex, readJsonVendor, settingsOf } from './json.ts'
import { PresetFormatError } from './reader.ts'

const profiles = join(import.meta.dirname, '..', 'testing', 'fixtures', 'profiles')

test('a vendor folder is read: presets, their parents and includes, and printer models', async () => {
  const acme = await readJsonVendor(profiles, 'Acme')
  assert.equal(acme.version, '01.00.00.02')
  assert.deepEqual(acme.models, [
    { id: 'acme-one', name: 'Acme One', defaultMaterials: ['Acme PLA @Acme One', 'Generic PETG @System'] },
  ])
  const standard = acme.entries.find((e) => e.name === '0.20mm Standard @Acme One')
  assert.ok(standard)
  assert.equal(standard.type, 'process')
  assert.equal(standard.inherits, 'fdm_process_common')
  assert.deepEqual(standard.includes, ['acme_speeds'])
  assert.deepEqual(standard.renamedFrom, ['0.20mm Normal @Acme One'])
  assert.equal(standard.instantiation, 'true')
  assert.deepEqual(acme.settings(standard), {
    wall_loops: '3',
    compatible_printers: ['Acme One (0.4 nozzle)'],
  })
  assert.deepEqual(acme.settings(standard, new Set(['wall_loops', 'nothing'])), { wall_loops: '3' })
  assert.equal(acme.entries.find((e) => e.name === 'Acme PLA @Acme One')?.filamentId, 'ACPLA')
})

test('a damaged or missing preset file is skipped, and a path out of the vendor folder refused', async () => {
  const acme = await readJsonVendor(profiles, 'Acme')
  const names = acme.entries.map((e) => e.name)
  assert.ok(!names.includes('Damaged') && !names.includes('Missing') && !names.includes('Escape'))
  assert.equal(names.length, 12)
})

test('a damaged index is an unsupported format', async () => {
  const root = await mkdtemp(join(tmpdir(), 'zplane-json-'))
  try {
    await cp(profiles, root, { recursive: true })
    await writeFile(join(root, 'Acme.json'), '{ "name": "Acme", ')
    await assert.rejects(readJsonVendor(root, 'Acme'), PresetFormatError)
    await writeFile(join(root, 'Acme.json'), '{ "name": "Acme" }')
    await assert.rejects(readJsonVendor(root, 'Acme'), /not a vendor index/)
    await assert.rejects(readJsonVendor(root, 'Nobody'), PresetFormatError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('settings keep text and lists of text, and leave out what describes the preset', () => {
  const json = JSON.parse(
    '{"__proto__": "x", "name": "n", "inherits": "p", "a": "1", "b": ["1", "2"], "c": 3, "d": [1], "e": {"f": "g"}}',
  )
  const settings = settingsOf(json)
  assert.deepEqual(settings, { a: '1', b: ['1', '2'] })
  assert.equal(Object.getPrototypeOf(settings), Object.prototype)
  assert.equal(isVendorIndex({ process_list: [] }), true)
  assert.equal(isVendorIndex({ name: 'x' }), false)
  assert.equal(isVendorIndex([]), false)
})
