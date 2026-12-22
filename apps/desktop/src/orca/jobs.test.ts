import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { ok, type OrcaProgress, type OrcaStatus } from '@zplane/bridge'
import { defaultConcurrency, jobRoot, Jobs, prepareRoot, type SliceResult } from './jobs.ts'
import type { Install } from './locate.ts'
import type { RunOptions, RunResult } from './runner.ts'
import { box } from './testing/meshes.ts'

const install: Install = {
  path: '/Applications/OrcaSlicer.app',
  executable: '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer',
  command: '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer',
  prefix: [],
  kind: 'app',
  version: '2.5.3',
  can: { statistics: true, orient: true },
}
const job = (id: string) => ({
  id,
  parts: [{ name: 'Cube', stl: box([0, 0, 0], [10, 10, 10]) }],
  machine: {},
  process: {},
  filament: {},
})

const temporary: string[] = []
after(async () => {
  for (const path of temporary) await rm(path, { recursive: true, force: true })
})

/** A run that writes its G-code when the test lets it finish, and stops when canceled. */
interface Pending {
  options: RunOptions
  finish: () => void
}

async function setup(change: { concurrency?: number; status?: OrcaStatus; install?: Install } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'zplane-jobs-'))
  temporary.push(base)
  const runs: Pending[] = []
  const progress: OrcaProgress[] = []
  const jobs = new Jobs<string>({
    root: Promise.resolve(base),
    dataDir: join(base, 'data'),
    concurrency: change.concurrency ?? 1,
    locate: async () =>
      'install' in change
        ? {
            status: change.status ?? { state: 'missing' },
            ...(change.install && { install: change.install }),
          }
        : { status: { state: 'ready', path: install.path, version: install.version }, install },
    progress: (owner, p) => {
      assert.equal(owner, 'page')
      progress.push(p)
    },
    run: (options) =>
      new Promise<RunResult>((resolve) => {
        const timings = { prepare: 0, start: 0, finish: 0 }
        const canceled = () =>
          resolve({
            result: { ok: false, error: { code: 'canceled', message: 'Slicing was canceled.' } },
            timings,
          })
        if (options.signal.aborted) return canceled()
        options.signal.addEventListener('abort', canceled)
        options.onProgress?.({ fraction: 0.5, stage: 'Slicing' })
        runs.push({
          options,
          finish: () => {
            void (async () => {
              // Like OrcaSlicer, a canceled run writes nothing more.
              if (options.signal.aborted) return
              await mkdir(join(options.folder, 'out'), { recursive: true })
              const gcode = join(options.folder, 'out', 'plate_1.gcode')
              await writeFile(gcode, 'G28\n')
              resolve({ result: ok({ gcode, bytes: 4, warnings: [], elapsed: 0.1 }), timings })
            })()
          },
        })
      }),
  })
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 5))
    assert.ok(condition())
  }
  return { base, jobs, runs, progress, until }
}

