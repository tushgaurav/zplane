// The application menu. Every Zplane item sends a command to the page, which runs the same
// function as its own button or shortcut; the page in turn reports which commands can run,
// and the items are enabled and checked in place from that report.
//
// Keys the page handles itself reach it first: Chromium offers each key press to the page
// before the menu, and the page cancels the ones it acted on. So a menu accelerator only runs
// when the page left the key alone, as when a text field has focus, and it cannot act twice.
// Single-key shortcuts are the exception. macOS hands keys without a modifier to the menu
// before the page, so a menu item for "M" would take the letter from every text field. Those
// items show their key on Windows and Linux without registering it, and none on a Mac, where
// the page's tooltips show them.
import { app, Menu, shell, type BaseWindow, type MenuItem, type MenuItemConstructorOptions } from 'electron'
import { commands, type Command, type MenuState } from '@zplane/bridge'
import { openExternal } from './external.ts'
import { about, repository, website } from './shell/about.ts'
import { dialogOpen, dispatch } from './shell/commands.ts'
import { clearRecent, currentDocument, onRecentChange, recentFiles } from './shell/documents.ts'
import { emptyMenuState, labelsDiffer } from './shell/menuState.ts'
import { openPaths } from './shell/opener.ts'
import { recentLabels } from './shell/recent.ts'
import { mainWindow, zoom } from './window.ts'

const mac = process.platform === 'darwin'
const separator: MenuItemConstructorOptions = { type: 'separator' }

let state: MenuState = emptyMenuState

export function registerMenu() {
  build()
  onRecentChange(build)
  // With the window gone there is no page to report, and only the items that open one work.
  app.on('browser-window-created', (_event, win) => {
    win.on('closed', () => {
      if (!mainWindow()) updateMenu(emptyMenuState)
    })
  })
}

/** Takes the page's latest report. Only a change of label needs a new menu. */
export function updateMenu(next: MenuState) {
  const rebuild = labelsDiffer(state, next)
  state = next
  if (rebuild) build()
  else apply()
}

/** Called when the open project's file changes, for Show in Finder. */
export function documentChanged() {
  const item = Menu.getApplicationMenu()?.getMenuItemById('reveal')
  if (item) item.enabled = !!currentDocument()
}

function apply() {
  const menu = Menu.getApplicationMenu()
  if (!menu) return
  for (const command of commands) {
    const item = menu.getMenuItemById(command)
    if (!item) continue
    item.enabled = state.enabled.includes(command)
    const checked = state.checked.includes(command)
    if (item.type === 'checkbox') item.checked = checked
    // Setting a radio item's `checked` to anything checks it and clears the rest of its group.
    else if (item.type === 'radio' && checked) item.checked = true
  }
}

function run(command: Command) {
  // Electron flips checkboxes and radio items on click. The page decides, and reports back.
  apply()
  if (command === 'about') return about()
  if (dialogOpen()) return
  dispatch(command)
}

/** Undo, Redo and Select All go to the page, which knows whether a text field has focus. When
 * another window is in front, such as Developer Tools or the About panel, they act there. */
function editCommand(command: Command, selector: string) {
  return (_item: MenuItem, win: BaseWindow | undefined) => {
    if (win && win === mainWindow() && !dialogOpen()) {
      apply()
      dispatch(command)
    } else if (mac) Menu.sendActionToFirstResponder(selector)
  }
}

type Extra = Partial<MenuItemConstructorOptions>

function item(
  command: Command,
  label: string,
  accelerator?: string,
  extra: Extra = {},
): MenuItemConstructorOptions {
  return {
    id: command,
    label: state.labels?.[command] ?? label,
    accelerator,
    enabled: state.enabled.includes(command),
    click: () => run(command),
    ...extra,
  }
}

/** An item whose shortcut is a single key the page handles itself. */
function keyed(command: Command, label: string, key: string, extra: Extra = {}) {
  return mac
    ? item(command, label, undefined, extra)
    : item(command, label, key, { registerAccelerator: false, ...extra })
}

const check = (command: Command, extra: Extra = {}): Extra => ({
  type: 'checkbox',
  checked: state.checked.includes(command),
  ...extra,
})

const radio = (command: Command): Extra => ({ type: 'radio', checked: state.checked.includes(command) })

/** Windows and Linux read "&" in a label as the underline for an access key. */
const literal = (label: string) => (mac ? label : label.replace(/&/g, '&&'))

function recentMenu(): MenuItemConstructorOptions[] {
  const paths = recentFiles()
  const labels = recentLabels(paths)
  return [
    ...paths.map((path, i) => ({ label: literal(labels[i]), click: () => openPaths([path]) })),
    ...(paths.length ? [separator] : []),
    { label: 'Clear Menu', enabled: paths.length > 0, click: clearRecent },
  ]
}

const views = ['home', 'top', 'front', 'right', 'back', 'left', 'bottom'] as const

