import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateJob, type ValidPart } from './job.ts'
import {
  bedOf,
  collectWarnings,
  failureOf,
  humanize,
  LogFacts,
  missingParts,
  missingPartsFailure,
  placementProblems,
  signedExitCode,
  type JobContext,
  type RunRecord,
} from './outcome.ts'
import { box } from './testing/meshes.ts'

const machine = { printable_area: ['0x0', '220x0', '220x220', '0x220'], printable_height: '250' }

function parts(...list: [string, ArrayBuffer][]): ValidPart[] {
  const result = validateJob({
    id: 'a',
    parts: list.map(([name, stl]) => ({ name, stl })),
    machine,
    process: {},
    filament: {},
  })
  assert.ok(result.ok)
  return result.value.parts
}

const context = (p: ValidPart[] = parts(['Gear', box([10, 10, 0], [20, 20, 5])])): JobContext => ({
  parts: p,
  files: { machine: '/j/machine.json', process: '/j/process.json', filament: '/j/filament.json' },
  machine,
  executable: '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer',
})

function record(change: Partial<Omit<RunRecord, 'log'>> & { log?: string[] } = {}): RunRecord {
  const log = new LogFacts()
  for (const line of change.log ?? []) log.line(line)
  log.end()
  return { code: 0, signal: null, stdout: '', stderr: '', ...change, log }
}

const outcome = (run: RunRecord, ctx = context()) => {
  const failure = failureOf(run, ctx)
  return failure && { code: failure.code, message: failure.message }
}

test('exit statuses are read back as OrcaSlicer’s negative codes', () => {
  assert.equal(signedExitCode(0), 0)
  assert.equal(signedExitCode(251), -5)
  assert.equal(signedExitCode(156), -100)
  assert.equal(signedExitCode(206), -50)
  assert.equal(signedExitCode(0xfffffffb), -5)
  assert.equal(signedExitCode(0xc0000005), -1073741819)
})

test('warnings are collected from the log, including ones that run over several lines', () => {
  const facts = new LogFacts()
  for (const line of [
    'plate 1: found NON_CRITICAL slicing warnings: It seems object gear.stl has floating regions. Please re-orient the object or enable support generation.',
    'plate 1: found slicing warnings: The object has empty layers between 5 and 10.2 and can’t be printed.',
    'Object: gear.stl',
    'Parts of the object at these heights may be too thin or the object may have a faulty mesh., no_check=0',
    'got warnings: Detected print speed exceeds max volumetric speed.',
    'update_slice_result_valid_state: plate 1 , update slice result from 0 to 0',
  ])
    facts.line(line)
  facts.end()
  assert.deepEqual(facts.warnings, [
    'It seems object gear.stl has floating regions. Please re-orient the object or enable support generation.',
    'The object has empty layers between 5 and 10.2 and can’t be printed.\nObject: gear.stl\nParts of the object at these heights may be too thin or the object may have a faulty mesh.',
    'Detected print speed exceeds max volumetric speed.',
  ])
})

test('warnings shown to the user name parts as the user did, once each, without noise', () => {
  const run = record({
    log: [
      'plate 1: found NON_CRITICAL slicing warnings: It seems object gear.stl has floating regions.',
      'plate 1: found NON_CRITICAL slicing warnings: It seems object gear.stl has floating regions.',
      'plate 1: found NON_CRITICAL slicing warnings: Not precalculated Collision requested, layer 3',
    ],
    stderr:
      'warning: /j/process.json: value "banana" for sparse_infill_pattern is not valid, using "crosshatch" instead\n',
  })
  assert.deepEqual(collectWarnings(run, context(parts(['gear', box([0, 0, 0], [1, 1, 1])]))), [
    'It seems “gear” has floating regions.',
    'OrcaSlicer didn’t recognize “banana” for “Sparse infill pattern” in the process settings and used “crosshatch” instead.',
  ])
})

test('a part’s file name is replaced with its own name, longest first', () => {
  const p = parts(['Lid', box([0, 0, 0], [1, 1, 1])], ['Lid 2', box([0, 0, 0], [1, 1, 1])])
  assert.equal(humanize('object Lid 2.stl and Lid.stl', p), '“Lid 2” and “Lid”')
})

test('a clean exit is no failure', () => {
  assert.equal(failureOf(record(), context()), undefined)
})

test('OrcaSlicer that cannot be started is missing', () => {
  const gone = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  assert.equal(outcome(record({ code: null, spawnError: gone }))?.code, 'missing')
  assert.match(outcome(record({ code: null, spawnError: gone }))?.message ?? '', /moved or uninstalled/)
})

test('settings OrcaSlicer rejects are reported as settings, naming the value', () => {
  const invalid = outcome(
    record({
      code: 251,
      log: [
        'load_from_json: parse /j/process.json got a generic exception, reason = Invalid value provided for parameter layer_height: abc',
      ],
    }),
  )
  assert.deepEqual(invalid, {
    code: 'settings',
    message: 'The process settings have a value OrcaSlicer can’t read: “abc” for “Layer height”.',
  })
  assert.equal(
    outcome(record({ code: 251, stderr: "operator():file /j/machine.json's from  unsupported" }))?.message,
    'OrcaSlicer couldn’t load the printer settings.',
  )
  assert.deepEqual(
    outcome(
      record({ code: 238, stderr: 'Param values in 3mf/config error: \nwall_loops: invalid value -3' }),
    ),
    {
      code: 'settings',
      message: 'OrcaSlicer doesn’t accept these settings. “Wall loops”: invalid value -3.',
    },
  )
  assert.deepEqual(outcome(record({ code: 205, stderr: 'Layer height cannot exceed nozzle diameter.\n' })), {
    code: 'settings',
    message: 'Layer height cannot exceed nozzle diameter.',
  })
})

