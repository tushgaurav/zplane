// Finding the OrcaSlicer installed on this computer, and checking that it can be used.
//
// The places looked in come from OrcaSlicer's installers and packages (v2.5.3): the app bundle
// on macOS, orca-slicer.exe under Program Files or the user's Programs folder on Windows, and on
// Linux an orca-slicer on the PATH, an AppImage the user downloaded, or the Flatpak. A program
// found there, or picked by the user, counts once it answers `--help` like OrcaSlicer: the first
// line of its help is "OrcaSlicer-<version>:".
import { execFile } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import { basename, delimiter, dirname, join } from 'node:path'
import type { OrcaStatus } from '@zplane/bridge'
import type { Capabilities } from './args.ts'
import { compareVersions } from './presets/library.ts'

export type Platform = 'darwin' | 'win32' | 'linux'

export interface Candidate {
  /** What the user sees and picks: the .app on macOS, the program or AppImage elsewhere. */
  path: string
  /** The file that is run, or for a Flatpak the file inside it that tells when it changed. */
  executable: string
  /** What to start, and the arguments that go before OrcaSlicer's own. */
  command: string
  prefix: string[]
  kind: 'app' | 'program' | 'appimage' | 'flatpak'
}

export interface Install extends Candidate {
  version: string
  can: Capabilities
  /** The system presets that came with it, when they can be read from outside. */
  profiles?: string
  /** OrcaSlicer's own data folder, holding the user's presets. Zplane only ever reads it. */
  dataDir?: string
}

export type Probe =
  | { ok: true; install: Install }
  /** `again` marks a failure of the moment, such as a program that did not start: the same
   * file may well answer next time. */
  | { ok: false; problem: string; again?: true }

export interface Environment {
  platform: Platform
  home: string
  env: Record<string, string | undefined>
}

/** The oldest OrcaSlicer Zplane accepts. Only 2.5.3 has been tested; 2.0 is the first release
 * whose command line has every option Zplane relies on, as far as its source shows. */
export const minimumVersion = '2.0.0'
const required = [
  '--load-settings',
  '--load-filaments',
  '--arrange',
  '--slice',
  '--outputdir',
  '--datadir',
  '--logfile',
  '--debug',
]
const flatpakIds = ['com.orcaslicer.OrcaSlicer', 'io.github.softfever.OrcaSlicer']

/** A path the user picked, as something that can be run. */
export function candidateFor(path: string, platform: Platform): Candidate {
  // The program inside a bundle stands for the bundle, so its presets are found next to it.
  const bundle = platform === 'darwin' && /^(.*\.app)(?:\/Contents\/MacOS\/[^/]+)?\/?$/i.exec(path)
  if (bundle) {
    const app = bundle[1]
    // Every OrcaSlicer bundle names its program OrcaSlicer (CFBundleExecutable).
    const executable = join(app, 'Contents', 'MacOS', 'OrcaSlicer')
    return { path: app, executable, command: executable, prefix: [], kind: 'app' }
  }
  const kind = /\.appimage$/i.test(path) ? 'appimage' : 'program'
  return { path, executable: path, command: path, prefix: [], kind }
}

/** The usual places, most likely first, before checking which exist. */
export function standardCandidates({ platform, home, env }: Environment): Candidate[] {
  const out: Candidate[] = []
  if (platform === 'darwin') {
    for (const folder of ['/Applications', join(home, 'Applications')]) {
      out.push(candidateFor(join(folder, 'OrcaSlicer.app'), platform))
    }
  } else if (platform === 'win32') {
    const roots = [
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'),
      env.ProgramFiles,
      env.ProgramW6432,
      env['ProgramFiles(x86)'],
    ]
    for (const root of new Set(roots.filter((r): r is string => !!r))) {
      out.push(candidateFor(join(root, 'OrcaSlicer', 'orca-slicer.exe'), platform))
    }
    for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
      out.push(candidateFor(join(dir, 'orca-slicer.exe'), platform))
    }
  } else {
    for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
      out.push(candidateFor(join(dir, 'orca-slicer'), platform))
    }
    for (const path of [
      '/usr/bin/orca-slicer',
      '/usr/local/bin/orca-slicer',
      '/opt/OrcaSlicer/bin/orca-slicer',
    ]) {
      out.push(candidateFor(path, platform))
    }
    const data = env.XDG_DATA_HOME || join(home, '.local', 'share')
    for (const id of flatpakIds) {
      for (const root of [join(data, 'flatpak'), '/var/lib/flatpak']) {
        const executable = join(root, 'app', id, 'current', 'active', 'files', 'bin', 'orca-slicer')
        // A Flatpak's own launcher sets the locale for numbers and starts bin/orca-slicer.
        out.push({ path: id, executable, command: 'flatpak', prefix: ['run', id], kind: 'flatpak' })
      }
    }
  }
  // De-duplicate, keeping the first of each.
  const seen = new Set<string>()
  return out.filter((c) => (seen.has(c.executable) ? false : (seen.add(c.executable), true)))
}

