// The command line and settings files for one OrcaSlicer run.
import type { OrcaConfig } from '@zplane/bridge'
import type { Slot } from './job.ts'

export interface RunFiles {
  /** Zplane's own OrcaSlicer data folder. Never the user's: nothing Zplane does may change their
   * OrcaSlicer setup. With complete settings files OrcaSlicer reads nothing from it. */
  dataDir: string
  machine: string
  process: string
  filament: string
  parts: readonly string[]
  outputDir: string
  logFile: string
}

export interface Capabilities {
  /** --export-statistics, which writes plate_1.statistics.json. */
  statistics: boolean
  /** --orient. */
  orient: boolean
}

/** Every path must be absolute: OrcaSlicer resolves some of them against folders of its own,
 * and an absolute path can never be read as an option. */
export function orcaArgs(files: RunFiles, can: Capabilities): string[] {
  const settings = [files.machine, files.process]
  for (const path of [
    ...settings,
    files.filament,
    files.dataDir,
    files.outputDir,
    files.logFile,
    ...files.parts,
  ]) {
    if (!isAbsolutePath(path)) throw new Error(`Not an absolute path: ${path}`)
  }
  // --load-settings takes a ";"-separated list.
  if (settings.some((p) => p.includes(';'))) throw new Error('A settings path contains ";"')
  return [
    '--datadir',
    files.dataDir,
    '--load-settings',
    settings.join(';'),
    '--load-filaments',
    files.filament,
    // Without --arrange 0 OrcaSlicer moves the parts to the middle of the bed. Orientation is
    // off by default for STL files; saying so keeps it off whatever a later version changes.
    '--arrange',
    '0',
    ...(can.orient ? ['--orient', '0'] : []),
    // Options run in the order given, so these come before the slicing they describe.
    '--slice',
    '0',
    ...(can.statistics ? ['--export-statistics'] : []),
    // Progress is only logged at the debug level (default_status_callback in OrcaSlicer.cpp),
    // and slicing warnings only ever reach the log. A log file is followed rather than standard
    // output: written to a pipe, the log arrives in 64 KB blocks, often only at the very end;
    // written to a file it arrives every 4 KB.
    '--debug',
    '4',
    '--logfile',
    files.logFile,
    '--outputdir',
    files.outputDir,
    ...files.parts,
  ]
}

export const isAbsolutePath = (path: string) =>
  path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')

/** The JSON of one settings file. OrcaSlicer needs "type" and a "from" it accepts, loads a file
 * without "inherits" as it is, and fills every setting the file leaves out with its default. */
export function settingsFile(slot: Slot, config: OrcaConfig): string {
  const { type: _type, from: _from, inherits: _inherits, ...rest } = config
  const name = typeof rest.name === 'string' && rest.name ? rest.name : `Zplane ${slot}`
  return JSON.stringify({ ...rest, type: slot, from: 'User', name })
}
