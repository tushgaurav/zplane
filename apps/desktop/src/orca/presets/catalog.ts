// Answers the page's questions about the installed OrcaSlicer's presets: which presets to build
// a job on (resolveBase) and which ones go with a printer (choices).
//
// Compatibility follows OrcaSlicer (Preset.cpp, is_compatible_with_printer): a preset that lists
// printers in "compatible_printers" goes with those printers, and with a user's printer built on
// one of them; a preset with no list goes with the printers its "compatible_printers_condition"
// accepts, or with every printer when it has no condition. A condition that cannot be evaluated
// counts as compatible, as it does in OrcaSlicer. A filament of the filament library that goes
// with every printer stands aside for a printer that has its own filament of the same name.
//
// The lists offered to the user are narrower than what OrcaSlicer accepts, because the library's
// hundreds of filaments go with every printer: a system preset is offered when it names the
// printer, when its condition picks the printer out, or, for filaments, when the vendor suggests
// it for that printer model. The user's own presets are offered whenever they are compatible.
import type {
  OrcaBase,
  OrcaBaseRequest,
  OrcaChoice,
  OrcaChoices,
  OrcaConfig,
  OrcaPreset,
} from '@zplane/bridge'
import { ConditionError, evaluateCondition } from './condition.ts'
import { metadataKeys } from './json.ts'
import { MissingParentError, vendorHints, type Found, type PresetLibrary } from './library.ts'
import { PresetFormatError } from './reader.ts'
import {
  libraryVendor,
  isSelectable,
  type PresetEntry,
  type PresetType,
  type VendorArchive,
} from './types.ts'
import { readUserPresets, type UserPreset } from './user.ts'

export interface Catalog {
  library: PresetLibrary
  /** OrcaSlicer's data folder, for the user's own presets. Only ever read. */
  dataDir?: string
}

interface Printer {
  name: string
  source: 'system' | 'user'
  /** For a user's printer, the system printer it builds on. */
  parent?: string
  config: OrcaConfig
  vendor?: string
  defaultMaterials: readonly string[]
}

interface Compat {
  list: readonly string[]
  condition: string
  layerHeight: number
  alias: string
}

const compatKeys = new Set(['compatible_printers', 'compatible_printers_condition', 'layer_height', 'alias'])
const compatCache = new WeakMap<PresetEntry, Compat>()

const listOf = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value : value ? value.split(';') : []).map((s) => s.trim()).filter(Boolean)
const textOf = (value: string | string[] | undefined) =>
  Array.isArray(value) ? (value[0] ?? '') : (value ?? '')

/** Everything but the keys a preset carries about itself, which OrcaSlicer would trip over in a
 * settings file: "inherits" in particular makes it look the parent up and fail. A filament keeps
 * its "filament_id", which OrcaSlicer reads from the file. */
export function cleanConfig(config: OrcaConfig, type: PresetType, filamentId?: string): OrcaConfig {
  const out: OrcaConfig = {}
  for (const [key, value] of Object.entries(config)) if (!metadataKeys.has(key)) out[key] = value
  if (type === 'filament' && filamentId) out.filament_id = filamentId
  return out
}

/** The layer height of a process preset. A preset that never sets it uses OrcaSlicer's 0.2 mm. */
export function layerHeightOf(config: OrcaConfig, name: string) {
  const value = parseFloat(textOf(config.layer_height))
  if (Number.isFinite(value) && value > 0) return value
  const named = /^(\d+(?:\.\d+)?)\s*mm/i.exec(name)
  return named ? parseFloat(named[1]) : 0.2
}

/** OrcaSlicer's "alias" of a preset: its name without the "@…" part, unless it states one. */
const aliasOf = (name: string, config: OrcaConfig) => textOf(config.alias) || name.split('@')[0]

