import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { candidateFor, Locator, probe, readHelp, standardCandidates, type RunOutput } from './locate.ts'

const help = (version = '2.5.3') =>
  `OrcaSlicer-${version}:\nUsage: orca-slicer [ OPTIONS ] [ file.3mf/file.stl ... ]\n` +
  '--arrange --orient --slice --export-statistics --load-settings --load-filaments --outputdir --datadir --logfile --debug\n'

test('the version and options are read from the help', () => {
  assert.deepEqual(readHelp(help()), {
    version: '2.5.3',
    can: { statistics: true, orient: true },
    missing: [],
  })
  const old = readHelp('OrcaSlicer-1.6.0:\n--slice --arrange\n')
  assert.ok(old && 'version' in old && old.version === '1.6.0' && old.missing.includes('--datadir'))
  assert.deepEqual(readHelp('BambuStudio-01.09.00.70:\n--slice'), { other: 'BambuStudio' })
  assert.deepEqual(readHelp('PrusaSlicer-2.8.1+MacOS-arm64 based on Slic3r'), { other: 'PrusaSlicer' })
  assert.equal(readHelp('usage: ls [-@ABC]'), undefined)
})

test('the usual places are looked in on each system', () => {
  const mac = standardCandidates({ platform: 'darwin', home: '/Users/me', env: {} })
  assert.deepEqual(
    mac.map((c) => [c.path, c.executable]),
    [
      ['/Applications/OrcaSlicer.app', '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer'],
      [
        '/Users/me/Applications/OrcaSlicer.app',
        '/Users/me/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer',
      ],
    ],
  )
  const windows = standardCandidates({
    platform: 'win32',
    home: 'C:\\Users\\me',
    env: {
      LOCALAPPDATA: '/C/Users/me/AppData/Local',
      ProgramFiles: '/C/Program Files',
      ProgramW6432: '/C/Program Files',
      PATH: '/C/bin',
    },
  })
  assert.deepEqual(
    windows.map((c) => c.executable),
    [
      '/C/Users/me/AppData/Local/Programs/OrcaSlicer/orca-slicer.exe',
      '/C/Program Files/OrcaSlicer/orca-slicer.exe',
      '/C/bin/orca-slicer.exe',
    ],
  )
  const linux = standardCandidates({
    platform: 'linux',
    home: '/home/me',
    env: { PATH: '/usr/bin:/home/me/bin' },
  })
  assert.deepEqual(
    linux.slice(0, 2).map((c) => c.executable),
    ['/usr/bin/orca-slicer', '/home/me/bin/orca-slicer'],
  )
  const flatpak = linux.find((c) => c.kind === 'flatpak')
  assert.deepEqual(flatpak && [flatpak.command, flatpak.prefix], [
    'flatpak',
    ['run', 'com.orcaslicer.OrcaSlicer'],
  ])
})

test('a picked app, the program inside it, or an AppImage', () => {
  assert.equal(
    candidateFor('/Applications/Orca.app', 'darwin').executable,
    '/Applications/Orca.app/Contents/MacOS/OrcaSlicer',
  )
  assert.equal(
    candidateFor('/Applications/Orca.app/Contents/MacOS/OrcaSlicer', 'darwin').path,
    '/Applications/Orca.app',
  )
  assert.equal(candidateFor('/home/me/OrcaSlicer_Linux_V2.5.3.AppImage', 'linux').kind, 'appimage')
  assert.equal(candidateFor('/usr/bin/orca-slicer', 'linux').kind, 'program')
})

const answer = (stdout: string, code = 0): RunOutput => ({ code, stdout, stderr: '' })
const env = { platform: 'darwin' as const, home: '/nowhere', env: {} }

test('a program is accepted only when it answers like a recent OrcaSlicer', async () => {
  const app = candidateFor('/Applications/OrcaSlicer.app', 'darwin')
  const ok = await probe(app, env, async () => answer(help()))
  assert.ok(ok.ok && ok.install.version === '2.5.3')
  const old = await probe(app, env, async () => answer(help('1.9.1')))
  assert.ok(
    !old.ok && /OrcaSlicer 1\.9\.1 is too old.*Update OrcaSlicer to version 2\.0 or later/.test(old.problem),
  )
  const other = await probe(app, env, async () => answer('BambuStudio-01.09.00.70:'))
  assert.ok(!other.ok && /is BambuStudio, not OrcaSlicer/.test(other.problem))
  const silent = await probe(app, env, async () => answer(''))
  assert.ok(!silent.ok && /doesn’t answer like OrcaSlicer/.test(silent.problem))
  const slow = await probe(app, env, async () => ({ code: null, stdout: '', stderr: '', timedOut: true }))
  assert.ok(!slow.ok && /didn’t answer/.test(slow.problem))
  const denied = await probe(app, env, async () => ({
    code: null,
    stdout: '',
    stderr: '',
    error: Object.assign(new Error('EACCES'), { code: 'EACCES' }),
  }))
  assert.ok(!denied.ok && /isn’t allowed to run/.test(denied.problem))
})

const temporary: string[] = []
after(async () => {
  for (const path of temporary) await rm(path, { recursive: true, force: true })
})

