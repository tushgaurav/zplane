// The desktop app's menu bar, seen from the page. The page tells the menu which commands can
// run, and runs each command the menu sends with the same function as its own button or key.
import { useEffect, useRef, useState } from 'react'
import type { Command, MenuState } from '@zplane/bridge'
import { desktop } from '../desktop'
import type { Tool, View } from '../scene'
import type { OpenKind } from './files'

/** What the menu needs to know about the page. */
export interface MenuFacts {
  /** The stored project is restored and the 3D view works. */
  ready: boolean
  /** Slicing, importing or exporting, with the progress card up. */
  busy: boolean
  /** One of the page's dialogs is open. */
  modal: boolean
  /** The Device page covers the workspace. */
  device: boolean
  /** A visible object is selected. */
  part: boolean
  /** The Preview tab is showing, for a slice or an opened G-code file. */
  preview: boolean
  /** An opened G-code file is showing. */
  external: boolean
  undo: boolean
  redo: boolean
  plates: number
  plate: number
  grid: boolean
  overhangs: boolean
  tool: Tool
  /** "Export G-Code" or "Export 3MF", as the printer needs. */
  exportLabel: string
  /** A text field has focus, so Undo, Redo and Select All edit its text. */
  editing: boolean
}

const tools: Record<string, Tool> = {
  'tool-select': 'select',
  'tool-move': 'move',
  'tool-rotate': 'rotate',
  'tool-scale': 'scale',
}
const actions: Partial<Record<Command, string>> = {
  'print-check': 'Print Check',
  'auto-orient': 'Auto Orient',
  measure: 'Measure',
  cut: 'Cut',
  split: 'Split to Objects',
  repair: 'Mesh Repair',
  boolean: 'Boolean',
  mirror: 'Mirror',
  simplify: 'Simplify',
  copies: 'Make Copies',
  'move-to-plate': 'Move to Plate',
}
const dialogs: Partial<Record<Command, string>> = {
  'project-library': 'Project Library',
  'sample-library': 'Sample Library',
  calibration: 'Calibration',
  'rename-project': 'Rename Project',
  'all-plates': 'All Plates',
  'add-shape': 'Add Shape',
  'add-text': 'Add 3D Text',
  guide: 'Workspace Guide',
  orca: 'OrcaSlicer',
}
const plateActions: Partial<Record<Command, string>> = {
  'add-plate': 'Add Plate',
  'duplicate-plate': 'Duplicate Plate',
  'rename-plate': 'Rename Plate',
  'delete-plate': 'Delete Plate',
}
const views: View[] = ['home', 'top', 'front', 'right', 'back', 'left', 'bottom']

/** Which commands can run, under the same conditions as the page's own buttons and keys. */
export function menuState(f: MenuFacts): MenuState {
  const enabled = new Set<Command>()
  const on = (yes: boolean, ...list: Command[]) => {
    if (yes) for (const command of list) enabled.add(command)
  }
  // Anything that starts something new waits for the running job and the open dialog.
  const free = !f.busy && !f.modal
  // The plate and the view sit under the Device page while it is open.
  const plate = free && !f.device
  const prepare = plate && !f.preview
  const object = prepare && f.part
  on(free, 'new-project', 'open', 'import', 'open-gcode', 'project-library', 'sample-library', 'calibration')
  on(free, 'save', 'save-as', 'rename-project', 'prepare', 'device', 'themes', 'guide', 'orca')
  on(free && f.part, 'export-stl', 'export-3mf')
  on(plate && f.preview && !f.external, 'export')
  on(free && f.ready && (f.part || f.external), 'preview')
  on(free && f.ready && f.part && !f.preview && !f.external, 'slice')
  on(free && f.ready && f.plates > 1 && !f.external, 'slice-all')
  on(free && f.plates > 1, 'all-plates')
  on(f.editing || (plate && f.undo), 'undo')
  on(f.editing || (plate && f.redo), 'redo')
  on(f.editing, 'select-all')
  on(object, 'duplicate', 'delete', 'arrange', ...(Object.keys(tools) as Command[]))
  on(object, ...(Object.keys(actions) as Command[]))
  on(prepare && !f.external, 'add-shape', 'add-text')
  on(plate && !f.external, 'add-plate', 'duplicate-plate', 'rename-plate', 'delete-plate')
  on(plate && !f.external && f.plate > 0, 'previous-plate')
  on(plate && !f.external && f.plate < f.plates - 1, 'next-plate')
  on(plate && (f.part || f.external), 'frame')
  on(plate, 'reset-view', 'grid', ...views.map((v) => `view-${v}` as Command))
  on(prepare, 'overhangs')

  const checked: Command[] = [f.device ? 'device' : f.preview ? 'preview' : 'prepare']
  checked.push(
    f.tool === 'move'
      ? 'tool-move'
      : f.tool === 'rotate' || f.tool === 'face'
        ? 'tool-rotate'
        : f.tool === 'scale'
          ? 'tool-scale'
          : 'tool-select',
  )
  if (f.grid) checked.push('grid')
  if (f.overhangs) checked.push('overhangs')
  return { enabled: [...enabled], checked, labels: { export: f.exportLabel + '…' } }
}

