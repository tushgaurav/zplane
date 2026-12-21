// Drives network printers in the built desktop app against the simulated K1 and Moonraker
// in apps/web/scripts/fake-printer.mjs, the flow the website's browser test runs. Neither
// printer sends CORS headers: the desktop app connects from its main process, so it must
// not need them. Build first with `npm run build -w @zplane/desktop`.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import { startFakePrinter } from '../../web/scripts/fake-printer.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const userData = mkdtempSync(join(tmpdir(), 'zplane-printers-'))
const shots = process.env.ZPLANE_SHOTS

// The K1 side logs "(N open)" as its WebSocket clients come and go.
const k1Log = []
const sim = await startFakePrinter({
  speed: 200,
  tickMs: 50,
  strictCors: true,
  log: (line) => line.startsWith('[k1] client') && k1Log.push(line),
})
const locked = await startFakePrinter({ strictCors: true, apiKey: 'zplane-key' })
const k1Clients = () => Number(/\((\d+) open\)/.exec(k1Log.at(-1) ?? '')?.[1] ?? 0)
const until = async (check, what, ms = 10000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what)
    await new Promise((r) => setTimeout(r, 50))
  }
}

const app = await electron.launch({
  args: [root],
  env: { ...process.env, ZPLANE_USER_DATA: userData, ZPLANE_DEV_URL: '' },
})
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.locator('.navbar').waitFor({ timeout: 30000 })

  const btn = (name) => page.getByRole('button', { name, exact: true })
  const printerButton = page.locator('.equipment-btn').first()
  const badge = (state) => page.locator('.device-badge.is-' + state).waitFor({ timeout: 20000 })
  const addPrinter = async (address, klipper, apiKey) => {
    await page.locator('.device-page').getByRole('button', { name: 'Add Printer' }).first().click()
    const add = page.getByRole('dialog', { name: 'Add Printer' })
    if (klipper) await add.getByRole('radio', { name: /Klipper/ }).click()
    await add.getByRole('textbox', { name: 'Printer address' }).fill(address)
    if (apiKey) await add.getByRole('textbox', { name: /API key/ }).fill(apiKey)
    await add.getByRole('button', { name: 'Test Connection' }).click()
    const result = add.locator('.device-ok, .connection-help').first()
    await result.waitFor({ timeout: 20000 })
    return { add, result: await result.innerText() }
  }
  // Nothing the desktop app shows about a connection should be about a browser.
  const noBrowserAdvice = (text) =>
    assert.doesNotMatch(text, /browser|Chrome|Firefox|Safari|cors_domains|CORS|Site settings/i)

  await printerButton.click()
  await btn('Creality K1').click()
  await btn('Apply Printer').click()
  await btn('Device').click()
  assert.equal(await btn('Device').getAttribute('aria-pressed'), 'true')

  // A stock K1: status over its WebSocket, uploads over HTTP, no CORS headers on either.
  let { add, result } = await addPrinter('127.0.0.1:' + sim.k1.port)
  assert.match(result, /K1 Max/)
  await add.getByRole('button', { name: 'Add Printer' }).click()
  await add.waitFor({ state: 'detached' })
  await badge('idle')
  assert.match(await page.locator('.device-page').innerText(), /Nozzle[\s\S]*Bed[\s\S]*Chamber/)
  assert.equal(k1Clients(), 1)
  console.log('K1 added, live status over the main process OK')

  // Slice from the Device page, then upload and print the plate on the K1.
  await page.locator('.device-send').getByRole('button', { name: 'Slice Plate' }).click()
  await page.getByRole('button', { name: /^Export G-Code/ }).waitFor({ timeout: 60000 })
  await btn('Device').click()
  await page.locator('.device-send').getByRole('button', { name: 'Upload and Print' }).click()
  await badge('printing')
  assert.equal(sim.state.printState, 'printing')
  const [[name, stored]] = [...sim.state.files]
  assert.match(name, /^[^ ]+\.gcode$/, 'spaces are replaced for the K1')
  assert.match(stored.data.toString(), /; thumbnail begin[\s\S]*START_PRINT/)
  await page.locator('.file-list').getByText(name).waitFor()
  await btn('Pause').click()
  await badge('paused')
  await btn('Resume').click()
  await badge('printing')
  await btn('Cancel Print').click()
  await page
    .getByRole('dialog', { name: 'Cancel Print' })
    .getByRole('button', { name: 'Cancel Print' })
    .click()
  await badge('cancelled')
  assert.equal(sim.state.printState, 'cancelled')
  // A printer fault blocks the next print until it is cleared from here.
  sim.setState({ error: { errcode: 2839, key: 12 } })
  await badge('error')
  const printButton = page.locator('.device-send').getByRole('button', { name: 'Upload and Print' })
  assert.equal(await printButton.isDisabled(), true)
  await btn('Clear Error').click()
  await badge('cancelled')
  assert.equal(await printButton.isDisabled(), false)
  console.log('K1 upload and print, pause, resume, cancel and clear error OK')

  // Moonraker on the same simulated machine, used from the Export G-Code dialog.
  ;({ add, result } = await addPrinter('127.0.0.1:' + sim.moonraker.port, true))
  assert.match(result, /Connected/)
  await add.getByRole('button', { name: 'Add Printer' }).click()
  await add.waitFor({ state: 'detached' })
  await btn('Preview').click()
  await page.getByRole('button', { name: /^Export G-Code/ }).click()
  const exporter = page.getByRole('dialog', { name: 'Export G-Code' })
  const choice = exporter.getByRole('combobox', { name: 'Network printer' })
  await choice.selectOption({ label: await choice.locator('option').nth(1).innerText() })
  await exporter.getByRole('button', { name: 'Upload', exact: true }).click({ timeout: 20000 })
  await exporter
    .locator('.device-ok')
    .filter({ hasText: /Uploaded to/ })
    .waitFor({ timeout: 30000 })
  assert.equal(sim.state.files.size, 2, 'Moonraker keeps the original name next to the K1 copy')
  await page.keyboard.press('Escape')
  console.log('Moonraker upload from Export G-Code without CORS OK')

  // A Moonraker that wants an API key, which travels as a header through the main process.
  await btn('Device').click()
  ;({ add, result } = await addPrinter('127.0.0.1:' + locked.moonraker.port, true))
  assert.match(result, /API key/)
  noBrowserAdvice(result)
  await add.getByRole('textbox', { name: /API key/ }).fill('zplane-key')
  await add.getByRole('button', { name: 'Test Connection' }).click()
  await add
    .locator('.device-ok')
    .filter({ hasText: /Connected/ })
    .waitFor({ timeout: 20000 })
  await page.keyboard.press('Escape')

  // A printer that is off: the desktop app knows the port refused, and says nothing about browsers.
  const port = locked.k1.port
  await locked.close()
  ;({ add, result } = await addPrinter('127.0.0.1:' + port))
  assert.match(result, /refused the connection/)
  assert.match(result, new RegExp(`127\\.0\\.0\\.1 refused the connection on port ${port}`))
  noBrowserAdvice(result)
  if (shots) await page.screenshot({ path: join(shots, 'desktop-printer-help.png') })
  await page.keyboard.press('Escape')
  console.log('API key, refused port and desktop connection help OK')

  // A reload replaces the page. Its socket to the K1 must close rather than hold the slot.
  await badge('cancelled')
  assert.equal(k1Clients(), 1)
  const before = k1Log.filter((l) => l.includes('disconnected')).length
  await page.reload()
  await page.locator('.navbar').waitFor({ timeout: 30000 })
  await until(
    () => k1Log.filter((l) => l.includes('disconnected')).length > before,
    'the old socket to close',
  )
  if (!(await page.locator('.device-page').count())) await btn('Device').click()
  await badge('cancelled')
  await until(() => k1Clients() === 1, 'one socket after the reload')
  // Closing the window closes the socket too. On a Mac the app itself keeps running.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
  await until(() => k1Clients() === 0, 'the socket to close with the window')
  console.log('Sockets close on reload and when the window closes OK')

  // The page's own security policy blocks any request to a printer that skips the main process.
  assert.deepEqual(errors, [], 'The page logged errors')
} finally {
  await app.close()
  await sim.close()
  await locked.close().catch(() => {})
  rmSync(userData, { recursive: true, force: true })
}
