import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { needsProfiles, orca } from '../testing/installed.ts'
import { withHeader, writeOpc } from '../testing/opc-writer.ts'
import { formatNumber, opcVersion, parseOpc } from './opc.ts'
import { PresetFormatError } from './reader.ts'

const sample = () =>
  writeOpc({
    vendor: 'Acme',
    version: '01.02.03.04',
    process: [
      {
        name: 'fdm_process_acme',
        instantiation: 'false',
        settings: { layer_height: { type: 'float', value: 0.2 } },
      },
      {
        name: '0.20mm Standard @Acme',
        inherits: 'fdm_process_acme',
        includes: ['acme_speeds'],
        renamedFrom: ['0.20mm Normal @Acme'],
        settings: {
          wall_loops: { type: 'int', value: 3 },
          enable_support: { type: 'bool', value: false },
          compatible_printers: { type: 'strings', value: ['Acme One (0.4 nozzle)'] },
        },
      },
    ],
    filament: [
      {
        name: 'Acme PLA',
        filamentId: 'AC01',
        settings: { nozzle_temperature: { type: 'floats', value: [210, 215.5] } },
      },
    ],
    machine: [
      { name: 'Acme One (0.4 nozzle)', settings: { printer_model: { type: 'string', value: 'Acme One' } } },
    ],
  })

test('an archive is indexed, and settings are decoded when asked for', () => {
  const archive = parseOpc(sample(), '/x/Acme.opc', 'Acme')
  assert.equal(archive.version, '01.02.03.04')
  assert.deepEqual(
    archive.entries.map((e) => [e.type, e.name]),
    [
      ['process', 'fdm_process_acme'],
      ['process', '0.20mm Standard @Acme'],
      ['filament', 'Acme PLA'],
      ['machine', 'Acme One (0.4 nozzle)'],
    ],
  )
  const standard = archive.entries[1]
  assert.equal(standard.inherits, 'fdm_process_acme')
  assert.deepEqual(standard.includes, ['acme_speeds'])
  assert.deepEqual(standard.renamedFrom, ['0.20mm Normal @Acme'])
  assert.deepEqual(archive.settings(standard), {
    wall_loops: '3',
    enable_support: '0',
    compatible_printers: ['Acme One (0.4 nozzle)'],
  })
  assert.deepEqual(archive.settings(standard, new Set(['wall_loops'])), { wall_loops: '3' })
  assert.deepEqual(archive.settings(archive.entries[2]), { nozzle_temperature: ['210', '215.5'] })
  assert.equal(archive.entries[2].filamentId, 'AC01')
  assert.deepEqual(archive.settings(archive.entries[0]), { layer_height: '0.2' })
})

test('numbers are written the way OrcaSlicer’s JSON presets write them', () => {
  assert.equal(formatNumber(0.2), '0.2')
  assert.equal(formatNumber(3), '3')
  assert.equal(formatNumber(1e-7), '0.0000001')
  assert.equal(formatNumber(Number.NaN), 'nil')
})

test('the version is read from the header alone', () => {
  assert.deepEqual(opcVersion(sample().subarray(0, 200)), { vendor: 'Acme', version: '01.02.03.04' })
  assert.equal(opcVersion(new Uint8Array(30)), undefined)
})

const formatError = (bytes: Uint8Array, pattern: RegExp) =>
  assert.throws(
    () => parseOpc(bytes, '/x/Acme.opc', 'Acme'),
    (error: unknown) => error instanceof PresetFormatError && pattern.test(error.message),
  )

test('damaged, cut-short and newer archives are refused as an unsupported format', () => {
  const good = sample()
  formatError(new Uint8Array(0), /too short/)
  formatError(new Uint8Array(100), /not a preset archive/)
  formatError(good.subarray(0, good.length - 1), /cut short/)
  const flipped = good.slice()
  flipped[good.length - 20] ^= 0xff
  formatError(flipped, /damaged/)
  const newer = good.slice()
  new DataView(newer.buffer).setUint32(4, 3, true)
  formatError(newer, /format 3 is not supported/)
  const body = good.slice(20)
  new DataView(body.buffer).setUint32(0, 3, true)
  formatError(withHeader(body), /cache version 3 is not supported/)
})

test('a damaged archive with a valid checksum ends in an error, never a hang or a crash', () => {
  const good = sample()
  const body = good.subarray(20)
  let refused = 0
  // Every single-byte change of the body, each with its checksum made right again.
  for (let at = 4; at < body.length; at++) {
    for (const value of [0x00, 0xff, body[at] ^ 0x01]) {
      if (value === body[at]) continue
      const changed = body.slice()
      changed[at] = value
      try {
        const archive = parseOpc(withHeader(changed), '/x/Acme.opc', 'Acme')
        for (const entry of archive.entries) archive.settings(entry)
      } catch (error) {
        assert.ok(error instanceof PresetFormatError, `byte ${at} = ${value}: ${String(error)}`)
        refused++
      }
    }
  }
  assert.ok(refused > 0)
  // A count of 2^64 - 1 must not make the reader try to allocate or loop that many times.
  const huge = body.slice()
  new DataView(huge.buffer).setBigUint64(4 + 8 + 4 + 8 + 11, 0xffffffffffffffffn, true)
  formatError(withHeader(huge), /impossible count|ends early/)
  assert.equal(crc32(body), new DataView(good.buffer).getUint32(16, true))
})

test(
  'every archive of the installed OrcaSlicer reads, with its printers and settings',
  { skip: needsProfiles },
  async () => {
    const profiles = orca!.profiles!
    const names = (await readdir(profiles)).filter((n) => n.endsWith('.opc'))
    assert.ok(names.length > 10)
    for (const name of names) {
      const archive = parseOpc(await readFile(join(profiles, name)), name, name.slice(0, -4))
      for (const entry of archive.entries) archive.settings(entry)
    }
    const creality = parseOpc(await readFile(join(profiles, 'Creality.opc')), 'Creality.opc', 'Creality')
    const k1 = creality.entries.find((e) => e.type === 'machine' && e.name === 'Creality K1 (0.4 nozzle)')
    assert.ok(k1)
    const own = creality.settings(k1)
    assert.equal(own.printer_model, 'Creality K1')
    assert.ok(creality.models.some((m) => m.name === 'Creality K1' && m.defaultMaterials.length > 0))
    const library = parseOpc(
      await readFile(join(profiles, 'OrcaFilamentLibrary.opc')),
      'OrcaFilamentLibrary.opc',
      'OrcaFilamentLibrary',
    )
    assert.ok(library.entries.some((e) => e.type === 'filament' && e.name === 'Generic PLA @System'))
  },
)

test('a damaged copy of a real archive is refused', { skip: needsProfiles }, async () => {
  const bytes = await readFile(join(orca!.profiles!, 'Creality.opc'))
  formatError(bytes.subarray(0, bytes.length >> 1), /cut short/)
  const body = bytes.slice(20)
  // Cut the body inside a preset and fix the size and checksum, so only the content is wrong.
  formatError(
    withHeader(body.subarray(0, body.length - 1000)),
    /ends early|impossible count|extra bytes|unknown option|out of range/,
  )
})