/** True for fields that take typed text, where Undo and Select All belong to the field. */
export function isTextField(element: Element | null) {
  if (element instanceof HTMLTextAreaElement) return true
  if (element instanceof HTMLInputElement)
    return ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(element.type)
  return element instanceof HTMLElement && element.isContentEditable
}

/** The page's functions that menu commands run. */
export interface MenuActions {
  newProject: () => void
  open: (kind: OpenKind) => void
  save: (as: boolean) => void
  exportFile: (extension: 'stl' | '3mf') => void
  modal: (name: string) => void
  action: (name: string) => void
  tool: (tool: Tool) => void
  plateAction: (name: string) => void
  camera: (view: View) => void
  go: (plate: number) => void
  history: (forward: boolean) => void
  duplicate: () => void
  remove: () => void
  arrange: () => void
  prepare: () => void
  preview: () => void
  device: () => void
  slice: () => void
  sliceAll: () => void
  frame: () => void
  home: () => void
  grid: () => void
  overhangs: () => void
  themes: () => void
}

function perform(command: Command, f: MenuFacts, run: MenuActions) {
  const name = actions[command] ?? dialogs[command] ?? plateActions[command]
  if (command in tools) return run.tool(tools[command])
  if (command in actions) return run.action(name!)
  if (command in dialogs) return run.modal(name!)
  if (command in plateActions) return run.plateAction(name!)
  if (command.startsWith('view-')) return run.camera(command.slice(5) as View)
  switch (command) {
    case 'new-project':
      return run.newProject()
    case 'open':
      return run.open('any')
    case 'import':
      return run.open('model')
    case 'open-gcode':
      return run.open('gcode')
    case 'save':
      return run.save(false)
    case 'save-as':
      return run.save(true)
    case 'export-stl':
      return run.exportFile('stl')
    case 'export-3mf':
      return run.exportFile('3mf')
    case 'export':
      return run.modal(f.exportLabel)
    case 'undo':
    case 'redo':
      return f.editing ? document.execCommand(command) : run.history(command === 'redo')
    case 'select-all':
      return document.execCommand('selectAll')
    case 'duplicate':
      return run.duplicate()
    case 'delete':
      return run.remove()
    case 'arrange':
      return run.arrange()
    case 'prepare':
      return run.prepare()
    case 'preview':
      return run.preview()
    case 'device':
      return run.device()
    case 'slice':
      return run.slice()
    case 'slice-all':
      return run.sliceAll()
    case 'previous-plate':
      return run.go(f.plate - 1)
    case 'next-plate':
      return run.go(f.plate + 1)
    case 'frame':
      return run.frame()
    case 'reset-view':
      return run.home()
    case 'grid':
      return run.grid()
    case 'overhangs':
      return run.overhangs()
    case 'themes':
      return run.themes()
  }
}

/** Tells the About panel which OrcaSlicer the app slices with. */
async function showAbout() {
  if (!desktop) return
  let orca: string | undefined
  try {
    const status = await desktop.orca.status()
    orca =
      status.state === 'ready'
        ? `OrcaSlicer ${status.version}`
        : status.state === 'missing'
          ? 'OrcaSlicer not found'
          : 'OrcaSlicer found but cannot be used'
  } catch {
    // The panel shows without it.
  }
  desktop.app.showAbout({ orca })
}

/** Keeps the menu bar in step with the page and runs its commands. `listen` turns commands
 * on once the stored project is restored, so a file opened from the menu cannot race it. */
export function useNativeMenu(facts: Omit<MenuFacts, 'editing'>, run: MenuActions, listen: boolean) {
  const [editing, setEditing] = useState(false)
  // Dialogs opened by panels the app does not track, such as the printer editor, count too.
  const [dialogOpen, setDialogOpen] = useState(false)
  const all: MenuFacts = { ...facts, modal: facts.modal || dialogOpen, editing }
  const state = menuState(all)
  const latest = useRef({ facts: all, run })
  latest.current = { facts: all, run }
  const sent = useRef('')

  useEffect(() => {
    if (!desktop) return
    const json = JSON.stringify(state)
    if (json === sent.current) return
    sent.current = json
    desktop.app.setMenuState(state)
  })

  useEffect(() => {
    if (!desktop) return
    // Focus moves in two steps, out of one element and into the next. Read it once settled.
    let timer = 0
    const sync = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => setEditing(isTextField(document.activeElement)))
    }
    const watch = new MutationObserver(() => setDialogOpen(!!document.querySelector('dialog[open]')))
    watch.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    })
    document.addEventListener('focusin', sync)
    document.addEventListener('focusout', sync)
    return () => {
      clearTimeout(timer)
      watch.disconnect()
      document.removeEventListener('focusin', sync)
      document.removeEventListener('focusout', sync)
    }
  }, [])

  useEffect(() => {
    if (!desktop || !listen) return
    return desktop.app.onCommand((command) => {
      if (command === 'about') return void showAbout()
      // The menu may be a moment behind the page. Check again with the page as it is now,
      // and with the focus as it is now rather than when it last moved.
      const { facts, run } = latest.current
      const now = { ...facts, editing: isTextField(document.activeElement) }
      if (!menuState(now).enabled.includes(command)) return
      perform(command, now, run)
    })
  }, [listen])
}
