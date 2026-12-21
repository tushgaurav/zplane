import assert from 'node:assert/strict'
import { test } from 'node:test'
import { limits, validateJob } from './job.ts'
import { box } from './testing/meshes.ts'

const settings = {
  machine: { printable_height: '250' },
  process: { layer_height: '0.2' },
  filament: { filament_type: ['PLA'] },
}
const part = (name = 'Cube', stl: unknown = box([0, 0, 0], [10, 10, 10])) => ({ name, stl })
const job = (change: Record<string, unknown> = {}) => ({
  id: 'job-1',
  parts: [part()],
  ...settings,
  ...change,
})

const code = (input: unknown) => {
  const result = validateJob(input)
  return result.ok ? 'ok' : result.error.code
}
const message = (input: unknown) => {
  const result = validateJob(input)
  return result.ok ? '' : result.error.message
}

test('a well-formed job passes, with safe and distinct file names', () => {
  const result = validateJob(job({ parts: [part('../x'), part('--help'), part('x')], layers: 50.4 }))
  assert.ok(result.ok)
  assert.deepEqual(
    result.value.parts.map((p) => p.file),
    ['_x.stl', 'help.stl', 'x.stl'],
  )
  assert.deepEqual(
    result.value.parts.map((p) => p.name),
    ['../x', '--help', 'x'],
  )
  assert.equal(result.value.layers, 50)
  assert.equal(result.value.triangles, 36)
})

test('the model may arrive as any typed array', () => {
  const bytes = new Uint8Array(box([0, 0, 0], [5, 5, 5]))
  assert.equal(code(job({ parts: [part('a', bytes)] })), 'ok')
  assert.equal(code(job({ parts: [part('a', Buffer.from(bytes))] })), 'ok')
  assert.equal(code(job({ parts: [part('a', 'not bytes')] })), 'failed')
  assert.equal(code(job({ parts: [part('a', [1, 2, 3])] })), 'failed')
})

test('jobs without an id, parts or settings are refused before anything is written', () => {
  assert.equal(code(undefined), 'failed')
  assert.equal(code('job'), 'failed')
  assert.equal(code(job({ id: '' })), 'failed')
  assert.equal(code(job({ id: 7 })), 'failed')
  assert.equal(code(job({ id: 'x'.repeat(limits.idLength + 1) })), 'failed')
  assert.equal(code(job({ parts: [] })), 'empty')
  assert.equal(code(job({ parts: 'cube' })), 'empty')
  assert.equal(code(job({ parts: Array.from({ length: limits.parts + 1 }, () => part()) })), 'failed')
  assert.equal(code(job({ machine: undefined })), 'settings')
  assert.equal(code(job({ process: ['layer_height'] })), 'settings')
})

test('an empty or broken model is named in the message', () => {
  assert.equal(code(job({ parts: [part('Lid', new Uint8Array(84))] })), 'empty')
  assert.match(message(job({ parts: [part('Lid', new Uint8Array(84))] })), /“Lid” has no surface/)
  assert.match(message(job({ parts: [part('Lid', new Uint8Array(100))] })), /“Lid” isn’t a valid binary STL/)
})

test('settings must be flat maps of text', () => {
  assert.equal(code(job({ process: { layer_height: 0.2 } })), 'settings')
  assert.match(
    message(job({ process: { layer_height: 0.2 } })),
    /process settings.*“layer_height” must be text/,
  )
  assert.equal(code(job({ process: { enable_support: true } })), 'settings')
  assert.equal(code(job({ process: { nested: { a: '1' } } })), 'settings')
  assert.equal(code(job({ process: { list: ['1', 2] } })), 'settings')
  assert.equal(code(job({ process: { list: Array(limits.listLength + 1).fill('1') } })), 'settings')
  assert.equal(code(job({ process: { 'bad key': '1' } })), 'settings')
  assert.equal(code(job({ process: { '--help': '1' } })), 'settings')
  assert.equal(code(job({ process: JSON.parse('{"__proto__": "x"}') })), 'settings')
  assert.equal(code(job({ process: { inherits: 'fdm_process_common' } })), 'settings')
  assert.equal(code(job({ process: { inherits: '' } })), 'ok')
  assert.equal(code(job({ process: { long: 'x'.repeat(limits.valueLength + 1) } })), 'settings')
  const many = Object.fromEntries(Array.from({ length: limits.keys + 1 }, (_, i) => [`k${i}`, '1']))
  assert.equal(code(job({ process: many })), 'settings')
})

test('values with quotes, semicolons and line breaks are fine: they only go into JSON files', () => {
  assert.equal(code(job({ machine: { machine_start_gcode: 'G28 ; home\n--help "x";y' } })), 'ok')
})

test('a layer count that makes no sense is ignored', () => {
  for (const layers of [0, -1, Number.NaN, Infinity, '12', 1e9]) {
    const result = validateJob(job({ layers }))
    assert.ok(result.ok)
    assert.equal(result.value.layers, undefined)
  }
})
