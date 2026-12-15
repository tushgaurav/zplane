import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { schema } from 'three-slicer/data'
import processes from 'three-slicer/data/processes.js'
import { deriveKernelParams, normalizeProjectSettings } from 'three-slicer/settings'
import { initial } from '../project'
import { parameters, runSlice } from './kernel'
import { BoxGeometry } from 'three'
import { buildLibrary } from './orcaLibrary'
import { mapOrcaProcess, mappedKeys, readOrcaFile, upstreamDefaults, type OrcaImport } from './orcaProcess'
import { applyProcess, matchesProcess, parsePreset } from './processPresets'
import { automatic, expertDefaults } from './processSettings'
import type { Settings } from './types'

const library = buildLibrary(processes)
const json = (value: unknown) => strToU8(JSON.stringify(value))
const base: Settings = {
  ...initial().settings,
  printer: 'Custom Marlin',
  bed: [220, 220, 250],
  machine: undefined,
}
const read = (value: unknown, name = 'preset.json') => readOrcaFile(name, json(value))
const map = (value: unknown, s = base) => mapOrcaProcess(read(value)[0], s, library)
const change = (r: OrcaImport, key: string) => [...r.changed, ...r.unchanged].find((c) => c.key === key)
// What a user preset looks like in OrcaSlicer's user folder or its "Process presets (.zip)" export:
// the difference from a system preset, every value a string or a list of strings.
const user = {
  from: 'User',
  inherits: '0.20mm Standard @BBL X1C',
  is_custom_defined: '0',
  name: '0.20mm Standard @BBL X1C - Strong',
  print_settings_id: '0.20mm Standard @BBL X1C - Strong',
  version: '2.3.0.4',
  wall_loops: '4',
  sparse_infill_density: '35%',
  sparse_infill_pattern: 'gyroid',
  outer_wall_speed: ['120'],
  initial_layer_line_width: '120%',
  fuzzy_skin: 'external',
  enable_prime_tower: '0',
}

test('upstream defaults match the OrcaSlicer option schema', () => {
  for (const key of mappedKeys) {
    const value = (schema as Record<string, { default?: unknown }>)[key]?.default
    const expected = typeof value === 'string' && /^0\.?$/.test(value) ? '0' : value
    assert.deepEqual(upstreamDefaults[key], expected, key)
  }
})

test('a user preset inherits its system parent and maps units', () => {
  const r = map(user)
  assert.equal(r.parent, '0.20mm Standard @BBL X1C')
  assert.equal(r.missingParent, undefined)
  assert.equal(r.nozzle, 0.4)
  const { settings: p } = r.preset
  assert.equal(p.walls, 4)
  assert.equal(p.infill, 35)
  assert.equal(p.pattern, 'gyroid')
  // From the parent: 0.2 mm layers, aligned seam, 300 mm/s inner walls as the general speed.
  assert.equal(p.layerHeight, 0.2)
  assert.equal(p.expert?.seam, 'Aligned')
  assert.equal(p.speed, 300)
  assert.equal(p.expert?.outerWallSpeed, 120)
  // 120% of a 0.4 mm nozzle.
  assert.equal(p.expert?.firstLineWidth, 0.48)
  assert.equal(p.travelSpeed, 500)
  assert.deepEqual(change(r, 'wall_loops'), { key: 'wall_loops', label: 'Wall loops', from: '2', to: '4' })
  assert.equal(change(r, 'sparse_infill_density')?.to, '35%')
  // Settings from the file itself are listed apart from those inherited from the parent.
  assert.deepEqual(r.ignored, [
    { group: 'Walls and surfaces', keys: ['fuzzy_skin'] },
    { group: 'Multi-material', keys: ['enable_prime_tower'] },
  ])
  const inherited = r.inherited.flatMap((g) => g.keys)
  assert.ok(inherited.includes('default_acceleration') && inherited.includes('top_surface_speed'))
  assert.equal(r.inherited[0].group, 'Speed and acceleration')
  // Printer, filament and temperatures stay as they were.
  const applied = applyProcess(base, parsePreset(JSON.parse(JSON.stringify(r.preset))))
  for (const key of ['printer', 'material', 'nozzleTemp', 'bedTemp', 'retraction', 'fan'] as const)
    assert.equal(applied[key], base[key])
  assert.ok(matchesProcess(applied, r.preset))
})

