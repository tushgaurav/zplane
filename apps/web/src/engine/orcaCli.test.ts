// The settings mapping against the real OrcaSlicer: each configuration is accepted, its G-code parses, the
// model lands where it was placed, and each setting visibly changes the output. OrcaSlicer ignores a wrong
// key or format without a word, so every value Zplane writes is also read back from the `; key = value`
// block OrcaSlicer appends to the G-code, which lists the settings it actually used.
// Skips when OrcaSlicer is not installed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { BoxGeometry, BufferGeometry } from 'three'
import type { OrcaBase, OrcaConfig } from '@zplane/bridge'
import { parseGcode } from '../io/gcode'
import { binaryStl } from './stl'
import type { Settings } from './types'
import { cleanUp, orcaInstalled, orcaTimeout, runOrca, takeGcode } from './orca/orcaCli'
import { fillMarkers } from './orca/gcode'
import { orcaFiles } from './orca/settings'

const skip = !orcaInstalled && 'OrcaSlicer is not installed'
after(cleanUp)

export const k1: OrcaBase = JSON.parse(
  readFileSync(new URL('./orca/fixtures/k1.json', import.meta.url), 'utf8'),
)

const marlin: Settings = {
  bed: [220, 220, 250],
  printer: 'Custom Marlin',
  material: 'PLA',
  nozzle: 0.4,
  layerHeight: 0.2,
  walls: 2,
  infill: 15,
  pattern: 'grid',
  supports: false,
  brim: false,
  speed: 50,
  nozzleTemp: 205,
  bedTemp: 60,
}
const klipper: Settings = { ...marlin, printer: 'Creality K1', speed: 120 }
const flavors = [
  { name: 'Marlin', settings: marlin, base: {} as OrcaBase },
  { name: 'Klipper', settings: klipper, base: k1 },
]

/** A 20 mm block with a 15 mm ledge sticking out at the top, placed off center. */
function part(x = 40, y = 120) {
  const block = new BoxGeometry(20, 20, 10).translate(x + 10, y + 10, 5)
  const ledge = new BoxGeometry(35, 10, 3).translate(x + 17.5, y + 10, 11.5)
  const soup = (g: BufferGeometry) => [...(g.toNonIndexed().attributes.position.array as Float32Array)]
  return new Float32Array([...soup(block), ...soup(ledge)])
}
const mesh = part()

/** OrcaSlicer's `; key = value` block, values as it prints them. */
function configBlock(gcode: string) {
  const start = gcode.lastIndexOf('; CONFIG_BLOCK_START'),
    end = gcode.lastIndexOf('; CONFIG_BLOCK_END')
  const out = new Map<string, string>()
  for (const line of gcode.slice(start, end).split('\n')) {
    const m = /^; ([a-z0-9_]+) = (.*)$/i.exec(line)
    if (m) out.set(m[1], m[2])
  }
  return out
}

const same = (wrote: string, read: string) => {
  const a = wrote.trim(),
    // Text in a vector prints quoted, "a";"b", and quotes inside text print escaped.
    b = read
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .replaceAll('";"', ',')
      .replaceAll('\\"', '"')
  if (a === b) return true
  // Numbers print in OrcaSlicer's own format, such as 5 for 5.0.
  const n = /^-?[\d.]+%?$/
  if (n.test(a) && n.test(b) && a.endsWith('%') === b.endsWith('%'))
    return Math.abs(parseFloat(a) - parseFloat(b)) < 1e-6
  return false
}

/** Every value written arrived: listed in the G-code with the same value. */
function assertArrived(files: Record<string, OrcaConfig>, config: Map<string, string>) {
  const missing: string[] = []
  for (const file of Object.values(files)) {
    for (const [key, value] of Object.entries(file)) {
      if (['type', 'from', 'name', 'inherits'].includes(key)) continue
      // "nil" defers to the printer, and OrcaSlicer leaves such entries out of the block.
      if (Array.isArray(value) && value.every((v) => v === 'nil')) continue
      const wrote = (Array.isArray(value) ? value.join(',') : value).replaceAll('\n', '\\n')
      const read = config.get(key)
      if (read === undefined || !same(wrote, read))
        missing.push(`${key}: wrote ${wrote.slice(0, 80)}, read ${read?.slice(0, 80)}`)
    }
  }
  assert.deepEqual(missing, [])
}

