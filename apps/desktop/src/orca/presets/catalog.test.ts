import assert from 'node:assert/strict'
import { chmod, cp, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { needsProfiles, orca } from '../testing/installed.ts'
import { writeOpc } from '../testing/opc-writer.ts'
import { PresetCatalog } from './catalog.ts'
import { PresetLibrary } from './library.ts'

const fixtures = join(import.meta.dirname, '..', 'testing', 'fixtures')
const profiles = join(fixtures, 'profiles')
const data = join(fixtures, 'orca-data')
const catalog = (folders = [profiles], dataDir: string | undefined = data) =>
  new PresetCatalog({ library: new PresetLibrary(folders), dataDir })
const acme = 'Acme One (0.4 nozzle)'

const temporary: string[] = []
const folder = async () => {
  const path = await mkdtemp(join(tmpdir(), 'zplane-catalog-'))
  temporary.push(path)
  return path
}
after(async () => {
  for (const path of temporary) {
    await chmod(path, 0o755).catch(() => {})
    await rm(path, { recursive: true, force: true })
  }
})

test('the base for a printer is its flattened machine, process and filament', async () => {
  const base = await catalog().resolveBase({
    machine: ['Nope', acme],
    layerHeight: 0.2,
    filament: ['Acme PLA @Acme One'],
  })
  assert.equal(base.machine?.name, acme)
  assert.equal(base.machine?.source, 'system')
  assert.equal(base.machine?.config.printable_height, '250')
  assert.equal(base.machine?.config.printer_technology, 'FFF')
  for (const key of ['name', 'inherits', 'from', 'type', 'setting_id', 'instantiation', 'version']) {
    assert.ok(!(key in base.machine!.config), key)
  }
  // The printer's default process wins among those of the same height; includes come after
  // the parent and before the preset's own settings.
  assert.equal(base.process?.name, '0.20mm Standard @Acme One')
  assert.equal(base.process?.config.wall_loops, '3')
  assert.deepEqual(base.process?.config.outer_wall_speed, ['120'])
  assert.equal(base.process?.config.sparse_infill_density, '15%')
  assert.ok(!('renamed_from' in base.process!.config) && !('include' in base.process!.config))
  // A vendor filament builds on the filament library and keeps its id.
  assert.equal(base.filament?.name, 'Acme PLA @Acme One')
  assert.deepEqual(base.filament?.config.nozzle_temperature, ['205'])
  assert.deepEqual(base.filament?.config.filament_diameter, ['1.75'])
  assert.equal(base.filament?.config.filament_id, 'ACPLA')
  assert.equal(base.problem, undefined)
})

test('the process closest to the layer height is chosen, conditions included', async () => {
  const pick = async (layerHeight: number) =>
    (await catalog().resolveBase({ machine: [acme], layerHeight, filament: [] })).process?.name
  assert.equal(await pick(0.1), '0.12mm Fine @Acme One')
  assert.equal(await pick(0.16), '0.16mm Acme Nozzle Condition')
  assert.equal(await pick(0.3), '0.20mm Standard @Acme One')
})

test('a process named outright may be the user’s own, or one known by an old name', async () => {
  const own = await catalog().resolveBase({
    machine: [acme],
    layerHeight: 0.2,
    process: '0.20mm Standard @Acme One - Mine',
    filament: ['My PLA'],
  })
  assert.equal(own.process?.source, 'user')
  assert.equal(own.process?.config.ironing_type, 'topmost')
  assert.equal(own.process?.config.wall_loops, '3')
  assert.equal(own.filament?.source, 'user')
  assert.deepEqual(own.filament?.config.nozzle_temperature, ['215'])
  const renamed = await catalog().resolveBase({
    machine: [acme],
    layerHeight: 0.2,
    process: '0.20mm Normal @Acme One',
    filament: [],
  })
  assert.equal(renamed.process?.name, '0.20mm Standard @Acme One')
  const old = await catalog().resolveBase({
    machine: [acme],
    layerHeight: 0.2,
    process: 'Old Name',
    filament: [],
  })
  assert.equal(old.process?.config.wall_loops, '6')
})

test('what is not installed is left out', async () => {
  const none = await catalog().resolveBase({
    machine: ['Acme Unlisted (0.4 nozzle)'],
    layerHeight: 0.2,
    filament: ['Nope'],
  })
  assert.deepEqual(none, {})
  const orphan = await catalog().resolveBase({
    machine: [acme],
    layerHeight: 0.2,
    process: 'Orphan',
    filament: [],
  })
  assert.equal(orphan.process, undefined)
  const filamentOnly = await catalog().resolveBase({
    machine: [],
    layerHeight: 0.2,
    filament: ['Generic ABS @System'],
  })
  assert.deepEqual(Object.keys(filamentOnly), ['filament'])
})

test('choices list the user’s presets first, then the vendor’s made for the printer', async () => {
  const choices = await catalog().choices([acme])
  assert.deepEqual(choices.machine, { name: acme, source: 'system' })
  assert.deepEqual(
    choices.process.map((c) => [c.name, c.source, c.layerHeight]),
    [
      ['0.20mm Standard @Acme One - Mine', 'user', 0.2],
      ['Old Name', 'user', 0.2],
      ['0.12mm Fine @Acme One', 'system', 0.12],
      ['0.16mm Acme Nozzle Condition', 'system', 0.16],
      ['0.20mm Draft @Acme One', 'system', 0.2],
      ['0.20mm Standard @Acme One', 'system', 0.2],
    ],
  )
  // The library's Generic PLA stands aside for the vendor's own; PETG is suggested for the model.
  assert.deepEqual(
    choices.filament.map((c) => [c.name, c.source]),
    [
      ['My PLA', 'user'],
      ['Acme PLA @Acme One', 'system'],
      ['Generic PETG @System', 'system'],
      ['Generic PLA @Acme One', 'system'],
    ],
  )
})

test('a user’s printer goes with what its parent goes with', async () => {
  const choices = await catalog().choices(['My Acme'])
  assert.deepEqual(choices.machine, { name: 'My Acme', source: 'user' })
  assert.ok(choices.process.some((c) => c.name === '0.20mm Standard @Acme One'))
  const base = await catalog().resolveBase({ machine: ['My Acme'], layerHeight: 0.2, filament: [] })
  assert.equal(base.machine?.config.printable_height, '240')
  assert.equal(base.process?.name, '0.20mm Standard @Acme One')
})

test('an unknown printer has empty lists', async () => {
  assert.deepEqual(await catalog().choices(['Nope']), { process: [], filament: [] })
  assert.deepEqual(await catalog([], undefined).choices([acme]), { process: [], filament: [] })
})

test('the user’s data folder is only read', async () => {
  const copy = await folder()
  await cp(data, copy, { recursive: true })
  // Nothing in it may be written: make every file and folder read-only.
  const { readdir, stat } = await import('node:fs/promises')
  const lock = async (path: string) => {
    if ((await stat(path)).isDirectory()) for (const name of await readdir(path)) await lock(join(path, name))
    await chmod(path, (await stat(path)).isDirectory() ? 0o555 : 0o444)
  }
  await lock(copy)
  const choices = await catalog([profiles], copy).choices([acme])
  assert.equal(choices.process[0].name, '0.20mm Standard @Acme One - Mine')
  const unlock = async (path: string) => {
    await chmod(path, (await stat(path)).isDirectory() ? 0o755 : 0o644)
    if ((await stat(path)).isDirectory())
      for (const name of await readdir(path)) await unlock(join(path, name))
  }
  await unlock(copy)
})

test('the newer copy of a vendor wins, and a damaged copy gives way to a good one', async () => {
  const newer = await folder()
  const archive = (version: string, wall: string) =>
    writeOpc({
      vendor: 'Acme',
      version,
      process: [
        {
          name: 'fdm_process_common',
          instantiation: 'false',
          settings: { wall_loops: { type: 'string', value: wall } },
        },
      ],
    })
  await writeFile(join(newer, 'Acme.opc'), archive('01.00.00.03', '7'))
  const library = new PresetLibrary([profiles, newer])
  assert.equal((await library.vendor('Acme'))?.version, '01.00.00.03')
  // Equal versions: the first folder's copy.
  await writeFile(join(newer, 'Acme.opc'), archive('01.00.00.02', '7'))
  await utimes(newer, new Date(), new Date(Date.now() + 2000))
  assert.equal((await library.vendor('Acme'))?.path, join(profiles, 'Acme.json'))
  // A newer copy that cannot be read: the older one is used.
  const bytes = archive('09.00.00.00', '7')
  bytes[bytes.length - 3] ^= 0xff
  await writeFile(join(newer, 'Acme.opc'), bytes)
  await utimes(newer, new Date(), new Date(Date.now() + 4000))
  assert.equal((await library.vendor('Acme'))?.version, '01.00.00.02')
})

test('a vendor installed or updated while Zplane runs is noticed', async () => {
  const live = await folder()
  const library = new PresetLibrary([live])
  assert.equal(await library.vendor('Acme'), undefined)
  await cp(profiles, live, { recursive: true })
  await utimes(live, new Date(), new Date(Date.now() + 2000))
  assert.equal((await library.vendor('Acme'))?.version, '01.00.00.02')
  const first = await library.vendor('Acme')
  assert.equal(await library.vendor('Acme'), first)
})

test('presets that cannot be read are reported, never a crash', async () => {
  const broken = await folder()
  const bytes = writeOpc({ vendor: 'Acme', version: '01.00.00.09', machine: [{ name: acme }] })
  new DataView(bytes.buffer).setUint32(4, 3, true)
  await writeFile(join(broken, 'Acme.opc'), bytes)
  const base = await catalog([broken], undefined).resolveBase({
    machine: [acme],
    layerHeight: 0.2,
    filament: [],
  })
  assert.equal(base.machine, undefined)
  assert.match(base.problem ?? '', /Acme: unsupported preset format/)
  const choices = await catalog([broken], undefined).choices([acme])
  assert.match(choices.problem ?? '', /unsupported preset format/)
})

test('a preset that inherits from itself is refused', async () => {
  const loop = await folder()
  await writeFile(
    join(loop, 'Loop.opc'),
    writeOpc({ vendor: 'Loop', version: '1', process: [{ name: 'Round @Loop', inherits: 'Round @Loop' }] }),
  )
  const library = new PresetLibrary([loop])
  const found = await library.find('process', 'Round @Loop')
  assert.ok(found)
  await assert.rejects(library.flatten(found), /inherits from itself/)
})

test('the owner’s printers resolve from the installed OrcaSlicer', { skip: needsProfiles }, async () => {
  const installed = new PresetCatalog({
    library: new PresetLibrary([orca!.profiles!, ...(orca!.dataDir ? [join(orca!.dataDir, 'system')] : [])]),
    dataDir: orca!.dataDir,
  })
  const k1 = await installed.resolveBase({
    machine: ['Creality K1 (0.4 nozzle)'],
    layerHeight: 0.2,
    filament: ['Generic PLA @Creality', 'Generic PLA @System'],
  })
  assert.equal(k1.machine?.name, 'Creality K1 (0.4 nozzle)')
  assert.equal(k1.process?.name, '0.20mm Standard @Creality K1 (0.4 nozzle)')
  assert.ok(k1.filament)
  assert.equal(k1.machine?.config.printer_model, 'Creality K1')
  const ender = await installed.choices(['Creality Ender-5 Pro (2019) 0.4 nozzle'])
  assert.ok(ender.process.length > 0 && ender.filament.length > 0)
})
