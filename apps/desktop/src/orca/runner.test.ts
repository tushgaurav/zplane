// The runner against small scripts that act like OrcaSlicer, for what the real one does rarely
// or slowly: crashing, hanging, vanishing. Tests with the real OrcaSlicer are in integration.test.ts.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { validateJob } from './job.ts'
import { runJob, timeLimit, type RunOptions } from './runner.ts'
import { box } from './testing/meshes.ts'

const posix = process.platform === 'win32' ? 'the fake OrcaSlicer is a shell script' : false
const temporary: string[] = []
after(async () => {
  for (const path of temporary) await rm(path, { recursive: true, force: true })
})
const folder = async () => {
  const path = await mkdtemp(join(tmpdir(), 'zplane-runner-'))
  temporary.push(path)
  return path
}

/** A program that reads OrcaSlicer's options and then runs `body` in sh, with $log, $out and
 * $parts set. */
async function fake(body: string) {
  const dir = await folder()
  const path = join(dir, 'OrcaSlicer')
  await writeFile(
    path,
    `#!/bin/sh
log=""; out=""; parts=""
while [ $# -gt 0 ]; do
  case "$1" in
    --logfile) log="$2"; shift ;;
    --outputdir) out="$2"; shift ;;
    --*) case "$2" in --*|"") ;; *) shift ;; esac ;;
    *) parts="$parts|$(basename "$1")" ;;
  esac
  shift
done
mkdir -p "$out"
status() { echo "default_status_callback: percent=$1, warning_step=-1, message=$2, message_type=0" >> "$log"; }
${body}
`,
  )
  await chmod(path, 0o755)
  return path
}

const machine = { printable_area: ['0x0', '220x0', '220x220', '0x220'], printable_height: '250' }
function job(parts: [string, ArrayBuffer][] = [['Cube', box([10, 10, 0], [20, 20, 10])]]) {
  const result = validateJob({
    id: 'a',
    parts: parts.map(([name, stl]) => ({ name, stl })),
    machine,
    process: { layer_height: '0.2' },
    filament: {},
  })
  assert.ok(result.ok)
  return result.value
}

async function run(program: string, change: Partial<RunOptions> = {}) {
  const dir = await folder()
  const progress: number[] = []
  const result = await runJob({
    install: {
      command: program,
      prefix: [],
      kind: 'program',
      executable: program,
      can: { statistics: true, orient: true },
    },
    dataDir: join(dir, 'data'),
    folder: join(dir, 'job'),
    job: job(),
    signal: new AbortController().signal,
    onProgress: (state) => progress.push(state.fraction),
    ...change,
  }).catch(async (error: unknown) => {
    throw error
  })
  return { ...result, progress, dir }
}

// runJob expects the job folder to exist.
async function runIn(program: string, change: Partial<RunOptions> = {}) {
  const dir = await folder()
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(dir, 'job'))
  return run(program, { folder: join(dir, 'job'), dataDir: join(dir, 'data'), ...change })
}

const statistics = (names: string) => `echo '{"objects": [${names}]}' > "$out/plate_1.statistics.json"`

test(
  'a clean run gives the G-code, its size, the warnings and rising progress',
  { skip: posix },
  async () => {
    const program = await fake(`
for p in 5 15 25 35 50 70 75 80; do status $p "Generating walls"; sleep 0.05; done
for l in 1 2 3 4 5 6 7 8 9 10; do status 80 "Generating G-code: layer $l"; sleep 0.03; done
echo "plate 1: found NON_CRITICAL slicing warnings: It seems object Cube.stl has a floating cantilever." >> "$log"
echo 'warning: x/process.json: value "banana" for sparse_infill_pattern is not valid, using "crosshatch" instead' >&2
printf 'G28\\nG1 X10\\n' > "$out/plate_1.gcode"
${statistics('{"name": "Cube.stl"}')}
`)
    const { result, progress, timings } = await runIn(program)
    assert.ok(result.ok, JSON.stringify(result))
    assert.equal(result.value.bytes, 11)
    assert.ok(result.value.gcode.endsWith(join('out', 'plate_1.gcode')))
    assert.ok(result.value.statistics?.endsWith('plate_1.statistics.json'))
    assert.deepEqual(result.value.warnings, [
      'It seems “Cube” has a floating cantilever.',
      'OrcaSlicer didn’t recognize “banana” for “Sparse infill pattern” and used “crosshatch” instead.',
    ])
    assert.ok(progress.length > 3)
    assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]))
    assert.equal(progress.at(-1), 1)
    assert.ok(timings.prepare >= 0 && timings.start >= 0 && timings.finish >= 0)
  },
)

