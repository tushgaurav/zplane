// Starts the app that `npm run desktop:pack` produced and checks what only a packaged build can
// get wrong: what went into the package, where the page is served from, that the preload script
// is attached and that the viewport draws. Run with `npm run test:packaged -w @zplane/desktop`,
// or pass the path of an app folder or executable to test another build.
//
// The packaged app has Electron's --inspect switch compiled out (electronFuses in
// electron-builder.yml), which Playwright's Electron launcher needs. So the app is started
// here with Chromium's remote debugging port and Playwright attaches to its window over that.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** The packaged app for this computer: the folder to inspect, its executable and its resources. */
function locate(given) {
  const release = join(root, 'release')
  const arch = process.arch
  if (process.platform === 'darwin') {
    const bundle = given?.endsWith('.app')
      ? given
      : given
        ? join(given, '..', '..', '..')
        : join(release, arch === 'x64' ? 'mac' : `mac-${arch}`, 'Zplane.app')
    return {
      bundle,
      exe: join(bundle, 'Contents', 'MacOS', 'Zplane'),
      resources: join(bundle, 'Contents', 'Resources'),
    }
  }
  const name = process.platform === 'win32' ? 'Zplane.exe' : 'zplane'
  const os = process.platform === 'win32' ? 'win' : 'linux'
  const folder = given
    ? statSync(given).isDirectory()
      ? given
      : dirname(given)
    : join(release, arch === 'x64' ? `${os}-unpacked` : `${os}-${arch}-unpacked`)
  return { bundle: folder, exe: join(folder, name), resources: join(folder, 'resources') }
}

/** The files inside an asar archive. Its header is a little-endian length and a JSON tree. */
function asarFiles(file) {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const json = Buffer.alloc(head.readUInt32LE(12))
    readSync(fd, json, 0, json.length, 16)
    const files = []
    const walk = (node, prefix) => {
      for (const [name, entry] of Object.entries(node.files ?? {})) {
        if (entry.files) walk(entry, prefix + name + '/')
        else files.push(prefix + name)
      }
    }
    walk(JSON.parse(json.toString('utf8')), '')
    return files.sort()
  } finally {
    closeSync(fd)
  }
}

/** Every folder under `dir` with the given name, and the total size of the files in it. */
function survey(dir, name) {
  let bytes = 0
  const found = []
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (entry.name === name) found.push(full)
        walk(full)
      } else bytes += statSync(full).size
    }
  }
  walk(dir)
  return { found, bytes }
}

const megabytes = (bytes) => (bytes / 1024 / 1024).toFixed(1) + ' MB'

const { bundle, exe, resources } = locate(process.argv[2])
assert.ok(existsSync(exe), `No packaged app at ${exe}. Run npm run desktop:pack first.`)

// What went into the package.
const web = join(resources, 'web')
assert.ok(
  existsSync(join(web, 'index.html')),
  'The page is in Resources/web, where src/paths.ts looks for it',
)
assert.ok(!existsSync(join(web, 'sw.js')), 'The offline service worker is left out')
assert.ok(!existsSync(join(web, 'og')), 'The social preview images are left out')
assert.deepEqual(
  asarFiles(join(resources, 'app.asar')),
  ['dist-electron/main.cjs', 'dist-electron/preload.cjs', 'package.json'],
  'app.asar holds the bundled main process and preload script and nothing else',
)
assert.ok(!existsSync(join(resources, 'app.asar.unpacked')), 'Nothing is unpacked beside app.asar')
const { found: modules, bytes } = survey(bundle, 'node_modules')
assert.deepEqual(modules, [], 'The package contains no node_modules')
console.log(`Package contents OK (${basename(bundle)}, ${megabytes(bytes)})`)

