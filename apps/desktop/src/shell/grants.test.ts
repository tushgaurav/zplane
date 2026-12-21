import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Grants } from './grants.ts'

test('the page may use only files the user chose or opened recently', () => {
  let recent = ['/Users/me/Recent.zplane']
  const grants = new Grants(() => recent)
  grants.add('/Users/me/Chosen.stl')
  assert.equal(grants.check('/Users/me/Chosen.stl'), '/Users/me/Chosen.stl')
  assert.equal(grants.check('/Users/me/Recent.zplane'), '/Users/me/Recent.zplane')
  assert.equal(grants.check('/Users/me/Other.zplane'), undefined)
  assert.equal(grants.check('/etc/hosts'), undefined)
  // Clearing Open Recent takes its files away.
  recent = []
  assert.equal(grants.check('/Users/me/Recent.zplane'), undefined)
  assert.equal(grants.check('/Users/me/Chosen.stl'), '/Users/me/Chosen.stl')
})

test('a granted path cannot be reached by a different spelling of another one', () => {
  const grants = new Grants(() => [])
  grants.add('/Users/me/Chosen.stl')
  assert.equal(grants.check('/Users/me/./x/../Chosen.stl'), '/Users/me/Chosen.stl')
  assert.equal(grants.check('/Users/me/Chosen.stl/../../me/.ssh/id_ed25519'), undefined)
  assert.equal(grants.check('Chosen.stl'), undefined)
  assert.equal(grants.check('/Users/me/Chosen.stl\0.png'), undefined)
  for (const value of [undefined, null, 42, {}, ['/Users/me/Chosen.stl'], '']) {
    assert.equal(grants.check(value), undefined)
  }
  grants.add('relative.stl')
  assert.equal(grants.check('relative.stl'), undefined)
})