test('enums, percentages and per-extruder lists translate to Zplane values', () => {
  const r = map({
    type: 'process',
    name: 'Everything',
    layer_height: '0.16',
    initial_layer_print_height: '0.24',
    line_width: '105%',
    outer_wall_line_width: '0.4',
    inner_wall_line_width: '0',
    sparse_infill_density: 12,
    sparse_infill_pattern: 'adaptivecubic',
    seam_position: 'aligned_back',
    seam_slope_type: 'external',
    wall_sequence: 'outer wall/inner wall',
    wall_generator: 'classic',
    ironing_type: 'topmost',
    ironing_flow: '15%',
    enable_support: '1',
    support_type: 'tree(auto)',
    support_style: 'default',
    support_threshold_angle: '40',
    support_object_xy_distance: '60%',
    brim_type: 'outer_only',
    brim_width: '3',
    skirt_loops: '2',
    infill_direction: '270',
    inner_wall_speed: ['200', '180'],
    gap_infill_speed: ['0'],
    initial_layer_speed: ['35%'],
    spiral_mode: 'false',
  })
  const { settings: p } = r.preset
  assert.equal(r.parent, undefined)
  assert.equal(p.layerHeight, 0.16)
  assert.equal(p.expert?.firstLayerHeight, 0.24)
  assert.equal(p.expert?.lineWidth, undefined) // 105% of 0.4 mm is Zplane's own default
  assert.equal(p.expert?.outerLineWidth, 0.4)
  assert.equal(p.expert?.innerLineWidth, undefined)
  assert.equal(p.infill, 12)
  assert.equal(p.pattern, 'cubic')
  assert.match(change(r, 'sparse_infill_pattern')!.note!, /Adaptive cubic is not available/)
  // Back is Zplane's default, so no override is stored.
  assert.equal(p.expert?.seam, undefined)
  assert.equal(change(r, 'seam_position')?.to, 'Back')
  assert.ok(change(r, 'seam_position')?.note)
  assert.equal(p.expert?.scarfSeam, true)
  assert.equal(p.expert?.wallOrder, 'Outer first')
  assert.equal(p.expert?.wallGenerator, undefined)
  assert.equal(p.ironing, true)
  assert.equal(p.expert?.ironingFlow, 15)
  assert.equal(p.supports, true)
  assert.equal(p.supportStyle, 'organic')
  assert.equal(p.supportAngle, 40)
  assert.deepEqual(r.unreadable, ['support_object_xy_distance'])
  assert.equal(p.brim, true)
  assert.equal(p.brimWidth, 3)
  assert.equal(p.skirt, true)
  assert.equal(p.expert?.skirtLoops, 2)
  assert.equal(p.expert?.infillAngle, 90)
  assert.equal(p.speed, 200)
  // OrcaSlicer reads "35%" in a plain speed list as 35 mm/s.
  assert.equal(p.expert?.firstSpeed, 35)
  assert.match(change(r, 'gap_infill_speed')!.note!, /gap fill off/)
  assert.ok(!p.spiral)
  // Keys the file leaves out take OrcaSlicer's defaults when nothing is inherited.
  assert.equal(p.walls, 2)
  assert.equal(p.topLayers, 4)
  assert.equal(change(r, 'top_shell_layers')?.implied, true)
  for (const [style, type, expected] of [
    ['default', 'normal(auto)', 'grid'],
    ['snug', 'normal(auto)', 'grid'],
    ['tree_slim', 'tree(auto)', 'organic'],
    ['organic', 'normal(auto)', 'organic'],
  ])
    assert.equal(
      map({ type: 'process', support_style: style, support_type: type }).preset.settings.supportStyle,
      expected,
    )
  for (const [type, on] of [
    ['no_brim', false],
    ['auto_brim', false],
    ['outer_and_inner', true],
    ['brim_ears', true],
  ] as const)
    assert.equal(map({ type: 'process', brim_type: type, brim_width: '4' }).preset.settings.brim, on, type)
})

