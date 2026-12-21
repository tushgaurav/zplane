// Checks the committed icon files that packaging reads. A broken .ico only fails on Windows,
// late in a CI build, so it is caught here on any computer instead.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Each image of an .ico file: its size and whether it is stored as PNG or as a bitmap. */
function readIco(file: string) {
  const data = readFileSync(file)
  assert.equal(data.readUInt16LE(0), 0, `${file}: reserved field`)
  assert.equal(data.readUInt16LE(2), 1, `${file}: type is icon`)
  const count = data.readUInt16LE(4)
  return Array.from({ length: count }, (_, i) => {
    const entry = 6 + 16 * i
    const size = data.readUInt8(entry) || 256
    assert.equal(data.readUInt8(entry + 1) || 256, size, `${file}: image ${i} is square`)
    const length = data.readUInt32LE(entry + 8)
    const offset = data.readUInt32LE(entry + 12)
    assert.ok(offset + length <= data.length, `${file}: image ${i} lies inside the file`)
    const image = data.subarray(offset, offset + length)
    if (image.subarray(0, 8).equals(png)) {
      assert.equal(image.readUInt32BE(16), size, `${file}: PNG ${i} has the size its entry says`)
      return { size, format: 'png' }
    }
    assert.equal(image.readUInt32LE(0), 40, `${file}: bitmap ${i} has a standard header`)
    assert.equal(image.readInt32LE(4), size, `${file}: bitmap ${i} width`)
    // Bitmaps in icons count the colour rows and the transparency mask rows.
    assert.equal(image.readInt32LE(8), size * 2, `${file}: bitmap ${i} height`)
    assert.equal(image.readUInt16LE(14), 32, `${file}: bitmap ${i} has an alpha channel`)
    const mask = Math.ceil(size / 32) * 4 * size
    assert.equal(length, 40 + size * size * 4 + mask, `${file}: bitmap ${i} length`)
    return { size, format: 'bitmap' }
  })
}

/** The element types in an .icns file, such as ic10 for the 1024 px image. */
function readIcns(file: string) {
  const data = readFileSync(file)
  assert.equal(data.toString('latin1', 0, 4), 'icns', `${file}: signature`)
  assert.equal(data.readUInt32BE(4), data.length, `${file}: length`)
  const types: string[] = []
  for (let at = 8; at < data.length;) {
    const length = data.readUInt32BE(at + 4)
    assert.ok(length > 8 && at + length <= data.length, `${file}: element at ${at} lies inside the file`)
    types.push(data.toString('latin1', at, at + 4))
    at += length
  }
  return types
}

test('every file in build/ that electron-builder.yml names exists', () => {
  const config = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
  // Paths only, not the documentation address electron.build/configuration.
  const named = [...config.matchAll(/(?<![\w.])build\/[\w./-]+/g)].map(([path]) => path)
  assert.ok(named.length >= 6, 'The configuration names its icons and installer files')
  for (const path of named) assert.ok(existsSync(join(root, path)), `${path} exists`)
})

test('Windows icons hold every size Windows asks for', () => {
  for (const name of ['icon.ico', 'document.ico']) {
    const images = readIco(join(root, 'build', name))
    assert.deepEqual(
      images.map(({ size }) => size),
      [16, 20, 24, 32, 40, 48, 64, 256],
    )
    // The installer's icon reader needs bitmaps for the small sizes.
    assert.ok(images.filter(({ size }) => size < 256).every(({ format }) => format === 'bitmap'))
  }
})

test('macOS icons hold every size from 16 px to 1024 px', () => {
  for (const name of ['icon.icns', 'document.icns']) {
    const types = readIcns(join(root, 'build', name))
    // 16, 32, 128, 256 and 512 points, each at 1x and 2x, as iconutil names them.
    for (const type of ['ic04', 'ic11', 'ic05', 'ic12', 'ic07', 'ic13', 'ic08', 'ic14', 'ic09', 'ic10']) {
      assert.ok(types.includes(type), `${name} has ${type}`)
    }
  }
})

test('Linux icons are PNGs of the size their names say', () => {
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const data = readFileSync(join(root, 'build', 'icons', `${size}x${size}.png`))
    assert.ok(data.subarray(0, 8).equals(png))
    assert.equal(data.readUInt32BE(16), size)
    assert.equal(data.readUInt32BE(20), size)
  }
})