type Sliced = Awaited<ReturnType<typeof sliceFor>>
async function sliceFor(settings: Settings, base: OrcaBase, points = mesh) {
  const files = orcaFiles(settings, base)
  const run = await runOrca({
    parts: [{ name: 'Plate', stl: binaryStl(points, settings.bed, false).stl }],
    machine: files.machine,
    process: files.process,
    filament: files.filament,
  })
  const failure = `exit ${run.code}: ${run.stderr.slice(0, 300)}`
  const raw = await takeGcode(run)
  assert.ok(raw, failure)
  const config = configBlock(raw)
  assertArrived(files.own, config)
  const gcode = fillMarkers(raw, settings.bed[2])
  const view = parseGcode(gcode, 'plate.gcode', settings.bed)
  return { files, gcode, config, view }
}

const types = (gcode: string) => new Set([...gcode.matchAll(/^;TYPE:(.+)$/gm)].map((m) => m[1]))
const motion = (gcode: string) =>
  gcode
    .slice(gcode.indexOf(';LAYER_CHANGE'), gcode.indexOf('; EXECUTABLE_BLOCK_END'))
    .split('\n')
    .filter((l) => /^G[0123] /.test(l))
    .join('\n')

for (const flavor of flavors) {
  const { settings, base } = flavor
  test(
    `${flavor.name}: OrcaSlicer takes every setting Zplane writes`,
    { skip, timeout: orcaTimeout * 2, concurrency: 4 },
    async (t) => {
      const reference = await sliceFor(settings, base)
      const { view } = reference
      // Placement: the walls sit just inside the mesh outline, 40..75 x 120..140 mm.
      const [x0, y0, x1, y1] = view.bounds
      for (const [got, want] of [
        [x0, 40],
        [y0, 120],
        [x1, 75],
        [y1, 140],
      ])
        assert.ok(Math.abs(got - want) < 0.6, `bounds ${view.bounds}`)
      assert.equal(view.layers.length, 65)
      assert.equal(reference.config.get('gcode_flavor'), flavor.name === 'Klipper' ? 'klipper' : 'marlin')
      assert.match(reference.gcode, /^G1 E-[\d.]+ F\d+/m)
      const infill = (gcode: string) =>
        gcode
          .split(';TYPE:')
          .filter((block) => block.startsWith('Sparse infill'))
          .join('')

      type Case = [string, Partial<Settings>, (r: Sliced) => void]
      const cases: Case[] = [
        ['grid supports', { supports: true }, (r) => assert.ok(types(r.gcode).has('Support'))],
        [
          'tree supports',
          { supports: true, supportStyle: 'tree' },
          (r) => {
            assert.equal(r.config.get('support_style'), 'tree_slim')
            assert.ok(types(r.gcode).has('Support'))
          },
        ],
        [
          'organic supports',
          { supports: true, supportStyle: 'organic' },
          (r) => {
            assert.equal(r.config.get('support_type'), 'tree(auto)')
            assert.ok(types(r.gcode).has('Support'))
          },
        ],
        ...(['gyroid', 'cubic', 'rectilinear', 'honeycomb', 'triangles', 'crosshatch'] as const).map(
          (pattern) =>
            [
              `${pattern} infill`,
              { pattern },
              (r: Sliced) => {
                assert.equal(r.config.get('sparse_infill_pattern'), pattern)
                assert.notEqual(infill(r.gcode), infill(reference.gcode))
              },
            ] as Case,
        ),
        [
          'brim',
          { brim: true, brimWidth: 4 },
          (r) => {
            assert.ok(types(r.gcode).has('Brim'))
            assert.ok(r.view.bounds[0] < 40 - 3.5 && r.view.bounds[0] > 40 - 4.5, `bounds ${r.view.bounds}`)
          },
        ],
        ['skirt', { skirt: true }, (r) => assert.ok(types(r.gcode).has('Skirt'))],
        [
          'raft',
          { expert: { raftLayers: 2 } },
          (r) =>
            assert.ok(r.view.layers.length >= reference.view.layers.length + 2, `${r.view.layers.length}`),
        ],
        [
          'vase',
          { spiral: true },
          (r) => {
            assert.equal(r.config.get('spiral_mode'), '1')
            // A spiral climbs while it prints. OrcaSlicer writes Z first on those moves.
            assert.match(r.gcode, /^G1 Z[\d.]+ X[\d.]+ Y[\d.]+ E[\d.]+/m)
          },
        ],
        ['ironing', { ironing: true }, (r) => assert.ok(types(r.gcode).has('Ironing'))],
        ...(['Nearest', 'Aligned', 'Random'] as const).map(
          (seam) =>
            [
              `${seam} seam`,
              { expert: { seam } },
              (r: Sliced) => {
                assert.equal(r.config.get('seam_position'), seam.toLowerCase())
                assert.notEqual(motion(r.gcode), motion(reference.gcode))
              },
            ] as Case,
        ),
        [
          'Arachne walls',
          { expert: { wallGenerator: 'Arachne' } },
          (r) => {
            assert.equal(r.config.get('wall_generator'), 'arachne')
            assert.notEqual(motion(r.gcode), motion(reference.gcode))
          },
        ],
        [
          'custom start block',
          {
            machine: {
              start: [
                flavor.name === 'Klipper'
                  ? 'START_PRINT EXTRUDER_TEMP=[nozzle_temperature] BED_TEMP={bed_temperature}'
                  : 'M190 S{bed_temperature}',
                'M109 S[nozzle_temperature_initial_layer]',
                'G28',
                'M117 {layer_count} layers from {first_layer_print_min[0]},{first_layer_print_min[1]}',
                'SET_POLYGON POINTS=[[1,2],[3,4]]',
                'G1 X{start_x} Y{start_y} Z{park_z}',
              ].join('\n'),
              end: 'G1 Z{park_z} F600 ; top {max_layer_z}\nM84',
            },
          },
          (r) => {
            const first = /^G1 X([\d.]+) Y([\d.]+)/m.exec(r.gcode.slice(r.gcode.indexOf(';LAYER_CHANGE')))!
            assert.match(r.gcode, /^M109 S205$/m)
            const extent = /^M117 65 layers from ([\d.]+),([\d.]+)$/m.exec(r.gcode)
            // OrcaSlicer's own extent, which reaches about 2 mm past the lines of layer 1.
            assert.ok(extent && Math.abs(+extent[1] - 39) < 2 && Math.abs(+extent[2] - 119) < 2, `${extent}`)
            assert.match(r.gcode, /^SET_POLYGON POINTS=\[\[1,2\],\[3,4\]\]$/m)
            assert.ok(r.gcode.includes(`G1 X${Number(first[1])} Y${Number(first[2])} Z18`), 'start position')
            assert.match(r.gcode, /^G1 Z18(\.0+)? F600 ; top 13(\.0+)?$/m)
            // Nothing left for a printer to misread. The settings listing after the moves keeps the templates.
            const executable = r.gcode.slice(0, r.gcode.indexOf('; EXECUTABLE_BLOCK_END'))
            assert.doesNotMatch(executable, /@ZPLANE_|[{}]|\[[a-z_]+\]/)
            assert.doesNotMatch(r.gcode, /@ZPLANE_/)
          },
        ],
        [
          'library filament',
          {
            material: 'PLA',
            nozzleTemp: 215,
            bedTemp: 55,
            firstNozzleTemp: 220,
            firstBedTemp: 65,
            fan: 80,
            retraction: 0.6,
            filament: {
              name: 'Polymaker PLA Pro',
              vendor: 'Polymaker',
              diameter: 1.75,
              density: 1.17,
              maxFlow: 15,
              flowRatio: 0.95,
              retractSpeed: 35,
              zHop: 0.2,
            },
          },
          (r) => {
            assert.equal(r.config.get('filament_vendor'), 'Polymaker')
            assert.match(
              r.gcode,
              flavor.name === 'Klipper' ? /EXTRUDER_TEMP=220 BED_TEMP=65/ : /^M109 S220$/m,
            )
            // OrcaSlicer switches to the regular temperature after the first layer.
            assert.match(r.gcode, /^M104 S215\b/m)
            assert.match(r.gcode, /^G1 E-\.6 F2100$/m)
            assert.match(r.gcode, /^M106 S204/m)
          },
        ],
      ]
      await Promise.all(
        cases.map(([name, change, check]) =>
          t.test(name, { timeout: orcaTimeout }, async () =>
            check(await sliceFor({ ...settings, ...change }, base)),
          ),
        ),
      )
    },
  )
}

