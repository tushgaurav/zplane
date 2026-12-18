import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initial } from './project'
import { breakdown, costOf, estimatedWatts, filamentPrice, money, regionOf } from './pricing'

const india = regionOf('India')

test('new projects price in India by default, at 800 rupees for PLA and PETG and 9 per kWh', () => {
  const p = initial()
  assert.deepEqual([p.cost?.region, p.cost?.electricity, p.price], ['India', 9, 800])
  assert.equal(filamentPrice(india, 'PETG'), 800)
})

test('material types match their family, longest name first', () => {
  assert.equal(filamentPrice(india, 'PETG-CF'), filamentPrice(india, 'PETG'))
  assert.equal(filamentPrice(india, 'PA-CF'), filamentPrice(india, 'PA'))
  assert.equal(filamentPrice(india, 'PLA+'), 800)
  assert.equal(filamentPrice(india, 'PVA'), india.filament.other)
})

test('the breakdown adds filament and electricity', () => {
  const p = { ...initial(), cost: { region: 'India', electricity: 9, watts: 100 } }
  const b = breakdown(p, { seconds: 7200, grams: 50 })
  assert.equal(b.filament, 40)
  assert.equal(b.kWh, 0.2)
  assert.ok(Math.abs(b.power - 1.8) < 1e-9)
  assert.ok(Math.abs(b.total - 41.8) < 1e-9)
  assert.equal(money(b.region, b.total), '₹41.80')
})

test('printer power grows with the bed size and temperature', () => {
  const s = initial().settings
  const small = estimatedWatts({ ...s, bed: [220, 220, 250], bedTemp: 60 })
  assert.equal(small, 85)
  assert.ok(estimatedWatts({ ...s, bed: [256, 256, 256], bedTemp: 100 }) > small + 50)
  assert.equal(
    breakdown({ ...initial(), settings: { ...s, bed: [220, 220, 250] } }, { seconds: 0, grams: 0 }).auto,
    true,
  )
})

test('a project saved before regions keeps its dollar price only in the United States', () => {
  const { cost: _, ...old } = { ...initial(), price: 20 }
  // Outside the browser there is no stored region, so the default, India, applies.
  assert.equal(costOf(old).price, 800)
  assert.equal(costOf({ ...old, cost: { region: 'United States', electricity: 0.18 } }).price, 20)
})
