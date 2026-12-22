// The system presets of the installed OrcaSlicer, read on demand.
//
// Vendors come from the app's own profiles folder and from the "system" folder in OrcaSlicer's
// data folder, where it keeps the vendors the user installed and their online updates. Like
// OrcaSlicer, Zplane uses whichever copy of a vendor is newer. Nothing is read until a preset
// is asked for, and then only the vendors that can hold it: the one its name points to, the
// filament library, and every vendor only when the name says nothing about where it lives.
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { OrcaConfig } from '@zplane/bridge'
import { isVendorIndex, readJsonVendor } from './json.ts'
import { opcVersion, parseOpc } from './opc.ts'
import { PresetFormatError } from './reader.ts'
import { libraryVendor, type PresetEntry, type PresetType, type VendorArchive } from './types.ts'

export interface VendorFile {
  vendor: string
  version: string
  path: string
  format: 'opc' | 'json'
  /** The folder holding `<vendor>.json` and `<vendor>/`, for the JSON layout. */
  root: string
}

export interface Found {
  archive: VendorArchive
  entry: PresetEntry
}

/** Raised when a preset's parent cannot be found in its own vendor or the filament library. */
export class MissingParentError extends Error {
  override name = 'MissingParentError'
}

/** "2.3.2.90" and "02.04.00.09" both compare as lists of numbers. */
export function compareVersions(a: string, b: string) {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}

const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Vendors a preset name points to: the one it starts with, and the one after its "@", as in
 * "Creality K1 (0.4 nozzle)" and "Generic PLA @Creality". "@System" is the filament library. */
export function vendorHints(name: string, vendors: Iterable<string>) {
  const whole = normalize(name)
  const at = name.lastIndexOf('@')
  const after = at >= 0 ? normalize(name.slice(at + 1)) : ''
  const hints: string[] = []
  if (after.startsWith('system')) hints.push(libraryVendor)
  for (const vendor of vendors) {
    const v = normalize(vendor)
    if (v && (whole.startsWith(v) || (after && after.startsWith(v))) && !hints.includes(vendor))
      hints.push(vendor)
  }
  return hints
}

const byName = new WeakMap<VendorArchive, Map<string, PresetEntry>>()

/** The entry of `type` named `name` in `archive`, through an index built on first use. */
export function entryNamed(archive: VendorArchive, type: PresetType, name: string) {
  let index = byName.get(archive)
  if (!index) {
    index = new Map()
    // The first of two entries with the same name wins, as it does in OrcaSlicer's lists.
    for (const entry of archive.entries) {
      const key = `${entry.type}\n${entry.name}`
      if (!index.has(key)) index.set(key, entry)
    }
    byName.set(archive, index)
  }
  return index.get(`${type}\n${name}`)
}

// Parsed archives stay in memory for the life of the app, keyed by file and replaced when the
// file changes. Each holds its file's bytes and an index: about 2 MB for the largest vendor.
const archives = new Map<string, { stamp: string; archive: Promise<VendorArchive> }>()

async function stampOf(file: VendorFile) {
  const info = await stat(file.path)
  return `${info.size}:${info.mtimeMs}`
}

async function load(file: VendorFile): Promise<VendorArchive> {
  const stamp = await stampOf(file)
  const cached = archives.get(file.path)
  if (cached?.stamp === stamp) return cached.archive
  const archive =
    file.format === 'opc'
      ? readFile(file.path).then((bytes) => parseOpc(bytes, file.path, file.vendor))
      : readJsonVendor(file.root, file.vendor)
  archives.set(file.path, { stamp, archive })
  // A failed read is not kept, so a repaired file is read again next time.
  archive.catch(() => {
    if (archives.get(file.path)?.archive === archive) archives.delete(file.path)
  })
  return archive
}

