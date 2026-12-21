// Reads OrcaSlicer's per-vendor preset caches, the <Vendor>.opc files that release builds
// since 2.5 ship instead of folders of JSON presets.
//
// The format is OrcaSlicer's own (PresetCacheFormat.hpp/.cpp, Preset.hpp and Config.hpp at
// tag v2.5.3): a 20-byte header { u32 magic "ZCRO", u32 version 2, u64 body size, u32 CRC-32
// of the body }, then a cereal binary archive, little-endian, where sizes are u64 and strings
// are a u64 length and UTF-8 bytes. The body holds an option dictionary (names and types,
// and the names of enum values), the vendor's printer models, and then every process,
// filament and machine preset with only its own settings, each value encoded by its type.
//
// Reading an archive only indexes it: names, parents and where each preset's settings start.
// Settings are decoded when asked for. Decoding every preset of all 72 vendors up front
// takes about 100 MB of memory; the index of all of them takes the files' 13 MB.
import { crc32 } from 'node:zlib'
import type { OrcaConfig } from '@zplane/bridge'
import { PresetFormatError, Reader } from './reader.ts'
import type { PresetEntry, PresetType, PrinterModelInfo, VendorArchive } from './types.ts'

const magic = 0x4f52435a
const formatVersion = 2
const headerBytes = 20
const intMax = 2147483647

// ConfigOptionType in Config.hpp. Vector types carry the 0x4000 bit.
const vector = 0x4000
const type = {
  float: 1,
  int: 2,
  string: 3,
  percent: 4,
  floatOrPercent: 5,
  point: 6,
  point3: 7,
  bool: 8,
  enum: 9,
  floats: 1 | vector,
  ints: 2 | vector,
  strings: 3 | vector,
  percents: 4 | vector,
  floatsOrPercents: 5 | vector,
  points: 6 | vector,
  bools: 8 | vector,
  enums: 9 | vector,
  pointsGroups: 10 | vector,
  intsGroups: 11 | vector,
} as const
const knownTypes = new Set<number>(Object.values(type))

interface OpcEntry extends PresetEntry {
  /** Offset of the entry's settings in the body. */
  at: number
}

/** Numbers as OrcaSlicer's JSON presets spell them: shortest form, no exponent. */
export function formatNumber(value: number): string {
  if (Number.isNaN(value)) return 'nil'
  if (Number.isInteger(value)) return String(value)
  const text = String(value)
  return text.includes('e') ? value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '') : text
}

const nullableFloat = (v: number) => (Number.isNaN(v) ? 'nil' : formatNumber(v))
const nullableInt = (v: number) => (v === intMax ? 'nil' : String(v))
const nullableBool = (v: number) => (v === 255 ? 'nil' : v ? '1' : '0')
const floatOrPercent = (v: number, percent: boolean) =>
  Number.isNaN(v) ? 'nil' : formatNumber(v) + (percent ? '%' : '')

function readEnum(r: Reader, names: readonly string[]) {
  // save_enum_option: a u32 count, then per value a u16 index into the names table.
  // Index 0 means the value has no name and its raw i32 follows.
  const n = r.count32(2)
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const index = r.u16()
    if (index === 0) out.push(nullableInt(r.i32()))
    else if (index < names.length) out.push(names[index])
    else throw new PresetFormatError('enum value out of range')
  }
  return out
}