/** Folders where people keep downloaded AppImages, searched for OrcaSlicer*.AppImage. */
export const appImageFolders = (home: string) => [
  join(home, 'Applications'),
  join(home, 'Downloads'),
  join(home, '.local', 'bin'),
  join(home, 'Desktop'),
  '/opt',
]

/** Where an install keeps its system presets, and the user's OrcaSlicer data folder. */
export async function foldersFor(candidate: Candidate, { platform, home, env }: Environment) {
  const exists = async (path: string) => (await stat(path).catch(() => undefined))?.isDirectory() ?? false
  const first = async (paths: (string | undefined)[]) => {
    for (const path of paths) if (path && (await exists(path))) return path
    return undefined
  }
  if (candidate.kind === 'app') {
    return {
      profiles: await first([join(candidate.path, 'Contents', 'Resources', 'profiles')]),
      // A "data_dir" folder next to the app makes OrcaSlicer portable: it keeps its data there.
      dataDir: await first([
        join(dirname(candidate.path), 'data_dir'),
        join(home, 'Library', 'Application Support', 'OrcaSlicer'),
      ]),
    }
  }
  if (candidate.kind === 'flatpak') {
    const files = dirname(dirname(candidate.executable))
    return {
      profiles: await first([join(files, 'share', 'OrcaSlicer', 'profiles')]),
      dataDir: await first([join(home, '.var', 'app', candidate.path, 'config', 'OrcaSlicer')]),
    }
  }
  const dir = dirname(candidate.executable)
  const prefix = dirname(dir)
  const config =
    platform === 'win32'
      ? env.APPDATA && join(env.APPDATA, 'OrcaSlicer')
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'OrcaSlicer')
        : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'OrcaSlicer')
  return {
    // The presets of an AppImage are inside its image, out of reach without mounting it.
    profiles:
      candidate.kind === 'appimage'
        ? undefined
        : await first([
            join(dir, 'resources', 'profiles'),
            join(prefix, 'resources', 'profiles'),
            join(prefix, 'share', 'OrcaSlicer', 'profiles'),
            join(prefix, 'share', 'orca-slicer', 'profiles'),
          ]),
    dataDir: await first([join(dir, 'data_dir'), config]),
  }
}

export interface RunOutput {
  code: number | null
  stdout: string
  stderr: string
  /** Set when the program could not be started. */
  error?: NodeJS.ErrnoException
  timedOut?: boolean
}

/** Runs a program with a time limit and collects what it prints. */
export function runProgram(command: string, args: string[], timeout: number): Promise<RunOutput> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 20, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr })
        // execFile puts the exit status in `code`, or the reason it could not start.
        const failure = error as NodeJS.ErrnoException & { code?: unknown; killed?: boolean }
        if (typeof failure.code === 'number') return resolve({ code: failure.code, stdout, stderr })
        if (failure.killed) return resolve({ code: null, stdout, stderr, timedOut: true })
        resolve({ code: null, stdout, stderr, error: failure })
      },
    )
  })
}

/** Reads the version and options from OrcaSlicer's help. */
export function readHelp(
  help: string,
): { version: string; can: Capabilities; missing: string[] } | { other: string } | undefined {
  const head = /^\s*OrcaSlicer[- ]v?(\d+\.\d+(?:\.\d+)?[^\s:]*):?\s*$/im.exec(help)
  if (!head) {
    const other =
      /^\s*(BambuStudio|Bambu Studio|PrusaSlicer|SuperSlicer|Slic3r|Snapmaker Orca|ElegooSlicer)\b/im.exec(
        help,
      )
    return other ? { other: other[1] } : undefined
  }
  return {
    version: head[1],
    can: { statistics: help.includes('--export-statistics'), orient: help.includes('--orient') },
    missing: required.filter((option) => !help.includes(option)),
  }
}

