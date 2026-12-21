import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addRecent, maxRecent, readRecent, recentLabels, removeRecent } from './recent.ts'

test('Open Recent puts the newest file first, once, and keeps ten', () => {
  let list: string[] = []
  for (let i = 0; i < 12; i++) list = addRecent(list, `/p/${i}.zplane`)
  assert.equal(list.length, maxRecent)
  assert.equal(list[0], '/p/11.zplane')
  list = addRecent(list, '/p/5.zplane')
  assert.deepEqual(list.slice(0, 2), ['/p/5.zplane', '/p/11.zplane'])
  assert.equal(list.filter((path) => path === '/p/5.zplane').length, 1)
  assert.equal(removeRecent(list, '/p/5.zplane').includes('/p/5.zplane'), false)
})

test('files with the same name are told apart by their folder', () => {
  assert.deepEqual(recentLabels(['/a/Part.stl', '/b/Other.stl']), ['Part.stl', 'Other.stl'])
  assert.deepEqual(recentLabels(['/work/Part.stl', '/home/Part.stl', '/x/Other.stl']), [
    'Part.stl — work',
    'Part.stl — home',
    'Other.stl',
  ])
  // Folders with the same name need their whole path.
  assert.deepEqual(recentLabels(['/Volumes/A/Downloads/Part.stl', '/Users/me/Downloads/Part.stl']), [
    'Part.stl — /Volumes/A/Downloads',
    'Part.stl — /Users/me/Downloads',
  ])
})

test('a damaged settings file gives an empty or cleaned list', () => {
  assert.deepEqual(readRecent(undefined), [])
  assert.deepEqual(readRecent('nope'), [])
  assert.deepEqual(readRecent(['/a.stl', 3, '', null, '/a.stl', '/b.stl']), ['/a.stl', '/b.stl'])
  assert.equal(readRecent(Array.from({ length: 30 }, (_, i) => `/${i}.stl`)).length, maxRecent)
})
