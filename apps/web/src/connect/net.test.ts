import assert from 'node:assert/strict'
import test from 'node:test'
import { formBody } from './net'

// The desktop app sends uploads as a multipart body it builds itself, so the file stays a
// Blob. Printers parse it exactly as they parse what a browser sends.

test('a multipart body matches the platform’s own encoding of the same form', async () => {
  const form = new FormData()
  form.append('root', 'gcodes')
  form.append('note', 'two\nlines\r\nand\rmore')
  form.append('odd\nname', 'x')
  form.append('file', new File(['G28\nG1 X10\n'], 'Spur "Gear"\n– Plate 1.gcode', { type: 'text/plain' }))
  form.append('blob', new Blob([new Uint8Array([0, 1, 2, 255])]), 'raw.bin')
  const ours = formBody(form)
  const reference = new Response(form)
  const boundary = (type: string) => /boundary=(.+)$/.exec(type)?.[1] ?? ''
  const theirs = reference.headers.get('content-type') ?? ''
  assert.match(ours.type, /^multipart\/form-data; boundary=-+ZplaneFormBoundary[0-9a-f]{24}$/)
  const expected = Buffer.from(await reference.arrayBuffer())
    .toString('latin1')
    .replaceAll(boundary(theirs), boundary(ours.type))
  assert.equal(Buffer.from(await ours.body.arrayBuffer()).toString('latin1'), expected)
})

test('each multipart body has its own boundary', () => {
  const form = new FormData()
  form.append('file', new Blob(['x']), 'a.gcode')
  assert.notEqual(formBody(form).type, formBody(form).type)
})
