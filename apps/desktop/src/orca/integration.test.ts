// Slicing with the real OrcaSlicer installed on this computer. Skipped when there is none.
// Other tests may run OrcaSlicer at the same time, so nothing here depends on how fast it is.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { OrcaConfig, OrcaProgress, OrcaStatus } from '@zplane/bridge'
import { Jobs, type SliceResult } from './jobs.ts'
import type { Install } from './locate.ts'
import { PresetCatalog } from './presets/catalog.ts'
import { PresetLibrary } from './presets/library.ts'
import { readGcode } from './testing/gcode.ts'
import { needsOrca, needsProfiles, orca } from './testing/installed.ts'
import { box, torus } from './testing/meshes.ts'

const minutes = 60_000
const fixtures = join(import.meta.dirname, 'testing', 'fixtures', 'klipper')
const settings = async () => ({
  machine: JSON.parse(await readFile(join(fixtures, 'machine.json'), 'utf8')) as OrcaConfig,
  process: JSON.parse(await readFile(join(fixtures, 'process.json'), 'utf8')) as OrcaConfig,
  filament: JSON.parse(await readFile(join(fixtures, 'filament.json'), 'utf8')) as OrcaConfig,
})

const temporary: string[] = []
after(async () => {
  for (const path of temporary) await rm(path, { recursive: true, force: true })
})

