// A job arrives from the page over IPC, so nothing about it is trusted: every field is checked
// here before anything touches the disk. Settings become JSON files and never reach a command
// line, so their keys and values only need to be what OrcaSlicer reads.
import { fail, ok, type Failure, type OrcaConfig, type OrcaFailureCode, type Result } from '@zplane/bridge'
import { partFileNames } from './names.ts'
import { inspectStl, type StlInfo } from './stl.ts'

export type Slot = 'machine' | 'process' | 'filament'
export const slots: readonly Slot[] = ['machine', 'process', 'filament']

/** How each settings file is called when talking to the user. */
export const slotLabel: Record<Slot, string> = {
  machine: 'printer settings',
  process: 'process settings',
  filament: 'filament settings',
}

export interface ValidPart {
  name: string
  /** File name in the job folder, which OrcaSlicer also uses as the object's name. */
  file: string
  bytes: Uint8Array
  info: StlInfo
}

export interface ValidJob {
  id: string
  parts: ValidPart[]
  machine: OrcaConfig
  process: OrcaConfig
  filament: OrcaConfig
  layers?: number
  triangles: number
}

export const limits = {
  idLength: 256,
  parts: 1000,
  /** OrcaSlicer needed 0.7 GB of memory for 0.8 million triangles, and 6.8 GB with tree
   * supports at 0.06 mm. Ten million is far past anything a printer needs. */
  triangles: 10_000_000,
  keys: 4000,
  keyLength: 128,
  valueLength: 1 << 20,
  listLength: 1024,
  settingsBytes: 16 << 20,
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v)

/** The bytes of an ArrayBuffer or typed array, which is what an STL can arrive as. */
function bytesOf(value: unknown): Uint8Array | undefined {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (Object.prototype.toString.call(value) === '[object ArrayBuffer]')
    return new Uint8Array(value as ArrayBuffer)
  return undefined
}

const keyPattern = /^[A-Za-z0-9_]+$/

function checkSettings(slot: Slot, value: unknown): Result<OrcaConfig, Failure<OrcaFailureCode>> {
  const label = slotLabel[slot]
  const broken = (why: string) =>
    fail('settings', `Zplane couldn’t prepare the ${label} for OrcaSlicer: ${why}.`)
  if (!isRecord(value)) return broken('they are missing')
  const entries = Object.entries(value)
  if (entries.length > limits.keys) return broken('there are too many of them')
  const out: OrcaConfig = {}
  let bytes = 0
  for (const [key, v] of entries) {
    if (key.length > limits.keyLength || !keyPattern.test(key) || key === '__proto__') {
      return broken(`“${key.slice(0, 40)}” is not a setting name`)
    }
    if (typeof v === 'string') {
      if (v.length > limits.valueLength) return broken(`“${key}” is too long`)
      bytes += v.length
      out[key] = v
    } else if (Array.isArray(v)) {
      if (v.length > limits.listLength) return broken(`“${key}” has too many values`)
      if (!v.every((x) => typeof x === 'string' && x.length <= limits.valueLength)) {
        return broken(`“${key}” must be a list of text values`)
      }
      bytes += v.reduce((sum: number, x: string) => sum + x.length, 0)
      out[key] = [...(v as string[])]
    } else {
      // OrcaSlicer silently ignores a number or a true/false in its JSON files, so refuse it here.
      return broken(`“${key}” must be text or a list of text values`)
    }
    if (bytes > limits.settingsBytes) return broken('they are too large')
  }
  // OrcaSlicer would try to look the parent up by file and fail: the settings must be complete.
  if (typeof out.inherits === 'string' && out.inherits)
    return broken('they name a parent preset instead of being complete')
  return ok(out)
}

export function validateJob(input: unknown): Result<ValidJob, Failure<OrcaFailureCode>> {
  if (!isRecord(input)) return fail('failed', 'Zplane sent OrcaSlicer an empty job.')
  const { id, parts, layers } = input
  if (typeof id !== 'string' || !id || id.length > limits.idLength)
    return fail('failed', 'Zplane sent a job without a valid id.')
  if (!Array.isArray(parts) || parts.length === 0)
    return fail('empty', 'There is nothing on the plate to slice.')
  if (parts.length > limits.parts) {
    return fail(
      'failed',
      `There are too many parts on the plate (${parts.length}). OrcaSlicer can take up to ${limits.parts}.`,
    )
  }

  const names = parts.map((p: unknown) => (isRecord(p) && typeof p.name === 'string' ? p.name : ''))
  const files = partFileNames(names)
  const valid: ValidPart[] = []
  let triangles = 0
  for (let i = 0; i < parts.length; i++) {
    const part: unknown = parts[i]
    const label = names[i] ? `“${names[i].slice(0, 80)}”` : `Part ${i + 1}`
    const bytes = isRecord(part) ? bytesOf(part.stl) : undefined
    if (!bytes) return fail('failed', `Zplane sent ${label} without its model.`)
    const check = inspectStl(bytes)
    if (!check.ok) {
      if (check.problem === 'empty') return fail('empty', `${label} has no surface to print.`)
      if (check.problem === 'coordinates')
        return fail('failed', `${label} has corners at impossible positions.`)
      return fail('failed', `${label} isn’t a valid binary STL model.`)
    }
    triangles += check.info.triangles
    if (triangles > limits.triangles) {
      return fail(
        'failed',
        `The plate has more than ${limits.triangles / 1e6} million triangles, which is too much to slice. Simplify the models first.`,
      )
    }
    valid.push({ name: names[i], file: files[i], bytes, info: check.info })
  }

  const settings: Partial<Record<Slot, OrcaConfig>> = {}
  for (const slot of slots) {
    const checked = checkSettings(slot, input[slot])
    if (!checked.ok) return checked
    settings[slot] = checked.value
  }

  const hint =
    typeof layers === 'number' && Number.isFinite(layers) && layers >= 1 && layers <= 1e6
      ? Math.round(layers)
      : undefined
  return ok({
    id,
    parts: valid,
    machine: settings.machine!,
    process: settings.process!,
    filament: settings.filament!,
    ...(hint && { layers: hint }),
    triangles,
  })
}
