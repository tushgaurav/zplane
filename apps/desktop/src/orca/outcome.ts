// Turns what an OrcaSlicer run printed and how it ended into a result the user can act on.
//
// OrcaSlicer exits with its own codes (Utils.hpp, CLI_* at tag v2.5.3), negative numbers that
// the operating system reports modulo 256 on macOS and Linux, and as 32-bit values on Windows.
// Many failures say nothing on stderr: why a part did not fit is only in the log. So the log's
// error and warning lines are collected while it is read, and matched here.
import type { Failure, OrcaConfig, OrcaFailureCode } from '@zplane/bridge'
import { slotLabel, type Slot, type ValidPart } from './job.ts'

export const exitCodes = {
  invalidParams: -2,
  fileNotFound: -3,
  configFile: -5,
  dataFile: -6,
  printerTechnology: -7,
  outOfMemory: -14,
  invalidValues: -18,
  noSuitableObjects: -50,
  validate: -51,
  partlyInside: -52,
  filamentBedType: -61,
  filamentTemperatures: -62,
  collisionSequential: -63,
  collision: -64,
  spiralMode: -65,
  slicing: -100,
  pathConflicts: -101,
  unprintableArea: -102,
} as const

/** OrcaSlicer's return value from the exit status the system reported. */
export function signedExitCode(code: number) {
  // Windows reports the full 32-bit value, the others only its low byte.
  if (code > 255) return code | 0
  return code > 127 ? code - 256 : code
}

// Lines OrcaSlicer prints on a successful run that mean nothing to the user, such as this one
// from tree supports.
const noise = [/Not precalculated Collision requested/i]

const warningLine = /^plate \d+: found NON_CRITICAL slicing warnings: (.*)$/
const criticalWarning = /^plate \d+: found slicing warnings: (.*)$/
const validateWarning = /^got warnings: (.*)$/
const notable =
  /load_from_json: parse|Nothing to be sliced|partly inside|got error when validate|found slicing warnings|exceeds the limit|Loading of a model file failed|No such file|can not find setting file|Param values/i

/** What the log said that matters, collected line by line while it is read. */
export class LogFacts {
  readonly warnings: string[] = []
  readonly notes: string[] = []
  private readonly tail: string[] = []
  /** A warning whose text runs over several lines, until its ", no_check=N" ending. */
  private open?: string[]

  line(line: string) {
    this.tail.push(line)
    if (this.tail.length > 60) this.tail.shift()
    if (this.open) {
      const end = /^(.*), no_check=\d+$/.exec(line)
      this.open.push(end ? end[1] : line)
      if (end || this.open.length > 12) this.closeWarning()
      return
    }
    if (notable.test(line) && this.notes.length < 40) this.notes.push(line)
    let match = warningLine.exec(line) ?? validateWarning.exec(line)
    if (match) {
      this.warnings.push(match[1].trim())
      return
    }
    match = criticalWarning.exec(line)
    if (match) {
      const end = /^(.*), no_check=\d+$/.exec(match[1])
      if (end) this.warnings.push(end[1].trim())
      else this.open = [match[1]]
    }
  }

  private closeWarning() {
    const text = this.open!.join('\n').trim()
    this.open = undefined
    this.warnings.push(text)
    if (this.notes.length < 40) this.notes.push(text)
  }

  end() {
    if (this.open) this.closeWarning()
  }

  get lastLines() {
    return [...this.tail]
  }
}

export interface RunRecord {
  /** Exit status, or null when a signal ended the process. */
  code: number | null
  signal: string | null
  /** Set when the process could not be started at all. */
  spawnError?: NodeJS.ErrnoException
  timedOut?: { seconds: number }
  stderr: string
  stdout: string
  log: LogFacts
}

export interface JobContext {
  parts: readonly ValidPart[]
  /** Settings file path for each slot, to tell which one a message is about. */
  files: Record<Slot, string>
  machine: OrcaConfig
  executable: string
}

