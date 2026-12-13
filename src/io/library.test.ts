import { test } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { autosave, restore } from './project'
import { listEntries, readEntry, deleteEntry, putEntry } from './library'

test('library copies survive edits, replace atomically and stay separate from autosave', async () => {
  const a = { id: '1', name: 'one', image: '', date: 1, printer: 'Test', count: 1 }
  const data = { state: { name: 'first' }, geometries: { cube: new Float32Array([1, 2, 3]) } }
  await putEntry(a, data)
  data.geometries.cube[0] = 9
  await autosave(data)
  assert.equal((await readEntry(a.id)).geometries.cube[0], 1)
  const b = { ...a, id: '2', date: 2 }
  await putEntry(b, data)
  assert.deepEqual(await listEntries(), [b, a])
  await putEntry({ ...a, date: 3 }, data)
  assert.equal((await readEntry(a.id)).geometries.cube[0], 9)
  await deleteEntry(a.id)
  assert.deepEqual(await listEntries(), [b])
  await assert.rejects(readEntry(a.id), /no longer/)
  assert.deepEqual(await restore(), data)
})
