import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estimateLayers, LineSplitter, parseLogLine, ProgressModel, stageLabel } from './progress.ts'

const status = (percent: number, message: string, type = 0) =>
  `default_status_callback: percent=${percent}, warning_step=-1, message=${message}, message_type=${type}`

test('lines are split across blocks that end mid-line, and mid-character', () => {
  const splitter = new LineSplitter()
  const bytes = new TextEncoder().encode('first\r\nsecond ü line\nthi')
  const cut = bytes.indexOf(0xc3) + 1
  assert.deepEqual(splitter.push(bytes.subarray(0, cut)), ['first'])
  assert.deepEqual(splitter.push(bytes.subarray(cut)), ['second ü line'])
  assert.deepEqual(splitter.push(new TextEncoder().encode('rd\n')), ['third'])
  assert.deepEqual(splitter.end(), [])
  splitter.push(new TextEncoder().encode('no end'))
  assert.deepEqual(splitter.end(), ['no end'])
})

test('a line without an end is cut, so it cannot grow without bound', () => {
  const splitter = new LineSplitter()
  const lines = splitter.push(new Uint8Array(100).fill(0x61), 64)
  assert.deepEqual(lines, ['a'.repeat(64)])
})

test('status, layer and finishing lines are recognized', () => {
  assert.deepEqual(parseLogLine(status(15, 'Generating walls')), {
    kind: 'status',
    percent: 15,
    message: 'Generating walls',
  })
  assert.deepEqual(parseLogLine(status(80, 'Generating G-code: layer 12')), {
    kind: 'status',
    percent: 80,
    message: 'Generating G-code: layer 12',
    layer: 12,
  })
  assert.deepEqual(parseLogLine('Start processing gcode, 1.2 MB'), { kind: 'finishing' })
  assert.deepEqual(parseLogLine('plate 1: load cached data success, go on.'), { kind: 'other' })
})

test('stages are named in plain words', () => {
  assert.equal(stageLabel('Slicing mesh'), 'Slicing')
  assert.equal(stageLabel('Generating infill toolpath'), 'Generating infill')
  assert.equal(stageLabel('Generating skirt & brim'), 'Generating skirt and brim')
  assert.equal(stageLabel('Detect overhangs for auto-lift'), 'Detecting overhangs')
  assert.equal(stageLabel('Checking support necessity'), 'Generating supports')
  assert.equal(stageLabel('Generating G-code: layer 3'), 'Generating G-code')
  assert.equal(stageLabel('Something new'), 'Something new')
  assert.equal(stageLabel('weird_internal::thing()'), undefined)
})

test('the layer count is estimated from the tallest part, the first layer and a raft', () => {
  assert.equal(estimateLayers([10], { layer_height: '0.2', initial_layer_print_height: '0.2' }), 50)
  assert.equal(estimateLayers([10, 4], { layer_height: '0.2', initial_layer_print_height: '0.3' }), 50)
  assert.equal(estimateLayers([10], { layer_height: ['0.1'], raft_layers: '3' }), 103)
  assert.equal(estimateLayers([0.05], { layer_height: '0.2' }), 1)
  assert.equal(estimateLayers([], {}), 1)
})

// The order and percents OrcaSlicer 2.5.3 logs for a two-part plate, warnings included.
const run = [
  status(5, 'Slicing mesh'),
  status(15, 'Generating walls'),
  status(25, 'Generating infill regions'),
  status(35, 'Generating infill toolpath'),
  status(50, 'Checking support necessity'),
  status(-1, 'It seems object gap.stl has floating regions.', 2),
  status(71, 'Detect overhangs for auto-lift'),
  status(70, 'Generating skirt & brim'),
  status(75, 'Optimizing toolpath'),
  status(80, 'Generating G-code'),
  ...Array.from({ length: 50 }, (_, i) => status(80, `Generating G-code: layer ${i + 1}`)),
  'Start processing gcode, 1.2 MB',
  'Exporting G-code finished',
]

test('the fraction never goes back, and ends just short of done', () => {
  const model = new ProgressModel(50)
  let last = model.state.fraction
  const stages = new Set<string>()
  for (const line of run) {
    model.line(line)
    model.tick(0.05)
    const { fraction, stage } = model.state
    assert.ok(fraction >= last, `${line}: ${fraction} < ${last}`)
    assert.ok(fraction <= 0.99)
    last = fraction
    stages.add(stage)
  }
  assert.ok(last > 0.92)
  assert.ok(
    stages.has('Generating walls') && stages.has('Generating G-code') && stages.has('Finishing G-code'),
  )
  assert.ok(!stages.has('It seems object gap.stl has floating regions.'))
})

test('the G-code phase is spread over the layers', () => {
  const model = new ProgressModel(100)
  model.line(status(80, 'Generating G-code'))
  const start = model.state.fraction
  model.line(status(80, 'Generating G-code: layer 50'))
  const half = model.state.fraction
  model.line(status(80, 'Generating G-code: layer 99'))
  const end = model.state.fraction
  assert.ok(start < half && half < end)
  assert.ok(Math.abs((half - start) / (end - start) - 50 / 99) < 0.05)
})

test('a layer count that was too low is stretched, so the bar keeps moving', () => {
  const model = new ProgressModel(10)
  model.line(status(80, 'Generating G-code: layer 10'))
  const at10 = model.state.fraction
  model.line(status(80, 'Generating G-code: layer 30'))
  assert.ok(model.state.fraction >= at10)
  assert.ok(model.state.fraction < 0.99)
})

test('between bursts the bar creeps toward the end of the stage but never past it', () => {
  const model = new ProgressModel(100)
  assert.equal(model.state.fraction, 0)
  model.tick(2)
  assert.ok(model.state.fraction > 0)
  model.line(status(25, 'Generating infill regions'))
  const before = model.state.fraction
  model.tick(1)
  const after = model.state.fraction
  assert.ok(after > before)
  model.tick(1000)
  const ceiling = model.state.fraction
  model.line(status(35, 'Generating infill toolpath'))
  assert.ok(model.state.fraction >= ceiling)
  model.tick(-5)
  assert.ok(model.state.fraction >= ceiling)
})