function readValue(r: Reader, kind: number, enums: readonly string[]): string | string[] {
  const list = <T>(min: number, item: () => T) => {
    const n = r.count(min)
    const out: T[] = []
    for (let i = 0; i < n; i++) out.push(item())
    return out
  }
  const point = () => `${formatNumber(r.f64())}x${formatNumber(r.f64())}`
  switch (kind) {
    case type.float:
      return formatNumber(r.f64())
    case type.percent:
      return formatNumber(r.f64()) + '%'
    case type.int:
      return String(r.i32())
    case type.string:
      return r.string()
    case type.bool:
      return r.u8() ? '1' : '0'
    case type.floatOrPercent: {
      const v = r.f64()
      return floatOrPercent(v, r.u8() !== 0)
    }
    // A single point is written "x,y"; points inside vectors are "XxY".
    case type.point:
      return `${formatNumber(r.f64())},${formatNumber(r.f64())}`
    case type.point3:
      return `${formatNumber(r.f64())},${formatNumber(r.f64())},${formatNumber(r.f64())}`
    case type.floats:
      return list(8, () => nullableFloat(r.f64()))
    case type.percents:
      return list(8, () => {
        const v = r.f64()
        return Number.isNaN(v) ? 'nil' : formatNumber(v) + '%'
      })
    case type.ints:
      return list(4, () => nullableInt(r.i32()))
    case type.strings:
      return r.strings()
    case type.bools:
      return list(1, () => nullableBool(r.u8()))
    case type.floatsOrPercents:
      return list(9, () => {
        const v = r.f64()
        return floatOrPercent(v, r.u8() !== 0)
      })
    case type.points:
      return list(16, point)
    case type.intsGroups:
      return list(8, () => list(4, () => String(r.i32())).join(','))
    case type.pointsGroups:
      return list(8, () => list(16, point).join(','))
    case type.enum:
      return readEnum(r, enums)[0] ?? ''
    case type.enums:
      return readEnum(r, enums)
    default:
      throw new PresetFormatError(`unknown option type ${kind}`)
  }
}

function skipValue(r: Reader, kind: number) {
  switch (kind) {
    case type.float:
    case type.percent:
      return r.skip(8)
    case type.int:
      return r.skip(4)
    case type.string:
      return r.skipString()
    case type.bool:
      return r.skip(1)
    case type.floatOrPercent:
      return r.skip(9)
    case type.point:
      return r.skip(16)
    case type.point3:
      return r.skip(24)
    case type.floats:
    case type.percents:
      return r.skip(r.count(8) * 8)
    case type.ints:
      return r.skip(r.count(4) * 4)
    case type.strings:
      return r.skipStrings()
    case type.bools:
      return r.skip(r.count(1))
    case type.floatsOrPercents:
      return r.skip(r.count(9) * 9)
    case type.points:
      return r.skip(r.count(16) * 16)
    case type.intsGroups: {
      const n = r.count(8)
      for (let i = 0; i < n; i++) r.skip(r.count(4) * 4)
      return
    }
    case type.pointsGroups: {
      const n = r.count(8)
      for (let i = 0; i < n; i++) r.skip(r.count(16) * 16)
      return
    }
    case type.enum:
    case type.enums: {
      const n = r.count32(2)
      for (let i = 0; i < n; i++) if (r.u16() === 0) r.skip(4)
      return
    }
    default:
      throw new PresetFormatError(`unknown option type ${kind}`)
  }
}

function readModel(r: Reader): PrinterModelInfo {
  const id = r.string()
  const name = r.string()
  r.skipString() // model_id
  r.skip(1) // technology
  r.skipString() // family
  r.skipStrings() // variants
  const defaultMaterials = r.strings()
  r.skipStrings() // not_support_bed_types
  // bed_model, bed_texture, image_bed_type, bottom_texture_end_name,
  // use_double_extruder_default_texture, three texture rects, hotend_model
  for (let i = 0; i < 9; i++) r.skipString()
  return { id, name, defaultMaterials }
}

function readVendorProfile(r: Reader, models: PrinterModelInfo[]) {
  // name, id, config_version, config_update_url, changelog_url
  for (let i = 0; i < 5; i++) r.skipString()
  const n = r.count(8)
  for (let i = 0; i < n; i++) models.push(readModel(r))
  r.skipStrings() // default_filaments
  r.skipStrings() // default_sla_materials
}

/** The vendor's name and version, from the first bytes of an archive. Used to choose between
 * the copy in the app and a newer one OrcaSlicer downloaded, without reading either whole. */
