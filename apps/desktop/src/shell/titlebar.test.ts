import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buttonPosition, buttonsInset } from './titlebar.ts'

test('window buttons sit centered on the top bar at any height and zoom', () => {
  assert.deepEqual(buttonPosition(66, 1), { x: 18, y: 25 })
  assert.deepEqual(buttonPosition(56, 1), { x: 18, y: 20 })
  assert.deepEqual(buttonPosition(66, 1.2), { x: 18, y: 32 })
  // Before the page reports, or with a nonsense report, the stylesheet's height is assumed.
  assert.deepEqual(buttonPosition(Number.NaN, 1), { x: 18, y: 25 })
  assert.deepEqual(buttonPosition(4, 1), { x: 18, y: 0 })
})

test('the page leaves room for the buttons in its own pixels', () => {
  assert.equal(buttonsInset(1), 92)
  assert.equal(buttonsInset(1.25), 73.6)
  assert.equal(buttonsInset(0), 92)
})