function compatible(c: Pick<Compat, 'list' | 'condition'>, printer: Printer) {
  if (!c.list.length) {
    if (!c.condition) return true
    try {
      const extruders = Array.isArray(printer.config.nozzle_diameter)
        ? printer.config.nozzle_diameter.length
        : 1
      return evaluateCondition(c.condition, printer.config, {
        printer_preset: printer.name,
        num_extruders: extruders,
      })
    } catch (error) {
      if (error instanceof ConditionError) return true
      throw error
    }
  }
  return c.list.includes(printer.name) || (!!printer.parent && c.list.includes(printer.parent))
}

/** Made for this printer, rather than merely usable with it: see the comment at the top. */
function madeFor(c: Compat, printer: Printer, name: string, type: PresetType) {
  if (!compatible(c, printer)) return false
  if (c.list.length || c.condition) return true
  return type === 'filament' && printer.defaultMaterials.includes(name)
}

export class PresetCatalog {
  constructor(private readonly catalog: Catalog) {}

  private get library() {
    return this.catalog.library
  }

  private async users(): Promise<UserPreset[]> {
    if (!this.catalog.dataDir) return []
    try {
      return await readUserPresets(this.catalog.dataDir)
    } catch {
      return []
    }
  }

  private async compat({ archive, entry }: Found): Promise<Compat> {
    const cached = compatCache.get(entry)
    if (cached) return cached
    const config = await this.library.flatten({ archive, entry }, compatKeys)
    const c: Compat = {
      list: listOf(config.compatible_printers),
      condition: textOf(config.compatible_printers_condition).trim(),
      layerHeight: layerHeightOf(config, entry.name),
      alias: aliasOf(entry.name, config),
    }
    compatCache.set(entry, c)
    return c
  }

  /** A user preset with its parent applied, or undefined when the parent is not installed:
   * OrcaSlicer leaves such a preset out, and so does Zplane. */
  private async flattenUser(
    user: UserPreset,
    hints: readonly string[] = [],
  ): Promise<OrcaConfig | undefined> {
    if (!user.inherits) return { ...user.own }
    try {
      const parent = await this.library.find(user.type, user.inherits, hints)
      if (!parent) return undefined
      return { ...(await this.library.flatten(parent)), ...user.own }
    } catch (error) {
      if (error instanceof MissingParentError || error instanceof PresetFormatError) return undefined
      throw error
    }
  }

  private async printer(names: readonly string[]): Promise<Printer | undefined> {
    const users = await this.users()
    for (const name of names) {
      if (typeof name !== 'string' || !name) continue
      const found = await this.findSystem('machine', name)
      if (found) {
        const config = await this.library.flatten(found)
        const model = textOf(config.printer_model)
        return {
          name: found.entry.name,
          source: 'system',
          config,
          vendor: found.archive.vendor,
          defaultMaterials:
            found.archive.models.find((m) => m.name === model || m.id === model)?.defaultMaterials ?? [],
        }
      }
      const user = users.find((u) => u.type === 'machine' && u.name === name)
      if (user) {
        const config = await this.flattenUser(user)
        if (!config) continue
        const parent = user.inherits ? await this.findSystem('machine', user.inherits) : undefined
        const model = textOf(config.printer_model)
        return {
          name: user.name,
          source: 'user',
          parent: parent?.entry.name ?? (user.inherits || undefined),
          config,
          vendor: parent?.archive.vendor,
          defaultMaterials:
            parent?.archive.models.find((m) => m.name === model || m.id === model)?.defaultMaterials ?? [],
        }
      }
    }
    return undefined
  }

  /** A system preset by name, or undefined when it is not installed or cannot be read. */
  private async findSystem(type: PresetType, name: string, hints: readonly string[] = []) {
    try {
      const found = await this.library.find(type, name, hints)
      // OrcaSlicer only installs printers its vendor lists among its models.
      if (found && type === 'machine' && found.archive.models.length) {
        const model = textOf((await this.library.flatten(found, new Set(['printer_model']))).printer_model)
        if (model && !found.archive.models.some((m) => m.name === model || m.id === model)) return undefined
      }
      return found
    } catch (error) {
      if (error instanceof MissingParentError || error instanceof PresetFormatError) return undefined
      throw error
    }
  }