export function opcVersion(head: Uint8Array): { vendor: string; version: string } | undefined {
  try {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
    if (head.length < headerBytes + 4 || view.getUint32(0, true) !== magic) return undefined
    if (view.getUint32(4, true) !== formatVersion) return undefined
    const r = new Reader(head, headerBytes)
    if (r.u32() !== formatVersion) return undefined
    return { vendor: r.string(), version: r.string() }
  } catch {
    return undefined
  }
}

/** Indexes one archive. Throws PresetFormatError for anything that is not a complete,
 * undamaged archive in the format this reader knows. */
export function parseOpc(file: Uint8Array, path: string, vendor: string): VendorArchive {
  if (file.length < headerBytes) throw new PresetFormatError('too short to be a preset archive')
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  if (view.getUint32(0, true) !== magic) throw new PresetFormatError('not a preset archive')
  const version = view.getUint32(4, true)
  if (version !== formatVersion)
    throw new PresetFormatError(`preset archive format ${version} is not supported`)
  if (view.getBigUint64(8, true) !== BigInt(file.length - headerBytes)) {
    throw new PresetFormatError('the archive is cut short or has extra bytes')
  }
  const body = file.subarray(headerBytes)
  if (crc32(body) !== view.getUint32(16, true)) throw new PresetFormatError('the archive is damaged')

  const r = new Reader(body)
  const cacheVersion = r.u32()
  if (cacheVersion !== formatVersion)
    throw new PresetFormatError(`preset cache version ${cacheVersion} is not supported`)
  r.skipString() // vendor name as OrcaSlicer spells it
  const vendorVersion = r.string()
  const keys = r.strings()
  const types: number[] = []
  const typeCount = r.count(2)
  for (let i = 0; i < typeCount; i++) types.push(r.u16())
  if (types.length !== keys.length) throw new PresetFormatError('the option tables do not match')
  if (types.some((t) => !knownTypes.has(t)))
    throw new PresetFormatError('the archive uses an unknown option type')
  const enums = r.strings()

  const models: PrinterModelInfo[] = []
  // A vendor is keyed by a string and holds five strings and three lists.
  const vendorCount = r.count(8 + 8 * 8)
  for (let i = 0; i < vendorCount; i++) {
    r.skipString()
    readVendorProfile(r, models)
  }

  // The smallest possible entry: eight empty strings or lists and an empty settings count.
  const minEntry = 8 * 9 + 4
  const entries: OpcEntry[] = []
  // Entries come in this order.
  for (const kind of ['process', 'filament', 'machine'] as const satisfies readonly PresetType[]) {
    const n = r.count32(minEntry)
    for (let i = 0; i < n; i++) {
      const name = r.string()
      r.skipString() // sub_path
      const at = r.offset
      const options = r.count32(2)
      for (let k = 0; k < options; k++) {
        const index = r.u16()
        if (index >= keys.length) throw new PresetFormatError('a setting refers to an unknown option')
        skipValue(r, types[index])
      }
      const inherits = r.string()
      const includes = r.strings()
      r.skipString() // description
      const instantiation = r.string()
      r.skipString() // setting_id
      const filamentId = r.string()
      const renamedFrom = r.strings()
      entries.push({ type: kind, name, inherits, includes, instantiation, filamentId, renamedFrom, at })
    }
  }
  r.u64() // parse_errors
  if (r.remaining !== 0) throw new PresetFormatError('the archive has extra bytes')

  return {
    vendor,
    version: vendorVersion,
    path,
    models,
    entries,
    settings(entry, wanted) {
      const at = (entry as OpcEntry).at
      if (typeof at !== 'number') throw new Error('Not an entry of this archive')
      const s = new Reader(body, at)
      const config: OrcaConfig = {}
      const n = s.count32(2)
      for (let k = 0; k < n; k++) {
        const index = s.u16()
        const key = keys[index]
        if (key === undefined) throw new PresetFormatError('a setting refers to an unknown option')
        // A key named __proto__ would replace the object's prototype instead of adding a setting.
        if ((wanted && !wanted.has(key)) || key === '__proto__') skipValue(s, types[index])
        else config[key] = readValue(s, types[index], enums)
      }
      return config
    },
  }
}