const userData = mkdtempSync(join(tmpdir(), 'zplane-packaged-'))
const child = spawn(
  exe,
  [
    '--remote-debugging-port=0',
    // Linux CI machines cannot start Chromium's sandbox for an app folder that was not
    // installed. Users get it from the installed package.
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    // CI machines have no graphics card. This lets WebGL fall back to drawing in software
    // there, as the web app's browser tests do. With a graphics card it changes nothing.
    ...(process.env.CI ? ['--enable-unsafe-swiftshader'] : []),
  ],
  {
    env: {
      ...process.env,
      ZPLANE_USER_DATA: userData,
      // A packaged app must ignore the development server even when one is named.
      ZPLANE_DEV_URL: 'http://127.0.0.1:9/',
      ELECTRON_RUN_AS_NODE: '',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  },
)
const exited = new Promise((resolve) => child.once('exit', resolve))
let browser
try {
  // Chromium says where it listens on stderr and in DevToolsActivePort in its data folder.
  // Either will do: a Windows app may have no stderr to write to.
  let output = ''
  child.stderr.on('data', (chunk) => (output += chunk))
  let endpoint
  for (const started = Date.now(); !endpoint; await new Promise((r) => setTimeout(r, 100))) {
    if (child.exitCode !== null) throw new Error(`The app quit with code ${child.exitCode}:\n${output}`)
    if (Date.now() - started > 30000) throw new Error('The app did not start:\n' + output)
    endpoint = output.match(/DevTools listening on (ws:\/\/\S+)/)?.[1]
    const file = join(userData, 'DevToolsActivePort')
    if (!endpoint && existsSync(file)) {
      const [port, path] = readFileSync(file, 'utf8').split('\n')
      if (port && path) endpoint = `ws://127.0.0.1:${port}${path}`
    }
  }

  browser = await chromium.connectOverCDP(endpoint)
  const context = browser.contexts()[0]
  const page =
    context.pages().find((p) => p.url().startsWith('zplane:')) ?? (await context.waitForEvent('page'))
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${message.text()} (${message.location().url})`)
  })
  // The page loaded before Playwright attached. Loading it again puts every message in `errors`.
  await page.reload()
  await page.locator('.navbar').waitFor({ timeout: 30000 })

  assert.ok(page.url().startsWith('zplane://app/'), 'The page is served by the app, not a development server')
  const loaded = await page.evaluate(async () => ({
    scripts: [...document.querySelectorAll('script[src]')].map((s) => new URL(s.src).pathname),
    controller: !!navigator.serviceWorker?.controller,
    platform: window.zplane?.app.platform,
    version: window.zplane?.app.version,
    areas: Object.keys(window.zplane ?? {}).sort(),
    node: typeof globalThis.require + typeof globalThis.process,
  }))
  assert.ok(loaded.scripts.length > 0, 'The page has its scripts')
  for (const script of loaded.scripts) {
    assert.ok(existsSync(join(web, script)), `${script} came from Resources/web`)
  }
  assert.equal(loaded.controller, false, 'No service worker controls the page')
  assert.equal(loaded.platform, process.platform)
  assert.equal(loaded.version, version, 'The preload script reports the packaged version')
  assert.deepEqual(loaded.areas, ['app', 'files', 'net', 'orca'], 'The preload script attached window.zplane')
  assert.equal(loaded.node, 'undefinedundefined', 'The page must not reach Node')
  console.log('Page and bridge OK')

  // The sample model draws in the viewport, which needs WebGL and the model worker. A canvas
  // that is still one flat color has drawn nothing.
  const canvas = page.locator('canvas').first()
  await canvas.waitFor({ timeout: 30000 })
  let colors = 0
  for (const started = Date.now(); colors < 64 && Date.now() - started < 30000;) {
    const shot = (await canvas.screenshot()).toString('base64')
    colors = await page.evaluate(async (png) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + png
      await image.decode()
      const surface = new OffscreenCanvas(image.width, image.height)
      const g = surface.getContext('2d')
      g.drawImage(image, 0, 0)
      const data = g.getImageData(0, 0, image.width, image.height).data
      const seen = new Set()
      for (let i = 0; i < data.length; i += 4 * 7)
        seen.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
      return seen.size
    }, shot)
    if (colors < 64) await page.waitForTimeout(500)
  }
  assert.ok(colors >= 64, `The viewport drew the model (${colors} colors on the canvas)`)
  assert.deepEqual(errors, [], 'The page logged errors')
  console.log('Viewport OK')

  // Checked last: the 404 it causes is logged as an error.
  assert.equal(
    await page.evaluate(async () => (await fetch('/sw.js')).status),
    404,
    'The app does not serve sw.js',
  )
} finally {
  await browser?.close()
  if (child.exitCode === null) {
    child.kill()
    const quit = await Promise.race([
      exited.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 10000)),
    ])
    if (!quit) child.kill('SIGKILL')
  }
  await exited
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