test('parts off the bed or too large are placement problems, in the user’s words', () => {
  const off = parts(['Big', box([0, 0, 0], [240, 20, 5])])
  assert.deepEqual(
    outcome(
      record({
        code: 206,
        log: [
          'plate 1: Nothing to be sliced, Either the print is empty or no object is fully inside the print volume before apply.',
        ],
      }),
      context(off),
    ),
    {
      code: 'placement',
      message: '“Big” is 240 mm × 20 mm, larger than the bed (220 mm × 220 mm).',
    },
  )
  const partly = parts(['In', box([10, 10, 0], [20, 20, 5])], ['Edge', box([210, 10, 0], [230, 20, 5])])
  assert.deepEqual(
    outcome(
      record({ code: 204, log: ['plate 1: Found Object Edge.stl partly inside, can not be sliced.'] }),
      context(partly),
    ),
    {
      code: 'placement',
      message: '“Edge” lies partly outside the bed. Move it fully onto the bed.',
    },
  )
  const tall = parts(['Tower', box([10, 10, 0], [20, 20, 300])])
  assert.match(
    outcome(record({ code: 206 }), context(tall))?.message ?? '',
    /“Tower” is 300 mm tall, and the printer can print up to 250 mm/,
  )
  assert.equal(
    outcome(record({ code: 206, log: ['plate 1: Nothing to be sliced, nothing after apply'] }))?.code,
    'empty',
  )
})

test('a skirt that runs off the bed is a placement problem that says so', () => {
  // The parts themselves fit, so "move the model onto the bed" would be the wrong advice.
  const failure = outcome(
    record({ code: 154, log: ['plate 1: found gcode in unprintable area of the printers!'] }),
  )
  assert.equal(failure?.code, 'placement')
  assert.match(failure?.message ?? '', /outside the bed.*skirt.*Move the parts in from the edge/)
})

test('a model too thin to slice is empty, one with gaps is named', () => {
  assert.equal(
    outcome(
      record({
        code: 156,
        stderr:
          'No layers were detected. You might want to repair the model or check its size or thickness and retry.\n',
      }),
    )?.code,
    'empty',
  )
  const gap = parts(['Bracket', box([0, 0, 0], [5, 5, 5])])
  assert.deepEqual(
    outcome(
      record({
        code: 156,
        log: [
          'plate 1: found slicing warnings: The object has empty layers between 5 and 10.2 and can’t be printed.',
          'Object: Bracket.stl',
          'Parts of the object at these heights may be too thin or the object may have a faulty mesh., no_check=0',
        ],
      }),
      context(gap),
    ),
    {
      code: 'failed',
      message:
        '“Bracket” has nothing to print between 5 and 10.2 mm, so it can’t be printed. It may be too thin there, or the model may be faulty.',
    },
  )
})

test('crashes, kills and time limits are failures that keep the raw output', () => {
  assert.match(outcome(record({ code: null, signal: 'SIGSEGV' }))?.message ?? '', /crashed/)
  assert.match(outcome(record({ code: null, signal: 'SIGKILL' }))?.message ?? '', /out of memory/)
  assert.match(outcome(record({ code: 0xc0000005 }))?.message ?? '', /crashed/)
  assert.match(
    outcome(record({ code: null, signal: 'SIGTERM', timedOut: { seconds: 600 } }))?.message ?? '',
    /after 10 minutes/,
  )
  const failure = failureOf(
    record({ code: 1, stderr: 'boom\n', stdout: 'run found error, exit', log: ['last words'] }),
    context(),
  )
  assert.equal(failure?.code, 'failed')
  assert.match(failure?.detail ?? '', /Exit code 1[\s\S]*boom[\s\S]*last words[\s\S]*run found error/)
})

test('the bed comes from the printer settings, with OrcaSlicer’s defaults', () => {
  assert.deepEqual(bedOf(machine), { minX: 0, maxX: 220, minY: 0, maxY: 220, height: 250 })
  assert.deepEqual(bedOf({ printable_area: '-5x-5,230x-5,230x230,-5x230' }), {
    minX: -5,
    maxX: 230,
    minY: -5,
    maxY: 230,
    height: 100,
  })
  assert.deepEqual(bedOf({}), { minX: 0, maxX: 200, minY: 0, maxY: 200, height: 100 })
})

test('a part OrcaSlicer left out of a clean run is found and explained', () => {
  const p = parts(['Kept', box([10, 10, 0], [20, 20, 5])], ['Far', box([400, 400, 0], [410, 410, 5])])
  const missing = missingParts(p, ['Kept.stl'])
  assert.deepEqual(
    missing.map((m) => m.name),
    ['Far'],
  )
  assert.deepEqual(missingPartsFailure(missing, context(p)), {
    code: 'placement',
    message: '“Far” lies outside the bed. Move it onto the bed.',
  })
  assert.deepEqual(placementProblems(p.slice(0, 1), machine), [])
})