/** Every expert setting away from its default, so a key that does not arrive shows. */
const expert: Settings['expert'] = {
  lineWidth: 0.44,
  seam: 'Random',
  wallOrder: 'Outer first',
  infillAngle: 30,
  firstSpeed: 18,
  bridgeSpeed: 22,
  zHop: 0.3,
  retractSpeed: 28,
  skirtLoops: 2,
  skirtDistance: 3,
  firstLayerHeight: 0.24,
  firstLineWidth: 0.48,
  scarfSeam: true,
  scarfLength: 12,
  ironingSpacing: 0.12,
  ironingFlow: 12,
  ironingSpeed: 25,
  wallGenerator: 'Arachne',
  outerLineWidth: 0.41,
  innerLineWidth: 0.45,
  topLineWidth: 0.4,
  sparseLineWidth: 0.46,
  solidLineWidth: 0.43,
  supportLineWidth: 0.39,
  thinWalls: true,
  oneWallFirstLayer: true,
  infillOverlap: 20,
  outerWallSpeed: 40,
  innerWallSpeed: 55,
  sparseSpeed: 70,
  solidSpeed: 45,
  supportSpeed: 48,
  gapFillSpeed: 33,
  firstInfillSpeed: 26,
  minTravel: 1.5,
  avoidCrossing: true,
  reduceInfillRetraction: false,
  orderInfill: false,
  buildPlateOnly: true,
  supportTopGap: 0.15,
  interfaceLayers: 3,
  supportXY: 0.5,
  supportSpacing: 2,
  interfaceSpacing: 0.4,
  treeDensity: 20,
  skirtHeight: 2,
  brimGap: 0.1,
  raftLayers: 1,
  fanOffLayers: 2,
  fullFanLayer: 4,
  minLayerTime: 6,
  flowRatio: 0.97,
  bridgeFlow: 0.9,
  pressureAdvance: 0.04,
}

