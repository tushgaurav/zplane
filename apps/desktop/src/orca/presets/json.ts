// Reads a vendor from the layout OrcaSlicer used before its preset archives, which builds from
// source and some Linux packages still ship:
//
//   <root>/<Vendor>.json             the index: "version", and lists of { name, sub_path } in
//                                    machine_model_list, process_list, filament_list, machine_list
//   <root>/<Vendor>/<sub_path>       one preset: "name", "inherits", "instantiation",
//                                    "include" (a name or a list), "filament_id", "renamed_from",
//                                    and its own settings as strings or lists of strings
//
// Bases come before the presets that build on them in each list (PresetBundle.cpp,
// parse_vendor_json), but nothing here depends on that order.
import { readFile } from 'node:fs/promises'
import { join, relative, resolve, isAbsolute } from 'node:path'
import type { OrcaConfig } from '@zplane/bridge'
import { PresetFormatError } from './reader.ts'
import type { PresetEntry, PresetType, PrinterModelInfo, VendorArchive } from './types.ts'

/** Keys a preset file carries about itself rather than settings for the slicer. */
export const metadataKeys = new Set([
  'type',
  'name',
  'inherits',
  'include',
  'from',
  'instantiation',
  'setting_id',
  'filament_id',
  'base_id',
  'user_id',
  'version',
  'description',
  'renamed_from',
  'updated_time',
  'created_time',
  'is_custom_defined',
  'url',
])

const maxIndexBytes = 16 << 20
const maxPresetBytes = 4 << 20
const maxPresets = 50_000

interface JsonEntry extends PresetEntry {
  own: OrcaConfig
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown) => (typeof v === 'string' ? v : '')
const names = (v: unknown) =>
  typeof v === 'string'
    ? v
      ? [v]
      : []
    : Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : []

/** Settings from a preset file: strings and lists of strings, as OrcaSlicer stores them. Anything
 * else is left out; OrcaSlicer would not load it either. */
export function settingsOf(json: Json): OrcaConfig {
  const config: OrcaConfig = {}
  for (const [key, value] of Object.entries(json)) {
    // A key named __proto__ would replace the object's prototype instead of adding a setting.
    if (metadataKeys.has(key) || key === '__proto__') continue
    if (typeof value === 'string') config[key] = value
    else if (Array.isArray(value) && value.every((v) => typeof v === 'string'))
      config[key] = value as string[]
  }
  return config
}

async function readJson(path: string, limit: number): Promise<unknown> {
  const data = await readFile(path)
  if (data.length > limit) throw new PresetFormatError(`${path} is too large`)
  return JSON.parse(data.toString('utf8'))
}

/** A path from the index, refused unless it stays inside the vendor's folder. */
function inside(folder: string, subPath: string) {
  const path = resolve(folder, subPath)
  const rel = relative(folder, path)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? path : undefined
}

/** True when `json` looks like a vendor index rather than another JSON file in the folder. */
export const isVendorIndex = (json: unknown) =>
  isObject(json) && ['machine_list', 'process_list', 'filament_list'].some((key) => Array.isArray(json[key]))

/** Reads `<root>/<vendor>.json` and the presets it lists. A damaged or unknown index throws
 * PresetFormatError. A damaged preset file is skipped, as OrcaSlicer skips it. */
export async function readJsonVendor(root: string, vendor: string): Promise<VendorArchive> {
  const indexPath = join(root, vendor + '.json')
  let index: unknown
  try {
    index = await readJson(indexPath, maxIndexBytes)
  } catch (error) {
    if (error instanceof PresetFormatError) throw error
    throw new PresetFormatError(`${indexPath} cannot be read: ${(error as Error).message}`)
  }
  if (!isVendorIndex(index)) throw new PresetFormatError(`${indexPath} is not a vendor index`)
  const folder = join(root, vendor)

  const listed = (key: string) =>
    (Array.isArray((index as Json)[key]) ? ((index as Json)[key] as unknown[]) : [])
      .filter(isObject)
      .map((item) => ({ name: text(item.name), path: inside(folder, text(item.sub_path)) }))
      .filter((item): item is { name: string; path: string } => !!item.path)

  const lists: [PresetType, string][] = [
    ['process', 'process_list'],
    ['filament', 'filament_list'],
    ['machine', 'machine_list'],
  ]
  const wanted = lists.flatMap(([type, key]) => listed(key).map((item) => ({ ...item, type })))
  if (wanted.length > maxPresets) throw new PresetFormatError(`${indexPath} lists too many presets`)

  const entries = await inBatches(wanted, 32, async (item): Promise<JsonEntry | undefined> => {
    try {
      const json = await readJson(item.path, maxPresetBytes)
      if (!isObject(json)) return
      return {
        type: item.type,
        name: text(json.name) || item.name,
        inherits: text(json.inherits),
        includes: names(json.include),
        instantiation: text(json.instantiation),
        filamentId: text(json.filament_id),
        renamedFrom: names(json.renamed_from),
        own: settingsOf(json),
      }
    } catch {
      // A missing or damaged preset file: OrcaSlicer leaves that preset out too.
    }
  })

  const models = await inBatches(
    listed('machine_model_list'),
    32,
    async (item): Promise<PrinterModelInfo | undefined> => {
      try {
        const json = await readJson(item.path, maxPresetBytes)
        if (!isObject(json)) return
        const materials = text(json.default_materials)
        return {
          id: text(json.model_id) || text(json.name) || item.name,
          name: text(json.name) || item.name,
          defaultMaterials: materials ? materials.split(';').filter(Boolean) : [],
        }
      } catch {
        // As above.
      }
    },
  )

  return {
    vendor,
    version: text((index as Json).version),
    path: indexPath,
    models,
    entries,
    settings(entry, keys) {
      const own = (entry as JsonEntry).own
      if (!own) throw new Error('Not an entry of this vendor')
      if (!keys) return { ...own }
      const out: OrcaConfig = {}
      for (const key of keys) if (Object.hasOwn(own, key)) out[key] = own[key]
      return out
    },
  }
}

/** Runs `work` on a few items at a time, so a large vendor cannot run out of file handles, and
 * keeps the results in the order of `items`. */
async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R | undefined>) {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size) {
    for (const result of await Promise.all(items.slice(i, i + size).map(work))) if (result) out.push(result)
  }
  return out
}
