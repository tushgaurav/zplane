import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyMenuState, labelsDiffer, readMenuState } from './menuState.ts'

test('the page menu state is cleaned before it reaches the menu', () => {
  assert.deepEqual(readMenuState(null), emptyMenuState)
  assert.deepEqual(readMenuState('save'), emptyMenuState)
  assert.deepEqual(
    readMenuState({
      enabled: ['save', 'save', 'format-disk', 7],
      checked: 'grid',
      labels: { export: 'Export Plate G-Code…', save: '', delete: 'x'.repeat(61), bogus: 'Hi' },
    }),
    { enabled: ['save'], checked: [], labels: { export: 'Export Plate G-Code…' } },
  )
})

test('only a label change rebuilds the menu', () => {
  const a = { enabled: ['save' as const], checked: [] }
  assert.equal(labelsDiffer(a, { enabled: [], checked: ['grid' as const] }), false)
  assert.equal(labelsDiffer(a, { ...a, labels: { export: 'Export G-Code…' } }), true)
  assert.equal(
    labelsDiffer(
      { ...a, labels: { export: 'Export G-Code…' } },
      { ...a, labels: { export: 'Export G-Code…' } },
    ),
    false,
  )
})