async function readHead(path: string, bytes: number) {
  const handle = await open(path, 'r')
  try {
    const buffer = new Uint8Array(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** The vendors in one folder. A vendor shipped both ways is read from its archive. */
async function vendorsIn(folder: string): Promise<VendorFile[]> {
  let names: string[]
  try {
    names = await readdir(folder)
  } catch {
    return []
  }
  const out: VendorFile[] = []
  const archived = new Set<string>()
  for (const name of names) {
    if (!name.endsWith('.opc')) continue
    const path = join(folder, name)
    try {
      const head = opcVersion(await readHead(path, 4096))
      const vendor = basename(name, '.opc')
      archived.add(vendor)
      // An archive whose header this reader does not know is still listed, so that asking for
      // its presets reports the format instead of saying the vendor is not installed.
      out.push({ vendor, version: head?.version ?? '', path, format: 'opc', root: folder })
    } catch {
      // Unreadable: leave it out.
    }
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const vendor = basename(name, '.json')
    if (archived.has(vendor) || !names.includes(vendor)) continue
    const path = join(folder, name)
    try {
      const info = await stat(path)
      if (info.size > 16 << 20) continue
      const index: unknown = JSON.parse(await readFile(path, 'utf8'))
      if (!isVendorIndex(index)) continue
      const version =
        typeof (index as { version?: unknown }).version === 'string'
          ? (index as { version: string }).version
          : ''
      out.push({ vendor, version, path, format: 'json', root: folder })
    } catch {
      // Not a vendor index, or damaged: leave it out.
    }
  }
  return out
}

export class PresetLibrary {
  private files?: { stamp: string; vendors: Promise<Map<string, VendorFile[]>> }
  /** Where each selectable preset lives, once every vendor has been read. */
  private index?: Map<string, string>
  private readonly flattened = new WeakMap<VendorArchive, Map<string, OrcaConfig>>()
  /** Vendors that are installed but could not be read the last time they were asked for. */
  readonly unreadable = new Map<string, PresetFormatError>()

  /** `folders` in order of preference when two hold the same version of a vendor. */
  constructor(private readonly folders: readonly string[]) {}

  /** Every vendor, with its copies newest first. Read again when a folder changes, so a vendor
   * installed or updated while Zplane runs is noticed. */
  async vendorFiles() {
    const stamps = await Promise.all(
      this.folders.map((folder) =>
        stat(folder).then(
          (info) => `${info.mtimeMs}`,
          () => '-',
        ),
      ),
    )
    const stamp = stamps.join('\n')
    if (this.files?.stamp !== stamp) {
      this.index = undefined
      this.files = { stamp, vendors: this.listVendors() }
    }
    return this.files.vendors
  }

  private async listVendors() {
    const byVendor = new Map<string, VendorFile[]>()
    for (const folder of this.folders) {
      for (const file of await vendorsIn(folder)) {
        const list = byVendor.get(file.vendor) ?? []
        list.push(file)
        byVendor.set(file.vendor, list)
      }
    }
    // Newest first; the sort is stable, so equal versions keep the order of `folders`.
    for (const list of byVendor.values()) list.sort((a, b) => compareVersions(b.version, a.version))
    return byVendor
  }

  /** One vendor's presets, from the newest copy that can be read. Undefined when the vendor
   * is not installed. Throws PresetFormatError when no copy can be read. */
  async vendor(name: string): Promise<VendorArchive | undefined> {
    const copies = (await this.vendorFiles()).get(name)
    if (!copies?.length) return undefined
    let problem: unknown
    for (const file of copies) {
      try {
        const archive = await load(file)
        this.unreadable.delete(name)
        return archive
      } catch (error) {
        problem ??= error
      }
    }
    const error =
      problem instanceof PresetFormatError
        ? problem
        : new PresetFormatError(`The presets of ${name} cannot be read: ${(problem as Error)?.message}`)
    this.unreadable.set(name, error)
    throw error
  }

  /** The vendor, or undefined when it is missing or cannot be read. */
  private async tryVendor(name: string) {
    try {
      return await this.vendor(name)
    } catch {
      return undefined
    }
  }

  /** A preset OrcaSlicer offers, by name, looked for in `hints` first, then in the vendors the
   * name points to, then everywhere. A preset renamed since the name was saved is found by its
   * old name, as OrcaSlicer finds it. */
  async find(type: PresetType, name: string, hints: readonly string[] = []): Promise<Found | undefined> {
    const files = await this.vendorFiles()
    const indexed = this.index?.get(`${type}\n${name}`)
    const first = [...hints, ...(indexed ? [indexed] : []), ...vendorHints(name, files.keys())]
    const tried = new Set<string>()
    for (const vendor of first) {
      if (tried.has(vendor) || !files.has(vendor)) continue
      tried.add(vendor)
      const found = await this.findIn(vendor, type, name)
      if (found) return found
    }
    if (this.index) return undefined
    // The name says nothing useful: read every vendor once and remember where each preset is.
    const index = new Map<string, string>()
    let found: Found | undefined
    for (const vendor of files.keys()) {
      const archive = await this.tryVendor(vendor)
      if (!archive) continue
      for (const entry of archive.entries) {
        if (entry.instantiation === 'false') continue
        const key = `${entry.type}\n${entry.name}`
        if (!index.has(key)) index.set(key, vendor)
        if (!found && !tried.has(vendor) && entry.type === type && entry.name === name)
          found = { archive, entry }
      }
    }
    this.index = index
    if (found) return found
    for (const vendor of files.keys()) {
      if (tried.has(vendor)) continue
      const archive = await this.tryVendor(vendor)
      const entry = archive?.entries.find(
        (e) => e.type === type && e.instantiation !== 'false' && e.renamedFrom.includes(name),
      )
      if (archive && entry) return { archive, entry }
    }
    return undefined
  }

  private async findIn(vendor: string, type: PresetType, name: string): Promise<Found | undefined> {
    const archive = await this.tryVendor(vendor)
    if (!archive) return undefined
    const offered = (e: PresetEntry | undefined) => e && e.type === type && e.instantiation !== 'false'
    const named = entryNamed(archive, type, name)
    const entry = offered(named)
      ? named
      : archive.entries.find((e) => offered(e) && e.renamedFrom.includes(name))
    return entry && { archive, entry }
  }

  /** A parent or include of a preset in `archive`: from the same vendor, else the filament
   * library, as PresetBundle::resolve_vendor_preset looks them up. */
  private async related(archive: VendorArchive, type: PresetType, name: string): Promise<Found> {
    const own = entryNamed(archive, type, name)
    if (own) return { archive, entry: own }
    if (archive.vendor !== libraryVendor) {
      const library = await this.tryVendor(libraryVendor)
      const entry = library && entryNamed(library, type, name)
      if (library && entry) return { archive: library, entry }
    }
    throw new MissingParentError(`${archive.vendor} has no ${type} preset named “${name}”`)
  }

  /** The preset's settings with every parent and include applied: the parent's first, then each
   * include in order, then its own. With `keys`, only those settings are worked out. */
  async flatten({ archive, entry }: Found, keys?: ReadonlySet<string>): Promise<OrcaConfig> {
    if (keys) return this.resolve(archive, entry, keys, new Set())
    let cache = this.flattened.get(archive)
    if (!cache) this.flattened.set(archive, (cache = new Map()))
    const cacheKey = `${entry.type}\n${entry.name}`
    let config = cache.get(cacheKey)
    if (!config) {
      config = await this.resolve(archive, entry, undefined, new Set())
      // A handful of presets are flattened per request; keep the last few of each vendor.
      if (cache.size >= 16) cache.delete(cache.keys().next().value!)
      cache.set(cacheKey, config)
    }
    return { ...config }
  }

  private async resolve(
    archive: VendorArchive,
    entry: PresetEntry,
    keys: ReadonlySet<string> | undefined,
    seen: Set<string>,
  ): Promise<OrcaConfig> {
    const id = `${archive.vendor}\n${entry.type}\n${entry.name}`
    if (seen.has(id) || seen.size > 32) throw new PresetFormatError(`“${entry.name}” inherits from itself`)
    seen.add(id)
    let config: OrcaConfig = {}
    if (entry.inherits) {
      const parent = await this.related(archive, entry.type, entry.inherits)
      config = await this.resolve(parent.archive, parent.entry, keys, seen)
    }
    for (const name of entry.includes) {
      const include = await this.related(archive, entry.type, name)
      Object.assign(config, await this.resolve(include.archive, include.entry, keys, new Set(seen)))
    }
    return Object.assign(config, archive.settings(entry, keys))
  }
}