  /** A preset by name, the vendor's or the user's, flattened and ready for a settings file. */
  private async preset(
    type: PresetType,
    name: string,
    hints: readonly string[],
  ): Promise<OrcaPreset | undefined> {
    const found = await this.findSystem(type, name, hints)
    if (found) {
      try {
        const config = await this.library.flatten(found)
        return {
          name: found.entry.name,
          source: 'system',
          config: cleanConfig(config, type, found.entry.filamentId),
        }
      } catch (error) {
        if (!(error instanceof MissingParentError || error instanceof PresetFormatError)) throw error
      }
    }
    const user = (await this.users()).find((u) => u.type === type && u.name === name)
    const config = user && (await this.flattenUser(user, hints))
    return config && user ? { name: user.name, source: 'user', config: cleanConfig(config, type) } : undefined
  }

  /** The system presets of `type` in the printer's vendor (and the filament library, for
   * filaments) that are made for it, with what decides their order. */
  private async systemFor(printer: Printer, type: 'process' | 'filament') {
    const archives: VendorArchive[] = []
    for (const vendor of [printer.vendor, type === 'filament' ? libraryVendor : undefined]) {
      if (!vendor) continue
      try {
        const archive = await this.library.vendor(vendor)
        if (archive && !archives.includes(archive)) archives.push(archive)
      } catch {
        // A vendor that cannot be read offers nothing.
      }
    }
    const all: { entry: PresetEntry; archive: VendorArchive; compat: Compat }[] = []
    for (const archive of archives) {
      for (const entry of archive.entries) {
        if (entry.type !== type || !isSelectable(entry)) continue
        try {
          all.push({ entry, archive, compat: await this.compat({ archive, entry }) })
        } catch {
          // A preset whose parents cannot be found is not offered.
        }
      }
    }
    // A library filament for every printer stands aside when a filament of the same name
    // names this printer (PresetCollection::update_library_profile_excluded_from).
    const shadowed = new Set(
      all
        .filter(({ compat }) => compat.list.length && compatible(compat, printer))
        .map(({ compat }) => compat.alias),
    )
    return all.filter(
      ({ entry, archive, compat }) =>
        madeFor(compat, printer, entry.name, type) &&
        !(archive.vendor === libraryVendor && !compat.list.length && shadowed.has(compat.alias)),
    )
  }

  /** The user's presets of `type` that go with the printer, flattened. */
  private async userFor(printer: Printer, type: 'process' | 'filament') {
    const out: { preset: UserPreset; config: OrcaConfig }[] = []
    const hints = printer.vendor ? [printer.vendor, libraryVendor] : [libraryVendor]
    for (const preset of await this.users()) {
      if (preset.type !== type) continue
      const config = await this.flattenUser(preset, hints)
      if (!config) continue
      const c = {
        list: listOf(config.compatible_printers),
        condition: textOf(config.compatible_printers_condition).trim(),
      }
      if (compatible(c, printer)) out.push({ preset, config })
    }
    return out.sort((a, b) => a.preset.name.localeCompare(b.preset.name))
  }

  /** Why presets with these names may be missing: the vendors that should hold them are
   * installed but could not be read. Undefined when nothing stands in the way. */
  private async problemFor(names: readonly string[], also: readonly (string | undefined)[] = []) {
    if (!this.library.unreadable.size) return undefined
    const vendors = [...(await this.library.vendorFiles()).keys()]
    const hinted = new Set<string>(also.filter((v): v is string => !!v))
    for (const name of names) for (const vendor of vendorHints(name, vendors)) hinted.add(vendor)
    // A name that points nowhere could be in any vendor.
    const blocked = [...this.library.unreadable.keys()].filter((v) => !hinted.size || hinted.has(v))
    if (!blocked.length) return undefined
    const unsupported = blocked.some((v) =>
      /not supported|unknown option/.test(this.library.unreadable.get(v)!.message),
    )
    const list = blocked.join(', ')
    return unsupported
      ? `Zplane couldn’t read OrcaSlicer’s presets for ${list}: unsupported preset format. Updating Zplane may fix this.`
      : `Zplane couldn’t read OrcaSlicer’s presets for ${list}: the files are damaged. Reinstalling OrcaSlicer may fix this.`
  }