function build() {
  const dev = !app.isPackaged
  const template: MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [
              { label: `About ${app.name}`, click: about },
              separator,
              item('orca', 'OrcaSlicer…'),
              separator,
              { role: 'services' },
              separator,
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              separator,
              { role: 'quit' },
            ] satisfies MenuItemConstructorOptions[],
          },
        ]
      : []),
    {
      label: mac ? 'File' : '&File',
      submenu: [
        item('new-project', 'New Project', 'CmdOrCtrl+N'),
        item('open', 'Open…', 'CmdOrCtrl+O'),
        { label: 'Open Recent', submenu: recentMenu() },
        separator,
        item('import', 'Import…', 'CmdOrCtrl+I'),
        item('open-gcode', 'Open G-Code…'),
        separator,
        keyed('project-library', 'Project Library…', 'L'),
        item('sample-library', 'Sample Library…'),
        separator,
        ...(mac ? [{ role: 'close' } as const] : []),
        item('save', 'Save', 'CmdOrCtrl+S'),
        item('save-as', 'Save As…', 'Shift+CmdOrCtrl+S'),
        item('rename-project', 'Rename Project…'),
        {
          id: 'reveal',
          label: mac ? 'Show in Finder' : 'Show in Folder',
          enabled: !!currentDocument(),
          click: () => {
            const path = currentDocument()
            if (path) shell.showItemInFolder(path)
          },
        },
        separator,
        item('export-stl', 'Export Plate as STL…'),
        item('export-3mf', 'Export Plate as 3MF…'),
        item('export', 'Export G-Code…', 'CmdOrCtrl+G'),
        ...(mac
          ? []
          : [separator, { role: 'quit', label: process.platform === 'win32' ? 'E&xit' : '&Quit' } as const]),
      ],
    },
    {
      label: mac ? 'Edit' : '&Edit',
      submenu: [
        item('undo', 'Undo', 'CmdOrCtrl+Z', { click: editCommand('undo', 'undo:') }),
        item('redo', 'Redo', process.platform === 'win32' ? 'Ctrl+Y' : 'Shift+CmdOrCtrl+Z', {
          click: editCommand('redo', 'redo:'),
        }),
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(mac ? [{ role: 'pasteAndMatchStyle' } as const] : []),
        item('select-all', 'Select All', 'CmdOrCtrl+A', { click: editCommand('select-all', 'selectAll:') }),
      ],
    },
    {
      label: mac ? 'View' : '&View',
      submenu: [
        item('prepare', 'Prepare', 'CmdOrCtrl+1', radio('prepare')),
        item('preview', 'Preview', 'CmdOrCtrl+2', radio('preview')),
        item('device', 'Device', 'CmdOrCtrl+3', radio('device')),
        separator,
        keyed('frame', 'Frame Object', '.'),
        keyed('reset-view', 'Reset View', 'F'),
        {
          label: 'Standard Views',
          submenu: views.map((view) => item(`view-${view}`, view[0].toUpperCase() + view.slice(1) + ' View')),
        },
        separator,
        item('grid', 'Bed Grid', undefined, check('grid')),
        item('overhangs', 'Overhangs Over 45°', undefined, check('overhangs')),
        separator,
        keyed('themes', 'Themes…', 'T'),
        separator,
        { id: 'actual-size', label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => zoom(0) },
        { id: 'zoom-in', label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => zoom(1) },
        // The same key without Shift, which is how most keyboards type "+".
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', visible: false, click: () => zoom(1) },
        { id: 'zoom-out', label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => zoom(-1) },
        separator,
        { role: 'togglefullscreen' },
        ...(dev
          ? [
              separator,
              { role: 'reload' } as const,
              { role: 'forceReload' } as const,
              { role: 'toggleDevTools' } as const,
            ]
          : []),
      ],
    },
    {
      label: mac ? 'Object' : '&Object',
      submenu: [
        item('add-shape', 'Add Shape…'),
        item('add-text', 'Add 3D Text…'),
        separator,
        keyed('tool-select', 'Select', 'V', radio('tool-select')),
        keyed('tool-move', 'Move', 'M', radio('tool-move')),
        keyed('tool-rotate', 'Rotate', 'R', radio('tool-rotate')),
        keyed('tool-scale', 'Scale', 'S', radio('tool-scale')),
        separator,
        keyed('print-check', 'Print Check…', 'P'),
        keyed('auto-orient', 'Auto Orient…', 'O'),
        keyed('measure', 'Measure', 'D'),
        keyed('cut', 'Cut…', 'C'),
        item('split', 'Split to Objects…'),
        item('repair', 'Mesh Repair…'),
        item('boolean', 'Boolean…'),
        item('mirror', 'Mirror…'),
        item('simplify', 'Simplify…'),
        separator,
        item('copies', 'Make Copies…'),
        item('move-to-plate', 'Move to Plate…'),
        separator,
        item('duplicate', 'Duplicate', 'CmdOrCtrl+D'),
        keyed('delete', 'Delete', 'Delete'),
      ],
    },
    {
      label: mac ? 'Plate' : '&Plate',
      submenu: [
        keyed('previous-plate', 'Previous Plate', '['),
        keyed('next-plate', 'Next Plate', ']'),
        separator,
        item('add-plate', 'Add Plate'),
        item('duplicate-plate', 'Duplicate Plate'),
        item('rename-plate', 'Rename Plate…'),
        item('delete-plate', 'Delete Plate'),
        separator,
        keyed('arrange', 'Auto Arrange', 'A'),
        separator,
        item('slice', 'Slice Plate', 'CmdOrCtrl+Enter'),
        item('slice-all', 'Slice All Plates'),
        item('all-plates', 'All Plates…'),
        separator,
        item('calibration', 'Calibration…'),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      label: mac ? 'Help' : '&Help',
      submenu: [
        keyed('guide', 'Workspace Guide', '?'),
        separator,
        { label: 'Zplane Website', click: () => void openExternal(website) },
        { label: 'GitHub Repository', click: () => void openExternal(repository) },
        ...(mac ? [] : [separator, item('orca', 'OrcaSlicer…'), { label: 'About Zplane', click: about }]),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