/** A fake app bundle in a temporary Applications folder, and a Locator that looks there. */
async function setup() {
  const home = await mkdtemp(join(tmpdir(), 'zplane-locate-'))
  temporary.push(home)
  const program = join(home, 'Applications', 'OrcaSlicer.app', 'Contents', 'MacOS', 'OrcaSlicer')
  let version = '2.5.3'
  let runs = 0
  let chosen: string | undefined
  const install = async () => {
    await mkdir(join(program, '..'), { recursive: true })
    await writeFile(program, '#!/bin/sh\n')
    await chmod(program, 0o755)
  }
  const locator = new Locator({
    platform: 'darwin',
    home,
    env: {},
    chosen: () => chosen,
    standard: () => [candidateFor(join(home, 'Applications', 'OrcaSlicer.app'), 'darwin')],
    run: async (command) => {
      runs++
      return command.endsWith('OrcaSlicer') ? answer(help(version)) : answer('')
    },
  })
  return {
    home,
    program,
    locator,
    install,
    runs: () => runs,
    setVersion: (v: string) => (version = v),
    choose: (path: string | undefined) => (chosen = path),
  }
}

test('status is cheap to ask for again, and notices an install, an update and a removal', async () => {
  const s = await setup()
  assert.deepEqual(await s.locator.status(), { state: 'missing' })
  await s.install()
  assert.deepEqual(await s.locator.status(), {
    state: 'ready',
    path: join(s.home, 'Applications', 'OrcaSlicer.app'),
    version: '2.5.3',
  })
  const runs = s.runs()
  for (let i = 0; i < 20; i++) await s.locator.status()
  assert.equal(s.runs(), runs)
  // An update replaces the program: it is asked again.
  s.setVersion('2.6.0')
  await writeFile(s.program, '#!/bin/sh\n# new\n')
  await utimes(s.program, new Date(), new Date(Date.now() + 5000))
  assert.equal(((await s.locator.status()) as { version: string }).version, '2.6.0')
  await rm(join(s.home, 'Applications'), { recursive: true })
  assert.deepEqual(await s.locator.status(), { state: 'missing' })
})

test('a program that did not answer is asked again, one that answered is not', async () => {
  const home = await mkdtemp(join(tmpdir(), 'zplane-locate-'))
  temporary.push(home)
  const app = join(home, 'Applications', 'OrcaSlicer.app')
  await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true })
  await writeFile(join(app, 'Contents', 'MacOS', 'OrcaSlicer'), '#!/bin/sh\n')
  // macOS checking a fresh download, then a start that fails, then the program as it is.
  const answers: RunOutput[] = [
    { code: null, stdout: '', stderr: '', timedOut: true },
    { code: null, stdout: '', stderr: '', error: Object.assign(new Error('ENOEXEC'), { code: 'ENOEXEC' }) },
    answer(help('1.8.0')),
  ]
  let runs = 0
  const locator = new Locator({
    platform: 'darwin',
    home,
    env: {},
    chosen: () => undefined,
    standard: () => [candidateFor(app, 'darwin')],
    run: async () => answers[Math.min(runs++, answers.length - 1)],
  })
  const problem = async () => ((await locator.status()) as { problem?: string }).problem ?? ''
  assert.match(await problem(), /didn’t answer within 15 seconds/)
  assert.match(await problem(), /couldn’t be started/)
  assert.match(await problem(), /too old/)
  // The file did not change, and what it answered stands.
  assert.match(await problem(), /too old/)
  assert.equal(runs, 3)
  // The same goes for a path the user picks.
  const picked = await locator.check(app)
  assert.ok(!picked.ok && /too old/.test(picked.problem))
  assert.equal(runs, 3)
})

test('calls that overlap share one search', async () => {
  const s = await setup()
  await s.install()
  const all = await Promise.all(Array.from({ length: 10 }, () => s.locator.status()))
  assert.ok(all.every((st) => st.state === 'ready'))
  assert.equal(s.runs(), 1)
})

test('a version too old is unusable, with what to do', async () => {
  const s = await setup()
  s.setVersion('1.8.0')
  await s.install()
  const status = await s.locator.status()
  assert.equal(status.state, 'unusable')
  assert.match((status as { problem: string }).problem, /too old.*Update OrcaSlicer/)
})

test('the user’s choice comes first, and is reported when it no longer works', async () => {
  const s = await setup()
  await s.install()
  const elsewhere = join(s.home, 'Elsewhere', 'Orca.app')
  await mkdir(join(elsewhere, 'Contents', 'MacOS'), { recursive: true })
  await writeFile(join(elsewhere, 'Contents', 'MacOS', 'OrcaSlicer'), '')
  s.choose(elsewhere)
  assert.equal(((await s.locator.status()) as { path: string }).path, elsewhere)
  // Removed: the standard copy is used instead.
  await rm(join(s.home, 'Elsewhere'), { recursive: true })
  assert.equal(
    ((await s.locator.status()) as { path: string }).path,
    join(s.home, 'Applications', 'OrcaSlicer.app'),
  )
  const checked = await s.locator.check(join(s.home, 'Nothing.app'))
  assert.ok(!checked.ok && /isn’t OrcaSlicer, or it is incomplete/.test(checked.problem))
})
