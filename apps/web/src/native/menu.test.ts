import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Command } from '@zplane/bridge'
import { menuState, type MenuFacts } from './menu'

const idle: MenuFacts = {
  ready: true,
  busy: false,
  modal: false,
  device: false,
  part: true,
  preview: false,
  external: false,
  undo: true,
  redo: false,
  plates: 1,
  plate: 0,
  grid: true,
  overhangs: false,
  tool: 'select',
  exportLabel: 'Export G-Code',
  editing: false,
}
const enabled = (facts: Partial<MenuFacts>) => new Set(menuState({ ...idle, ...facts }).enabled)
const has = (set: Set<Command>, ...list: Command[]) => list.every((command) => set.has(command))
const none = (set: Set<Command>, ...list: Command[]) => list.every((command) => !set.has(command))

test('on the plate with an object selected, its tools and slicing are available', () => {
  const on = enabled({})
  assert.ok(
    has(on, 'save', 'undo', 'slice', 'duplicate', 'delete', 'tool-move', 'cut', 'frame', 'export-stl'),
  )
  assert.ok(none(on, 'redo', 'select-all', 'export', 'slice-all', 'previous-plate', 'next-plate'))
  const state = menuState(idle)
  assert.deepEqual(state.checked, ['prepare', 'tool-select', 'grid'])
  assert.deepEqual(state.labels, { export: 'Export G-Code…' })
})

test('object commands wait for a selection', () => {
  const on = enabled({ part: false })
  assert.ok(none(on, 'duplicate', 'delete', 'tool-scale', 'slice', 'frame', 'export-stl'))
  assert.ok(has(on, 'add-shape', 'undo', 'save'))
})

test('a text field owns Undo, Redo and Select All, even inside a dialog', () => {
  const on = enabled({ modal: true, editing: true, undo: false })
  assert.ok(has(on, 'undo', 'redo', 'select-all'))
  assert.ok(none(on, 'save', 'open', 'duplicate', 'slice'))
  // Without a field, a dialog stops project Undo as it stops every other command.
  assert.ok(none(enabled({ modal: true }), 'undo', 'save', 'new-project'))
})

test('a running job holds everything but editing text', () => {
  const on = enabled({ busy: true })
  assert.equal(on.size, 0)
  assert.deepEqual([...enabled({ busy: true, editing: true })].sort(), ['redo', 'select-all', 'undo'])
})

test('the Device page covers the plate but not the app', () => {
  const on = enabled({ device: true })
  assert.ok(has(on, 'prepare', 'save', 'open', 'export-stl'))
  assert.ok(none(on, 'undo', 'duplicate', 'grid', 'reset-view', 'add-plate'))
  assert.deepEqual(menuState({ ...idle, device: true }).checked, ['device', 'tool-select', 'grid'])
})

test('an opened G-code file can be viewed but not edited, sliced or exported', () => {
  const on = enabled({ preview: true, external: true, part: false })
  assert.ok(has(on, 'preview', 'frame', 'grid', 'open'))
  assert.ok(none(on, 'export', 'slice', 'slice-all', 'add-shape', 'add-plate', 'overhangs', 'duplicate'))
  assert.ok(has(enabled({ preview: true }), 'export'))
})

test('plate commands follow the plates there are', () => {
  assert.ok(has(enabled({ plates: 3, plate: 1 }), 'previous-plate', 'next-plate', 'slice-all', 'all-plates'))
  assert.ok(none(enabled({ plates: 3, plate: 0 }), 'previous-plate'))
  assert.ok(none(enabled({ plates: 3, plate: 2 }), 'next-plate'))
})

test('the menu shows the tool in use, with face picking under Rotate', () => {
  assert.ok(menuState({ ...idle, tool: 'face' }).checked.includes('tool-rotate'))
  assert.ok(menuState({ ...idle, tool: 'scale', grid: false, overhangs: true }).checked.includes('overhangs'))
  assert.ok(!menuState({ ...idle, grid: false }).checked.includes('grid'))
})