  async resolveBase(request: OrcaBaseRequest): Promise<OrcaBase> {
    const base: OrcaBase = {}
    const printer = await this.printer(request.machine)
    const hints = printer?.vendor ? [printer.vendor, libraryVendor] : [libraryVendor]
    if (printer) {
      base.machine = {
        name: printer.name,
        source: printer.source,
        config: cleanConfig(printer.config, 'machine'),
      }
      if (request.process) base.process = await this.preset('process', request.process, hints)
      else base.process = await this.processByHeight(printer, request.layerHeight)
    } else if (request.process) {
      base.process = await this.preset('process', request.process, hints)
    }
    for (const name of request.filament) {
      if (typeof name !== 'string' || !name) continue
      base.filament = await this.preset('filament', name, hints)
      if (base.filament) break
    }
    for (const key of ['machine', 'process', 'filament'] as const) if (!base[key]) delete base[key]
    const vendor = printer?.vendor
    const problem =
      (!base.machine && (await this.problemFor(request.machine))) ||
      (!base.process && (await this.problemFor(request.process ? [request.process] : [], [vendor]))) ||
      (!base.filament && (await this.problemFor(request.filament, [vendor, libraryVendor])))
    if (problem) base.problem = problem
    return base
  }

  /** The vendor's process for the printer closest to `height`, preferring the printer's default
   * process and then one named Standard among presets of the same height. */
  private async processByHeight(printer: Printer, height: number): Promise<OrcaPreset | undefined> {
    const candidates = await this.systemFor(printer, 'process')
    if (!candidates.length) return undefined
    const preferred = textOf(printer.config.default_print_profile)
    const target = Number.isFinite(height) && height > 0 ? height : undefined
    const score = (c: (typeof candidates)[number]) => [
      target === undefined ? 0 : Math.round(Math.abs(c.compat.layerHeight - target) * 1e6),
      c.entry.name === preferred ? 0 : 1,
      /standard/i.test(c.entry.name) ? 0 : 1,
    ]
    const best = candidates
      .map((c) => ({ c, s: score(c) }))
      .sort(
        (a, b) =>
          a.s[0] - b.s[0] ||
          a.s[1] - b.s[1] ||
          a.s[2] - b.s[2] ||
          a.c.entry.name.localeCompare(b.c.entry.name),
      )[0].c
    const config = await this.library.flatten(best)
    return { name: best.entry.name, source: 'system', config: cleanConfig(config, 'process') }
  }

  async choices(machine: readonly string[]): Promise<OrcaChoices> {
    const printer = await this.printer(machine)
    if (!printer) {
      const problem = await this.problemFor(machine)
      return { process: [], filament: [], ...(problem && { problem }) }
    }
    const [userProcess, systemProcess, userFilament, systemFilament] = await Promise.all([
      this.userFor(printer, 'process'),
      this.systemFor(printer, 'process'),
      this.userFor(printer, 'filament'),
      this.systemFor(printer, 'filament'),
    ])
    const user = (name: string): OrcaChoice => ({ name, source: 'user' })
    const system = (name: string): OrcaChoice => ({ name, source: 'system' })
    const problem = await this.problemFor([], [printer.vendor, libraryVendor])
    return {
      ...(problem && { problem }),
      machine: { name: printer.name, source: printer.source },
      process: [
        ...userProcess.map(({ preset, config }) => ({
          ...user(preset.name),
          layerHeight: layerHeightOf(config, preset.name),
        })),
        ...systemProcess
          .sort(
            (a, b) => a.compat.layerHeight - b.compat.layerHeight || a.entry.name.localeCompare(b.entry.name),
          )
          .map(({ entry, compat }) => ({ ...system(entry.name), layerHeight: compat.layerHeight })),
      ],
      filament: [
        ...userFilament.map(({ preset }) => user(preset.name)),
        ...systemFilament
          .sort((a, b) => a.entry.name.localeCompare(b.entry.name))
          .map(({ entry }) => system(entry.name)),
      ],
    }
  }
}
