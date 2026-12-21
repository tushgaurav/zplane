import assert from 'node:assert/strict'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseAppConfig, presetFolder, readUserPresets } from './user.ts'

const data = join(import.meta.dirname, '..', 'testing', 'fixtures', 'orca-data')

test('the user’s presets are read from the folder OrcaSlicer.conf names', async () => {
  assert.equal(await presetFolder(data), '4242')
  const presets = await readUserPresets(data)
  assert.deepEqual(
    presets.map((p) => [p.type, p.name, p.inherits]),
    [
      ['machine', 'My Acme', 'Acme One (0.4 nozzle)'],
      ['process', '0.20mm Standard @Acme One - Mine', '0.20mm Standard @Acme One'],
      ['process', 'Old Name', '0.20mm Normal @Acme One'],
      ['process', 'Orphan', '0.20mm Standard @Printer Not Installed'],
      ['filament', 'My PLA', 'Generic PLA @System'],
      ['filament', 'Not For Acme', 'Generic ABS @System'],
    ],
  )
  const mine = presets[1]
  assert.deepEqual(mine.own, {
    print_settings_id: '0.20mm Standard @Acme One - Mine',
    ironing_type: 'topmost',
  })
})

test('the checksum line after the JSON is allowed, and an odd folder name is not followed', async () => {
  assert.deepEqual(parseAppConfig('{"app": {"a": "b"}}\n# MD5 checksum 00\n'), { app: { a: 'b' } })
  assert.equal(parseAppConfig('nothing'), undefined)
  const root = await mkdtemp(join(tmpdir(), 'zplane-user-'))
  try {
    await cp(data, root, { recursive: true })
    for (const folder of ['../4242', '..', 'a/b', '']) {
      await writeFile(join(root, 'OrcaSlicer.conf'), JSON.stringify({ app: { preset_folder: folder } }))
      assert.equal(await presetFolder(root), 'default')
    }
    await rm(join(root, 'OrcaSlicer.conf'))
    assert.equal(await presetFolder(root), 'default')
    assert.deepEqual(await readUserPresets(root), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a damaged preset file is skipped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'zplane-user-'))
  try {
    await cp(data, root, { recursive: true })
    await writeFile(join(root, 'user', '4242', 'machine', 'Broken.json'), 'not json')
    await writeFile(join(root, 'user', '4242', 'machine', 'List.json'), '["a"]')
    const machines = (await readUserPresets(root)).filter((p) => p.type === 'machine')
    assert.deepEqual(
      machines.map((p) => p.name),
      ['My Acme'],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a missing data folder has no presets', async () => {
  assert.deepEqual(await readUserPresets(join(tmpdir(), 'zplane-no-such-folder')), [])
})