/** "sparse_infill_pattern" as OrcaSlicer's window labels it, more or less: "Sparse infill pattern". */
export const settingLabel = (key: string) => {
  const words = key.replace(/_/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Part file names in OrcaSlicer's messages replaced with the names the user gave the parts. */
export function humanize(text: string, parts: readonly ValidPart[]) {
  let out = text
  const byLength = [...parts].sort((a, b) => b.file.length - a.file.length)
  for (const part of byLength)
    out = out.split(part.file).join(`“${part.name || part.file.replace(/\.stl$/, '')}”`)
  // "object “Bracket”" reads better without the word OrcaSlicer puts before the name.
  return out.replace(/\bobject “/g, '“')
}

function slotOf(text: string, files: Record<Slot, string>): Slot | undefined {
  return (Object.keys(files) as Slot[]).find((slot) => text.includes(files[slot]))
}

/** Warnings worth showing, in plain words and each once: slicing warnings from the log, and
 * settings OrcaSlicer replaced (stderr) because it did not recognize the value. */
export function collectWarnings(
  run: Pick<RunRecord, 'stderr' | 'log'>,
  context: Pick<JobContext, 'parts' | 'files'>,
) {
  const out: string[] = []
  const add = (text: string) => {
    const clean = humanize(text, context.parts).trim()
    if (clean && !noise.some((n) => n.test(clean)) && !out.includes(clean)) out.push(clean)
  }
  for (const warning of run.log.warnings) add(warning)
  for (const line of run.stderr.split('\n')) {
    const substituted = /^warning: (.*): value "(.*)" for (\S+) is not valid, using "(.*)" instead$/.exec(
      line.trim(),
    )
    if (!substituted) continue
    const [, file, value, key, used] = substituted
    const slot = slotOf(file, context.files)
    add(
      `OrcaSlicer didn’t recognize “${value}” for “${settingLabel(key)}”${slot ? ` in the ${slotLabel[slot]}` : ''} and used “${used}” instead.`,
    )
  }
  return out
}

const number = (v: string | string[] | undefined) => parseFloat(Array.isArray(v) ? (v[0] ?? '') : (v ?? ''))
const mm = (v: number) => `${Math.round(v * 10) / 10} mm`

/** The bed as the printer settings describe it, as a box. Undefined when they do not say. */
export function bedOf(machine: OrcaConfig) {
  const area = machine.printable_area
  const points = (Array.isArray(area) ? area : (area ?? '').split(','))
    .map((p) => p.split('x').map(Number))
    .filter((p) => p.length === 2 && p.every(Number.isFinite))
  // OrcaSlicer's own defaults when the settings leave them out.
  const corners =
    points.length >= 3
      ? points
      : [
          [0, 0],
          [200, 0],
          [200, 200],
          [0, 200],
        ]
  const height = number(machine.printable_height)
  return {
    minX: Math.min(...corners.map((p) => p[0])),
    maxX: Math.max(...corners.map((p) => p[0])),
    minY: Math.min(...corners.map((p) => p[1])),
    maxY: Math.max(...corners.map((p) => p[1])),
    height: Number.isFinite(height) && height > 0 ? height : 100,
  }
}

/** What is wrong with where the parts are, part by part, in the user's words. */
export function placementProblems(parts: readonly ValidPart[], machine: OrcaConfig) {
  const bed = bedOf(machine)
  const tolerance = 0.01
  const problems: string[] = []
  for (const part of parts) {
    const { min, max } = part.info
    const label = `“${part.name || part.file.replace(/\.stl$/, '')}”`
    const width = max[0] - min[0]
    const depth = max[1] - min[1]
    const tall = max[2] - min[2]
    if (width > bed.maxX - bed.minX + tolerance || depth > bed.maxY - bed.minY + tolerance) {
      problems.push(
        `${label} is ${mm(width)} × ${mm(depth)}, larger than the bed (${mm(bed.maxX - bed.minX)} × ${mm(bed.maxY - bed.minY)}).`,
      )
    } else if (tall > bed.height + tolerance) {
      problems.push(`${label} is ${mm(tall)} tall, and the printer can print up to ${mm(bed.height)}.`)
    } else if (max[0] < bed.minX || min[0] > bed.maxX || max[1] < bed.minY || min[1] > bed.maxY) {
      problems.push(`${label} lies outside the bed. Move it onto the bed.`)
    } else if (
      min[0] < bed.minX - tolerance ||
      max[0] > bed.maxX + tolerance ||
      min[1] < bed.minY - tolerance ||
      max[1] > bed.maxY + tolerance
    ) {
      problems.push(`${label} lies partly outside the bed. Move it fully onto the bed.`)
    }
  }
  return problems
}

function detailOf(run: RunRecord) {
  const parts = [
    run.code !== null
      ? `Exit code ${run.code} (${signedExitCode(run.code)})`
      : run.signal
        ? `Stopped by ${run.signal}`
        : '',
    run.stderr.trim() && `Error output:\n${run.stderr.trim()}`,
    run.log.notes.length ? `From the log:\n${run.log.notes.join('\n')}` : '',
    run.log.lastLines.length ? `End of the log:\n${run.log.lastLines.join('\n')}` : '',
    run.stdout.trim() && `Output:\n${run.stdout.trim().slice(-4000)}`,
  ]
  return parts.filter(Boolean).join('\n\n').slice(0, 32_000)
}

const failure = (code: OrcaFailureCode, message: string, run?: RunRecord): Failure<OrcaFailureCode> => ({
  code,
  message,
  ...(run && { detail: detailOf(run) }),
})

const crashSignals = new Set(['SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGABRT', 'SIGFPE', 'SIGTRAP', 'SIGSYS'])

/** The failure a run that did not succeed stands for. Undefined for a clean exit, whose output
 * the caller checks. */
export function failureOf(run: RunRecord, context: JobContext): Failure<OrcaFailureCode> | undefined {
  if (run.spawnError) {
    const gone = ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(run.spawnError.code ?? '')
    return failure(
      'missing',
      gone
        ? `OrcaSlicer couldn’t be started from “${context.executable}”. It may have been moved or uninstalled: reinstall it, or choose where it is.`
        : `OrcaSlicer couldn’t be started (${run.spawnError.message}).`,
    )
  }
  if (run.timedOut) {
    const { seconds } = run.timedOut
    const after = seconds < 90 ? `${Math.round(seconds)} seconds` : `${Math.round(seconds / 60)} minutes`
    return failure(
      'failed',
      `OrcaSlicer was still slicing after ${after}, so Zplane stopped it. Try a simpler model or larger layers, or slice the plate in OrcaSlicer itself to see where it gets stuck.`,
      run,
    )
  }
  if (run.code === null) {
    if (run.signal === 'SIGKILL') {
      return failure(
        'failed',
        'OrcaSlicer was stopped by the system, most likely because it ran out of memory. Try a simpler model or larger layers.',
        run,
      )
    }
    if (crashSignals.has(run.signal ?? ''))
      return failure('failed', 'OrcaSlicer crashed while slicing this plate.', run)
    return failure('failed', 'OrcaSlicer was stopped before it finished.', run)
  }
  if (run.code === 0) return undefined

  const code = signedExitCode(run.code)
  const stderr = run.stderr.trim()
  const firstError = humanize(
    stderr
      .split('\n')
      .find((l) => l.trim() && !l.startsWith('warning:'))
      ?.trim() ?? '',
    context.parts,
  )
  const notes = run.log.notes.join('\n')

  switch (code) {
    case exitCodes.configFile: {
      const invalid = /parse (.*?) got a .*?reason = Invalid value provided for parameter (\S+): (.*)$/m.exec(
        notes,
      )
      if (invalid) {
        const [, file, key, value] = invalid
        const slot = slotOf(file, context.files)
        return failure(
          'settings',
          `The ${slot ? slotLabel[slot] : 'settings'} have a value OrcaSlicer can’t read: “${value.trim()}” for “${settingLabel(key)}”.`,
          run,
        )
      }
      const slot = slotOf(stderr + notes, context.files)
      return failure('settings', `OrcaSlicer couldn’t load the ${slot ? slotLabel[slot] : 'settings'}.`, run)
    }
    case exitCodes.invalidValues: {
      const bad = stderr
        .split('\n')
        .map((l) => /^(\w+): (.*)$/.exec(l.trim()))
        .filter((m): m is RegExpExecArray => !!m)
        .map(([, key, why]) => `“${settingLabel(key)}”: ${why}`)
      return failure(
        'settings',
        bad.length
          ? `OrcaSlicer doesn’t accept these settings. ${bad.join('; ')}.`
          : 'OrcaSlicer doesn’t accept some of the settings.',
        run,
      )
    }
    case exitCodes.printerTechnology:
      return failure(
        'settings',
        'These printer settings are for a resin printer. OrcaSlicer slices for filament printers only.',
        run,
      )
    case exitCodes.validate:
    case exitCodes.filamentBedType:
    case exitCodes.filamentTemperatures:
    case exitCodes.spiralMode:
      // OrcaSlicer's own explanation, such as "Layer height cannot exceed nozzle diameter."
      return failure('settings', firstError || 'OrcaSlicer found a problem with the settings.', run)
    case exitCodes.collision:
    case exitCodes.collisionSequential:
      return failure('placement', firstError || 'Some parts are too close to each other to print.', run)
    case exitCodes.partlyInside: {
      const named = /Found Object (.*) partly inside/.exec(notes)
      const part = named && context.parts.find((p) => p.file === named[1].trim())
      const label = part ? `“${part.name || part.file}”` : 'A part'
      return failure('placement', `${label} lies partly outside the bed. Move it fully onto the bed.`, run)
    }
    case exitCodes.noSuitableObjects: {
      if (/Nothing to be sliced.*after apply/.test(notes)) {
        return failure('empty', 'Nothing on the plate can be printed with these settings.', run)
      }
      const problems = placementProblems(context.parts, context.machine)
      return failure(
        'placement',
        problems.length
          ? problems.join(' ')
          : 'No part lies fully on the bed and within the printer’s height. Move the parts onto the bed.',
        run,
      )
    }
    case exitCodes.slicing: {
      if (/No layers were detected/i.test(stderr)) {
        return failure(
          'empty',
          'Nothing printable came out: the model is thinner than one layer, or too small to print.',
          run,
        )
      }
      // "The object has empty layers between 5 and 10.2 and can’t be printed.\nObject: gap.stl\n…"
      const warning = run.log.warnings.find((w) => /empty layers between/i.test(w))
      if (warning) {
        const heights = /between (\S+) and (\S+?)\.? and/.exec(warning)
        const file = /^Object: (.*)$/m.exec(warning)?.[1]?.trim()
        const part = context.parts.find((p) => p.file === file)
        const name = part ? `“${part.name || part.file.replace(/\.stl$/, '')}”` : 'A part'
        const where = heights ? ` between ${heights[1]} and ${heights[2]} mm` : ''
        return failure(
          'failed',
          `${name} has nothing to print${where}, so it can’t be printed. It may be too thin there, or the model may be faulty.`,
          run,
        )
      }
      return failure('failed', firstError || 'OrcaSlicer couldn’t slice this plate.', run)
    }
    case exitCodes.dataFile: {
      const part = context.parts.find((p) => stderr.includes(p.file))
      return failure(
        'failed',
        `OrcaSlicer couldn’t read the model${part ? ` “${part.name || part.file}”` : ''}.`,
        run,
      )
    }
    case exitCodes.outOfMemory:
      return failure('failed', 'OrcaSlicer ran out of memory. Try a simpler model or larger layers.', run)
    case exitCodes.invalidParams:
      return failure(
        'failed',
        'This version of OrcaSlicer didn’t accept Zplane’s instructions. Updating OrcaSlicer may fix this.',
        run,
      )
    case exitCodes.fileNotFound:
      return failure('failed', 'OrcaSlicer couldn’t find the files Zplane prepared for it.', run)
    case exitCodes.pathConflicts:
      return failure(
        'placement',
        firstError || 'The paths of some parts collide. Move the parts further apart.',
        run,
      )
    // The parts fit, but something printed around them does not: a skirt is not trimmed to the
    // bed the way a brim is. OrcaSlicer says only "found gcode in unprintable area", in its log.
    case exitCodes.unprintableArea:
      return failure(
        'placement',
        'Part of the print would land outside the bed. A skirt or supports around a part near the edge can do that. Move the parts in from the edge, or turn the skirt off.',
        run,
      )
  }
  // Windows reports a crash as an NTSTATUS error code such as 0xC0000005.
  if (code < -1000) return failure('failed', 'OrcaSlicer crashed while slicing this plate.', run)
  return failure(
    'failed',
    firstError
      ? `OrcaSlicer couldn’t slice this plate: ${firstError}`
      : `OrcaSlicer couldn’t slice this plate (error ${code}).`,
    run,
  )
}

/** Checks a clean exit: OrcaSlicer leaves out a part that lies entirely off the bed and still
 * succeeds, so every part must be among the objects it reports. */
export function missingParts(parts: readonly ValidPart[], objects: readonly string[]) {
  const present = new Set(objects)
  return parts.filter((p) => !present.has(p.file))
}

export function missingPartsFailure(
  missing: readonly ValidPart[],
  context: JobContext,
): Failure<OrcaFailureCode> {
  const problems = placementProblems(missing, context.machine)
  const names = missing.map((p) => `“${p.name || p.file}”`).join(', ')
  return failure(
    'placement',
    problems.length
      ? problems.join(' ')
      : `OrcaSlicer left out ${names} because ${missing.length > 1 ? 'they lie' : 'it lies'} outside the bed. Move ${missing.length > 1 ? 'them' : 'it'} onto the bed.`,
  )
}
