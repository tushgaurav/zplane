import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addPlate, switchPlate } from '../plates'
import { demo } from '../project'
import { sameDocument } from './document'

test('switching plates leaves the document as saved', () => {
  const saved = addPlate(demo())
  assert.ok(sameDocument(saved, saved))
  const other = switchPlate(saved, 0)
  assert.notEqual(other, saved)
  assert.ok(sameDocument(saved, other))
  assert.ok(sameDocument(other, switchPlate(other, 1)))
})

test('edits to the name, objects, plates or settings are changes the file does not have', () => {
  const saved = demo()
  assert.ok(!sameDocument(saved, { ...saved, name: 'Other' }))
  assert.ok(!sameDocument(saved, { ...saved, parts: [...saved.parts] }))
  assert.ok(!sameDocument(saved, { ...saved, settings: { ...saved.settings } }))
  assert.ok(!sameDocument(saved, addPlate(saved)))
  assert.ok(!sameDocument(saved, { ...saved, thumbnails: '' }))
})