test('values outside Zplane limits are clamped and reported, not rejected', () => {
  const r = map({
    type: 'process',
    name: 'Too much',
    layer_height: '0.5',
    wall_loops: '2.6',
    outer_wall_speed: ['900'],
    travel_speed: '1200',
    initial_layer_speed: ['400'],
    line_width: '0.9',
    support_base_pattern_spacing: '0.1',
    print_flow_ratio: '1.5',
  })
  const clamped = Object.fromEntries(r.clamped.map((c) => [c.key, [c.value, c.to]]))
  assert.deepEqual(clamped, {
    layer_height: ['0.5 mm', '0.32 mm'],
    wall_loops: ['2.6', '3'],
    outer_wall_speed: ['900 mm/s', '600 mm/s'],
    travel_speed: ['1200 mm/s', '800 mm/s'],
    initial_layer_speed: ['400 mm/s', '250 mm/s'],
    line_width: ['0.9 mm', '0.6 mm'],
    support_base_pattern_spacing: ['0.1 mm', '0.2 mm'],
    print_flow_ratio: ['1.5', '1.2'],
  })
  const { settings: p } = r.preset
  assert.equal(p.layerHeight, 0.32)
  assert.equal(p.expert?.outerWallSpeed, 600)
  assert.doesNotThrow(() => applyProcess(base, r.preset))
})

test('a missing parent is named and keeps the current values', () => {
  const s = { ...base, walls: 5, layerHeight: 0.12 }
  const r = map({ ...user, inherits: 'My Old Printer Base', wall_loops: undefined }, s)
  assert.equal(r.missingParent, 'My Old Printer Base')
  assert.equal(r.parent, undefined)
  assert.equal(r.preset.settings.walls, 5)
  assert.equal(r.preset.settings.layerHeight, 0.12)
  assert.equal(r.preset.settings.infill, 35)
  assert.equal(change(r, 'top_shell_layers'), undefined)
})

test('nozzle size comes from the compatible printers and percentages follow it', () => {
  const r = map({ ...user, inherits: '0.30mm Standard @BBL X1C 0.6 nozzle', name: 'Wide' })
  assert.equal(r.nozzle, 0.6)
  assert.equal(r.preset.nozzle, 0.6)
  assert.equal(r.preset.settings.expert?.firstLineWidth, 0.72)
  assert.throws(() => applyProcess(base, r.preset), /0\.6 mm nozzle/)
  const own = map({ type: 'process', name: 'x', compatible_printers: ['Creality K1 (0.8 nozzle)'] })
  assert.equal(own.nozzle, 0.8)
})

test('zip bundles yield their process presets and siblings resolve inheritance', () => {
  const zip = zipSync({
    'bundle_structure.json': json({ bundle_id: 'x', printer_preset_name: 'P' }),
    'printer/P.json': json({ type: 'machine', name: 'P', nozzle_diameter: ['0.4'] }),
    'filament/F.json': json({ type: 'filament', name: 'F', filament_type: ['PLA'] }),
    'process/Base.json': json({ ...user, name: 'Base' }),
    'process/Child.json': json({ type: 'process', name: 'Child', inherits: 'Base', wall_loops: '6' }),
    '__MACOSX/process/._Child.json': strToU8('junk'),
    'process/broken.json': strToU8('{'),
  })
  const found = readOrcaFile('My Printer.orca_printer', zip)
  assert.deepEqual(
    found.map((f) => f.name),
    ['Base', 'Child'],
  )
  const r = mapOrcaProcess(found[1], base, library, found)
  assert.equal(r.parent, 'Base')
  assert.equal(r.preset.settings.walls, 6)
  assert.equal(r.preset.settings.infill, 35)
  assert.equal(r.preset.settings.layerHeight, 0.2)
  assert.throws(() => readOrcaFile('x.zip', zipSync({ 'a.txt': strToU8('hi') })), /no OrcaSlicer process/)
})