/** Runs a candidate with --help and decides whether Zplane can use it. */
export async function probe(
  candidate: Candidate,
  environment: Environment,
  run: typeof runProgram = runProgram,
): Promise<Probe> {
  const name = basename(candidate.path)
  const result = await run(candidate.command, [...candidate.prefix, '--help'], 15_000)
  if (result.error) {
    const why = result.error.code === 'EACCES' ? 'it isn’t allowed to run' : 'it couldn’t be started'
    return {
      ok: false,
      problem: `${name} can’t be used because ${why}. Reinstall OrcaSlicer, or choose another copy.`,
      again: true,
    }
  }
  if (result.timedOut) {
    return {
      ok: false,
      problem: `${name} didn’t answer within 15 seconds. Open it once from the Finder or Start menu, then try again.`,
      again: true,
    }
  }
  const help = readHelp(result.stdout + '\n' + result.stderr)
  if (help && 'other' in help) {
    return { ok: false, problem: `${name} is ${help.other}, not OrcaSlicer. Choose OrcaSlicer instead.` }
  }
  let found = help
  // A Windows program built as a windowed app may print nothing to a pipe. One that sits where
  // OrcaSlicer installs itself and runs without error is taken to be OrcaSlicer (not tested).
  if (
    !found &&
    environment.platform === 'win32' &&
    result.code === 0 &&
    /^orca-slicer\.exe$/i.test(name) &&
    !result.stdout.trim()
  ) {
    found = { version: 'unknown', can: { statistics: true, orient: true }, missing: [] }
  }
  if (!found) {
    return {
      ok: false,
      problem: `${name} doesn’t answer like OrcaSlicer. Choose the OrcaSlicer app instead.`,
    }
  }
  if (found.version !== 'unknown' && compareVersions(found.version, minimumVersion) < 0) {
    return {
      ok: false,
      problem: `OrcaSlicer ${found.version} is too old for Zplane. Update OrcaSlicer to version ${minimumVersion.replace(/\.0$/, '')} or later.`,
    }
  }
  if (found.missing.length) {
    return {
      ok: false,
      problem: `This OrcaSlicer (${found.version}) lacks options Zplane needs (${found.missing.join(', ')}). Update OrcaSlicer to the latest version.`,
    }
  }
  return {
    ok: true,
    install: {
      ...candidate,
      version: found.version,
      can: found.can,
      ...(await foldersFor(candidate, environment)),
    },
  }
}

const stamp = async (path: string) => {
  const info = await stat(path).catch(() => undefined)
  return info?.isFile() ? `${path}\n${info.ino}:${info.size}:${info.mtimeMs}` : undefined
}

export interface LocatorOptions extends Environment {
  /** The path the user chose, if any. */
  chosen: () => string | undefined
  run?: typeof runProgram
  /** Spotlight, to find an app outside the usual folders. macOS only. */
  spotlight?: () => Promise<string[]>
  /** The usual places, when not those of this system: for tests. */
  standard?: () => Candidate[]
}

/** Finds OrcaSlicer and remembers what it found. A call costs a few file checks: a program is
 * run again only when its file changed, so an update, removal or new install is noticed on
 * the next call. */
export class Locator {
  private readonly probes = new Map<string, Promise<Probe>>()
  private pending?: Promise<{ status: OrcaStatus; install?: Install }>
  private extra: { at: number; paths: Promise<string[]> } | undefined

  constructor(private readonly options: LocatorOptions) {}

  private async probeCached(candidate: Candidate, fingerprint: string) {
    let result = this.probes.get(fingerprint)
    if (!result) {
      // What an earlier version of the same file answered is no longer needed.
      const file = fingerprint.slice(0, fingerprint.indexOf('\n') + 1)
      for (const key of this.probes.keys()) if (key.startsWith(file)) this.probes.delete(key)
      const asked = probe(candidate, this.options, this.options.run)
      result = asked
      this.probes.set(fingerprint, asked)
      // Only what a program answered is worth remembering. One that did not start or took too
      // long may do better next time without its file changing: macOS checks a fresh download
      // on its first launch, and the user is told to open it once and try again.
      void asked.then((answer) => {
        if (!answer.ok && answer.again && this.probes.get(fingerprint) === asked) {
          this.probes.delete(fingerprint)
        }
      })
    }
    return result
  }

