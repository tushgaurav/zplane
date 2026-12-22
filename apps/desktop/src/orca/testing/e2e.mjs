// Drives the built app with the installed OrcaSlicer: the page asks for presets, slices, follows
// progress, reads the G-code from its zplane:// address and releases it. Prints the time Zplane
// adds to OrcaSlicer's own for a small and a large model. Needs `npm run build -w @zplane/desktop`
// first; run with `node src/orca/testing/e2e.mjs` in apps/desktop.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
// A throwaway data folder, so this run has its own settings, lock and job folders.
const userData = mkdtempSync(join(tmpdir(), 'zplane-orca-e2e-'))
// The same name jobs.ts gives the job folder root.
const jobRoot = join(
  tmpdir(),
  `zplane-orca-${createHash('sha256').update(userData).digest('hex').slice(0, 12)}`,
)

const app = await electron.launch({
  args: [root],
  env: { ...process.env, ZPLANE_USER_DATA: userData, ZPLANE_DEV_URL: '' },
})
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => !!window.zplane?.orca, null, { timeout: 30000 })

  const status = await page.evaluate(() => window.zplane.orca.status())
  if (status.state !== 'ready') {
    console.log('Skipped: OrcaSlicer is', status.state)
    process.exitCode = 0
  } else {
    console.log('Status', JSON.stringify(status))
    const k1 = 'Creality K1 (0.4 nozzle)'
    const timed = await page.evaluate(async (k1) => {
      const t = performance.now()
      const choices = await window.zplane.orca.choices([k1])
      const choicesMs = performance.now() - t
      const t2 = performance.now()
      const base = await window.zplane.orca.resolveBase({
        machine: [k1],
        layerHeight: 0.2,
        filament: ['Generic PLA @System'],
      })
      return { choices, base, choicesMs, baseMs: performance.now() - t2 }
    }, k1)
    assert.equal(timed.choices.machine?.name, k1)
    assert.ok(timed.base.machine && timed.base.process && timed.base.filament)
    console.log(
      `Presets: choices ${timed.choicesMs.toFixed(0)} ms, base ${timed.baseMs.toFixed(0)} ms (cold)`,
    )

    // Bad input over IPC is refused before anything is read.
    const refused = await page.evaluate(() =>
      window.zplane.orca.resolveBase({ machine: 'x', layerHeight: 'thick', filament: [] }).then(
        () => 'accepted',
        (error) => String(error),
      ),
    )
    assert.match(refused, /expects/)

    // Slices one model built in the page and reads the result the way the page will.
    const slice = (model, id) =>
      page.evaluate(
        async ({ model, id, base }) => {
          const triangles = []
          if (model === 'box') {
            const [x0, y0, z0, x1, y1, z1] = [100, 100, 0, 120, 120, 20]
            const c = (i) => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0]
            for (const [a, b, cc, d] of [
              [0, 2, 3, 1],
              [4, 5, 7, 6],
              [0, 1, 5, 4],
              [2, 6, 7, 3],
              [0, 4, 6, 2],
              [1, 3, 7, 5],
            ]) {
              triangles.push([c(a), c(b), c(cc)], [c(a), c(cc), c(d)])
            }
          } else {
            const nu = 900
            const nv = 450
            const grid = []
            let zmin = Infinity
            for (let i = 0; i < nu; i++) {
              grid.push([])
              for (let j = 0; j < nv; j++) {
                const u = (2 * Math.PI * i) / nu
                const v = (2 * Math.PI * j) / nv
                const rr = 25 + 0.6 * Math.sin(7 * u) * Math.cos(5 * v)
                const p = [
                  110 + (60 + rr * Math.cos(v)) * Math.cos(u),
                  110 + (60 + rr * Math.cos(v)) * Math.sin(u),
                  25 + rr * Math.sin(v),
                ]
                zmin = Math.min(zmin, p[2])
                grid[i].push(p)
              }
            }
            for (const row of grid) for (const p of row) p[2] -= zmin
            const at = (i, j) => grid[i % nu][j % nv]
            for (let i = 0; i < nu; i++) {
              for (let j = 0; j < nv; j++) {
                triangles.push(
                  [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
                  [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
                )
              }
            }
          }
          const stl = new ArrayBuffer(84 + 50 * triangles.length)
          const view = new DataView(stl)
          view.setUint32(80, triangles.length, true)
          let o = 84
          for (const t of triangles) {
            o += 12
            for (const p of t) for (const v of p) (view.setFloat32(o, v, true), (o += 4))
            o += 2
          }
          const progress = []
          const stop = window.zplane.orca.onProgress((p) => p.id === id && progress.push(p.fraction))
          const started = performance.now()
          const result = await window.zplane.orca.slice({
            id,
            parts: [{ name: 'Test Part', stl }],
            machine: base.machine.config,
            process: base.process.config,
            filament: base.filament.config,
          })
          const sliced = performance.now() - started
          stop()
          if (!result.ok) return { result }
          const fetched = performance.now()
          const gcode = await (await fetch(result.value.gcodeUrl)).arrayBuffer()
          const fetchMs = performance.now() - fetched
          const stats = await (await fetch(result.value.statisticsUrl)).json()
          return {
            result,
            sliced,
            fetchMs,
            fetchedBytes: gcode.byteLength,
            objects: stats.objects.length,
            progress,
            triangles: triangles.length,
          }
        },
        { model, id, base: timed.base },
      )

    for (const model of ['box', 'torus']) {
      const out = await slice(model, `e2e-${model}`)
      assert.ok(out.result.ok, JSON.stringify(out.result))
      assert.equal(out.fetchedBytes, out.result.value.bytes)
      assert.equal(out.objects, 1)
      assert.ok(out.progress.every((f, i) => i === 0 || f >= out.progress[i - 1]))
      const overhead = out.sliced - out.result.value.elapsed * 1000
      console.log(
        `${model}: ${out.triangles} triangles, OrcaSlicer ${(out.result.value.elapsed * 1000).toFixed(0)} ms, ` +
          `slice call ${out.sliced.toFixed(0)} ms (Zplane adds ${overhead.toFixed(0)} ms incl. IPC of the model), ` +
          `G-code ${(out.result.value.bytes / 1e6).toFixed(1)} MB fetched in ${out.fetchMs.toFixed(0)} ms, ${out.progress.length} progress events`,
      )
      // Released output is gone.
      const url = out.result.value.gcodeUrl
      await page.evaluate((id) => window.zplane.orca.release(id), `e2e-${model}`)
      await new Promise((r) => setTimeout(r, 300))
      const gone = await page.evaluate((url) => fetch(url).then((r) => r.status), url)
      assert.equal(gone, 404)
    }
    assert.equal(
      await page.evaluate(() => fetch('zplane://data/orca/nothing/plate.gcode').then((r) => r.status)),
      404,
    )
    await page.evaluate(() => window.zplane.orca.cancel('no-such-job'))
    // One output left behind on purpose, and a slow job still running, for quitting to clear.
    const kept = await slice('box', 'kept')
    assert.ok(kept.result.ok)
    assert.equal(readdirSync(jobRoot).length, 1)
    console.log('Slice, progress, G-code address, release OK')
    timed.base.process.config = {
      ...timed.base.process.config,
      layer_height: '0.06',
      enable_support: '1',
      support_type: 'tree(auto)',
    }
    void slice('torus', 'running').catch(() => {})
    for (let i = 0; i < 100 && readdirSync(jobRoot).length < 2; i++)
      await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, 1500))
    assert.ok(running().length > 0, 'The slow job is running')
  }
} finally {
  await app.close()
}
/** OrcaSlicer processes working in this run's job folders. */
function running() {
  return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(jobRoot) && /OrcaSlicer|orca-slicer/.test(line))
}
for (let i = 0; i < 50 && running().length; i++) await new Promise((r) => setTimeout(r, 100))
assert.deepEqual(running(), [], 'Quitting stops OrcaSlicer')
console.log('Quit stops OrcaSlicer OK')
assert.ok(!existsSync(jobRoot) || readdirSync(jobRoot).length === 0, 'Quitting deletes the job folders')
assert.ok(
  !existsSync(join(userData, 'orca-datadir')) || readdirSync(join(userData, 'orca-datadir')).length === 0,
)
rmSync(userData, { recursive: true, force: true })
rmSync(jobRoot, { recursive: true, force: true })
console.log('Quit clears job folders OK')