test('the models are written under their safe names, and removed once done', { skip: posix }, async () => {
  const program = await fake(`
echo "$parts" > "$out/../parts.txt"
cp "$out/../parts.txt" "$out/plate_1.gcode"
${statistics('{"name": "_x.stl"}, {"name": "help.stl"}')}
`)
  const parts: [string, ArrayBuffer][] = [
    ['../x', box([10, 10, 0], [20, 20, 5])],
    ['--help', box([30, 30, 0], [40, 40, 5])],
  ]
  const { result } = await runIn(program, { job: job(parts) })
  assert.ok(result.ok, JSON.stringify(result))
  const { readFile } = await import('node:fs/promises')
  assert.equal((await readFile(result.value.gcode, 'utf8')).trim(), '|_x.stl|help.stl')
  assert.equal(existsSync(join(result.value.gcode, '..', '..', 'parts')), false)
})

test('a part OrcaSlicer silently left out makes the run a placement failure', { skip: posix }, async () => {
  const program = await fake(`echo G28 > "$out/plate_1.gcode"; ${statistics('{"name": "In.stl"}')}`)
  const { result } = await runIn(program, {
    job: job([
      ['In', box([10, 10, 0], [20, 20, 5])],
      ['Far', box([300, 300, 0], [310, 310, 5])],
    ]),
  })
  assert.deepEqual(result, {
    ok: false,
    error: { code: 'placement', message: '“Far” lies outside the bed. Move it onto the bed.' },
  })
})

test('exit codes and log lines become the contract’s failures', { skip: posix }, async () => {
  const partly = await fake(
    `echo "plate 1: Found Object Cube.stl partly inside, can not be sliced." >> "$log"; echo "run found error, exit"; exit 204`,
  )
  const a = await runIn(partly)
  assert.ok(!a.result.ok)
  assert.equal(a.result.error.code, 'placement')
  assert.match(a.result.error.detail ?? '', /Exit code 204 \(-52\)[\s\S]*partly inside[\s\S]*run found error/)
  const thin = await fake(
    `echo "No layers were detected. You might want to repair the model or check its size or thickness and retry." >&2; exit 156`,
  )
  assert.equal(((await runIn(thin)).result as { error: { code: string } }).error.code, 'empty')
  const settings = await fake(`echo "Layer height cannot exceed nozzle diameter." >&2; exit 205`)
  assert.deepEqual((await runIn(settings)).result.ok ? undefined : (await runIn(settings)).result, {
    ok: false,
    error: {
      code: 'settings',
      message: 'Layer height cannot exceed nozzle diameter.',
      detail: 'Exit code 205 (-51)\n\nError output:\nLayer height cannot exceed nozzle diameter.',
    },
  })
  const nothing = await fake(`exit 0`)
  assert.match(
    ((await runIn(nothing)).result as { error: { message: string } }).error.message,
    /without writing any G-code/,
  )
})

test('a crash is a failure', { skip: posix }, async () => {
  const program = await fake(`status 5 "Slicing mesh"; kill -SEGV $$`)
  const { result } = await runIn(program)
  assert.ok(!result.ok && result.error.code === 'failed' && /crashed/.test(result.error.message))
})

test('a program that is not there any more is missing', async () => {
  const { result } = await runIn(join(tmpdir(), 'zplane-no-such-orca', 'OrcaSlicer'))
  assert.ok(!result.ok && result.error.code === 'missing', JSON.stringify(result))
})

test(
  'a run past its time limit is stopped, even when something it started holds its output',
  { skip: posix },
  async () => {
    // The sleep outlives the script and keeps its output open, as a stuck helper would.
    const program = await fake(`status 5 "Slicing mesh"; sleep 4; echo never`)
    const started = performance.now()
    const { result } = await runIn(program, { timeLimit: 0.5 })
    const seconds = (performance.now() - started) / 1000
    assert.ok(
      !result.ok && result.error.code === 'failed' && /still slicing/.test(result.error.message),
      JSON.stringify(result),
    )
    assert.ok(seconds < 4, `took ${seconds} s`)
  },
)

test('cancel stops the run promptly and resolves as canceled', { skip: posix }, async () => {
  const program = await fake(`status 5 "Slicing mesh"; exec sleep 30`)
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 300)
  const started = performance.now()
  const { result } = await runIn(program, { signal: controller.signal })
  assert.deepEqual(result, { ok: false, error: { code: 'canceled', message: 'Slicing was canceled.' } })
  assert.ok(performance.now() - started < 3000)
  const before = new AbortController()
  before.abort()
  const dir = await folder()
  assert.equal(
    (
      await runJob({
        install: {
          command: program,
          prefix: [],
          kind: 'program',
          executable: program,
          can: { statistics: true, orient: true },
        },
        dataDir: join(dir, 'data'),
        folder: dir,
        job: job(),
        signal: before.signal,
      })
    ).result.ok,
    false,
  )
  assert.deepEqual(await readdir(dir), [])
})

test('the time limit grows with the model and its layers, up to two hours', () => {
  assert.equal(timeLimit(12, 50), 205)
  assert.equal(timeLimit(810_000, 833), 1083)
  assert.equal(timeLimit(10_000_000, 100_000), 7200)
})