test('malformed and hostile files are rejected or reduced to readable settings', () => {
  assert.throws(() => readOrcaFile('x.json', strToU8('{"a":')), /invalid JSON/)
  assert.throws(() => readOrcaFile('x.json', new Uint8Array([0xff, 0xfe, 0x7b])), /invalid JSON/)
  assert.throws(() => read([]), /process preset/)
  assert.throws(() => read('text'), /process preset/)
  assert.throws(() => read({ type: 'filament', name: 'PLA' }), /filament preset/)
  assert.throws(() => read({ type: 'machine', name: 'K1' }), /printer preset/)
  assert.throws(() => read({ type: 'sla_print' }), /process preset/)
  assert.throws(() => read({ unrelated: 1 }), /process preset/)
  assert.throws(() => readOrcaFile('x.json', new Uint8Array(4 * 1024 * 1024 + 1)), /4 MB/)
  assert.throws(() => readOrcaFile('x.zip', new Uint8Array([0x50, 0x4b, 1, 2])), /zip/)
  const many = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => ['k' + i, '1']))
  assert.throws(() => read({ type: 'process', ...many }), /too many/)
  const hostile = JSON.parse(
    '{"type":"process","name":"\\u0000Evil\\nname' +
      'x'.repeat(80) +
      '","__proto__":{"walls":9},"constructor":"x","wall_loops":{"$gt":1},' +
      '"layer_height":["0.2",{"a":1}],"sparse_infill_density":"NaN%","sparse_infill_pattern":"<script>",' +
      '"top_shell_layers":"1e999","bottom_shell_layers":"-4","inherits":"__proto__","outer_wall_speed":["-5"]}',
  )
  const r = mapOrcaProcess(read(hostile)[0], base, library)
  assert.equal(r.name.length, 56)
  assert.ok(!/[\x00-\x1F]/.test(r.name))
  assert.equal(r.missingParent, '__proto__')
  const p = r.preset.settings
  assert.equal(p.walls, base.walls)
  assert.equal(p.layerHeight, base.layerHeight)
  assert.equal(p.infill, base.infill)
  assert.equal(p.pattern, base.pattern)
  assert.equal(p.bottomLayers, 0)
  assert.equal(({} as Record<string, unknown>).walls, undefined)
  assert.deepEqual(r.unreadable, [
    'outer_wall_speed',
    'sparse_infill_density',
    'sparse_infill_pattern',
    'top_shell_layers',
  ])
  assert.ok(r.ignored.flatMap((g) => g.keys).includes('constructor'))
})

// ---- Round trip: Zplane's kernel parameters against three-slicer's own derivation of the same preset. ----

const widths = [
  'line_width',
  'initial_layer_line_width',
  'outer_wall_line_width',
  'inner_wall_line_width',
  'top_surface_line_width',
  'sparse_infill_line_width',
  'internal_solid_infill_line_width',
  'support_line_width',
]
function resolveWidth(p: Record<string, unknown>, key: string, nozzle: number): number {
  const value = String(p[key])
  const n = value.endsWith('%') ? (parseFloat(value) / 100) * nozzle : Number(value)
  return key !== 'line_width' && !n ? resolveWidth(p, 'line_width', nozzle) : +n.toFixed(4)
}
const plainPercent = (v: unknown) => /^\d+(\.\d+)?%$/.test(String(Array.isArray(v) ? v[0] : v))

/** Why a parameter may differ, or undefined when it must not. */
function reason(key: string, upstream: Map<string, unknown> | ReadonlyMap<string, unknown>, r: OrcaImport) {
  const clamped = new Set(r.clamped.map((c) => c.key))
  const noted = new Set(r.changed.filter((c) => c.note).map((c) => c.key))
  if (/^machine_/.test(key)) return 'Motion limits and acceleration come from the Zplane printer profile.'
  if (
    key === 'brim_width' &&
    !['outer_only', 'inner_only', 'outer_and_inner'].includes(
      String(upstream.get('brim_type') ?? 'auto_brim'),
    )
  )
    return 'Automatic brim has no Zplane equivalent. deriveKernelParams sends brim_width whatever brim_type says.'
  const source =
    {
      first_layer_speed: 'initial_layer_speed',
      bridge_speed: 'bridge_speed',
      print_speed: 'outer_wall_speed',
      travel_speed: 'travel_speed',
      support_xy_distance: 'support_object_xy_distance',
      wall_sequence: 'wall_sequence',
      sparse_infill_pattern: 'sparse_infill_pattern',
      support_base_pattern_spacing: 'support_base_pattern_spacing',
      first_layer_height: 'initial_layer_print_height',
      layer_height: 'layer_height',
    }[key] ?? key
  if (clamped.has(source)) return `Clamped to the Zplane limit for ${source}.`
  if (noted.has(source)) return `No exact Zplane equivalent: ${r.changed.find((c) => c.key === source)!.note}`
  if (r.unreadable.includes(source)) return `${source} holds a value OrcaSlicer's schema does not allow.`
  if (plainPercent(upstream.get(source)) && !widths.includes(key))
    return `${source} is a percentage on a plain number option. OrcaSlicer reads the number, deriveKernelParams falls back to its default.`
  if (key === 'line_width' && String(upstream.get('line_width')).endsWith('%'))
    return 'deriveKernelParams does not resolve a percentage line_width and sends 0.42. Zplane resolves it against the nozzle as OrcaSlicer does.'
}

