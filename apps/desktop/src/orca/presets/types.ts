import type { OrcaConfig } from '@zplane/bridge'

export type PresetType = 'machine' | 'process' | 'filament'
export const presetTypes: readonly PresetType[] = ['machine', 'process', 'filament']

/** One preset as a vendor ships it: its own settings plus where the rest come from. */
export interface PresetEntry {
  type: PresetType
  name: string
  /** The parent preset, looked up in the same vendor first and then in the filament library. */
  inherits: string
  /** Presets whose settings are applied after the parent's and before this one's own. */
  includes: readonly string[]
  /** "true" for presets OrcaSlicer offers in its lists, "false" for the bases they build on. */
  instantiation: string
  filamentId: string
  /** Earlier names of this preset. A user's preset may still name its parent by one of them. */
  renamedFrom: readonly string[]
}

export interface PrinterModelInfo {
  id: string
  name: string
  /** Filament presets the vendor suggests for this printer. */
  defaultMaterials: readonly string[]
}

/** The presets of one vendor, read from an .opc archive or a folder of JSON files. */
export interface VendorArchive {
  /** The file's base name, such as "Creality". Parents are looked up by it. */
  vendor: string
  version: string
  path: string
  models: readonly PrinterModelInfo[]
  entries: readonly PresetEntry[]
  /** An entry's own settings, nothing inherited. With `keys`, only those keys are decoded. */
  settings(entry: PresetEntry, keys?: ReadonlySet<string>): OrcaConfig
}

/** The vendor whose presets every other vendor's filaments may build on. */
export const libraryVendor = 'OrcaFilamentLibrary'

export const isSelectable = (entry: PresetEntry) => entry.instantiation === 'true'
