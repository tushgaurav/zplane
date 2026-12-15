import { preview } from 'vite'
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { strFromU8, unzipSync } from 'fflate'
import { startFakePrinter } from '../scripts/fake-printer.mjs'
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
  const printerDialog = page.getByRole('dialog', { name: 'Printer' })
  await printerDialog.locator('.brand-logo').evaluateAll(async (images) => {
    if (images.length !== 2) throw new Error('Missing printer brands')
    await Promise.all(images.map((img) => img.decode()))
  })
  await btn('Creality Ender-5 Pro').click()
  await shot('printers')
  await btn('Creality Ender-3 Pro').click()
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
  await page.getByRole('slider', { name: 'Layer', exact: true }).fill('32')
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
  assert.equal(await page.getByRole('slider', { name: 'Layer', exact: true }).inputValue(), '32')
  assert.ok(await sw('Travel').isChecked())
  await shot('blueprint-layer')
  await page.getByRole('button', { name: /^Export G-Code/ }).click()
  const gcode = await dl(() => page.getByText('Download G-Code', { exact: false }).click())
  assert.match(gcode.buffer.toString(), /M109 S235/)
  assert.match(gcode.buffer.toString(), /;LAYER_COUNT:125/)
  assert.equal(gcode.name, 'Part A.gcode')
  console.log('Real preset comparison, layer preview and G-code OK')
  await btn('Prepare').click()
  const printerButton = page.locator('.equipment-btn').first()
  const applyPrinter = async (name, dimensions, brand) => {
    await printerButton.click()
    await btn(name).click()
    await btn('Apply Printer').click()
    assert.ok((await printerButton.innerText()).includes(dimensions))
    assert.equal(await page.locator('.printer-title img').getAttribute('alt'), brand)
  }
  await applyPrinter('Creality Ender-5 Pro', '220 × 220 × 300', 'Creality')
  await applyPrinter('Creality K1', '220 × 220 × 250', 'Creality')
  await sw('Advanced').click()
  assert.equal(Number(await num('Retraction').inputValue()), 0.8)
  await sw('Advanced').click()
  await btn('Preview').click()
  await page.getByRole('button', { name: /^Export G-Code/ }).click()
  const k1 = await dl(() => page.getByText('Download G-Code', { exact: false }).click())
  assert.match(k1.buffer.toString(), /^START_PRINT EXTRUDER_TEMP=235 BED_TEMP=75$/m)
  assert.match(k1.buffer.toString(), /END_PRINT\n$/)
  await btn('Prepare').click()
  await applyPrinter('Bambu Lab A1', '256 × 256 × 256', 'Bambu Lab')
  await applyPrinter('Bambu Lab A1 mini', '180 × 180 × 180', 'Bambu Lab')
  await page.waitForTimeout(700)
  await page.reload()
  await page.getByText('Saved locally').waitFor()
  assert.match(await printerButton.innerText(), /Bambu Lab A1 mini/)
  await btn('Preview').click()
  await page.locator('.preview-info').waitFor({ timeout: 30000 })
  assert.equal(await page.getByRole('button', { name: /^Export G-Code/ }).count(), 0)
  await page.locator('.slice').click()
  const bambu = await dl(() => btn('Download 3MF').click())
  assert.match(bambu.name, /\.3mf$/)
  assert.equal(bambu.buffer.subarray(0, 2).toString(), 'PK')
  await btn('Prepare').click()
  console.log('Printer logos, build volumes, K1 macros and Bambu Studio handoff OK')
  // Model tools. Each one runs in a worker and replaces the selected object in one undo step.
  const tool = async (name) => {
    await btn('Model Tools').click()
    await page.locator('.action-menu .menuitem').filter({ hasText: name }).click()
  }
  const objects = () => page.locator('.object-toggle span').innerText()
  const upload = (name, data) =>
    page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: data })
  const block = (x, y, w, d, h, inverted) => {
    const v = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [x + (i & 1 ? w : 0), y + (i & 2 ? d : 0), i & 4 ? h : 0])
    const faces = [
      0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7,
      5,
    ]
    const out = []
    for (let i = 0; i < 36; i += 3) {
      const [a, b, c] = faces.slice(i, i + 3)
      out.push(...v[a], ...v[inverted ? c : b], ...v[inverted ? b : c])
    }
    return out
  }
  const stlFile = (points) => {
    const data = Buffer.alloc(84 + (points.length / 9) * 50)
    data.writeUInt32LE(points.length / 9, 80)
    points.forEach((n, i) => data.writeFloatLE(n, 84 + Math.floor(i / 9) * 50 + 12 + (i % 9) * 4))
    return data
  }
  await project('Sample Library')
  await btn('Spur Gear').click()
  await page.keyboard.press('p')
  const check = page.getByRole('dialog', { name: 'Print Check' })
  await check.locator('.analysis-checks').waitFor()
  assert.match(await check.innerText(), /All edges have two adjacent triangles/)
  assert.match(await check.innerText(), /Fits the build volume/)
  await check.getByRole('button', { name: 'Auto Orient' }).click()
  const orient = page.getByRole('dialog', { name: 'Auto Orient' })
  await orient.locator('.analysis-table').waitFor()
  assert.ok(await btn('Apply Orientation').isDisabled(), 'A flat gear should already rank first')
  // Standing the gear on its teeth is lower, but it must never outrank a flat base.
  for (const goal of ['Less Overhang', 'More Contact', 'Lower Height']) {
    await orient.getByLabel('Orientation Goal').selectOption(goal)
    const chosen = orient.locator('.analysis-table button[aria-pressed=true] span')
    assert.notEqual(await chosen.nth(2).innerText(), '0', goal + ' picked an orientation without bed contact')
  }
  await btn('Cancel').click()
  await shot('tools')
  await tool('Cut')
  await page.locator('.edit-stage canvas').waitFor()
  await set('Cut height', '4')
  await btn('Apply Cut').click()
  await page.locator('.edit-panel').waitFor({ state: 'hidden', timeout: 30000 })
  assert.equal(await objects(), '2')
  assert.match(await page.locator('.status').innerText(), /Lower.*× 4 mm/s)
  await btn('Undo').click()
  assert.equal(await objects(), '1')
  await project('New Project')
  await page.locator('.empty').waitFor()
  await upload('pair.stl', stlFile([...block(0, 0, 20, 20, 10), ...block(30, 4, 12, 12, 25, true)]))
  await page.locator('.empty').waitFor({ state: 'hidden' })
  await tool('Mesh Repair')
  const repair = page.getByRole('dialog', { name: 'Mesh Repair' })
  await repair.locator('.edit-summary').waitFor()
  assert.match(await repair.innerText(), /Faces reoriented\s*12/)
  await btn('Apply Repair').click()
  await tool('Mesh Repair')
  await repair.getByText('No Repairs Needed').waitFor()
  await btn('Done').click()
  await tool('Split to Objects')
  await page.getByText('2 Separate Shells').waitFor()
  await btn('Split Objects').click()
  assert.equal(await objects(), '2')
  console.log('Print Check, Auto Orient, Cut, Mesh Repair and Split OK')
  await project('Sample Library')
  await btn('Calibration Cube').click()
  await page.keyboard.press('.')
  await page.waitForFunction(() => parseInt(document.querySelector('.percent').textContent) > 300)
  await page.keyboard.press('d')
  await sw('Snap to vertices').click()
  await page.mouse.click(px - 60, py - 10)
  await page.mouse.click(px + 70, py + 20)
  await page.locator('.ruler-axes').waitFor()
  assert.match(await page.locator('.measure-panel').innerText(), /^Measure\s+\d+\.\d\d mm\s+X \d/)
  await shot('measure')
  await btn('Close Measurement').click()
  await btn('Expert Settings').click()
  await page.getByLabel('Seam position', { exact: true }).selectOption('Aligned')
  await set('Z-hop', '0.6')
  await btn('Apply Settings').click()
  await btn('Saved Presets').click()
  await page.getByRole('textbox').fill('Aligned Seam')
  await btn('Save Preset').click()
  const preset = await dl(() => btn('Export JSON').click())
  assert.equal(preset.name, 'Aligned Seam.zplane-preset.json')
  assert.deepEqual(JSON.parse(preset.buffer.toString()).settings.expert, { seam: 'Aligned', zHop: 0.6 })
  await btn('Close').click()
  await btn('Expert Settings').click()
  await btn('Reset Overrides').click()
  await btn('Apply Settings').click()
  assert.equal(await page.locator('.process-actions .edited').count(), 0)
  await btn('Saved Presets').click()
  await btn('Apply Preset').click()
  assert.equal(await page.locator('.process-actions .edited').count(), 1)
  await btn('Saved Presets').click()
  await btn('Already Applied').waitFor()
  await btn('Close').click()
  console.log('Measure, expert settings and saved presets OK')
  await page.keyboard.press('l')
  await btn('Save Current').click()
  await page.getByRole('textbox').fill('Cube Reference')
  await btn('Save Copy').click()
  await page.locator('.library-items article img').evaluate((img) => img.decode())
  await shot('library')
  await btn('Close').click()
  await project('New Project')
  await page.locator('.empty').waitFor()
  await page.waitForTimeout(700)
  await page.reload()
  await page.locator('.empty').waitFor()
  await page.keyboard.press('l')
  await btn('Open Cube Reference').click()
  await page.locator('.empty').waitFor({ state: 'hidden' })
  assert.match(await page.locator('.status').innerText(), /20 × 20 × 20/)
  assert.equal(await page.locator('.process-actions .edited').count(), 1)
  await page.keyboard.press('l')
  await btn('Delete Cube Reference').click()
  await btn('Delete Copy').click()
  await page.getByText('Keep a Copy of Your Plate').waitFor()
  await btn('Close').click()
  console.log('Project library OK')
  // A third-party file with a start-up purge line, slicer tags and a spiral top.
  const loop = (x, y, extra = () => '') =>
    [0, 1, 2, 3].map((i) => `G1 X${x + (i < 2 ? 20 : 0)} Y${y + (i % 3 ? 20 : 0)}${extra(i)} E0.66`)
  const foreign = [
    '; generated by OrcaSlicer 2.1.1',
    'G90',
    'M83',
    ';TYPE:Custom',
    'G1 X5 Y5 Z0.8 F1200',
    'G1 X120 Y5 E12',
    ...Array.from({ length: 30 }, (_, n) => [
      ';LAYER_CHANGE',
      `;Z:${(0.2 * (n + 1)).toFixed(2)}`,
      ';HEIGHT:0.2',
      `G1 Z${(0.2 * (n + 1)).toFixed(2)} F600`,
      'G1 X60 Y60 F9000',
      ';TYPE:Outer wall',
      ';WIDTH:0.45',
      ...loop(60, 60),
      ';TYPE:Sparse infill',
      'G1 X80 Y80 E0.9',
    ]).flat(),
    ...Array.from({ length: 20 }, (_, n) => [
      ';LAYER_CHANGE',
      ...loop(60, 60, (i) => ` Z${(6 + 0.2 * n + 0.05 * (i + 1)).toFixed(2)}`),
    ]).flat(),
    '; estimated printing time (normal mode) = 1h 2m 3s',
    '; filament used [g] = 4.25',
  ]
  await upload('orca-part.gcode', Buffer.from(foreign.join('\n')))
  await page.locator('.imported-file').waitFor({ timeout: 30000 })
  const viewer = await page.locator('.preview-info').innerText()
  assert.match(viewer, /OrcaSlicer/)
  assert.match(viewer, /Print time\s*1h 2m/)
  assert.match(viewer, /20 × 20 mm/, 'The purge line must not count toward the footprint')
  assert.match(viewer, /4\.25 g/)
  assert.match(await page.locator('.status').innerText(), /50 layers/)
  assert.equal(await page.getByRole('button', { name: /^Export/ }).count(), 0)
  await page.getByRole('slider', { name: 'Layer', exact: true }).fill('12')
  await shot('gcode')
  await page.getByRole('button', { name: /^Close Viewer/ }).click()
  await page.locator('.imported-file').waitFor({ state: 'hidden' })
  assert.match(await page.locator('.status').innerText(), /20 × 20 × 20/)
  console.log('G-code viewer OK')
  // --- build plates ---
  // Copies that do not fit continue on later plates. Each plate slices and exports on its own.
  await applyPrinter('Creality Ender-3 V2', '220 × 220 × 250', 'Creality')
  const tab = (name) => page.getByRole('tab', { name, exact: true })
  const tabs = () => page.getByRole('tab').count()
  const active = () => page.getByRole('tab', { selected: true }).getAttribute('aria-label')
  const plateMenu = async (name) => {
    await btn('Plate Options').click()
    await page.locator('.plate-menu .menuitem').filter({ hasText: name }).click()
  }
  assert.equal(await tabs(), 1)
  await tool('Make Copies')
  await btn('Fill This Plate').click()
  // Eight 20 mm cubes per row leave room for the skirt on a 220 mm bed. Nine would touch both edges.
  assert.equal(await num('Copies').inputValue(), '63')
  await set('Copies', '66')
  await page.getByText('3 objects will not fit on this plate and will go to Plate 2.').waitFor()
  await btn('Make 66 Copies').click()
  await page.getByText('3 objects did not fit and moved to Plate 2.').waitFor()
  assert.deepEqual([await tabs(), await objects(), await active()], [2, '64', 'Plate 1'])
  assert.equal(await page.locator('.warning').count(), 0)
  await shot('plates')
  await tab('Plate 2').click()
  assert.deepEqual([await objects(), await active()], ['3', 'Plate 2'])
  await page.keyboard.press('[')
  assert.equal(await active(), 'Plate 1')
  await btn('Undo').click()
  assert.deepEqual([await tabs(), await objects()], [1, '1'])
  // Moving an object, naming a plate, slicing them all and exporting one archive.
  await btn('Add Plate').click()
  await page.locator('.empty').waitFor()
  assert.deepEqual([await tabs(), await active()], [2, 'Plate 2'])
  await page.keyboard.press('[')
  await page.keyboard.press('ControlOrMeta+d')
  assert.equal(await objects(), '2')
  await tool('Move to Plate')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Plate 2/ })
    .click()
  await page.getByText('Moved to Plate 2.').waitFor()
  assert.deepEqual([await objects(), await active()], ['1', 'Plate 1'])
  await page.keyboard.press(']')
  assert.equal(await objects(), '1')
  await plateMenu('Rename Plate')
  await page.getByRole('textbox', { name: 'Plate name' }).fill('Spares')
  await btn('Rename').click()
  await tab('Spares').waitFor()
  await plateMenu('All Plates')
  await page.getByText('Sliced 0 of 2').waitFor()
  await btn('Slice All Plates').click()
  await btn('All Plates Sliced').waitFor({ timeout: 60000 })
  await page.getByText('Sliced 2 of 2').waitFor()
  await shot('all-plates')
  const archive = await dl(() => btn('Export All G-Code').click())
  assert.match(archive.name, / plates\.zip$/)
  const files = unzipSync(new Uint8Array(archive.buffer))
  const names = Object.keys(files).sort()
  assert.equal(names.length, 2)
  assert.match(names[0], / - Plate 1\.gcode$/)
  assert.match(names[1], / - Spares\.gcode$/)
  for (const name of names) assert.match(strFromU8(files[name]), /^;LAYER_COUNT:100$/m)
  // Preview follows the plate, and a sliced plate needs no second slice.
  await btn('Preview').click()
  await page.locator('.preview-info').getByText('Spares · 2 of 2').waitFor()
  await page.keyboard.press('[')
  await page.locator('.preview-info').getByText('Plate 1 · 1 of 2').waitFor()
  await page.getByRole('button', { name: /^Export G-Code/ }).click()
  const single = await dl(() => page.getByText('Download G-Code', { exact: false }).click())
  assert.match(single.name, / - Plate 1\.gcode$/)
  await btn('Prepare').click()
  // Plates survive a project file and a reload.
  const multi = await dl(() => project('Save Project'))
  await tab('Spares').click()
  await plateMenu('Delete Plate')
  assert.equal(await tabs(), 1)
  await page.locator('input[type=file]').first().setInputFiles(multi)
  await tab('Spares').waitFor()
  assert.deepEqual([await tabs(), await active(), await objects()], [2, 'Plate 1', '1'])
  await page.waitForTimeout(700)
  await page.reload()
  await page.getByText('Saved locally').waitFor()
  assert.deepEqual([await tabs(), await active()], [2, 'Plate 1'])
  await tab('Spares').click()
  await plateMenu('Delete Plate')
  assert.deepEqual([await tabs(), await objects()], [1, '1'])
  await applyPrinter('Bambu Lab A1 mini', '180 × 180 × 180', 'Bambu Lab')
  console.log('Build plates OK')
  // --- process settings ---
  await project('Sample Library')
  await btn('Helix Vase').click()
  await btn('Expert Settings').click()
  const expert = page.locator('dialog .expert-dialog')
  const field = (name) => expert.locator(`.expert-row[data-field="${name}"]`)
  for (const name of [
    'Quality',
    'Walls',
    'Infill',
    'Speed',
    'Travel',
    'Supports',
    'Adhesion',
    'Cooling',
    'Extrusion',
  ])
    await expert.getByRole('region', { name }).waitFor()
  assert.match(await field('Top Z distance').innerText(), /Turn on supports/)
  assert.ok(await num('Top Z distance').isDisabled())
  assert.match(await expert.locator('.spread').innerText(), /2 changes/)
  await page.getByLabel('Search settings').fill('wall speed')
  assert.deepEqual(
    await expert.locator('.expert-row').evaluateAll((rows) => rows.map((r) => r.dataset.field)),
    ['Outer wall speed', 'Inner wall speed'],
  )
  await set('Outer wall speed', '35')
  assert.match(await field('Outer wall speed').getAttribute('class'), /edited/)
  assert.match(await expert.locator('.spread').innerText(), /3 changes/)
  await btn('Reset Outer Wall Speed').click()
  assert.match(await expert.locator('.spread').innerText(), /2 changes/)
  await page.getByLabel('Search settings').fill('zzz')
  await expert.getByText('No settings match').waitFor()
  await page.getByLabel('Search settings').fill('')
  await expert.getByRole('switch', { name: 'Spiral vase', exact: true }).click()
  assert.match(await field('Sparse infill speed').innerText(), /Not used in spiral vase mode/)
  // A 0.3 mm first layer under 0.2 mm layers removes one layer from the 130 mm vase.
  await set('First layer height', '0.3')
  await btn('Apply Settings').click()
  await page.locator('.vase-note').waitFor()
  assert.equal(await page.locator('.process-actions .edited').count(), 1)
  await page.getByRole('button', { name: /^Slice Plate/ }).click()
  await page.locator('.preview-info').waitFor({ timeout: 60000 })
  assert.match(await page.locator('.preview-info').innerText(), /Layers\s*649 × 0\.2 mm/)
  await shot('vase')
  await btn('Prepare').click()
  await sw('Supports').click()
  await page.getByLabel('Support style', { exact: true }).selectOption('Organic')
  await btn('Expert Settings').click()
  assert.match(await field('Tree density').innerText(), /Not used in spiral vase mode/)
  await expert.getByRole('switch', { name: 'Spiral vase', exact: true }).click()
  assert.match(await field('Tree density').innerText(), /Tree supports only/)
  assert.match(await field('Base pattern spacing').innerText(), /Grid supports only/)
  assert.ok(!(await num('Top Z distance').isDisabled()))
  await btn('Close').click()
  await sw('Supports').click()
  // Restore the saved preset and the cube used before this block.
  await btn('Saved Presets').click()
  await btn('Apply Preset').click()
  await page.locator('.vase-note').waitFor({ state: 'hidden' })
  await project('Sample Library')
  await btn('Calibration Cube').click()
  assert.match(await page.locator('.status').innerText(), /20 × 20 × 20/)
  await btn('Saved Presets').click()
  await btn('Already Applied').waitFor()
  await btn('Close').click()
  console.log('Process settings OK')
  // --- machine profiles ---
  const machineBefore = await page.locator('.equipment-btn strong').first().innerText()
  await printerButton.click()
  await btn('Add Printer').click()
  await page.getByRole('textbox', { name: 'Printer name' }).fill('Bench Marlin')
  const startCode = page.getByLabel('Start G-code', { exact: true })
  await startCode.fill('G28\nM117 [plate_name]')
  await page.getByRole('alert').filter({ hasText: 'unknown placeholder [plate_name]' }).waitFor()
  assert.ok(await btn('Save Printer').isDisabled())
  await startCode.fill(
    'G28\nM109 S{nozzle_temperature} ; bench heat\nM190 S[bed_temperature_initial_layer_single]',
  )
  await btn('Save Printer').click()
  assert.equal(await btn('Bench Marlin').getAttribute('aria-pressed'), 'true')
  await btn('Apply Printer').click()
  assert.match(await printerButton.innerText(), /Bench Marlin/)
  await project('Sample Library')
  await btn('Calibration Cube').click()
  await page.getByRole('button', { name: /^Slice Plate/ }).click()
  await page.locator('.preview-info').waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: /^Export G-Code/ }).click()
  const exportDialog = page.getByRole('dialog', { name: 'Export G-Code' })
  await exportDialog.getByText('from the printer saved in this browser', { exact: false }).waitFor()
  const [, benchTemp] = /(\d+) °C/.exec(await exportDialog.locator('.row').nth(2).innerText())
  const bench = (
    await dl(() => page.getByText('Download G-Code', { exact: false }).click())
  ).buffer.toString()
  assert.match(bench, new RegExp(`^G28\nM109 S${benchTemp} ; bench heat\nM190 S\\d+\n; Zplane`, 'm'))
  assert.doesNotMatch(bench, /[{}]|\[[a-z_]+\]/)
  await btn('Prepare').click()
  await page.waitForTimeout(700)
  await page.reload()
  await page.getByText('Saved locally').waitFor()
  assert.match(await printerButton.innerText(), /Bench Marlin/)
  await printerButton.click()
  await btn('Bench Marlin').waitFor()
  await printerDialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await btn('Delete Printer').click()
  // The project still carries the printer after it leaves this browser.
  assert.equal(await btn('Bench Marlin (From Project)').getAttribute('aria-pressed'), 'true')
  await btn(machineBefore).click()
  await btn('Apply Printer').click()
  assert.match(await printerButton.innerText(), new RegExp(machineBefore))
  assert.equal(await page.evaluate(() => localStorage.getItem('zplane.printers.v1')), '[]')
  console.log('Custom printers, start G-code placeholders and printer storage OK')
  // --- modeling tools ---
  {
    const addFromMenu = async (name) => {
      await page.locator('.object-toggle').click()
      await page.locator('.object-list .menuitem').filter({ hasText: name }).click()
    }
    const sliced = async () => {
      await btn('Preview').click()
      await page.locator('.preview-info').waitFor({ timeout: 60000 })
      await btn('Prepare').click()
    }
    await project('New Project')
    await page.locator('.empty').waitFor()
    await btn('Add Shape').click()
    await page.getByRole('dialog', { name: 'Add Shape' }).locator('.edit-stage canvas').waitFor()
    await set('Width', '40')
    await set('Depth', '30')
    await set('Height', '10')
    await btn('Add Box').click()
    assert.equal(await objects(), '1')
    await addFromMenu('Add Shape')
    await btn('Cylinder').click()
    await set('Diameter', '12')
    await set('Height', '20')
    await btn('Add Cylinder').click()
    assert.equal(await objects(), '2')
    await page.locator('.object-toggle').click()
    await page.locator('.object-row button').filter({ hasText: /^Box$/ }).click()
    await tool('Boolean')
    const boolean = page.getByRole('dialog', { name: 'Boolean' })
    await boolean.getByLabel('Tool Object', { exact: true }).selectOption({ label: 'Cylinder' })
    assert.equal(await sw('Center on Target').getAttribute('aria-checked'), 'true')
    assert.equal(await sw('Keep Tool Object').getAttribute('aria-checked'), 'false')
    await boolean.locator('.edit-upper').filter({ hasText: '40 × 30 × 10 mm' }).waitFor({ timeout: 30000 })
    await btn('Apply Subtract').click()
    await boolean.waitFor({ state: 'hidden' })
    assert.equal(await objects(), '1')
    assert.match(await page.locator('.status').innerText(), /40 × 30 × 10 mm/)
    await btn('Undo').click()
    assert.equal(await objects(), '2')
    await btn('Redo').click()
    assert.equal(await objects(), '1')
    await sliced()
    await addFromMenu('Add 3D Text')
    await page.getByRole('textbox', { name: 'Text' }).fill('ZP 3D')
    await set('Letter height', '8')
    await btn('Add Text').click()
    assert.equal(await objects(), '2')
    assert.match(await page.locator('.status').innerText(), /Text · ZP 3D\s+[\d.]+ × [\d.]+ × 2 mm/)
    await sliced()
    console.log('Add Shape, Boolean and 3D Text OK')
  }
  // --- filament library ---
  {
    const filamentButton = page.locator('.equipment-btn').last()
    const filamentDialog = page.getByRole('dialog', { name: 'Filament' })
    const filamentBefore = await filamentButton.innerText()
    const projectBefore = await dl(() => project('Save Project'))
    const openLibrary = async () => {
      await btn('Browse Library').click()
      await filamentDialog.getByText(/\d materials?\b/).waitFor({ timeout: 30000 })
    }
    // The OrcaSlicer table loads on first use, then the service worker keeps it for offline use.
    if (server) await page.context().setOffline(false)
    await project('Sample Library')
    await btn('Calibration Cube').click()
    await printerButton.click()
    await btn('Creality Ender-3 V2').click()
    await btn('Apply Printer').click()
    await filamentButton.click()
    await openLibrary()
    await page.getByRole('searchbox', { name: 'Search filaments' }).fill('generic petg')
    await filamentDialog
      .locator('.filament-results button')
      .filter({ has: page.locator('strong', { hasText: /^Generic PETG$/ }) })
      .click()
    assert.equal(await num('Nozzle temperature').inputValue(), '255')
    assert.equal(await num('Bed temperature').inputValue(), '70')
    assert.equal(await num('Maximum volumetric speed').inputValue(), '12.0')
    assert.equal(await page.getByRole('textbox', { name: 'Material type' }).inputValue(), 'PETG')
    await btn('Apply Filament').click()
    assert.match(await filamentButton.innerText(), /Generic PETG[^]*255 °C/)
    await page.getByRole('button', { name: /^Slice Plate/ }).click()
    await page.locator('.preview-info').waitFor({ timeout: 30000 })
    await page.locator('.preview-info').getByText('Generic PETG', { exact: true }).waitFor()
    await page.getByRole('button', { name: /^Export G-Code/ }).click()
    const petg = (
      await dl(() => page.getByText('Download G-Code', { exact: false }).click())
    ).buffer.toString()
    assert.match(petg, /\| PETG \|/)
    assert.match(petg, /^M190 S70$/m)
    assert.match(petg, /^M109 S255$/m)
    await btn('Prepare').click()
    await filamentButton.click()
    await filamentDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('textbox', { name: 'Filament name' }).fill('Bench PETG')
    await btn('Save Filament').click()
    await filamentDialog.locator('.filament-list button').filter({ hasText: 'Bench PETG' }).waitFor()
    await btn('Apply Filament').click()
    assert.match(await filamentButton.innerText(), /Bench PETG/)
    if (server) await page.context().setOffline(true)
    await page.waitForTimeout(700)
    await page.reload()
    await page.getByText('Saved locally').waitFor()
    assert.match(await filamentButton.innerText(), /Bench PETG/)
    await filamentButton.click()
    const saved = filamentDialog.locator('.filament-list button').filter({ hasText: 'Bench PETG' })
    assert.equal(await saved.getAttribute('aria-pressed'), 'true')
    await openLibrary()
    await btn('Back to Filament').click()
    await filamentDialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await btn('Delete Filament').click()
    await saved.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => localStorage.getItem('zplane.filaments.v1')), '[]')
    await btn('Close').click()
    await project('New Project')
    await page.locator('.empty').waitFor()
    await page.locator('input[type=file]').first().setInputFiles(projectBefore)
    await page.locator('.empty').waitFor({ state: 'hidden' })
    assert.equal(await filamentButton.innerText(), filamentBefore)
    console.log('Filament library, saved filaments and offline library OK')
  }
  // --- printer library ---
  {
    const printerBefore = await page.locator('.equipment-btn strong').first().innerText()
    const plateBefore = await objects()
    const before = await dl(() => project('Save Project'))
    const search = page.getByRole('searchbox', { name: 'Search Printers' })
    const result = (name) =>
      page.locator('.library-results button').filter({ has: page.locator('strong', { hasText: name }) })
    const detail = page.getByRole('region', { name: 'Selected Printer' })
    const sliceAndDownload = async () => {
      await page.getByRole('button', { name: /^Slice Plate/ }).click()
      await page.locator('.preview-info').waitFor({ timeout: 30000 })
      await page.getByRole('button', { name: /^Export G-Code/ }).click()
      const file = await dl(() => page.getByText('Download G-Code', { exact: false }).click())
      await btn('Prepare').click()
      return file.buffer.toString()
    }
    await printerButton.click()
    await btn('Browse Printer Library').click()
    await page.getByText('single-extruder printers', { exact: false }).waitFor()
    await search.fill('bambu x1')
    await page.locator('.library-unsupported summary').click()
    await page.locator('.library-unsupported li').filter({ hasText: 'proprietary' }).first().waitFor()
    await search.fill('ender-3 v3 se')
    await result(/^Creality Ender-3 V3 SE$/).click()
    await detail.getByText('Not validated on hardware', { exact: false }).waitFor()
    assert.match(await detail.innerText(), /220 × 220 × 250 mm[\s\S]*From the profile/)
    await btn('Use This Printer').click()
    assert.equal(await btn('Creality Ender-3 V3 SE (From Library)').getAttribute('aria-pressed'), 'true')
    await btn('Apply Printer').click()
    assert.match(await printerButton.innerText(), /Creality Ender-3 V3 SE[\s\S]*220 × 220 × 250/)
    await project('Sample Library')
    await btn('Calibration Cube').click()
    const ender = await sliceAndDownload()
    assert.match(
      ender.slice(ender.indexOf('; Custom start G-code\n')),
      /^; Custom start G-code\nM220 S100 ;Reset Feedrate \nM221 S100 ;Reset Flowrate \n \nM104 S\d+ ;Set final nozzle temp \nM190 S\d+ ;/,
    )
    assert.match(ender, /\nM84 X Y E ;Disable all steppers but Z\n$/)
    assert.doesNotMatch(ender, /[{}]|\[[a-z_]+\]/)
    // A profile with OrcaSlicer conditions falls back to the default Marlin block and says why.
    await printerButton.click()
    await btn('Browse Printer Library').click()
    await search.fill('prusa mk4s')
    await result(/^Prusa MK4S$/).click()
    await detail.getByText('start sequence was not imported because it uses OrcaSlicer conditions').waitFor()
    await btn('Use This Printer').click()
    await page.locator('.library-pending').getByRole('button', { name: 'Save to This Browser' }).click()
    assert.equal(await btn('Prusa MK4S').getAttribute('aria-pressed'), 'true')
    await btn('Apply Printer').click()
    assert.match(await printerButton.innerText(), /Prusa MK4S[\s\S]*250 × 210 × 220/)
    const prusa = await sliceAndDownload()
    assert.doesNotMatch(prusa, /; Custom start G-code/)
    assert.match(prusa, /^G21\nG90\nM83\nM107\nM140 S\d+\nM104 S150\nM190 S\d+\nG28\n/m)
    await printerButton.click()
    await printerDialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await btn('Delete Printer').click()
    assert.equal(await page.evaluate(() => localStorage.getItem('zplane.printers.v1')), '[]')
    await printerDialog.getByRole('button', { name: 'Close' }).click()
    await project('New Project')
    await page.locator('.empty').waitFor()
    await page.locator('input[type=file]').first().setInputFiles(before)
    await page.locator('.empty').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.equipment-btn strong').first().innerText(), printerBefore)
    assert.equal(await objects(), plateBefore)
    console.log('Printer library, vendor start G-code and fallback OK')
  }
  // --- orca process import ---
  {
    const storedPresets = () => page.evaluate(() => localStorage.getItem('zplane.processes.v1'))
    const presetsBefore = await storedPresets()
    const wallsBefore = await num('Wall loops').inputValue()
    const nozzle = await page.evaluate(() => document.querySelector('.equipment-btn small')?.textContent)
    const dialog = page.getByRole('dialog', { name: 'Saved Presets' })
    await btn('Saved Presets').click()
    // A user preset as OrcaSlicer saves it: the difference from a bundled system preset, as strings.
    const orcaPreset = {
      from: 'User',
      inherits: '0.20mm Standard @BBL X1C',
      name: 'Orca Six Walls',
      print_settings_id: 'Orca Six Walls',
      version: '2.3.0.4',
      wall_loops: '6',
      sparse_infill_density: '35%',
      fuzzy_skin: 'external',
    }
    await dialog.getByLabel('Import OrcaSlicer Process').setInputFiles({
      name: 'Orca Six Walls.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(orcaPreset)),
    })
    const report = dialog.locator('.orca-report')
    await report.waitFor()
    assert.match(await report.innerText(), /inherits 0\.20mm Standard @BBL X1C/)
    assert.match(await report.innerText(), new RegExp(`Wall loops\\s+wall_loops\\s+${wallsBefore}\\s+6`))
    assert.match(await report.innerText(), /Not available in Zplane[^]*Walls and surfaces\s+fuzzy_skin/)
    assert.equal(await dialog.getByRole('textbox').inputValue(), 'Orca Six Walls')
    await btn('Import Preset').click()
    const imported = dialog.locator('.process-list button').filter({ hasText: 'Orca Six Walls' })
    assert.equal(await imported.getAttribute('aria-pressed'), 'true')
    await btn('Apply Preset').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await num('Wall loops').inputValue(), '6')
    assert.equal(await num('Infill density').inputValue(), '35')
    // The bundled library loads offline and lists presets for the current nozzle.
    await btn('Saved Presets').click()
    await btn('Browse Process Library').click()
    await page.getByLabel('Search process presets').fill('Standard')
    assert.ok((await dialog.getByRole('listitem').count()) > 0, nozzle)
    await btn('Close Library').click()
    // Remove the imported preset and restore the settings from before it.
    await imported.click()
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await dialog.getByRole('button', { name: 'Delete Preset', exact: true }).click()
    await btn('Close').click()
    await btn('Undo').click()
    assert.equal(await num('Wall loops').inputValue(), wallsBefore)
    assert.equal(await storedPresets(), presetsBefore)
    console.log('OrcaSlicer process import OK')
  }
  // --- layer actions ---
  {
    const layerOf = (gcode, n) => {
      const lines = gcode.split('\n')
      const start = lines.findIndex((l) => l.startsWith(`; LAYER ${n} `))
      const end = lines.findIndex((l, i) => i > start && /^; LAYER |^; end$/.test(l))
      return lines.slice(start, end)
    }
    const beforeFirstPath = (lines, line) => {
      const at = lines.indexOf(line)
      assert.ok(at > 0, line)
      assert.ok(at < lines.findIndex((l) => l.startsWith(';TYPE') || /^G1 X.* E/.test(l)), line)
    }
    const marks = () =>
      page.locator('.layer-mark').evaluateAll((m) => m.map((b) => b.getAttribute('aria-label')))
    const exportGcode = async () => {
      await page.getByRole('button', { name: /^Export G-Code/ }).click()
      return (await dl(() => page.getByText('Download G-Code', { exact: false }).click())).buffer.toString()
    }
    await project('Sample Library')
    await btn('Calibration Cube').click()
    // Bambu Lab printers re-slice in Bambu Studio, so the feature explains itself instead.
    await btn('Preview').click()
    await page.locator('.preview-info').waitFor({ timeout: 30000 })
    await btn('Add Layer Action').click()
    await page.locator('.add-action-menu').getByText('Bambu Studio', { exact: false }).waitFor()
    assert.equal(await page.locator('.add-action-menu .menuitem').count(), 0)
    await btn('Prepare').click()
    await applyPrinter('Creality Ender-3 V2', '220 × 220 × 250', 'Creality')
    await page.getByRole('button', { name: /^Slice Plate/ }).click()
    await page.locator('.preview-info').waitFor({ timeout: 30000 })
    await page.getByRole('slider', { name: 'Layer', exact: true }).fill('30')
    await page.keyboard.press('a')
    await page.locator('.add-action-menu .menuitem').filter({ hasText: 'Pause' }).click()
    await page.getByRole('slider', { name: 'Layer', exact: true }).fill('60')
    await btn('Add Layer Action').click()
    await page.locator('.add-action-menu .menuitem').filter({ hasText: 'Change Filament' }).click()
    assert.deepEqual(await marks(), ['Layer 30: Pause', 'Layer 60: Change Filament'])
    await page.locator('.layer-actions').getByText('Resume from its screen.', { exact: false }).waitFor()
    await page.locator('.layer-mark').first().click()
    assert.equal(await page.getByRole('slider', { name: 'Layer', exact: true }).inputValue(), '30')
    // Undo and redo step through actions without leaving the preview.
    await btn('Undo').click()
    assert.deepEqual(await marks(), ['Layer 30: Pause'])
    await btn('Redo').click()
    assert.deepEqual(await marks(), ['Layer 30: Pause', 'Layer 60: Change Filament'])
    const color = await page.locator('.action-colors [aria-checked=true]').getAttribute('aria-label')
    const gcode = await exportGcode()
    assert.match(gcode, /^;LAYER_COUNT:100$/m)
    beforeFirstPath(layerOf(gcode, 29), ';ZPLANE_ACTION:Pause')
    beforeFirstPath(layerOf(gcode, 29), 'M0')
    beforeFirstPath(layerOf(gcode, 59), ';ZPLANE_ACTION:Filament ' + color.replace('Color ', ''))
    beforeFirstPath(layerOf(gcode, 59), 'M600')
    assert.equal(gcode.match(/^M0$/gm).length, 1)
    // The actions travel with the autosave.
    await btn('Prepare').click()
    await page.waitForTimeout(700)
    await page.reload()
    await page.getByText('Saved locally').waitFor()
    await btn('Preview').click()
    await page.locator('.preview-info').waitFor({ timeout: 30000 })
    assert.deepEqual(await marks(), ['Layer 30: Pause', 'Layer 60: Change Filament'])
    await btn('Prepare').click()
    // A temperature tower lands on a new plate with one temperature per step.
    await project('Calibration')
    // The range follows the current filament. The default step is 5 °C, hottest first.
    const hottest = Number(await num('Start temperature').inputValue())
    await btn('Create Temperature Tower').click()
    await page.getByText(new RegExp(`Temperature Tower ${hottest}–\\d+ °C is on Plate 2\\.`)).waitFor()
    await page.getByRole('button', { name: /^Slice Plate/ }).click()
    await page.locator('.preview-info').waitFor({ timeout: 60000 })
    assert.equal((await marks()).length, 9)
    const tower = await exportGcode()
    // The second block starts at 11 mm: the layer from 11.0 to 11.2 mm.
    beforeFirstPath(layerOf(tower, 55), 'M104 S' + (hottest - 5))
    assert.match(layerOf(tower, 55)[0], /Z11\.200$/)
    await btn('Prepare').click()
    await plateMenu('Delete Plate')
    assert.equal(await tabs(), 1)
    await btn('Preview').click()
    await page.locator('.preview-info').waitFor({ timeout: 30000 })
    await btn('Clear All').click()
    assert.equal(await page.locator('.layer-mark').count(), 0)
    await btn('Prepare').click()
    await applyPrinter('Bambu Lab A1 mini', '180 × 180 × 180', 'Bambu Lab')
    assert.match(await page.locator('.status').innerText(), /20 × 20 × 20/)
    console.log('Layer actions, their export and the temperature tower OK')
  }
  // --- preview insights ---
  {
    const printerBefore = (await printerButton.innerText()).split('\n')[0]
    await printerButton.click()
    await btn('Creality Ender-3 Pro').click()
    await btn('Apply Printer').click()
    await project('Sample Library')
    await btn('Calibration Cube').click()
    await page.getByRole('button', { name: /^Slice Plate/ }).click()
    await page.locator('.preview-dock').waitFor({ timeout: 30000 })
    const colorBy = page.getByLabel('Color By', { exact: true })
    const legend = async () =>
      Promise.all(
        ['min', 'max'].map(async (k) => Number(await page.locator(`[data-legend=${k}]`).innerText())),
      )
    for (const [mode, low, high] of [
      ['speed', 5, 300],
      ['layerTime', 1, 600],
      ['width', 0.05, 1.2],
      ['flow', 0.1, 40],
    ]) {
      await colorBy.selectOption(mode)
      const [min, max] = await legend()
      assert.ok(min >= low && max <= high && min < max, `${mode} legend ${min} to ${max}`)
    }
    await colorBy.selectOption('feature')
    assert.equal(await page.locator('.ramp').count(), 0)
    // The feature times add up to the print time shown in the summary.
    const rows = page.locator('.breakdown tbody tr')
    const features = await rows.evaluateAll((trs) => trs.map((tr) => tr.dataset.feature))
    for (const name of ['Travel', 'Walls', 'Sparse Infill', 'Solid Infill'])
      assert.ok(features.includes(name))
    const parts = await rows.evaluateAll((trs) =>
      trs.reduce((sum, tr) => sum + Number(tr.dataset.seconds), 0),
    )
    const total = Number(await page.locator('[data-total-seconds]').getAttribute('data-total-seconds'))
    assert.ok(Math.abs(parts - total) <= 1, `${parts} vs ${total}`)
    const summary = await page.locator('.summary div').first().locator('strong').innerText()
    assert.equal(await page.locator('.breakdown tfoot th').nth(1).innerText(), summary)
    await page.getByTitle('Show Only Walls').click()
    assert.ok((await sw('Walls').isChecked()) && !(await sw('Sparse Infill').isChecked()))
    await page.getByTitle('Show All Features').click()
    assert.ok(await sw('Sparse Infill').isChecked())
    // Clicking the layer time chart jumps to that layer.
    const layerSlider = page.getByRole('slider', { name: 'Layer', exact: true })
    const chart = page.locator('.layer-chart canvas')
    const box = await chart.boundingBox()
    await chart.click({ position: { x: box.width * 0.25, y: box.height / 2 } })
    const jumped = Number(await layerSlider.inputValue())
    assert.ok(jumped > 15 && jumped < 35, `chart jumped to ${jumped}`)
    assert.match(await page.locator('.chart-readout').innerText(), new RegExp(`Layer ${jumped} `))
    // The move scrubber and the arrow keys step through the layer.
    const readout = page.locator('.move-readout')
    const whole = await readout.innerText()
    await page.keyboard.press('ArrowLeft')
    const moveCount = Number(
      await page.getByRole('slider', { name: 'Move', exact: true }).getAttribute('max'),
    )
    assert.match(await readout.innerText(), new RegExp(`Move ${(moveCount - 1).toLocaleString('en-US')} `))
    await page.getByRole('slider', { name: 'Move', exact: true }).fill('3')
    const third = await readout.innerText()
    assert.notEqual(third, whole)
    assert.match(third, /Move 3 /)
    assert.match(third, /\d+ mm\/s/)
    await page.keyboard.press('ArrowRight')
    assert.match(await readout.innerText(), /Move 4 /)
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    assert.match(await readout.innerText(), /Move 2 /)
    assert.equal(Number(await layerSlider.inputValue()), jumped)
    // The exported file carries PNG thumbnails of the stated sizes.
    assert.match(await page.locator('.thumbnail-setting .select span').innerText(), /32×32 \+ 400×300/)
    await page.getByRole('button', { name: /^Export G-Code/ }).click()
    const file = (
      await dl(() => page.getByText('Download G-Code', { exact: false }).click())
    ).buffer.toString()
    const blocks = [...file.matchAll(/^; thumbnail begin (\d+)x(\d+) (\d+)\n([\s\S]*?)^; thumbnail end$/gm)]
    assert.deepEqual(
      blocks.map((b) => b[1] + 'x' + b[2]),
      ['32x32', '400x300'],
    )
    let bytes = 0
    for (const [, w, h, length, body] of blocks) {
      const data = body.replace(/^; /gm, '').replace(/\n/g, '')
      assert.equal(data.length, Number(length))
      const png = Buffer.from(data, 'base64')
      bytes += data.length
      assert.equal(png.subarray(1, 4).toString(), 'PNG')
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(w), Number(h)])
    }
    assert.ok(file.indexOf('; thumbnail begin') < file.search(/^G1 /m))
    console.log(
      `Thumbnails add ${(bytes / 1024).toFixed(1)} KB of base64 to a ${(file.length / 1024).toFixed(0)} KB file`,
    )
    await page.locator('.thumbnail-setting select').selectOption('')
    await page.getByRole('button', { name: /^Export G-Code/ }).click()
    const plain = (
      await dl(() => page.getByText('Download G-Code', { exact: false }).click())
    ).buffer.toString()
    assert.doesNotMatch(plain, /thumbnail begin/)
    await btn('Undo').click()
    await btn('Prepare').click()
    // Each plate in the archive carries its own picture, including the one not on screen.
    await btn('Add Plate').click()
    await page.locator('.empty').waitFor()
    await btn('Add Shape').click()
    await btn('Cylinder').click()
    await set('Diameter', '40')
    await set('Height', '8')
    await btn('Add Cylinder').click()
    await page.keyboard.press('[')
    await plateMenu('All Plates')
    await btn('Slice All Plates').click()
    await btn('All Plates Sliced').waitFor({ timeout: 60000 })
    const zipped = unzipSync(new Uint8Array((await dl(() => btn('Export All G-Code').click())).buffer))
    const pictures = Object.keys(zipped)
      .sort()
      .map(
        (name) =>
          /; thumbnail begin 400x300 \d+\n([\s\S]*?)^; thumbnail end$/m.exec(strFromU8(zipped[name]))?.[1],
      )
    assert.equal(pictures.length, 2)
    assert.ok(pictures.every(Boolean) && pictures[0] !== pictures[1], 'each plate needs its own thumbnail')
    await page.keyboard.press('Escape')
    await tab('Plate 2').click()
    await plateMenu('Delete Plate')
    assert.equal(await tabs(), 1)
    await printerButton.click()
    await btn(printerBefore).click()
    await btn('Apply Printer').click()
    await project('Sample Library')
    await btn('Calibration Cube').click()
    assert.match(await page.locator('.status').innerText(), /20 × 20 × 20/)
    console.log('Preview color modes, feature times, layer chart, move scrubber and thumbnails OK')
  }
  {
    // Network printers, against the simulated K1, Moonraker and OctoPrint in scripts/fake-printer.mjs.
    if (server) await page.context().setOffline(false)
    const sim = await startFakePrinter({ speed: 200, tickMs: 50 })
    const strict = await startFakePrinter({ strictCors: true })
    // Slower, so a plate prints long enough to pause, resume and cancel between polls.
    const octo = await startFakePrinter({ speed: 20, tickMs: 50 })
    const known = errors.length
    try {
      const badge = (state) => page.locator('.device-badge.is-' + state).waitFor({ timeout: 20000 })
      const openAdd = async (address, type) => {
        await page.locator('.device-page').getByRole('button', { name: 'Add Printer' }).first().click()
        const add = page.getByRole('dialog', { name: 'Add Printer' })
        if (type) await add.getByRole('radio', { name: type }).click()
        await add.getByRole('textbox', { name: 'Printer address' }).fill(address)
        return add
      }
      const addPrinter = async (address, type) => {
        const add = await openAdd(address, type)
        await add.getByRole('button', { name: 'Test Connection' }).click()
        const result = add.locator('.device-ok, .connection-help').first()
        await result.waitFor({ timeout: 20000 })
        return { add, result: await result.innerText() }
      }
      const previousPrinter = (await printerButton.innerText()).split('\n')[0]
      await printerButton.click()
      await btn('Creality K1').click()
      await btn('Apply Printer').click()
      await btn('Device').click()
      assert.equal(await btn('Device').getAttribute('aria-pressed'), 'true')
      let { add, result } = await addPrinter('127.0.0.1:' + sim.k1.port)
      assert.match(result, /K1 Max/)
      await add.getByRole('button', { name: 'Add Printer' }).click()
      await add.waitFor({ state: 'detached' })
      await badge('idle')
      assert.match(await page.locator('.device-page').innerText(), /Nozzle[\s\S]*Bed[\s\S]*Chamber/)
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
      // Moonraker on the same simulated machine, used from the Export G-Code dialog.
      ;({ add, result } = await addPrinter('127.0.0.1:' + sim.moonraker.port, /Klipper/))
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
      // OctoPrint, with a key from Request Key.
      await btn('Device').click()
      add = await openAdd('127.0.0.1:' + octo.octoprint.port, 'OctoPrint')
      await add.getByRole('button', { name: 'Add Printer' }).click()
      await add.getByText('Enter an API key or select Request Key.').waitFor()
      await add.getByRole('button', { name: 'Request Key' }).click()
      await add.getByText('Approve Zplane in OctoPrint…').waitFor()
      await shot('octoprint-approve')
      assert.match(
        await add.getByRole('link', { name: 'Open OctoPrint' }).getAttribute('href'),
        /\/plugin\/appkeys\/auth\/\w+$/,
      )
      await add.locator('.device-ok').waitFor({ timeout: 20000 })
      assert.match(await add.locator('.device-ok').innerText(), /Connected · Idle/)
      assert.match(await add.getByRole('textbox', { name: 'API key' }).inputValue(), /^[0-9A-F]{32}$/)
      await shot('octoprint-key')
      await add.getByRole('button', { name: 'Add Printer' }).click()
      await add.waitFor({ state: 'detached' })
      await badge('idle')
      assert.match(await page.locator('.device-head').innerText(), /OctoPrint 1\.10\.2/)
      await page.locator('.device-send').getByRole('button', { name: 'Upload and Print' }).click()
      await badge('printing')
      assert.equal(octo.state.printState, 'printing')
      assert.match(octo.state.files.get(octo.state.file).data.toString(), /; thumbnail begin/)
      await page.locator('.file-list').getByText(octo.state.file, { exact: true }).waitFor()
      await btn('Pause').click()
      await badge('paused')
      await btn('Resume').click()
      await badge('printing')
      await btn('Cancel Print').click()
      await page
        .getByRole('dialog', { name: 'Cancel Print' })
        .getByRole('button', { name: 'Cancel Print' })
        .click()
      await badge('idle')
      assert.equal(octo.state.printState, 'cancelled')
      // OctoPrint without a printer connection is an error with directions, not an offline printer.
      octo.setState({ octoprintConnected: false })
      await badge('error')
      await page
        .locator('.device-message')
        .getByText(/isn’t connected to the printer/)
        .waitFor()
      await shot('octoprint-unplugged')
      octo.setState({ octoprintConnected: true })
      await badge('idle')
      // A Moonraker that doesn't list this origin, an OctoPrint with CORS off, and a printer that is off.
      ;({ add, result } = await addPrinter('127.0.0.1:' + strict.moonraker.port, /Klipper/))
      assert.match(result, /cors_domains/)
      await page.keyboard.press('Escape')
      add = await openAdd('127.0.0.1:' + strict.octoprint.port, 'OctoPrint')
      await add.getByRole('textbox', { name: 'API key' }).fill(strict.octoprint.key)
      await add.getByRole('button', { name: 'Test Connection' }).click()
      await add.locator('.connection-help').waitFor({ timeout: 20000 })
      assert.match(await add.locator('.connection-help').innerText(), /Allow Cross Origin Resource Sharing/)
      await add.getByRole('button', { name: 'Request Key' }).click()
      await add
        .locator('.connection-help')
        .getByText(/Settings → API/)
        .waitFor({ timeout: 20000 })
      await page.keyboard.press('Escape')
      const port = strict.k1.port
      await strict.close()
      ;({ add, result } = await addPrinter('127.0.0.1:' + port))
      assert.match(result, /Nothing answered/)
      await page.keyboard.press('Escape')
      await shot('device')
      await btn('Prepare').click()
      assert.equal(await page.locator('.device-page').count(), 0)
      await printerButton.click()
      await btn(previousPrinter).click()
      await btn('Apply Printer').click()
    } finally {
      await sim.close()
      await octo.close()
      await strict.close().catch(() => {})
      if (server) await page.context().setOffline(true)
    }
    // A refused request or a closed port is logged by the browser. Those were expected here.
    const expected = /CORS|ERR_CONNECTION_REFUSED|ERR_FAILED|WebSocket|Failed to load resource/
    errors.splice(known, errors.length - known, ...errors.slice(known).filter((e) => !expected.test(e)))
    console.log(
      'Network printers, Request Key, upload and print, pause, resume, cancel and connection help OK',
    )
  }
  await page.setViewportSize({ width: 320, height: 640 })
  await btn('Themes').click()
  await btn('Sage').click()
  await expectTheme('sage')
  const menu = await page.locator('.theme-menu').boundingBox()
  assert.ok(menu.x >= 0 && menu.x + menu.width <= 320 && menu.y + menu.height <= 640)
  await btn('Themes').click()
  await page.locator('.sheet-toggle').click()
  await printerButton.click()
  assert.ok(await printerDialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await btn('Custom Marlin').click()
  await set('Bed X', '200')
  await btn('Apply Printer').click()
  assert.match(await printerButton.innerText(), /200 × 180 × 180/)
  assert.equal(await page.locator('.printer-title img').count(), 0)
  await page.locator('.sheet-toggle').click()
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
