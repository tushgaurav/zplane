// Starts the built desktop app and checks that the page loads inside it with the native
// bridge attached. Run with `npm run test:e2e -w @zplane/desktop`.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const userData = mkdtempSync(join(tmpdir(), 'zplane-e2e-'))
const shots = process.env.ZPLANE_SHOTS

const app = await electron.launch({
  args: [root],
  env: { ...process.env, ZPLANE_USER_DATA: userData, ZPLANE_DEV_URL: '' },
})
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))

  await page.locator('.navbar').waitFor({ timeout: 30000 })
  assert.ok(page.url().startsWith('zplane://app/'), 'The page is served by the app itself')
  const bridge = await page.evaluate(() => ({
    platform: window.zplane?.app.platform,
    version: window.zplane?.app.version,
    areas: Object.keys(window.zplane ?? {}).sort(),
    desktop: document.documentElement.dataset.desktop,
    node: typeof globalThis.require + typeof globalThis.process,
    worker: !!navigator.serviceWorker?.controller,
  }))
  assert.equal(bridge.platform, process.platform)
  assert.match(bridge.version, /^\d+\.\d+\.\d+/)
  assert.deepEqual(bridge.areas, ['app', 'files', 'net', 'orca'])
  assert.equal(bridge.desktop, process.platform)
  assert.equal(bridge.node, 'undefinedundefined', 'The page must not reach Node')
  assert.equal(bridge.worker, false, 'The desktop app must not register the offline cache')
  // A call that crosses to the main process and back.
  assert.equal((await page.evaluate(() => window.zplane.orca.status())).state !== undefined, true)
  console.log('Window, page and bridge OK')

  // The sample model draws in the viewport, which needs WebGL and the model worker.
  await page.locator('canvas').first().waitFor({ timeout: 30000 })
  if (shots) await page.screenshot({ path: join(shots, 'desktop-start.png') })
  assert.deepEqual(errors, [], 'The page logged errors')
  console.log('Viewport OK')
} finally {
  await app.close()
  rmSync(userData, { recursive: true, force: true })
}

// Menus, files and the window, in a fresh app of their own.
await import('./shell.e2e.mjs')
