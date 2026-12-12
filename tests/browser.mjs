import { preview } from 'vite'
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
const server = process.env.URL ? null : await preview({ preview: { host: '127.0.0.1', port: 0 } })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => d.dismiss())
  const url = process.env.URL || server.resolvedUrls.local[0]
  await page.goto(url)
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const sw = (name) => page.getByRole('switch', { name, exact: true })
  const num = (name) => page.getByRole('spinbutton', { name, exact: true })
  const project = async (name) => {
    await btn('Project Menu').click()
    await page.locator('.project .menuitem').filter({ hasText: name }).click()
  }
  const set = async (name, value) => {
    await num(name).fill(value)
    await num(name).press('Enter')
  }
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) await page.screenshot({ path: '/tmp/z-' + name + '.png' })
  }
  const dl = async (action) => {
    const event = page.waitForEvent('download')
    await action()
    const download = await event
    return {
      name: download.suggestedFilename(),
      buffer: await readFile(await download.path()),
      mimeType: 'application/octet-stream',
    }
  }
  await page.getByText('Saved locally').waitFor()
  if (server) {
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
    await page.context().setOffline(true)
    await page.reload()
    await page.getByText('Saved locally').waitFor()
    console.log('Offline app loaded')
  }
  const expectTheme = async (theme) => {
    await page.waitForFunction((id) => document.documentElement.dataset.theme === id, theme)
    assert.equal(
      await page.evaluate(() => document.querySelector('meta[name="theme-color"]').content),
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(),
      ),
    )
  }
  await expectTheme('studio')
  await btn('Themes').click()
  await btn('Graphite').click()
  await expectTheme('graphite')
  await shot('graphite')
  await page.reload()
  await page.getByText('Saved locally').waitFor()
  await expectTheme('graphite')
  await page.keyboard.press('t')
  await page.emulateMedia({ colorScheme: 'light' })
  await sw('Follow System').click()
  await expectTheme('studio')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expectTheme('graphite')
  await btn('Studio').click()
  assert.equal(await sw('Follow System').isChecked(), false)
  await expectTheme('studio')
  await page.keyboard.press('Escape')
  assert.equal(await btn('Themes').getAttribute('aria-expanded'), 'false')
  assert.ok(await btn('Undo').isDisabled())
  console.log('Theme persistence, system changes and project history OK')
  await page.getByRole('button', { name: /^Slice Plate/ }).click()
  await btn('Cancel').click()
  await page.locator('.blocking').waitFor({ state: 'hidden' })
  console.log('Cancellation OK')
  const canvas = page.locator('.viewport canvas')
  const rect = await canvas.boundingBox()
  const px = rect.x + rect.width / 2,
    py = rect.y + rect.height / 2
  await btn('Move').click()
  await page.mouse.move(px, py)
  await page.mouse.down()
  await page.mouse.move(px + 33, py + 3, { steps: 6 })
  await page.mouse.up()
  assert.notEqual(await num('X move').inputValue(), '110.00')
  await btn('Undo').click()
  await btn('Rotate').click()
  await btn('Lay on Face').click()
  await page.mouse.click(px, py)
  await page.locator('.transform').waitFor({ state: 'hidden' })
  await btn('Undo').click()
  console.log('Direct manipulation OK')
  await project('Sample Library')
  await btn('Calibration Cube').click()
  await btn('Duplicate').click()
  assert.equal(await page.locator('.object-toggle span').innerText(), '2')
  await btn('Undo').click()
  await btn('Redo').click()
  await btn('Delete').click()
  assert.equal(await page.locator('.object-toggle span').innerText(), '1')
  await btn('Scale').click()
  await set('X scale', '125')
  assert.equal(await num('Z scale').inputValue(), '125.00')
  await btn('Rotate').click()
  await btn('Rotate Z 90 Degrees').click()
  await btn('Move').click()
  await set('X move', '120')
  await shot('move')
  await btn('Done').click()
  await sw('Advanced').click()
  await set('Print speed', '45')
  await sw('Supports').click()
  await page.getByLabel('Support style', { exact: true }).selectOption('Tree')
  await sw('Supports').click()
  await sw('Advanced').click()
  await page.locator('.equipment-btn').first().click()
  await page.getByText('Creality Ender-3 Pro').click()
  await btn('Apply Printer').click()
  await page.locator('.equipment-btn').last().click()
  await btn('PETG').click()
  await btn('Choose #ff7138').click()
  await shot('filament')
  await btn('Apply Filament').click()
  await project('Rename Project')
  await page.getByRole('textbox').fill('Part A')
  await btn('Rename').click()
  await page.waitForTimeout(700)
  await page.reload()
  await page.getByText('Part A').waitFor()
  assert.match(await page.locator('.status').innerText(), /25 × 25 × 25/)
  console.log('History, transforms and recovery OK')
  const snapshot = await dl(() => project('Save Project'))
  const threeMF = await dl(() => project('Export Plate as 3MF'))
  const stl = await dl(() => project('Export Plate as STL'))
  for (const data of [threeMF, stl, snapshot]) {
    await project('New Project')
    await page.locator('.empty').waitFor()
    await page.locator('input[type=file]').setInputFiles(data)
    await page.locator('.empty').waitFor({ state: 'hidden' })
    assert.match(await page.locator('.status').innerText(), /25 × 25 × 25/)
  }
  console.log('STL, 3MF, project files OK')
  await btn('Compare Presets').click()
  await set('Filament limit', '12')
  await page.locator('.results button:enabled').nth(2).waitFor({ timeout: 50000 })
  await shot('compare')
  await page.locator('.results button').nth(1).click()
  await page.getByRole('button', { name: /^Slice Plate/ }).click()
  await page.locator('.preview-info').waitFor({ timeout: 30000 })
  // At high zoom the center of a closed cube must hide the infill.
  // The same infill must be visible when the walls are switched off.
  await btn('View Options').click()
  await btn('Front View').click()
  await page.keyboard.press('.')
  await page.waitForFunction(() => parseInt(document.querySelector('.percent').textContent) > 300)
  const surface = async () => {
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
    )
    return page.screenshot({
      clip: { x: Math.round(px) - 60, y: Math.round(py) - 60, width: 120, height: 120 },
    })
  }
  const closed = await surface()
  await sw('Sparse Infill').click()
  assert.ok(closed.equals(await surface()), 'Interior paths leaked through the walls')
  await sw('Walls').click()
  const hollow = await surface()
  assert.ok(!closed.equals(hollow), 'Wall geometry missing from the preview')
  await sw('Sparse Infill').click()
  assert.ok(!hollow.equals(await surface()), 'Infill missing from the open preview')
  await sw('Walls').click()
  console.log('Zoomed wall occlusion and path filtering OK')
  await page.getByRole('slider').fill('32')
  await btn('Isolate Layer').click()
  await sw('Travel').click()
  await btn('View Options').click()
  await btn('Top View').click()
  // Wait for the view reset so the previous front-view zoom can't satisfy the focus check.
  await page.waitForFunction(() => document.querySelector('.percent').textContent === '100%')
  await page.keyboard.press('.')
  await page.waitForFunction(() => parseInt(document.querySelector('.percent').textContent) > 150)
  await shot('layer')
  const zoom = await page.locator('.percent').innerText()
  await btn('Themes').click()
  await btn('Blueprint').click()
  await expectTheme('blueprint')
  await btn('Close Themes').click()
  assert.equal(await page.locator('.percent').innerText(), zoom)
  assert.equal(await page.getByRole('slider').inputValue(), '32')
  assert.ok(await sw('Travel').isChecked())
  await shot('blueprint-layer')
  await page.getByRole('button', { name: /^Export G-Code/ }).click()
  const gcode = await dl(() => page.getByText('Download G-Code', { exact: false }).click())
  assert.match(gcode.buffer.toString(), /M109 S235/)
  assert.match(gcode.buffer.toString(), /;LAYER_COUNT:125/)
  assert.equal(gcode.name, 'Part A.gcode')
  console.log('Real preset comparison, layer preview and G-code OK')
  await btn('Prepare').click()
  await page.setViewportSize({ width: 320, height: 640 })
  await btn('Themes').click()
  await btn('Sage').click()
  await expectTheme('sage')
  const menu = await page.locator('.theme-menu').boundingBox()
  assert.ok(menu.x >= 0 && menu.x + menu.width <= 320 && menu.y + menu.height <= 640)
  await btn('Themes').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.sheet-toggle').click()
  await page.locator('.preset').nth(2).click()
  await shot('mobile')
  await page.locator('.sheet-toggle').click()
  await project('Sample Library')
  await btn('Helix Vase').click()
  await page.locator('.sheet-toggle').click()
  await page.locator('.preset').nth(1).click()
  await page.locator('.sheet-toggle').click()
  await btn('Move').click()
  await btn('Done').click()
  assert.deepEqual(errors, [])
  console.log('Phone controls OK')
} finally {
  await browser.close()
  await server?.close()
}
