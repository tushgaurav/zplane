import assert from 'node:assert/strict'
import { test } from 'node:test'
import { partFileNames, safeName } from './names.ts'

const bytes = (text: string) => new TextEncoder().encode(text).length

test('a part name becomes a file name without separators or a leading dot or dash', () => {
  assert.equal(safeName('../x'), '_x')
  assert.equal(safeName('..\\..\\etc'), '_.._etc')
  assert.equal(safeName('--help'), 'help')
  assert.equal(safeName('-'), 'Part')
  assert.equal(safeName('.hidden'), 'hidden')
  assert.equal(safeName('a/b:c*d?e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i')
  for (const name of ['../x', '--help', '/etc/passwd', 'C:\\Windows', '.\u0000.x']) {
    const safe = safeName(name)
    assert.ok(!/[/\\]/.test(safe) && !/^[.-]/.test(safe), `${name} gave ${safe}`)
  }
})

test('control and direction-changing characters are dropped and spaces collapsed', () => {
  assert.equal(safeName('Bracket\u0007\n  left\t'), 'Bracket left')
  assert.equal(safeName('abc\u202egpj.stl'), 'abcgpj.stl')
  assert.equal(safeName('   '), 'Part')
  assert.equal(safeName(undefined), 'Part')
  assert.equal(safeName(42), 'Part')
})

test('long names are cut on whole characters, emoji included', () => {
  const long = safeName('x'.repeat(300))
  assert.equal(long.length, 80)
  const emoji = safeName('🙂'.repeat(100))
  assert.ok(bytes(emoji) <= 160)
  assert.equal(
    [...emoji].every((c) => c === '🙂'),
    true,
  )
  // A family emoji is one character made of several code points; it is kept whole or not at all.
  const family = '👨‍👩‍👧‍👦'
  const cut = safeName('a'.repeat(150) + family)
  assert.ok(!cut.includes('\u200d') || cut.endsWith(family))
  assert.equal(safeName('My Part (v2) ü 🙂'), 'My Part (v2) ü 🙂')
  assert.ok(bytes(safeName('ü'.repeat(200))) <= 160)
})

test('names Windows reserves for devices get a prefix', () => {
  assert.equal(safeName('CON'), '_CON')
  assert.equal(safeName('nul.txt'), '_nul.txt')
  assert.equal(safeName('COM1'), '_COM1')
  assert.equal(safeName('Console'), 'Console')
})

test('trailing dots and spaces are dropped, and the text is normalized', () => {
  assert.equal(safeName('part. . '), 'part')
  assert.equal(safeName('u\u0308'), 'ü')
})

test('file names are distinct within a job, ignoring case', () => {
  assert.deepEqual(partFileNames(['A', 'a', 'A', 'b', '', '']), [
    'A.stl',
    'a 2.stl',
    'A 3.stl',
    'b.stl',
    'Part.stl',
    'Part 2.stl',
  ])
  assert.deepEqual(partFileNames(['x 2', 'x', 'x']), ['x 2.stl', 'x.stl', 'x 3.stl'])
})
