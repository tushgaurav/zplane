// Writes small preset archives in OrcaSlicer's .opc format, so the reader can be tested without
// an OrcaSlicer installed. Only what the tests need: no printer models, and a few option types.
import { crc32 } from 'node:zlib'

export type Value =
  | { type: 'string'; value: string }
  | { type: 'strings'; value: string[] }
  | { type: 'float'; value: number }
  | { type: 'floats'; value: number[] }
  | { type: 'int'; value: number }
  | { type: 'bool'; value: boolean }

export interface Entry {
  name: string
  settings?: Record<string, Value>
  inherits?: string
  includes?: string[]
  instantiation?: string
  filamentId?: string
  renamedFrom?: string[]
}

export interface Archive {
  vendor: string
  version: string
  process?: Entry[]
  filament?: Entry[]
  machine?: Entry[]
}

const typeCodes = { float: 1, int: 2, string: 3, bool: 8, floats: 1 | 0x4000, strings: 3 | 0x4000 }

class Bytes {
  private readonly parts: Buffer[] = []
  u8(v: number) {
    this.parts.push(Buffer.from([v]))
  }
  u16(v: number) {
    const b = Buffer.alloc(2)
    b.writeUInt16LE(v)
    this.parts.push(b)
  }
  u32(v: number) {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v)
    this.parts.push(b)
  }
  i32(v: number) {
    const b = Buffer.alloc(4)
    b.writeInt32LE(v)
    this.parts.push(b)
  }
  u64(v: number | bigint) {
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(BigInt(v))
    this.parts.push(b)
  }
  f64(v: number) {
    const b = Buffer.alloc(8)
    b.writeDoubleLE(v)
    this.parts.push(b)
  }
  string(s: string) {
    const b = Buffer.from(s, 'utf8')
    this.u64(b.length)
    this.parts.push(b)
  }
  strings(list: readonly string[]) {
    this.u64(list.length)
    for (const s of list) this.string(s)
  }
  get bytes() {
    return Buffer.concat(this.parts)
  }
}

export function writeOpc(archive: Archive): Uint8Array {
  const kinds = ['process', 'filament', 'machine'] as const
  const keys = new Map<string, Value['type']>()
  for (const kind of kinds) {
    for (const entry of archive[kind] ?? []) {
      for (const [key, value] of Object.entries(entry.settings ?? {})) keys.set(key, value.type)
    }
  }
  const keyList = [...keys.keys()]
  const body = new Bytes()
  body.u32(2)
  body.string(archive.vendor)
  body.string(archive.version)
  body.strings(keyList)
  body.u64(keyList.length)
  for (const key of keyList) body.u16(typeCodes[keys.get(key)!])
  // The enum names table; index 0 stands for a value without a name.
  body.strings([''])
  // No vendor profiles, so no printer models.
  body.u64(0)
  for (const kind of kinds) {
    const entries = archive[kind] ?? []
    body.u32(entries.length)
    for (const entry of entries) {
      body.string(entry.name)
      body.string(`${kind}/${entry.name}.json`)
      const settings = Object.entries(entry.settings ?? {})
      body.u32(settings.length)
      for (const [key, value] of settings) {
        body.u16(keyList.indexOf(key))
        if (value.type === 'string') body.string(value.value)
        else if (value.type === 'strings') body.strings(value.value)
        else if (value.type === 'float') body.f64(value.value)
        else if (value.type === 'int') body.i32(value.value)
        else if (value.type === 'bool') body.u8(value.value ? 1 : 0)
        else {
          body.u64(value.value.length)
          for (const v of value.value) body.f64(v)
        }
      }
      body.string(entry.inherits ?? '')
      body.strings(entry.includes ?? [])
      body.string('')
      body.string(entry.instantiation ?? 'true')
      body.string('')
      body.string(entry.filamentId ?? '')
      body.strings(entry.renamedFrom ?? [])
    }
  }
  body.u64(0)
  return withHeader(body.bytes)
}

/** An archive's header for `body`: magic, format version, body size and checksum. */
export function withHeader(body: Uint8Array, version = 2): Uint8Array {
  const header = Buffer.alloc(20)
  header.writeUInt32LE(0x4f52435a, 0)
  header.writeUInt32LE(version, 4)
  header.writeBigUInt64LE(BigInt(body.length), 8)
  header.writeUInt32LE(crc32(body), 16)
  // A copy that owns its memory: a Buffer may sit inside a shared pool, and its slice() does not copy.
  return new Uint8Array(Buffer.concat([header, body]))
}