  /** Programs found outside the standard places: AppImages in download folders, and on macOS
   * apps Spotlight knows. Looked for at most once a minute, and only when nothing else is found. */
  private async elsewhere(): Promise<Candidate[]> {
    const now = Date.now()
    if (!this.extra || now - this.extra.at > 60_000) {
      const search = async () => {
        if (this.options.platform === 'darwin') return (await this.options.spotlight?.()) ?? []
        if (this.options.platform !== 'linux') return []
        const found: string[] = []
        for (const folder of appImageFolders(this.options.home)) {
          const names = await readdir(folder).catch(() => [] as string[])
          found.push(
            ...names
              .filter((n) => /^orca.?slicer.*\.appimage$/i.test(n))
              .sort()
              .reverse()
              .map((n) => join(folder, n)),
          )
        }
        return found
      }
      this.extra = { at: now, paths: search().catch(() => []) }
    }
    return (await this.extra.paths).map((path) => candidateFor(path, this.options.platform))
  }

  /** The status to report, and the install to slice with when there is one. */
  locate() {
    // Calls that overlap share one search.
    this.pending ??= this.search().finally(() => (this.pending = undefined))
    return this.pending
  }

  async status(): Promise<OrcaStatus> {
    return (await this.locate()).status
  }

  /** The install to slice with, or undefined when there is none that works. */
  async install(): Promise<Install | undefined> {
    return (await this.locate()).install
  }

  /** Forgets what a program answered, after it failed to start. */
  forget() {
    this.probes.clear()
  }

  /** Checks a path the user picked, without remembering it. */
  async check(path: string): Promise<Probe> {
    const candidate = candidateFor(path, this.options.platform)
    const fingerprint = await stamp(candidate.executable)
    if (!fingerprint) {
      return {
        ok: false,
        problem: `${basename(candidate.path)} isn’t OrcaSlicer, or it is incomplete. Choose the OrcaSlicer app.`,
      }
    }
    return this.probeCached(candidate, fingerprint)
  }

  private async search(): Promise<{ status: OrcaStatus; install?: Install }> {
    const chosen = this.options.chosen()
    const standard = this.options.standard?.() ?? standardCandidates(this.options)
    let firstProblem: { path: string; problem: string } | undefined
    const tryAll = async (candidates: Candidate[]) => {
      for (const candidate of candidates) {
        const fingerprint = await stamp(candidate.executable)
        if (!fingerprint) continue
        const result = await this.probeCached(candidate, fingerprint)
        if (result.ok) return result.install
        firstProblem ??= { path: candidate.path, problem: result.problem }
      }
      return undefined
    }
    if (chosen) {
      const install = await tryAll([candidateFor(chosen, this.options.platform)])
      if (install) return { status: ready(install), install }
      // The user's own choice is reported when it is there but unusable, even if another copy works.
      if (firstProblem) return { status: { state: 'unusable', ...firstProblem } }
    }
    const install =
      (await tryAll(standard)) ?? (firstProblem ? undefined : await tryAll(await this.elsewhere()))
    if (install) return { status: ready(install), install }
    return { status: firstProblem ? { state: 'unusable', ...firstProblem } : { state: 'missing' } }
  }
}

const ready = (install: Install): OrcaStatus => ({
  state: 'ready',
  path: install.path,
  version: install.version,
})

/** Apps Spotlight knows by OrcaSlicer's bundle identifiers, newest version first. */
export async function spotlight(run: typeof runProgram = runProgram): Promise<string[]> {
  const query =
    "kMDItemCFBundleIdentifier == 'com.orcaslicer.OrcaSlicer' || kMDItemCFBundleIdentifier == 'com.softfever3d.orca-slicer'"
  const result = await run('/usr/bin/mdfind', [query], 3000)
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.app') && !line.includes('/.Trash/'))
}
