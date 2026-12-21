// Drives the built desktop app through its native shell: the application menu, opening and
// saving files, Open Recent, the window frame and what survives a relaunch. Native dialogs and
// Finder are replaced with stubs in the main process, so nothing waits for a person.
// Run after `npm run build -w @zplane/desktop` with `node tests/shell.e2e.mjs`.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'zplane-shell-'))
const userData = join(work, 'user-data')
const folder = join(work, 'files')
mkdirSync(folder)
const mac = process.platform === 'darwin'
const env = { ...process.env, ZPLANE_USER_DATA: userData, ZPLANE_DEV_URL: '' }

/** A binary STL of a tetrahedron, 4 triangles. */
function tetrahedron(name) {
  const corners = [
    [0, 0, 0],
    [20, 0, 0],
    [0, 20, 0],
    [0, 0, 20],
  ]
  const faces = [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ]
  const data = Buffer.alloc(84 + faces.length * 50)
  data.writeUInt32LE(faces.length, 80)
  faces.forEach((face, i) => {
    face.forEach((corner, k) =>
      corners[corner].forEach((v, axis) => data.writeFloatLE(v, 84 + i * 50 + 12 + k * 12 + axis * 4)),
    )
  })
  const path = join(folder, name)
  writeFileSync(path, data)
  return path
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check, what, timeout = 20000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      last = await check()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${what}. Last: ${last}`)
}

async function launch(args = []) {
  const app = await electron.launch({ args: [root, ...args], env })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.locator('.navbar').waitFor({ timeout: 30000 })
  // Native dialogs answer from a list the test fills; Finder only records what it was asked.
  await app.evaluate(({ dialog, shell }) => {
    globalThis.calls = { save: [], open: [], reveal: [], message: [] }
    globalThis.answers = { save: [], open: [], message: [] }
    dialog.showSaveDialog = async (...args) => {
      calls.save.push(args.at(-1))
      let filePath = answers.save.shift()
      // An answer can take a while, like a person deciding on a name.
      if (filePath && typeof filePath === 'object') {
        await new Promise((resolve) => setTimeout(resolve, filePath.after))
        filePath = filePath.filePath
      }
      return filePath ? { canceled: false, filePath } : { canceled: true, filePath: '' }
    }
    // A message box answers with the label of one of its buttons, or cancels.
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      calls.message.push(options)
      const response = options.buttons.indexOf(answers.message.shift())
      return { response: response < 0 ? options.cancelId : response }
    }
    dialog.showOpenDialog = async (...args) => {
      calls.open.push(args.at(-1))
      const filePaths = answers.open.shift()
      return filePaths ? { canceled: false, filePaths } : { canceled: true, filePaths: [] }
    }
    shell.showItemInFolder = (path) => calls.reveal.push(path)
  })
  // The page reports its menu state once it has restored the stored project.
  await until(() => item(app, 'save').then((i) => i.enabled), 'the page to report its menu state')
  return { app, page, errors }
}

const item = (app, id) =>
  app.evaluate(({ Menu }, id) => {
    const found = Menu.getApplicationMenu().getMenuItemById(id)
    if (!found) throw new Error('No menu item ' + id)
    return {
      enabled: found.enabled,
      checked: found.checked,
      label: found.label,
      accelerator: found.accelerator,
    }
  }, id)

/** Clicks a menu item the way the menu bar does, once the page has enabled it. */
async function click(app, id) {
  await until(async () => (await item(app, id)).enabled, id + ' to be enabled', 5000)
  await app.evaluate(({ Menu, BrowserWindow }, id) => {
    const found = Menu.getApplicationMenu().getMenuItemById(id)
    if (!found) throw new Error('No menu item ' + id)
    if (!found.enabled) throw new Error(id + ' is disabled')
    const win = BrowserWindow.getAllWindows()[0]
    found.click(undefined, win, win.webContents)
  }, id)
}

const recent = (app) =>
  app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find((i) => i.label === 'File' || i.label === '&File')
    return file.submenu.items
      .find((i) => i.label === 'Open Recent')
      .submenu.items.filter((i) => i.type !== 'separator')
      .map((i) => i.label)
  })

const clickRecent = (app, label) =>
  app.evaluate(({ Menu, BrowserWindow }, label) => {
    const file = Menu.getApplicationMenu().items.find((i) => i.label === 'File' || i.label === '&File')
    const entry = file.submenu.items
      .find((i) => i.label === 'Open Recent')
      .submenu.items.find((i) => i.label === label)
    const win = BrowserWindow.getAllWindows()[0]
    entry.click(undefined, win, win.webContents)
  }, label)

const windowInfo = (app) =>
  app.evaluate(({ BrowserWindow, nativeTheme }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return {
      title: win.getTitle(),
      file: process.platform === 'darwin' ? win.getRepresentedFilename() : '',
      edited: process.platform === 'darwin' ? win.isDocumentEdited() : false,
      bounds: win.getNormalBounds(),
      background: win.getBackgroundColor(),
      theme: nativeTheme.themeSource,
      buttons: process.platform === 'darwin' ? win.getWindowButtonPosition() : null,
      zoom: win.webContents.getZoomLevel(),
    }
  })

const calls = (app) => app.evaluate(() => globalThis.calls)
const answer = (app, kind, value) =>
  app.evaluate((_, [kind, value]) => globalThis.answers[kind].push(value), [kind, value])
const title = (page) => page.locator('.navbar .title span').textContent()
const objects = async (page) => Number(await page.locator('.object-toggle span').textContent())
/** The toast's message, without the labels of its buttons. */
const toast = (page) =>
  page
    .locator('.toast')
    .first()
    .evaluate((toast) => (toast.querySelector(':scope > span') ?? toast).textContent)
const buttonsInset = (page) =>
  page.evaluate(() => parseFloat(document.documentElement.style.getPropertyValue('--window-buttons')))

const tetra = tetrahedron('tetra.stl')
const tetra2 = tetrahedron('tetra2.stl')
const tetra3 = tetrahedron('tetra3.stl')
const bracket = join(folder, 'Bracket.zplane')
const copy = join(folder, 'Copy.zplane')

try {
  // First run: a model named on the command line opens once the page is ready.
  let { app, page, errors } = await launch([tetra])
  try {
    await until(async () => (await title(page)) === 'tetra', 'the model from the command line')
    assert.equal(await objects(page), 1)
    assert.deepEqual(await recent(app), ['tetra.stl', 'Clear Menu'])
    if (mac) await until(async () => (await windowInfo(app)).title === 'tetra', 'the window title')
    console.log('Command line file OK')

    // Items follow the page: something to undo, nothing to redo, no slice to export.
    assert.equal((await item(app, 'undo')).enabled, true)
    assert.equal((await item(app, 'redo')).enabled, false)
    assert.equal((await item(app, 'export')).enabled, false)
    assert.equal((await item(app, 'slice')).enabled, true)
    assert.equal((await item(app, 'select-all')).enabled, false)
    assert.equal((await item(app, 'prepare')).checked, true)
    assert.equal((await item(app, 'device')).checked, false)
    // macOS gives keys without a modifier to the menu before the page, so single-key items
    // carry no accelerator there.
    if (mac) assert.equal((await item(app, 'tool-move')).accelerator, null)

    // Commands reach the page and come back as state.
    await click(app, 'tool-move')
    await page.locator('.viewport.move').waitFor()
    await until(async () => (await item(app, 'tool-move')).checked, 'Move to be checked')
    assert.equal((await item(app, 'tool-select')).checked, false)
    await click(app, 'grid')
    await until(async () => !(await item(app, 'grid')).checked, 'the grid to turn off')
    await click(app, 'grid')
    await until(async () => (await item(app, 'grid')).checked, 'the grid to turn on')
    await click(app, 'device')
    await until(async () => (await item(app, 'device')).checked, 'the Device tab')
    assert.equal(
      (await item(app, 'undo')).enabled,
      false,
      'Undo waits while the Device page covers the plate',
    )
    await click(app, 'prepare')
    await until(async () => (await item(app, 'prepare')).checked, 'the Prepare tab')
    await click(app, 'guide')
    await page.locator('dialog[open][aria-label="Workspace Guide"]').waitFor()
    await until(async () => !(await item(app, 'save').then((i) => i.enabled)), 'Save to wait for the dialog')
    await page.keyboard.press('Escape')
    await until(async () => (await item(app, 'save')).enabled, 'Save after the dialog')
    console.log('Menu commands and state OK')

    // Undo in a text field edits the text and leaves the project alone.
    await click(app, 'rename-project')
    const field = page.locator('dialog[open] input[name=title]')
    await field.waitFor()
    // The dialog gives focus to its first button, so put it in the field as a click would.
    await field.focus()
    await until(async () => (await item(app, 'select-all')).enabled, 'Select All in the field')
    await page.keyboard.type('abc')
    assert.equal(await field.inputValue(), 'abc')
    await click(app, 'undo')
    await until(async () => (await field.inputValue()) === 'tetra', 'the field to undo its typing')
    assert.equal(await title(page), 'tetra')
    assert.equal(await objects(page), 1)
    await click(app, 'select-all')
    assert.equal(await field.evaluate((input) => input.selectionEnd - input.selectionStart), 'tetra'.length)
    await page.keyboard.press('Escape')
    await until(async () => !(await item(app, 'select-all')).enabled, 'Select All to leave with the field')
    // Outside a field Undo and Redo step through the project.
    await click(app, 'undo')
    await until(async () => (await title(page)) === 'Helix Vase', 'Undo of the import')
    await click(app, 'redo')
    await until(async () => (await title(page)) === 'tetra', 'Redo of the import')
    console.log('Undo in a field and on the plate OK')

    // Import uses the native Open dialog with model filters.
    await answer(app, 'open', [tetra2])
    await click(app, 'import')
    await until(async () => (await objects(page)) === 2, 'the imported model')
    const opened = (await calls(app)).open.at(-1)
    assert.deepEqual(opened.filters, [{ name: 'Models', extensions: ['stl', 'obj', '3mf'] }])
    assert.ok(opened.properties.includes('multiSelections'))
    console.log('Import dialog OK')

    // Save asks once, names the project after the file and confirms with a toast.
    await answer(app, 'save', bracket)
    await click(app, 'save')
    await until(async () => (await toast(page)) === 'Saved Bracket.zplane.', 'the save toast')
    assert.equal(await title(page), 'Bracket')
    assert.equal(basename((await calls(app)).save[0].defaultPath), 'tetra.zplane')
    assert.equal(readFileSync(bracket).subarray(0, 8).toString(), 'ZPLANE01')
    if (mac) {
      // The page tells the window about its file once it has drawn the change.
      const info = await until(async () => {
        const info = await windowInfo(app)
        return info.file === bracket && info
      }, 'the file as the document')
      assert.equal(info.title, 'Bracket')
      assert.equal(info.edited, false)
    }
    await until(async () => (await item(app, 'reveal')).enabled, 'Show in Finder')
    await page.locator('.toast-action').click()
    assert.deepEqual((await calls(app)).reveal, [bracket])
    console.log('Save and Show in Finder OK')

    // An edit marks the window; ⌘S writes the same file without asking.
    const before = readFileSync(bracket)
    await click(app, 'duplicate')
    await until(async () => (await objects(page)) === 3, 'the duplicate')
    if (mac) await until(async () => (await windowInfo(app)).edited, 'the unsaved-changes mark')
    await page.keyboard.press('ControlOrMeta+s')
    await until(async () => !readFileSync(bracket).equals(before), 'the file to be saved again')
    assert.equal((await calls(app)).save.length, 1, 'Save must not ask again')
    if (mac) await until(async () => !(await windowInfo(app)).edited, 'the mark to clear')
    console.log('Save without a dialog OK')

    // Exports write the expected bytes and remember their folder.
    const plateStl = join(folder, 'plate.stl')
    await answer(app, 'save', plateStl)
    await click(app, 'export-stl')
    await until(async () => (await toast(page)) === 'Saved plate.stl.', 'the export toast')
    const stl = readFileSync(plateStl)
    assert.equal(stl.readUInt32LE(80), 12, 'Three tetrahedra')
    assert.equal(stl.length, 84 + 12 * 50)
    await click(app, 'export-stl')
    await until(async () => (await calls(app)).save.length === 3, 'the second export dialog')
    assert.equal(
      dirname((await calls(app)).save[2].defaultPath),
      folder,
      'Exports start where the last one went',
    )
    console.log('Export bytes and folder memory OK')

    // The page cannot write or reveal a file the user never chose.
    const evil = join(folder, 'evil.zplane')
    const refused = await page.evaluate((path) => window.zplane.files.write(path, 'x'), evil)
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, 'denied')
    assert.equal(existsSync(evil), false)
    await page.evaluate(() => window.zplane.files.reveal('/etc/hosts'))
    await sleep(200)
    assert.deepEqual((await calls(app)).reveal, [bracket])
    // A model the user opened was only read: the page may show it, never replace it.
    const model = readFileSync(tetra)
    const kept = await page.evaluate((path) => window.zplane.files.write(path, 'x'), tetra)
    assert.equal(kept.ok, false)
    assert.equal(kept.error.code, 'denied')
    assert.ok(readFileSync(tetra).equals(model))
    await page.evaluate((path) => window.zplane.files.reveal(path), tetra)
    await until(async () => (await calls(app)).reveal.length === 2, 'the opened model in Finder')
    assert.deepEqual((await calls(app)).reveal, [bracket, tetra])
    console.log('Path grants OK')

    // Save As starts beside the project's file and moves the document to the new one.
    await answer(app, 'save', copy)
    await click(app, 'save-as')
    await until(async () => (await toast(page)) === 'Saved Copy.zplane.', 'Save As')
    assert.equal(await title(page), 'Copy')
    assert.equal(dirname((await calls(app)).save.at(-1).defaultPath), folder)
    if (mac) await until(async () => (await windowInfo(app)).file === copy, 'the new file as the document')

    // Open Recent lists what was opened and saved, newest first, and opens it.
    assert.deepEqual(await recent(app), [
      'Copy.zplane',
      'Bracket.zplane',
      'tetra2.stl',
      'tetra.stl',
      'Clear Menu',
    ])
    await clickRecent(app, 'Bracket.zplane')
    await until(async () => (await title(page)) === 'Bracket', 'the recent project')
    assert.equal(await objects(page), 3)
    if (mac)
      await until(async () => (await windowInfo(app)).file === bracket, 'the recent file as the document')
    // Undo steps back to the project before the open, and to its file.
    await click(app, 'undo')
    await until(async () => (await title(page)) === 'Copy', 'Undo of the open')
    if (mac) await until(async () => (await windowInfo(app)).file === copy, 'the previous file')
    console.log('Save As, Open Recent and documents across Undo OK')

    // Finder's open-file event, including one for a file that has gone.
    await app.evaluate(({ app }, path) => app.emit('open-file', { preventDefault() {} }, path), tetra3)
    await until(async () => (await objects(page)) === 4, 'the file from Finder')
    const gone = tetrahedron('gone.stl')
    await app.evaluate(({ app }, path) => app.emit('open-file', { preventDefault() {} }, path), gone)
    await until(async () => (await objects(page)) === 5, 'the second file from Finder')
    rmSync(gone)
    await clickRecent(app, 'gone.stl')
    await until(async () => (await toast(page)).includes('could not be found'), 'the missing file message')
    await until(
      async () => !(await recent(app)).includes('gone.stl'),
      'the missing file to leave Open Recent',
    )
    console.log('open-file and missing files OK')

    // The project has changes its file lacks, so another project asks before it takes its place.
    const asked = async () => (await calls(app)).message.length
    assert.equal(await asked(), 0, 'Nothing asked so far')
    await clickRecent(app, 'Bracket.zplane')
    await until(async () => (await asked()) === 1, 'the question about unsaved changes')
    assert.match((await calls(app)).message[0].message, /save the changes to “Copy”/)
    await sleep(300)
    assert.equal(await title(page), 'Copy', 'Cancel keeps the project')
    assert.equal(await objects(page), 5)
    // Don't Save opens the other project and leaves the file as it was. Undo brings the
    // changes back, still unsaved.
    const unsaved = readFileSync(copy)
    await answer(app, 'message', "Don't Save")
    await clickRecent(app, 'Bracket.zplane')
    await until(async () => (await title(page)) === 'Bracket', 'the other project')
    assert.ok(readFileSync(copy).equals(unsaved))
    await click(app, 'undo')
    await until(async () => (await title(page)) === 'Copy', 'Undo of the open')
    assert.equal(await objects(page), 5)
    if (mac) await until(async () => (await windowInfo(app)).edited, 'the unsaved-changes mark again')
    // Save writes the file first.
    await answer(app, 'message', 'Save')
    await click(app, 'new-project')
    await until(async () => (await title(page)) === 'Untitled', 'the new project')
    assert.equal(await asked(), 3)
    assert.ok(!readFileSync(copy).equals(unsaved), 'The changes were saved first')
    assert.equal((await calls(app)).save.length, 4, 'Saving to its own file asks nothing')
    // A project without a file never asks, and neither does one whose file is up to date.
    await click(app, 'undo')
    await until(async () => (await title(page)) === 'Copy', 'Undo of New Project')
    if (mac) await until(async () => !(await windowInfo(app)).edited, 'a saved project')
    await clickRecent(app, 'Bracket.zplane')
    await until(async () => (await title(page)) === 'Bracket', 'the other project without a question')
    await click(app, 'undo')
    await until(async () => (await title(page)) === 'Copy', 'Undo of the open')
    assert.equal(await asked(), 3)
    console.log('Unsaved changes OK')

    // The window follows the page's theme.
    await page.keyboard.press('t')
    await page.locator('.theme-card', { hasText: 'Graphite' }).click()
    await until(async () => (await windowInfo(app)).theme === 'dark', 'the dark scheme')
    assert.equal((await windowInfo(app)).background.toLowerCase(), '#212225')
    await page.keyboard.press('Escape')
    console.log('Theme OK')

    if (mac) {
      // The window buttons sit centered on the bar at its current height and zoom.
      assert.deepEqual((await windowInfo(app)).buttons, { x: 18, y: 25 })
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 700))
      await until(async () => (await windowInfo(app)).buttons.y === 20, 'buttons centered on a 56 px bar')
      // Zoom scales the page, so the room it leaves for the buttons shrinks in page pixels.
      await click(app, 'zoom-in')
      await until(
        async () => Math.abs((await buttonsInset(page)) - 92 / Math.sqrt(1.2)) < 0.01,
        'room at 110%',
      )
      assert.equal((await windowInfo(app)).zoom, 0.5)
      await click(app, 'actual-size')
      await until(async () => (await buttonsInset(page)) === 92, 'room for the buttons at 100%')
      console.log('Window buttons and zoom OK')
    }

    // Text fields get Cut, Copy, Paste and Select All on right-click. Nothing else gets a menu.
    const popped = await app.evaluate(({ Menu, BrowserWindow }) => {
      const shown = []
      const popup = Menu.prototype.popup
      Menu.prototype.popup = function () {
        shown.push(this.items.map((i) => i.role ?? i.type))
      }
      const contents = BrowserWindow.getAllWindows()[0].webContents
      const flags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
      contents.emit('context-menu', {}, { isEditable: true, editFlags: flags })
      contents.emit('context-menu', {}, { isEditable: false, editFlags: flags })
      Menu.prototype.popup = popup
      return shown
    })
    assert.deepEqual(popped, [['cut', 'copy', 'paste', 'separator', 'selectall']])
    console.log('Text field context menu OK')

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ x: 120, y: 90, width: 1100, height: 720 }),
    )
    assert.deepEqual(errors, [], 'The page logged errors')
    // Edit and quit in the same moment, before the page's regular store. A large project takes
    // a while to store, so make every store take a second, keeping its transaction open. The
    // window waits for the page to store the edit before it closes.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        const end = Date.now() + 1000
        const wait = () => {
          if (Date.now() < end) this.get('').onsuccess = wait
          else put.apply(this, args)
        }
        wait()
      }
    })
    const closed = app.waitForEvent('close')
    await app.evaluate(({ app, Menu, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      Menu.getApplicationMenu().getMenuItemById('duplicate').click(undefined, win, win.webContents)
      app.quit()
    })
    await closed
  } finally {
    await app.close()
  }

  // Second run: the window, theme, project, its file and Open Recent are as they were.
  ;({ app, page, errors } = await launch())
  try {
    await until(async () => (await title(page)) === 'Copy', 'the restored project')
    assert.equal(await objects(page), 6, 'The edit made just before quitting was kept')
    const info = await until(async () => {
      const info = await windowInfo(app)
      return (!mac || info.file === copy) && info
    }, 'the restored file as the document')
    assert.deepEqual(info.bounds, { x: 120, y: 90, width: 1100, height: 720 })
    assert.equal(info.background.toLowerCase(), '#212225')
    assert.equal(info.theme, 'dark')
    if (mac) assert.equal(info.edited, true, 'The project has changes its file does not')
    assert.ok((await recent(app)).includes('Copy.zplane'))
    console.log('Relaunch restores window, theme and document OK')

    // A file in Open Recent may be saved over without a dialog after a relaunch.
    const before = readFileSync(copy)
    await click(app, 'save')
    await until(async () => !readFileSync(copy).equals(before), 'Save to the remembered file')
    assert.equal((await calls(app)).save.length, 0)
    if (mac) await until(async () => !(await windowInfo(app)).edited, 'the mark to clear')

    // A second launch hands its file to this one and quits.
    const electronPath = createRequire(import.meta.url)('electron')
    const second = spawn(electronPath, [root, tetra], { env, stdio: 'ignore' })
    const code = await new Promise((resolve) => second.on('exit', resolve))
    assert.equal(code, 0)
    await until(async () => (await objects(page)) === 7, 'the file from the second launch')
    console.log('Second launch OK')

    // A project opened while the Save dialog is up waits for the answer, so the file gets the
    // project the dialog asked about.
    const late = join(folder, 'Late.zplane')
    await answer(app, 'save', { after: 1200, filePath: late })
    await click(app, 'save-as')
    await until(async () => (await calls(app)).save.length === 1, 'the Save dialog')
    await app.evaluate(({ app }, path) => app.emit('open-file', { preventDefault() {} }, path), bracket)
    await sleep(600)
    assert.equal(await title(page), 'Copy', 'The project waits behind the dialog')
    await until(async () => (await title(page)) === 'Bracket', 'the project opened during the dialog')
    assert.equal(await objects(page), 3)
    assert.equal(readFileSync(late).subarray(0, 8).toString(), 'ZPLANE01')
    assert.ok(readFileSync(late).length > readFileSync(bracket).length, 'Seven objects, not three')
    // Both are recent. Which is newer depends on whether the save or the open finished last.
    assert.deepEqual((await recent(app)).slice(0, 2).sort(), ['Bracket.zplane', 'Late.zplane'])
    assert.equal((await calls(app)).message.length, 0, 'A saved project is replaced without a question')
    console.log('Files opened during a dialog OK')

    // Clear Menu empties Open Recent.
    await clickRecent(app, 'Clear Menu')
    await until(async () => (await recent(app)).length === 1, 'an empty Open Recent')
    // The open project keeps its file. Edit it and quit.
    await click(app, 'duplicate')
    await until(async () => (await objects(page)) === 4, 'the duplicate')
    if (mac) await until(async () => (await windowInfo(app)).edited, 'the unsaved-changes mark')
    assert.deepEqual(errors, [], 'The page logged errors')
    console.log('Clear Menu OK')
  } finally {
    await app.close()
  }

  // Third run: the project can be saved to its file, which Open Recent no longer lists.
  ;({ app, page, errors } = await launch())
  try {
    await until(async () => (await title(page)) === 'Bracket', 'the restored project')
    assert.equal(await objects(page), 4)
    assert.deepEqual(await recent(app), ['Clear Menu'])
    const before = readFileSync(bracket)
    await click(app, 'save')
    await until(async () => !readFileSync(bracket).equals(before), 'Save to the file of the last run')
    assert.equal((await calls(app)).save.length, 0)
    assert.equal(await toast(page), 'Saved Bracket.zplane.')
    assert.deepEqual(errors, [], 'The page logged errors')
    console.log('Saving after a relaunch without Open Recent OK')
  } finally {
    await app.close()
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
