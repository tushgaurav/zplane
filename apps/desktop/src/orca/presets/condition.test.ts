import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConditionError, evaluateCondition } from './condition.ts'

const coreOne = {
  printer_notes: 'Do not remove the keywords below.\nPRINTER_VENDOR_PRUSA3D\nPRINTER_MODEL_COREONE\nPG',
  nozzle_diameter: ['0.4'],
  printer_model: 'Prusa CORE One',
  single_extruder_multi_material: '1',
  layer_height: '0.2',
}
const holds = (condition: string, extra = {}) => evaluateCondition(condition, coreOne, extra)

test('conditions of the forms the installed presets use', () => {
  assert.equal(
    holds('printer_notes=~/.*PRINTER_MODEL_COREONE[^_a-zA-Z0-9].*/ and nozzle_diameter[0]==0.4'),
    true,
  )
  assert.equal(
    holds('printer_notes=~/.*PRINTER_MODEL_COREONE[^_a-zA-Z0-9].*/ and nozzle_diameter[0]==0.6'),
    false,
  )
  assert.equal(holds('printer_notes!~/.*PRINTER_MODEL_MK4.*/'), true)
  assert.equal(holds('single_extruder_multi_material'), true)
  assert.equal(
    holds('nozzle_diameter[0]==0.4 and printer_notes=~/.*PG.*/ and ! single_extruder_multi_material'),
    false,
  )
})

test('comparisons, logic and parentheses', () => {
  assert.equal(holds('printer_model=="Prusa CORE One"'), true)
  assert.equal(holds('printer_model!="Prusa CORE One"'), false)
  assert.equal(holds('layer_height < 0.25 && layer_height >= 0.2'), true)
  assert.equal(
    holds('(layer_height > 0.3 or nozzle_diameter[0] == 0.4) and not (printer_model == "X")'),
    true,
  )
  assert.equal(holds('false || true'), true)
  assert.equal(
    holds('printer_preset=~/.*CORE One.*/', { printer_preset: 'Prusa CORE One HF0.4 nozzle' }),
    true,
  )
  assert.equal(holds('num_extruders > 1', { num_extruders: 1 }), false)
})

test('a regular expression matches the whole text, across lines', () => {
  assert.equal(holds('printer_notes=~/PRINTER_MODEL_COREONE/'), false)
  assert.equal(holds('printer_notes=~/Do not.*PG/'), true)
})

test('a condition it cannot evaluate throws, for the caller to count as compatible', () => {
  const fails = (condition: string) => assert.throws(() => holds(condition), ConditionError, condition)
  fails('unknown_setting == 1')
  fails('nozzle_diameter == 0.4')
  fails('nozzle_diameter[3] == 0.4')
  fails('printer_notes =~ /unterminated')
  fails('printer_notes =~ /(/')
  fails('layer_height ==')
  fails('layer_height == 0.2 junk')
  fails('"unterminated')
  fails('layer_height # 2')
  fails('__proto__ == 1')
})
