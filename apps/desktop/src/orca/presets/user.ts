// The user's own presets, read from OrcaSlicer's data folder without ever writing to it.
//
//   <data>/OrcaSlicer.conf                         JSON, sometimes followed by "# MD5 checksum <hex>"
//   <data>/user/<folder>/{machine,process,filament}/<name>.json
//
// <folder> is "preset_folder" under "app" in OrcaSlicer.conf (the user's cloud id when signed
// in) or "default". Each preset is a diff: "inherits" names a system preset, and the file holds
// only what the user changed. It usually has no "type"; the folder gives it.
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrcaConfig } from '@zplane/bridge'
import { settingsOf } from './json.ts'
import { presetTypes, type PresetType } from './types.ts'

export interface UserPreset {
  type: PresetType
  name: string
  /** The system preset it builds on, or empty for a preset that stands alone. */
  inherits: string
  path: string
  own: OrcaConfig
}

const maxFileBytes = 4 << 20
const cache = new Map<string, { stamp: string; preset: UserPreset | undefined }>()

/** OrcaSlicer writes the checksum line after the JSON and accepts the file without it
 * (AppConfig.cpp, split_json_config_checksum), so parse up to the last closing brace. */
export function parseAppConfig(text: string): unknown {
  const end = text.lastIndexOf('}')
  if (end < 0) return undefined
  try {
    return JSON.parse(text.slice(0, end + 1))
  } catch {
    return undefined
  }
}

/** The folder under user/ that OrcaSlicer reads presets from. */
export async function presetFolder(dataDir: string) {
  try {
    const conf = parseAppConfig(await readFile(join(dataDir, 'OrcaSlicer.conf'), 'utf8')) as {
      app?: { preset_folder?: unknown }
    }
    const folder = conf?.app?.preset_folder
    // One plain folder name; anything else is not a folder OrcaSlicer would have made.
    if (typeof folder === 'string' && folder && !/[\\/]|^\.\.?$/.test(folder)) return folder
  } catch {
    // No OrcaSlicer.conf yet: OrcaSlicer uses the default folder.
  }
  return 'default'
}

async function readPreset(type: PresetType, path: string, fallbackName: string) {
  const info = await stat(path)
  const stamp = `${info.size}:${info.mtimeMs}`
  const cached = cache.get(path)
  if (cached?.stamp === stamp) return cached.preset
  let preset: UserPreset | undefined
  if (info.isFile() && info.size <= maxFileBytes) {
    try {
      const json: unknown = JSON.parse(await readFile(path, 'utf8'))
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        const record = json as Record<string, unknown>
        preset = {
          type,
          name: typeof record.name === 'string' && record.name ? record.name : fallbackName,
          inherits: typeof record.inherits === 'string' ? record.inherits : '',
          path,
          own: settingsOf(record),
        }
      }
    } catch {
      // Damaged: OrcaSlicer skips it too.
    }
  }
  cache.set(path, { stamp, preset })
  return preset
}

/** Every user preset OrcaSlicer would load, in name order within each type. Files are read again
 * only when they change, so calling this often is cheap. */
export async function readUserPresets(dataDir: string): Promise<UserPreset[]> {
  const folder = join(dataDir, 'user', await presetFolder(dataDir))
  const out: UserPreset[] = []
  for (const type of presetTypes) {
    const dir = join(folder, type)
    let files: string[]
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort()
    } catch {
      continue
    }
    const presets = await Promise.all(
      files.map((f) => readPreset(type, join(dir, f), f.slice(0, -5)).catch(() => undefined)),
    )
    for (const preset of presets) if (preset) out.push(preset)
  }
  return out
}