async function setup(install: Install | null = orca ?? null) {
  const base = await mkdtemp(join(tmpdir(), 'zplane-orca-it-'))
  temporary.push(base)
  const root = join(base, 'jobs')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(root)
  const progress: OrcaProgress[] = []
  const status: OrcaStatus = install
    ? { state: 'ready', path: install.path, version: install.version }
    : { state: 'missing' }
  const jobs = new Jobs<null>({
    root: Promise.resolve(root),
    // Zplane's own data folder for OrcaSlicer, never the user's.
    dataDir: join(base, 'orca-data'),
    concurrency: 2,
    locate: async () => ({ status, ...(install && { install }) }),
    progress: (_owner, p) => progress.push(p),
  })
  const gcodeOf = async (result: SliceResult) => {
    assert.ok(result.ok, JSON.stringify(result))
    const path = new URL(result.value.gcodeUrl).pathname.replace(/^\/orca\//, '')
    return readFile(jobs.file(path)!, 'utf8')
  }
  return { base, root, jobs, progress, gcodeOf }
}

let next = 0
const job = async (
  parts: [string, ArrayBuffer][],
  change: Partial<Record<'machine' | 'process' | 'filament', OrcaConfig>> = {},
) => {
  const s = await settings()
  return {
    id: `job-${next++}`,
    parts: parts.map(([name, stl]) => ({ name, stl })),
    machine: { ...s.machine, ...change.machine },
    process: { ...s.process, ...change.process },
    filament: { ...s.filament, ...change.filament },
  }
}
const failure = (result: SliceResult) => {
  assert.ok(!result.ok, 'expected a failure')
  return result.error
}

test('a small model is sliced where it was placed', { skip: needsOrca, timeout: 5 * minutes }, async () => {
  const s = await setup()
  const result = await s.jobs.slice(await job([['Block', box([30, 40, 0], [50, 70, 6])]]), null)
  const { bounds, printing } = readGcode(await s.gcodeOf(result))
  // Walls sit half a line width inside the model's outline.
  for (const [got, want] of [
    [bounds.minX, 30],
    [bounds.maxX, 50],
    [bounds.minY, 40],
    [bounds.maxY, 70],
  ]) {
    assert.ok(Math.abs(got - want) < 0.6, `${JSON.stringify(bounds)}`)
  }
  assert.deepEqual(printing, ['Block.stl'])
  assert.ok(result.ok && result.value.bytes > 1000 && result.value.statisticsUrl && result.value.elapsed > 0)
  const stats = s.jobs.file(new URL(result.value.statisticsUrl).pathname.replace(/^\/orca\//, ''))!
  assert.equal(JSON.parse(await readFile(stats, 'utf8')).objects[0].name, 'Block.stl')
  // OrcaSlicer wrote nothing to its data folder, and the models are gone from the job folder.
  assert.deepEqual(existsSync(join(s.base, 'orca-data')) ? await readdir(join(s.base, 'orca-data')) : [], [])
})

test('progress arrives and only rises', { skip: needsOrca, timeout: 5 * minutes }, async () => {
  const s = await setup()
  const result = await s.jobs.slice(await job([['Ring', torus(600, 300)]]), null)
  assert.ok(result.ok, JSON.stringify(result))
  const fractions = s.progress.map((p) => p.fraction)
  assert.ok(fractions.length >= 3, `only ${fractions.length} progress events`)
  assert.ok(
    fractions.every((f, i) => i === 0 || f >= fractions[i - 1]),
    fractions.join(' '),
  )
  assert.equal(fractions.at(-1), 1)
  assert.ok(s.progress.some((p) => p.stage === 'Generating G-code'))
})

test(
  'a heavy slice is canceled promptly and its files deleted',
  { skip: needsOrca, timeout: 5 * minutes },
  async () => {
    const s = await setup()
    const slow = {
      layer_height: '0.06',
      wall_loops: '4',
      sparse_infill_density: '40%',
      sparse_infill_pattern: 'gyroid',
      enable_support: '1',
      support_type: 'tree(auto)',
    }
    const id = 'heavy'
    const pending = s.jobs.slice({ ...(await job([['Ring', torus(900, 450)]], { process: slow })), id }, null)
    // Wait until it is well into slicing.
    for (let i = 0; i < 600 && !s.progress.some((p) => p.fraction > 0.1); i++)
      await new Promise((r) => setTimeout(r, 50))
    const folders = await readdir(s.root)
    assert.equal(folders.length, 1)
    const canceledAt = performance.now()
    s.jobs.cancel(id)
    const result = await pending
    assert.equal(failure(result).code, 'canceled')
    assert.ok(performance.now() - canceledAt < 10_000)
    for (let i = 0; i < 100 && existsSync(join(s.root, folders[0])); i++)
      await new Promise((r) => setTimeout(r, 50))
    assert.equal(existsSync(join(s.root, folders[0])), false)
  },
)

test(
  'each kind of failure is reported with its code',
  { skip: needsOrca, timeout: 10 * minutes },
  async () => {
    const s = await setup()
    const settingsError = failure(
      await s.jobs.slice(
        await job([['A', box([10, 10, 0], [20, 20, 5])]], { process: { layer_height: 'abc' } }),
        null,
      ),
    )
    assert.equal(settingsError.code, 'settings')
    assert.match(settingsError.message, /“abc” for “Layer height”/)
    const tooThick = failure(
      await s.jobs.slice(
        await job([['A', box([10, 10, 0], [20, 20, 5])]], { process: { layer_height: '0.6' } }),
        null,
      ),
    )
    assert.equal(tooThick.code, 'settings')

    const partly = failure(
      await s.jobs.slice(
        await job([
          ['In', box([10, 10, 0], [20, 20, 5])],
          ['Edge', box([210, 10, 0], [230, 20, 5])],
        ]),
        null,
      ),
    )
    assert.deepEqual(
      [partly.code, partly.message],
      ['placement', '“Edge” lies partly outside the bed. Move it fully onto the bed.'],
    )
    const large = failure(await s.jobs.slice(await job([['Plank', box([0, 10, 0], [240, 30, 5])]]), null))
    assert.deepEqual(
      [large.code, large.message],
      ['placement', '“Plank” is 240 mm × 20 mm, larger than the bed (220 mm × 220 mm).'],
    )
    const tall = failure(await s.jobs.slice(await job([['Tower', box([10, 10, 0], [20, 20, 300])]]), null))
    assert.equal(tall.code, 'placement')
    const far = failure(
      await s.jobs.slice(
        await job([
          ['In', box([10, 10, 0], [20, 20, 5])],
          ['Far', box([400, 400, 0], [410, 410, 5])],
        ]),
        null,
      ),
    )
    assert.deepEqual(
      [far.code, far.message],
      ['placement', '“Far” lies outside the bed. Move it onto the bed.'],
    )

    const thin = failure(await s.jobs.slice(await job([['Sheet', box([10, 10, 0], [20, 20, 0.05])]]), null))
    assert.equal(thin.code, 'empty')

    // Two blocks with a gap between them, in one part: OrcaSlicer refuses the empty layers.
    const lower = new Uint8Array(box([20, 20, 0], [40, 40, 5]))
    const upper = new Uint8Array(box([20, 20, 10], [40, 40, 15]))
    const gap = new Uint8Array(84 + 50 * 24)
    new DataView(gap.buffer).setUint32(80, 24, true)
    gap.set(lower.subarray(84), 84)
    gap.set(upper.subarray(84), 84 + 50 * 12)
    const gapped = failure(await s.jobs.slice(await job([['Bracket', gap.buffer]]), null))
    assert.equal(gapped.code, 'failed')
    assert.match(gapped.message, /“Bracket” has nothing to print between 5 and 10\.2 mm/)
    assert.ok(gapped.detail && gapped.detail.includes('empty layers'))

    // OrcaSlicer uninstalled while Zplane runs.
    const gone = await setup({
      ...orca!,
      command: join(s.base, 'gone', 'OrcaSlicer'),
      executable: join(s.base, 'gone', 'OrcaSlicer'),
    })
    assert.equal(
      failure(await gone.jobs.slice(await job([['A', box([10, 10, 0], [20, 20, 5])]]), null)).code,
      'missing',
    )
    const none = await setup(null)
    assert.equal(
      failure(await none.jobs.slice(await job([['A', box([10, 10, 0], [20, 20, 5])]]), null)).code,
      'missing',
    )
  },
)

test(
  'two parts keep their places and come out as two named objects',
  { skip: needsOrca, timeout: 5 * minutes },
  async () => {
    const s = await setup()
    const result = await s.jobs.slice(
      await job([
        ['Left Foot', box([20, 30, 0], [40, 50, 4])],
        ['Right Foot', box([150, 120, 0], [180, 160, 8])],
      ]),
      null,
    )
    const { objects, printing } = readGcode(await s.gcodeOf(result))
    assert.deepEqual(printing.sort(), ['Left Foot.stl', 'Right Foot.stl'])
    assert.equal(objects.length, 2)
    const center = (name: string) => objects.find((o) => o.name.startsWith(name))?.center
    const left = center('Left_Foot')
    const right = center('Right_Foot')
    assert.ok(left && Math.abs(left[0] - 30) < 1 && Math.abs(left[1] - 40) < 1, JSON.stringify(objects))
    assert.ok(right && Math.abs(right[0] - 165) < 1 && Math.abs(right[1] - 140) < 1, JSON.stringify(objects))
  },
)

test(
  'hostile part names stay inside the job folder and still slice',
  { skip: needsOrca, timeout: 5 * minutes },
  async () => {
    const s = await setup()
    const names = ['../x', '--help', 'n'.repeat(300), 'Rocket 🚀', '-', 'CON']
    const result = await s.jobs.slice(
      await job(
        names.map((name, i): [string, ArrayBuffer] => [
          name,
          box([10 + i * 30, 10, 0], [30 + i * 30, 30, 3]),
        ]),
      ),
      null,
    )
    const { printing } = readGcode(await s.gcodeOf(result))
    assert.equal(printing.length, names.length)
    assert.ok(
      printing.includes('_x.stl') && printing.includes('help.stl') && printing.includes('Rocket 🚀.stl'),
    )
    assert.ok(printing.includes('n'.repeat(80) + '.stl'))
    // Nothing appeared next to the job folders.
    assert.deepEqual(
      (await readdir(s.base)).sort(),
      ['jobs', 'orca-data'].filter((n) => existsSync(join(s.base, n))),
    )
    assert.equal((await readdir(s.root)).length, 1)
  },
)

test(
  'the K1 base from the installed OrcaSlicer slices',
  { skip: needsProfiles, timeout: 5 * minutes },
  async () => {
    const install = orca!
    const catalog = new PresetCatalog({
      library: new PresetLibrary([
        install.profiles!,
        ...(install.dataDir ? [join(install.dataDir, 'system')] : []),
      ]),
      dataDir: install.dataDir,
    })
    const base = await catalog.resolveBase({
      machine: ['Creality K1 (0.4 nozzle)'],
      layerHeight: 0.2,
      filament: ['Creality Generic PLA', 'Generic PLA @System'],
    })
    assert.ok(base.machine && base.process && base.filament, JSON.stringify(Object.keys(base)))
    const s = await setup()
    const slice = async (process: OrcaConfig) =>
      s.jobs.slice(
        {
          id: `k1-${next++}`,
          parts: [{ name: 'Calibration Cube', stl: box([100, 100, 0], [120, 120, 20]) }],
          machine: base.machine!.config,
          process,
          filament: base.filament!.config,
        },
        null,
      )
    const result = await slice(base.process!.config)
    const gcode = await s.gcodeOf(result)
    assert.match(gcode, /; layer_height = 0\.2\b/)
    assert.match(gcode, /; printer_model = Creality K1\b/)
    // The owner's own process, when this computer has it.
    const choices = await catalog.choices(['Creality K1 (0.4 nozzle)'])
    const own = choices.process.find((c) => c.source === 'user')
    if (own) {
      const mine = await catalog.resolveBase({
        machine: ['Creality K1 (0.4 nozzle)'],
        layerHeight: 0.2,
        process: own.name,
        filament: [],
      })
      assert.equal(mine.process?.source, 'user')
      assert.ok((await slice(mine.process!.config)).ok)
    }
  },
)
