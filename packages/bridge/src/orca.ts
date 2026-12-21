// Slicing with the OrcaSlicer installed on this computer.
//
// The page owns everything about what to slice: it turns a Zplane project into
// complete OrcaSlicer settings and a positioned model. The main process owns the
// program: it finds OrcaSlicer, runs it on that job and hands the G-code back.

import type { Failure, Result } from './result.ts'

/** OrcaSlicer settings as its JSON files hold them: every value a string, vectors as arrays of strings. */
export type OrcaConfig = Record<string, string | string[]>

export type OrcaStatus =
  /** OrcaSlicer was found and answers on the command line. */
  | { state: 'ready'; path: string; version: string }
  /** No OrcaSlicer was found in the usual places and none has been chosen. */
  | { state: 'missing' }
  /** Something is at `path` but it cannot be used, as `problem` explains. */
  | { state: 'unusable'; path: string; problem: string }

export interface OrcaPart {
  /** Shown by the printer where it lists objects, for example to skip one mid-print. */
  name: string
  /** Binary STL, already placed: millimeters, origin at the front-left corner of the bed. */
  stl: ArrayBuffer
}

export interface OrcaJob {
  /** Chosen by the page. Progress events, `cancel` and `release` refer to it. */
  id: string
  /** What is on the plate, at least one part. OrcaSlicer keeps every part where it is in X and Y
   * and prints each as its own object. It rests each part on the bed by itself, so shapes that
   * must keep their heights relative to one another belong in the same part. */
  parts: OrcaPart[]
  /** Complete settings, with no "inherits". Each is written to its own file. */
  machine: OrcaConfig
  process: OrcaConfig
  filament: OrcaConfig
  /** About how many layers the print will have. Only used to make progress smoother. */
  layers?: number
}

export interface OrcaOutput {
  /** Where the page (or one of its workers) fetches the G-code from. It stays readable
   * until `release` is called with the job's id or the app quits. */
  gcodeUrl: string
  /** Size of the G-code in bytes. */
  bytes: number
  /** OrcaSlicer's own figures for the print as JSON: totals, and time and material for each
   * layer and each kind of line. Absent when OrcaSlicer did not write them. Readable for as
   * long as the G-code is. */
  statisticsUrl?: string
  /** Messages OrcaSlicer printed that the user should see, already in plain words. */
  warnings: string[]
  /** Wall-clock seconds OrcaSlicer took. */
  elapsed: number
}

export type OrcaFailureCode =
  /** OrcaSlicer is not installed or cannot be started. */
  | 'missing'
  /** OrcaSlicer rejected the settings. `message` says which and why. */
  | 'settings'
  /** The model does not fit the printer or lies outside the bed. */
  | 'placement'
  /** Nothing printable came out, for example a model thinner than one layer. */
  | 'empty'
  /** The job was canceled with `cancel`. */
  | 'canceled'
  /** Anything else. `detail` holds what OrcaSlicer printed. */
  | 'failed'

/** A preset read from the installed OrcaSlicer, completely flattened: every "inherits"
 * followed, and the bookkeeping keys OrcaSlicer would reject in a settings file removed. */
export interface OrcaPreset {
  name: string
  /** 'system' ships with OrcaSlicer. 'user' is one of the user's own presets, read without changing it. */
  source: 'system' | 'user'
  config: OrcaConfig
}

/** What the page knows about the project, for finding the vendor's presets to build on. */
export interface OrcaBaseRequest {
  /** Machine preset names to try, most specific first, such as "Creality K1 (0.4 nozzle)". */
  machine: string[]
  /** Layer height in mm. Without `process`, the process preset made for the machine that is
   * closest to this height is chosen, preferring the vendor's standard quality. */
  layerHeight: number
  /** A process preset to use by name instead of choosing one by layer height. */
  process?: string
  /** Filament preset names to try, most specific first, such as "Generic PLA @Creality". */
  filament: string[]
}

/** Each part is absent when the installed OrcaSlicer has no matching preset. The page then
 * relies on OrcaSlicer's defaults for the settings Zplane does not set itself. */
export interface OrcaBase {
  machine?: OrcaPreset
  process?: OrcaPreset
  filament?: OrcaPreset
  /** Set when a preset may be missing because OrcaSlicer's preset files could not be read,
   * for example after an OrcaSlicer update changed their format. In plain words. */
  problem?: string
}

/** A preset the installed OrcaSlicer offers, by name. */
export interface OrcaChoice {
  name: string
  source: 'system' | 'user'
}

/** The presets that go with one printer, for letting the user pick. */
export interface OrcaChoices {
  /** The machine preset that matched. Absent when the installed OrcaSlicer does not know the printer. */
  machine?: OrcaChoice
  /** Process presets made for that machine: the user's own first, then the vendor's by layer height. */
  process: (OrcaChoice & { layerHeight: number })[]
  /** Filament presets made for that machine: the user's own first, then the vendor's by name. */
  filament: OrcaChoice[]
  /** Set when the lists may be incomplete because OrcaSlicer's preset files could not be read. In plain words. */
  problem?: string
}

export interface OrcaProgress {
  id: string
  /** 0 to 1. */
  fraction: number
  /** What OrcaSlicer is doing, such as "Generating walls". May be empty. */
  stage: string
}

export interface OrcaApi {
  /** Looks for OrcaSlicer again and reports what was found. */
  status(): Promise<OrcaStatus>
  /** Lets the user pick the OrcaSlicer app or executable. Returns the new status. */
  choose(): Promise<OrcaStatus>
  /** Finds the installed OrcaSlicer's presets for a printer, layer height and filament.
   * Resolves with an empty object when OrcaSlicer is missing or has none of them. */
  resolveBase(request: OrcaBaseRequest): Promise<OrcaBase>
  /** Lists the installed OrcaSlicer's presets for a printer, given machine preset names to try,
   * most specific first. The lists are empty when OrcaSlicer is missing or does not know it. */
  choices(machine: string[]): Promise<OrcaChoices>
  /** Runs one job. Resolves when it ends, however it ends. */
  slice(job: OrcaJob): Promise<Result<OrcaOutput, Failure<OrcaFailureCode>>>
  /** Stops a running job. Its `slice` call resolves with code 'canceled'. */
  cancel(id: string): void
  /** Deletes a finished job's files. */
  release(id: string): void
  /** Progress of running jobs. Returns a function that stops listening. */
  onProgress(listener: (progress: OrcaProgress) => void): () => void
}

export const orcaChannels = {
  status: 'orca:status',
  choose: 'orca:choose',
  resolveBase: 'orca:resolve-base',
  choices: 'orca:choices',
  slice: 'orca:slice',
  cancel: 'orca:cancel',
  release: 'orca:release',
  progress: 'orca:progress',
} as const
