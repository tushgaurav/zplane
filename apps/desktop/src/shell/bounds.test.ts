import assert from 'node:assert/strict'
import { test } from 'node:test'
import { restoreBounds } from './bounds.ts'

const min = { width: 480, height: 560 }
const laptop = { x: 0, y: 25, width: 1512, height: 920 }
// A larger monitor to the right of the laptop, its top edge higher.
const monitor = { x: 1512, y: -400, width: 2560, height: 1415 }

test('a window opens where it was when that place is still on a display', () => {
  const saved = { x: 100, y: 80, width: 1200, height: 800 }
  assert.deepEqual(restoreBounds(saved, [laptop], min), saved)
  const there = { x: 2000, y: -300, width: 1800, height: 1100 }
  assert.deepEqual(restoreBounds(there, [laptop, monitor], min), there)
})

test('a window from a display that is gone opens centered on the primary one, sized to fit', () => {
  const saved = { x: 2000, y: -300, width: 1800, height: 1100 }
  assert.deepEqual(restoreBounds(saved, [laptop], min), { width: 1512, height: 920 })
})

test('a window that only touches a display with its body is not trusted, its title bar must show', () => {
  // The top edge is above the monitor's work area: nothing to grab the window by.
  const saved = { x: 1600, y: -900, width: 1000, height: 1000 }
  assert.deepEqual(restoreBounds(saved, [laptop, monitor], min), { width: 1000, height: 920 })
})

test('a window partly off its display is pulled back on and shrunk to fit', () => {
  const saved = { x: 1300, y: 25, width: 1200, height: 1400 }
  assert.deepEqual(restoreBounds(saved, [laptop], min), { x: 312, y: 25, width: 1200, height: 920 })
  // Straddling two displays, it stays on the one holding most of it.
  const across = { x: 1200, y: 100, width: 1000, height: 700 }
  assert.deepEqual(restoreBounds(across, [laptop, monitor], min), {
    x: 1512,
    y: 100,
    width: 1000,
    height: 700,
  })
})

test('nothing stored, or nonsense stored, gives the default window', () => {
  assert.deepEqual(restoreBounds(undefined, [laptop], min), {})
  assert.deepEqual(restoreBounds({ width: Number.NaN, height: 800 }, [laptop], min), {})
  assert.deepEqual(restoreBounds({ width: 100, height: 100 }, [laptop], min), { width: 480, height: 560 })
  assert.deepEqual(restoreBounds({ width: 900, height: 700 }, [], min), {})
})
