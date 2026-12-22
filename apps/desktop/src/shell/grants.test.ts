import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Grants } from './grants.ts'

test('the page may replace only files chosen for saving and projects', () => {
  let projects = ['/Users/me/Earlier.zplane']
  const grants = new Grants(
    () => projects,
    () => ['/Users/me/Recent.stl'],
  )
  grants.allowWrite('/Users/me/Chosen.gcode')
  grants.allowReveal('/Users/me/Opened.stl')
  assert.equal(grants.write('/Users/me/Chosen.gcode'), '/Users/me/Chosen.gcode')
  // A project of an earlier run, which the app reopened with.
  assert.equal(grants.write('/Users/me/Earlier.zplane'), '/Users/me/Earlier.zplane')
  // Opening a file is no reason to replace it.
  assert.equal(grants.write('/Users/me/Opened.stl'), undefined)
  assert.equal(grants.write('/Users/me/Recent.stl'), undefined)
  assert.equal(grants.write('/Users/me/Other.zplane'), undefined)
  assert.equal(grants.write('/etc/hosts'), undefined)
  projects = []
  assert.equal(grants.write('/Users/me/Earlier.zplane'), undefined)
  assert.equal(grants.write('/Users/me/Chosen.gcode'), '/Users/me/Chosen.gcode')
})

test('the page may show files the user opened, saved or has in Open Recent', () => {
  let recent = ['/Users/me/Recent.stl']
  const grants = new Grants(
    () => ['/Users/me/Earlier.zplane'],
    () => recent,
  )
  grants.allowWrite('/Users/me/Chosen.gcode')
  grants.allowReveal('/Users/me/Opened.stl')
  for (const path of ['Chosen.gcode', 'Opened.stl', 'Recent.stl', 'Earlier.zplane']) {
    assert.equal(grants.reveal('/Users/me/' + path), '/Users/me/' + path)
  }
  assert.equal(grants.reveal('/Users/me/Other.stl'), undefined)
  assert.equal(grants.reveal('/etc/hosts'), undefined)
  // Clearing Open Recent takes its files away.
  recent = []
  assert.equal(grants.reveal('/Users/me/Recent.stl'), undefined)
  assert.equal(grants.reveal('/Users/me/Opened.stl'), '/Users/me/Opened.stl')
})

test('a granted path cannot be reached by a different spelling of another one', () => {
  const grants = new Grants(
    () => [],
    () => [],
  )
  grants.allowWrite('/Users/me/Chosen.zplane')
  for (const check of [(path: unknown) => grants.write(path), (path: unknown) => grants.reveal(path)]) {
    assert.equal(check('/Users/me/./x/../Chosen.zplane'), '/Users/me/Chosen.zplane')
    assert.equal(check('/Users/me/Chosen.zplane/../../me/.ssh/id_ed25519'), undefined)
    assert.equal(check('Chosen.zplane'), undefined)
    assert.equal(check('/Users/me/Chosen.zplane\0.png'), undefined)
    for (const value of [undefined, null, 42, {}, ['/Users/me/Chosen.zplane'], '']) {
      assert.equal(check(value), undefined)
    }
  }
  grants.allowWrite('relative.zplane')
  grants.allowReveal('relative.stl')
  assert.equal(grants.write('relative.zplane'), undefined)
  assert.equal(grants.reveal('relative.stl'), undefined)
})
