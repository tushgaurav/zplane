import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orcaArgs, settingsFile, type RunFiles } from './args.ts'

const files: RunFiles = {
  dataDir: '/tmp/z/data',
  machine: '/tmp/z/job/machine.json',
  process: '/tmp/z/job/process.json',
  filament: '/tmp/z/job/filament.json',
  parts: ['/tmp/z/job/parts/--help.stl', '/tmp/z/job/parts/b.stl'],
  outputDir: '/tmp/z/job/out',
  logFile: '/tmp/z/job/orca.log',
}
const all = { statistics: true, orient: true }

test('the recipe keeps parts where they are and logs progress to a file', () => {
  const args = orcaArgs(files, all)
  const at = (option: string) => args.indexOf(option)
  assert.equal(args[at('--arrange') + 1], '0')
  assert.equal(args[at('--orient') + 1], '0')
  assert.equal(args[at('--slice') + 1], '0')
  assert.equal(args[at('--debug') + 1], '4')
  assert.equal(args[at('--logfile') + 1], files.logFile)
  assert.equal(args[at('--datadir') + 1], files.dataDir)
  assert.equal(args[at('--load-settings') + 1], `${files.machine};${files.process}`)
  assert.equal(args[at('--load-filaments') + 1], files.filament)
  assert.equal(args[at('--outputdir') + 1], files.outputDir)
  // OrcaSlicer runs options in order: the arrange and orient settings must come before slicing.
  assert.ok(at('--arrange') < at('--slice') && at('--orient') < at('--slice'))
  assert.ok(at('--export-statistics') > at('--slice'))
  assert.deepEqual(args.slice(-2), files.parts)
})

test('options this OrcaSlicer lacks are left out', () => {
  const args = orcaArgs(files, { statistics: false, orient: false })
  assert.ok(!args.includes('--orient') && !args.includes('--export-statistics'))
})

test('every path must be absolute, so none can be taken for an option', () => {
  assert.throws(() => orcaArgs({ ...files, parts: ['--help'] }, all))
  assert.throws(() => orcaArgs({ ...files, parts: ['parts/a.stl'] }, all))
  assert.throws(() => orcaArgs({ ...files, outputDir: 'out' }, all))
  assert.throws(() => orcaArgs({ ...files, machine: '/tmp/a;b/machine.json' }, all))
  assert.doesNotThrow(() =>
    orcaArgs({ ...files, parts: ['C:\\jobs\\a.stl', '\\\\server\\share\\b.stl'] }, all),
  )
})

test('a settings file says what it is and has no parent', () => {
  const json = JSON.parse(
    settingsFile('process', { layer_height: '0.2', inherits: 'x', type: 'machine', from: 'system' }),
  )
  assert.deepEqual(json, { layer_height: '0.2', type: 'process', from: 'User', name: 'Zplane process' })
  assert.equal(JSON.parse(settingsFile('filament', { name: 'My PLA' })).name, 'My PLA')
})