const compared = [
  '0.20mm Standard @BBL X1C',
  '0.20mm Standard @Creality K1 (0.4 nozzle)',
  '0.16mm Optimal @Creality Ender3 0.6',
  '0.12mm Fine @Creality Ender3 0.8',
  '0.07mm UltraDetail @MK3S 0.25',
  '0.20mm Standard @Flashforge Guider 2s 0.4 nozzle',
  '0.20mm Standard @Artillery M1 Pro 0.4 nozzle',
  '0.22mm Standard @Construct 1',
  '0.25mm Vase Mode @LH Stinger',
]

test('imported presets produce the kernel parameters three-slicer derives from the same preset', (t) => {
  const explained: string[] = []
  let checked = 0
  for (const name of compared) {
    const values = library.settingsFor(name)
    assert.ok(values, name)
    const nozzle = library.nozzlesFor(name)[0]
    const s = { ...base, nozzle, expert: undefined }
    const r = mapOrcaProcess({ name, values, nozzles: library.nozzlesFor(name) }, s, library)
    const z = applyProcess(s, r.preset)
    const ours: Record<string, unknown> = parameters(z, 10)
    // The same machine and filament on both sides, so only the process can differ.
    const e = { ...expertDefaults(z), ...z.expert },
      auto = automatic(z)
    const upstream = normalizeProjectSettings({
      ...Object.fromEntries(values),
      nozzle_diameter: [nozzle],
      nozzle_temperature: [z.nozzleTemp],
      hot_plate_temp: [z.bedTemp],
      fan_max_speed: [auto.fan],
      retraction_length: [auto.retraction],
      retraction_speed: [e.retractSpeed],
      z_hop: [e.zHop],
      retraction_minimum_travel: [e.minTravel],
      filament_diameter: [1.75],
      filament_flow_ratio: [1],
      printable_area: ['0x0', '220x0', '220x220', '0x220'],
      printable_height: 250,
      close_fan_the_first_x_layers: [e.fanOffLayers],
      full_fan_speed_layer: [e.fullFanLayer],
      slow_down_layer_time: [e.minLayerTime],
    }).settings
    const theirs: Record<string, unknown> = deriveKernelParams(upstream)
    for (const key of Object.keys(ours)) {
      if (!(key in theirs)) continue
      checked++
      let a = ours[key],
        b = theirs[key]
      if (widths.includes(key)) {
        a = resolveWidth(ours, key, nozzle)
        b = resolveWidth(theirs, key, nozzle)
      }
      if (key === 'ironing_type') [a, b] = [a === 'top', b === 'top']
      // Zplane applies this itself while it reorders the fills, so the kernel is not asked.
      if (key === 'reduce_infill_retraction') a = e.reduceInfillRetraction
      if (JSON.stringify(a) === JSON.stringify(b)) continue
      const why = reason(key, values, r)
      assert.ok(why, `${name}: ${key} is ${JSON.stringify(a)} in Zplane and ${JSON.stringify(b)} upstream`)
      explained.push(`${name}: ${key} ${JSON.stringify(a)} vs ${JSON.stringify(b)}. ${why}`)
    }
  }
  assert.ok(checked > compared.length * 60)
  assert.ok(compared.some((n) => library.settingsFor(n)?.get('enable_support') === true))
  assert.ok(compared.some((n) => library.settingsFor(n)?.get('support_type') === 'tree(auto)'))
  t.diagnostic(`${checked} parameters compared, ${explained.length} explained differences`)
  for (const line of explained) t.diagnostic(line)
})

test('an imported preset slices', async () => {
  const r = map(user)
  const s = applyProcess({ ...base, supports: false }, r.preset)
  const box = new BoxGeometry(20, 20, 4).translate(110, 110, 2).toNonIndexed().attributes.position.array
  const result = await runSlice(box as Float32Array, s)
  assert.equal(result.layers.length, 20)
  assert.match(result.gcode, /;TYPE:Outer wall\n(?:.*\n)*?G1 X\S+ Y\S+ E\S+ F7200/)
})