const path = (result: SliceResult) => {
  assert.ok(result.ok, JSON.stringify(result))
  return new URL(result.value.gcodeUrl).pathname.replace(/^\/orca\//, '')
}

test('jobs beyond the limit wait their turn, and say so', async () => {
  const s = await setup({ concurrency: 1 })
  const first = s.jobs.slice(job('a'), 'page')
  const second = s.jobs.slice(job('b'), 'page')
  await s.until(() => s.runs.length === 1)
  assert.deepEqual(s.progress[0], { id: 'b', fraction: 0, stage: 'Waiting for another slice to finish' })
  s.runs[0].finish()
  const a = await first
  await s.until(() => s.runs.length === 2)
  s.runs[1].finish()
  const b = await second
  assert.ok(a.ok && b.ok)
  assert.match(a.value.gcodeUrl, /^zplane:\/\/data\/orca\/[\w-]{24}\/plate\.gcode$/)
  assert.notEqual(a.value.gcodeUrl, b.value.gcodeUrl)
  assert.ok(s.jobs.file(path(a))?.endsWith('plate_1.gcode'))
})

test('a job with the id of an earlier one replaces it and deletes its files', async () => {
  const s = await setup({ concurrency: 2 })
  const first = s.jobs.slice(job('a'), 'page')
  await s.until(() => s.runs.length === 1)
  const firstFolder = s.runs[0].options.folder
  const second = s.jobs.slice(job('a'), 'page')
  assert.equal((await first).ok, false)
  assert.deepEqual(await first, { ok: false, error: { code: 'canceled', message: 'Slicing was canceled.' } })
  await s.until(() => s.runs.length === 2)
  s.runs[1].finish()
  const done = await second
  await s.until(() => !existsSync(firstFolder))
  // A third job with the same id deletes the second one's output.
  const secondFile = s.jobs.file(path(done))!
  assert.ok(existsSync(secondFile))
  const third = s.jobs.slice(job('a'), 'page')
  await s.until(() => !existsSync(secondFile))
  assert.equal(s.jobs.file(path(done)), undefined)
  await s.until(() => s.runs.length === 3)
  s.runs[2].finish()
  assert.ok((await third).ok)
})

test('cancel stops a waiting or running job; for any other id it does nothing', async () => {
  const s = await setup({ concurrency: 1 })
  const running = s.jobs.slice(job('a'), 'page')
  const waiting = s.jobs.slice(job('b'), 'page')
  await s.until(() => s.runs.length === 1)
  s.jobs.cancel('b')
  assert.equal((await waiting).ok, false)
  s.jobs.cancel('nobody')
  s.jobs.cancel(undefined)
  s.jobs.cancel({ id: 'a' })
  const folder = s.runs[0].options.folder
  s.jobs.cancel('a')
  const result = await running
  assert.ok(!result.ok && result.error.code === 'canceled')
  await s.until(() => !existsSync(folder))
  assert.equal(s.jobs.active, 0)
  // Nothing waits behind them any more, and a new job still runs.
  const next = s.jobs.slice(job('c'), 'page')
  await s.until(() => s.runs.length === 2)
  s.runs[1].finish()
  assert.ok((await next).ok)
})

test('a cancel after the job ended does nothing, and one racing its end is safe', async () => {
  const s = await setup()
  const done = s.jobs.slice(job('a'), 'page')
  await s.until(() => s.runs.length === 1)
  s.runs[0].finish()
  const result = await done
  s.jobs.cancel('a')
  assert.ok(existsSync(s.jobs.file(path(result))!))
  const racing = s.jobs.slice(job('b'), 'page')
  await s.until(() => s.runs.length === 2)
  s.runs[1].finish()
  s.jobs.cancel('b')
  const raced = await racing
  // Either outcome is consistent: canceled with no files left, or done with its output.
  if (raced.ok) assert.ok(existsSync(s.jobs.file(path(raced))!))
  else assert.equal(raced.error.code, 'canceled')
  const folders = async () => (await readdir(s.base)).filter((n) => n.startsWith('job-')).length
  for (let i = 0; i < 100 && (await folders()) !== (raced.ok ? 2 : 1); i++)
    await new Promise((r) => setTimeout(r, 10))
  assert.equal(await folders(), raced.ok ? 2 : 1)
})

test('release deletes a finished job’s files, and stops one still running', async () => {
  const s = await setup()
  const done = s.jobs.slice(job('a'), 'page')
  await s.until(() => s.runs.length === 1)
  s.runs[0].finish()
  const result = await done
  const file = s.jobs.file(path(result))!
  s.jobs.release('a')
  assert.equal(s.jobs.file(path(result)), undefined)
  await s.until(() => !existsSync(file))
  const running = s.jobs.slice(job('b'), 'page')
  await s.until(() => s.runs.length === 2)
  s.jobs.release('b')
  assert.equal(((await running) as { error: { code: string } }).error.code, 'canceled')
  s.jobs.release('b')
  s.jobs.release(42)
})

test('a page that goes away takes its jobs and their files with it', async () => {
  const s = await setup({ concurrency: 1 })
  const done = s.jobs.slice(job('a'), 'page')
  await s.until(() => s.runs.length === 1)
  s.runs[0].finish()
  const result = await done
  const file = s.jobs.file(path(result))!
  const running = s.jobs.slice(job('b'), 'page')
  const waiting = s.jobs.slice(job('c'), 'page')
  await s.until(() => s.runs.length === 2)
  // Another page's going changes nothing.
  s.jobs.releaseOwner('another page')
  assert.equal(s.jobs.active, 2)
  assert.ok(s.jobs.file(path(result)))
  s.jobs.releaseOwner('page')
  assert.equal(s.jobs.active, 0)
  assert.ok(s.runs[1].options.signal.aborted, 'OrcaSlicer is stopped')
  assert.equal(((await running) as { error: { code: string } }).error.code, 'canceled')
  assert.equal(((await waiting) as { error: { code: string } }).error.code, 'canceled')
  assert.equal(s.jobs.file(path(result)), undefined)
  await s.until(() => !existsSync(file))
  await s.until(() => !readdirSync(s.base).some((n) => n.startsWith('job-')))
})

test('quitting stops every job and deletes every folder at once', async () => {
  const s = await setup({ concurrency: 1 })
  const done = s.jobs.slice(job('a'), 'page')
  await s.until(() => s.runs.length === 1)
  s.runs[0].finish()
  await done
  const running = s.jobs.slice(job('b'), 'page')
  const waiting = s.jobs.slice(job('c'), 'page')
  await s.until(() => s.runs.length === 2)
  s.jobs.releaseAll()
  assert.deepEqual(
    (await readdir(s.base)).filter((n) => n.startsWith('job-')),
    [],
  )
  assert.equal(((await running) as { error: { code: string } }).error.code, 'canceled')
  assert.equal(((await waiting) as { error: { code: string } }).error.code, 'canceled')
})

test('only the two outputs of a job are served, by its token', async () => {
  const s = await setup()
  const done = s.jobs.slice(job('a'), 'page')
  await s.until(() => s.runs.length === 1)
  s.runs[0].finish()
  const token = path(await done).split('/')[0]
  assert.ok(s.jobs.file(`${token}/plate.gcode`))
  assert.equal(s.jobs.file(`${token}/plate.statistics.json`), undefined)
  for (const bad of [
    `${token}`,
    `${token}/`,
    `${token}/../plate.gcode`,
    `${token}/plate.gcode/x`,
    `${token}/orca.log`,
    `${token}/__proto__`,
    `x/plate.gcode`,
    '',
  ]) {
    assert.equal(s.jobs.file(bad), undefined, bad)
  }
})

test('without a usable OrcaSlicer a job fails as missing, saying why', async () => {
  const missing = await setup({ install: undefined })
  const result = await missing.jobs.slice(job('a'), 'page')
  assert.ok(!result.ok && result.error.code === 'missing' && /isn’t installed/.test(result.error.message))
  const unusable = await setup({
    install: undefined,
    status: { state: 'unusable', path: '/x', problem: 'It is too old.' },
  })
  assert.deepEqual(await unusable.jobs.slice(job('a'), 'page'), {
    ok: false,
    error: { code: 'missing', message: 'It is too old.' },
  })
})

test('a job that fails validation touches nothing', async () => {
  const s = await setup()
  const result = await s.jobs.slice({ ...job('a'), parts: [{ name: 'x', stl: new ArrayBuffer(3) }] }, 'page')
  assert.equal(result.ok, false)
  assert.deepEqual(await readdir(s.base), [])
  assert.equal(s.runs.length, 0)
})

test('the job folder root is private, and what a crash left behind is cleared', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'zplane-root-'))
  temporary.push(parent)
  const root = join(parent, 'root')
  assert.equal(await prepareRoot(root), root)
  assert.equal((await lstat(root)).mode & 0o777, 0o700)
  await mkdir(join(root, 'job-left'))
  await writeFile(join(root, 'job-left', 'plate_1.gcode'), 'x')
  assert.equal(await prepareRoot(root), root)
  assert.deepEqual(await readdir(root), [])
  // A link, or a folder others can write to, is not used.
  const link = join(parent, 'link')
  await symlink(root, link)
  const instead = await prepareRoot(link)
  temporary.push(instead)
  assert.notEqual(instead, link)
  assert.ok((await lstat(instead)).isDirectory())
  assert.notEqual(jobRoot('/a'), jobRoot('/b'))
  assert.equal(jobRoot('/a'), jobRoot('/a'))
})

test('two jobs run at once only on a computer with the memory and cores for it', () => {
  assert.equal(defaultConcurrency(32 * 2 ** 30, 10), 2)
  assert.equal(defaultConcurrency(8 * 2 ** 30, 10), 1)
  assert.equal(defaultConcurrency(32 * 2 ** 30, 4), 1)
})