test(
  'every expert setting reaches OrcaSlicer on both flavors',
  { skip, timeout: orcaTimeout, concurrency: 2 },
  async (t) => {
    const all: Partial<Settings> = {
      expert,
      supports: true,
      brim: true,
      brimWidth: 3,
      skirt: true,
      ironing: true,
      topLayers: 5,
      bottomLayers: 4,
      supportAngle: 50,
      travelSpeed: 180,
      walls: 3,
      infill: 25,
      fan: 60,
    }
    await Promise.all(
      flavors.map((f) =>
        t.test(f.name, async () => {
          const r = await sliceFor({ ...f.settings, ...all }, f.base)
          assert.equal(r.config.get('enable_pressure_advance'), '1')
          assert.match(
            r.gcode,
            f.name === 'Klipper' ? /^SET_PRESSURE_ADVANCE ADVANCE=0\.04/m : /^M900 K0\.04/m,
          )
        }),
      ),
    )
  },
)

test(
  'a user Klipper printer with firmware limits and no vendor preset',
  { skip, timeout: orcaTimeout },
  async () => {
    const r = await sliceFor(
      {
        ...marlin,
        printer: 'Voron 2.4 350',
        bed: [350, 350, 330],
        machine: {
          definition: {
            flavor: 'klipper',
            nozzles: [0.4],
            retraction: 0.5,
            maxNozzle: 300,
            maxBed: 120,
            motion: {
              speedXY: 400,
              accelXY: 8000,
              accelPrint: 6000,
              accelTravel: 7000,
              jerkXY: 8,
              speedZ: 15,
            },
          },
        },
      },
      {},
    )
    assert.equal(r.config.get('machine_max_acceleration_extruding'), '6000,6000')
    assert.match(r.gcode, /^START_PRINT EXTRUDER_TEMP=205 BED_TEMP=60$/m)
    // No vendor preset: the printer keeps its own limits and no object labels need its Klipper config.
    assert.doesNotMatch(r.gcode, /^(SET_VELOCITY_LIMIT|M20[1345]|EXCLUDE_OBJECT)/m)
  },
)
