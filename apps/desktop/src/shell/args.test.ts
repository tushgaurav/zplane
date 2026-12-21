import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filesFromArgs } from './args.ts'
import { kindOf, sizeProblem, typeOf } from './fileTypes.ts'

test('command lines give the files Zplane opens, resolved against the launch folder', () => {
  const argv = [
    '/Applications/Zplane',
    '--allow-file-access-from-files',
    '/repo/apps/desktop',
    'part.STL',
    '/abs/Project.zplane',
    'file:///home/me/My%20Print.gcode',
    'notes.txt',
    '-psn_0_12345',
    'part.STL',
    'layer.g',
  ]
  assert.deepEqual(filesFromArgs(argv, '/work', 1), [
    '/work/part.STL',
    '/abs/Project.zplane',
    '/home/me/My Print.gcode',
    '/work/layer.g',
  ])
  assert.deepEqual(filesFromArgs(['/Applications/Zplane', 'file://not a url.stl'], '/work', 1), [])
})

test('file types, size limits and folder memories', () => {
  assert.equal(typeOf('/a/b.3MF'), 'model')
  assert.equal(typeOf('/a/b.gco'), 'gcode')
  assert.equal(typeOf('/a/b.zplane'), 'project')
  assert.equal(typeOf('/a/b.zip'), undefined)
  assert.equal(sizeProblem('a.stl', 1000), undefined)
  assert.equal(sizeProblem('a.stl', 0), 'a.stl is empty.')
  assert.match(sizeProblem('a.gcode', 65 * 1024 * 1024) ?? '', /larger than 64 MB/)
  assert.match(sizeProblem('a.txt', 10) ?? '', /not a model/)
  assert.equal(kindOf('plates.zip'), 'archive')
  assert.equal(kindOf('Printer.zplane-printer.json'), 'settings')
  assert.equal(kindOf('a.stl', 'project'), 'project')
  assert.equal(kindOf('a.stl', '../../etc'), 'model')
  assert.equal(kindOf('a.pdf'), 'other')
})
