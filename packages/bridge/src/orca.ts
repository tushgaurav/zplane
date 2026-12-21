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

export interface OrcaJob {
  /** Chosen by the page. Progress events and `cancel` refer to it. */
  id: string
  /** Binary STL of everything on the plate, already placed: millimeters, origin at the
   * front-left corner of the bed, resting on Z = 0. OrcaSlicer must not move it. */
  model: ArrayBuffer
  /** Complete settings, with no "inherits". Each is written to its own file. */
  machine: OrcaConfig
  process: OrcaConfig
  filament: OrcaConfig
}

export interface OrcaOutput {
  /** Where the page (or one of its workers) fetches the G-code from. It stays readable
   * until `release` is called with the job's id or the app quits. */
  gcodeUrl: string
  /** Size of the G-code in bytes. */
  bytes: number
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
  slice: 'orca:slice',
  cancel: 'orca:cancel',
  release: 'orca:release',
  progress: 'orca:progress',
} as const
