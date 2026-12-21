import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  Clock3 as ClockIcon,
  Archive,
  FileCode2,
  Ruler,
  Scissors,
  Boxes,
  Wrench,
  ScanSearch,
  Orbit,
  Blocks,
  type LucideIcon,
  Box,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  Copy,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FolderOpen,
  Grid2X2,
  House,
  Keyboard,
  Layers,
  Layers3,
  LoaderCircle,
  Maximize,
  Minus,
  Mouse,
  Move,
  PackageOpen,
  Palette,
  Pencil,
  Plus,
  Redo2,
  Rotate3D,
  Save,
  Settings2,
  Shapes,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  Upload,
  X,
  ZoomIn,
  Focus,
  FlaskConical,
  MapPinPlus,
  Pause,
  Play,
  ScanLine,
  Triangle,
  LayoutGrid,
  ArrowRightLeft,
  CopyPlus,
  Router,
} from 'lucide-react'
import { zip } from 'fflate'
import {
  duration as durationText,
  initial,
  demo,
  placement,
  triangles,
  outside,
  overlaps,
  newPart,
  partId,
  fmt,
  type Part,
  type Project,
} from './project'
import { costOf } from './pricing'
import { printerOf } from './printers'
import { MachineExportNote, usesCustomGcode } from './MachineExport'
import {
  activeIndex,
  addPlate,
  countParts,
  duplicatePlate,
  fill,
  maxParts,
  movePart,
  plateName,
  plateState,
  platesOf,
  removePlate,
  renamePlate,
  reorderPlate,
  switchPlate,
  transferPart,
} from './plates'
import { Copies, MoveToPlate, PlateBar, PlateList } from './PlateTools'
import { GcodePanel } from './GcodePanel'
import { readGcode } from './io/readGcode'
import type { GcodeView } from './io/gcode'
import { Library } from './Library'
import { Measure } from './Measure'
import { AutoOrient, PrintCheck } from './AnalysisTools'
import { Cut, Split, Repair } from './MeshTools'
import { ModelingDialogs, modelingActions } from './ModelingTools'
import './workspace-tools.css'
import { Workspace, type MeasurementPoint, type Tool, type View } from './scene'
import { slice, type Settings, type SliceResult } from './engine'
import { restore, autosave, importModel, loadProject, saveProject, exportSTL, export3MF } from './io'
import { pack, unpack } from './io/serialize'
import { exportGcode } from './io/exportGcode'
import { samples, type Sample } from './models'
import { MenuItem, IconButton, Dialog, Row } from './controls'
import { Inspector, PreviewInfo } from './Inspector'
import { ThemePicker, useTheme } from './ThemePicker'
import { Transform, Compare, tools } from './Tools'
import {
  AddLayerAction,
  LayerActionList,
  LayerTrack,
  actionMarks,
  actionsBlocked,
  newAction,
} from './LayerActions'
import { Calibration } from './Calibration'
import {
  filamentColors,
  maxActions,
  sortActions,
  type ActionKind,
  type LayerAction,
} from './engine/layerActions'
import type { MachineSettings } from './engine/types'
import { LayerChart, MoveScrubber, PreviewInsights, usePreviewInsights } from './PreviewTools'
import { expertDefaults } from './engine/processSettings'
import { thumbnailSetting } from './io/thumbnailExport'
import { DevicePage, type DeviceFocus, type PlateJob } from './DevicePage'
import { SendToPrinter } from './SendToPrinter'
import { desktop } from './desktop'
import { isOrcaMissing, useOrca } from './engine/orca/status'
import { pathOf, pickFiles, saveFile, type OpenKind } from './native/files'
import { useDocument } from './native/document'
import { useNativeMenu } from './native/menu'
import { useNotices } from './native/notices'
import { Toast } from './native/Toast'
import { useOpenedFiles, useWindowFrame } from './native/window'

// Only the desktop app shows these, so the website does not load them.
const OrcaSetup = lazy(() => import('./OrcaSetup').then((m) => ({ default: m.OrcaSetup })))
const Notices = lazy(() => import('./Notices').then((m) => ({ default: m.Notices })))

const key = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl '
const views: View[] = ['home', 'top', 'front', 'right', 'back', 'left', 'bottom']
const actions: [string, LucideIcon, string][] = [
  ['Print Check', ScanSearch, 'P'],
  ['Auto Orient', Orbit, 'O'],
  ['Measure', Ruler, 'D'],
  ['Cut', Scissors, 'C'],
  ['Split to Objects', Boxes, ''],
  ['Mesh Repair', Wrench, ''],
  ...modelingActions,
  ['Make Copies', CopyPlus, ''],
  ['Move to Plate', ArrowRightLeft, ''],
]
// A slice stays valid for exactly the objects and settings it was made from.
type Sliced = { parts: Part[]; settings: Settings; result: SliceResult }
const plural = (n: number) => (n === 1 ? 'One object' : n + ' objects')
const pathDefaults = [false, true, true, true, true, true, true]

function App() {
  const appearance = useTheme()
  const [p, setProject] = useState(demo)
  const [past, setPast] = useState<Project[]>([]),
    [future, setFuture] = useState<Project[]>([])
  const [selected, setSelected] = useState<string | undefined>(p.parts[0]?.id)
  const [points, setPoints] = useState<MeasurementPoint[]>([])
  const [tool, setTool] = useState<Tool>('select')
  const [popup, setPopup] = useState(''),
    [dialog, setDialog] = useState(''),
    [toast, setToast] = useState('')
  // The file the current toast is about, which the desktop app can show in Finder.
  const [noticeFile, setNoticeFile] = useState<{ text: string; path: string }>()
  const [coords, setCoords] = useState([0, 0])
  const [zoom, setZoom] = useState(100),
    [grid, setGrid] = useState(true),
    [overhangs, setOverhangs] = useState(false)
  const [drag, setDrag] = useState(false),
    [sheet, setSheet] = useState(false),
    [saved, setSaved] = useState('Local project')
  const [gpuError, setGpuError] = useState(false)
  const [loaded, setLoaded] = useState(false),
    [working, setWorking] = useState(''),
    [progress, setProgress] = useState(0)
  const [external, setExternal] = useState<GcodeView>()
  const [slices, setSlices] = useState<Sliced[]>([]),
    [preview, setPreview] = useState(false),
    [layer, setLayer] = useState(1)
  const [paths, setPaths] = useState(pathDefaults),
    [solo, setSolo] = useState(false),
    [playing, setPlaying] = useState(false)
  // The Device page covers the workspace while set. The viewport stays mounted underneath.
  const [devicePage, setDevicePage] = useState<DeviceFocus>()
  const job = useRef<AbortController | null>(null),
    view = useRef<Workspace | null>(null)
  const host = useRef<HTMLDivElement>(null),
    cube = useRef<HTMLCanvasElement>(null),
    axes = useRef<HTMLCanvasElement>(null)
  const file = useRef<HTMLInputElement>(null),
    lastProject = useRef(p),
    navbar = useRef<HTMLElement>(null)
  const s = p.settings,
    visible = p.parts.filter((q) => !q.hidden)
  const plates = platesOf(p),
    plate = activeIndex(p)
  const sliced = (parts: Part[]) => slices.find((x) => x.parts === parts && x.settings === s)?.result
  const result = sliced(p.parts)
  const plateTitle = plateName(plates[plate], plate)
  const fileName = p.name + (plates.length > 1 ? ' - ' + plateTitle : '')
  const part = visible.find((q) => q.id === selected) ?? visible[0]
  const size = part ? placement(part).size : []
  const show = preview && (external ?? result)
  // Filament color per layer, shown only once a plate has a filament change.
  const colorsByLayer = show && !external ? filamentColors(p.actions, show.layers, p.color) : undefined
  const band = colorsByLayer?.some((c) => c !== p.color) ? colorsByLayer : undefined
  const insights = usePreviewInsights(show || undefined, layer, paths),
    { color: tint, moves } = insights
  const output = printerOf(s)?.output
  const exportAction = output === '3mf' ? 'Export 3MF' : 'Export G-Code'
  const violation = visible.find((q) => outside(q, s.bed))
  const collision = visible.some((q, i) => visible.slice(i + 1).some((b) => overlaps(q, b)))
  const issue = violation ? 'Outside Build Volume' : collision ? 'Objects May Overlap' : ''
  const pristine =
    plates.length === 1 &&
    p.parts.length === 1 &&
    part?.sample === 'helix' &&
    p.name === 'Helix Vase' &&
    part.x === 0 &&
    part.y === 0 &&
    part.scale.every((n) => n === 1) &&
    part.rotation.every((n) => !n)
  const menu = (name: string) => setPopup(popup === name ? '' : name)
  const modal = (name: string) => {
    setDialog(name)
    setPopup('')
  }
  const close = () => {
    setDialog('')
    setPopup('')
  }
  const fail = (e: unknown) => {
    // A message cannot fix a missing OrcaSlicer. The setup dialog can.
    if (isOrcaMissing(e)) return modal('OrcaSlicer')
    setToast(e instanceof Error ? e.message : 'Could not complete this operation.')
  }
  // The desktop app slices with the OrcaSlicer on this computer. Undefined while it is being looked for.
  const orca = useOrca(desktop?.orca)
  const needsOrca = !!orca.status && !orca.ready
  useEffect(() => {
    if (!needsOrca) return
    // Installing OrcaSlicer happens in another window. Look again when the user comes back.
    const look = () => void orca.check()?.catch(() => {})
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [needsOrca])
  const openDevice = (focus: DeviceFocus = {}) => {
    setDevicePage(focus)
    setPopup('')
    setSheet(false)
    setPlaying(false)
  }
  // Slices of plates that still exist unchanged are kept. Everything else is dropped.
  const resetSlice = (next: Project) => {
    job.current?.abort()
    setWorking('')
    setPlaying(false)
    setExternal(undefined)
    setPreview(false)
    const kept = platesOf(next)
    setSlices((list) =>
      list.filter((x) => x.settings === next.settings && kept.some((q) => q.parts === x.parts)),
    )
  }
  const change = (patch: Partial<Project>, id?: string, keepSlice = false) => {
    const prev = lastProject.current
    const next = { ...prev, ...patch }
    if (!keepSlice && (patch.parts || patch.settings || 'plates' in patch)) resetSlice(next)
    setPast((a) => [...a.slice(-39), prev])
    setFuture([])
    setProject(next)
    lastProject.current = next
    if (id) setSelected(id)
    setPopup('')
  }
  const doc = useDocument(p, {
    current: () => lastProject.current,
    rename: (name) => change({ name }),
    loaded,
    fail,
  })
  const patchPart = (id: string, patch: Partial<Part>) =>
    change({ parts: lastProject.current.parts.map((q) => (q.id === id ? { ...q, ...patch } : q)) }, id)
  const history = (forward: boolean) => {
    let next = (forward ? future : past).at(-1)
    if (!next) return
    // Show the plate this step changes, wherever the view was left.
    const before = platesOf(p)
    const changed = platesOf(next).findIndex(
      (q) => !before.some((b) => b.parts === q.parts && b.actions === q.actions),
    )
    if (changed >= 0) next = doc.derived(next, switchPlate(next, changed))
    // Layer actions never need a new slice, so stepping through them keeps the preview.
    const after = platesOf(next)
    if (
      next.settings !== p.settings ||
      after.length !== before.length ||
      after.some((q, i) => q.parts !== before[i].parts) ||
      activeIndex(next) !== plate
    )
      resetSlice(next)
    setPopup('')
    setTool('select')
    setPast(forward ? [...past, p] : past.slice(0, -1))
    setFuture(forward ? future.slice(0, -1) : [...future, p])
    lastProject.current = next
    setProject(next)
    setSelected(next.parts.find((q) => !q.hidden)?.id)
  }
  const home = () => view.current?.view('home')
  // `path` is the file a project was opened from. Any other replacement is a new document.
  // The desktop app first asks about changes the open project's file does not have.
  const replace = async (next: Project, path?: string) => {
    if (!(await doc.leave())) return
    setDevicePage(undefined)
    change({ plates: undefined, active: undefined, actions: undefined, ...next }, next.parts[0]?.id)
    doc.adopt(lastProject.current, path)
    setTool('select')
    close()
    setSheet(false)
    home()
  }
  // Objects that do not fit the active plate continue on the following plates.
  const spill = (moved: number, to: number[], list: Project) =>
    `${plural(moved)} did not fit and moved to ${
      to.length === 1 ? plateName(platesOf(list)[to[0]], to[0]) : to.length + ' other plates'
    }.`
  const layout = ({ parts, plates, active }: Project) => ({ parts, plates, active })
  function add(parts: Part[]) {
    if (countParts(p) + parts.length > maxParts) {
      close()
      setToast('This import would exceed the 1,024 object project limit.')
      return
    }
    const fresh = pristine || (!p.parts.length && plates.length === 1)
    const { project, moved, to } = fill(p, [...(pristine ? [] : p.parts), ...parts])
    const name = fresh ? parts[0]?.name.replace(/\.(obj|stl|3mf)$/i, '') || 'Untitled' : p.name
    change({ name, ...layout(project) }, parts[0].id)
    setTool('select')
    close()
    setSheet(false)
    home()
    if (platesOf(project).some((q) => plateState(q.parts, s.bed) === 'outside'))
      setToast('Some objects are outside the bed. Use Scale to fit them.')
    else if (moved) setToast(spill(moved, to, project))
  }
  async function load(files: FileList | File[] | null) {
    if (!files?.length || working) return
    setDevicePage(undefined)
    const list = Array.from(files)
    if (file.current) file.current.value = ''
    if (list.some((f) => /\.(gcode|gco|g)$/i.test(f.name))) {
      if (list.length !== 1) {
        setToast('Open one G-code file at a time.')
        return
      }
      const abort = new AbortController()
      job.current = abort
      close()
      setWorking('Reading toolpaths')
      setProgress(0)
      try {
        const data = await readGcode(list[0], s.bed, abort.signal)
        if (abort.signal.aborted) return
        setExternal(data)
        setPreview(true)
        setLayer(data.layers.length)
        setPaths(pathDefaults)
        setPlaying(false)
        setSolo(false)
        setSheet(false)
        setTool('select')
      } catch (e) {
        if (!abort.signal.aborted) fail(e)
      } finally {
        if (job.current === abort) {
          job.current = null
          setWorking('')
        }
      }
      return
    }
    setWorking('Importing')
    close()
    try {
      if (list.some((f) => /\.zplane$/i.test(f.name))) {
        if (list.length !== 1) throw Error('Open one Zplane project at a time.')
        await replace(unpack(await loadProject(list[0])), pathOf(list[0]))
      } else {
        const parts = []
        for (const f of list) parts.push(newPart(f.name, await importModel(f)))
        add(parts)
      }
    } catch (e) {
      fail(e)
    } finally {
      setWorking('')
    }
  }
  function sample(m: Sample) {
    const next = initial(m)
    void replace({
      ...next,
      settings: { ...s, supports: m.id === 'knot' || s.supports },
      price: costOf(p).price,
      cost: p.cost ?? next.cost,
      color: p.color,
    })
  }
  const openFile = () => {
    if (desktop) openNative('any')
    else file.current?.click()
    close()
  }
  // The desktop app's Open dialog, which can also offer only models or only G-code.
  const openNative = (kind: OpenKind) => {
    close()
    pickFiles(kind).then((files) => {
      if (files.length) void load(files)
    }, fail)
  }
  const newProject = () =>
    void replace({
      ...p,
      name: 'Untitled',
      parts: [],
      plates: undefined,
      active: undefined,
      actions: undefined,
    })
  // Every G-code file leaves through exportGcode, for one plate or all of them.
  const plateGcode = (i: number) =>
    exportGcode(sliced(plates[i].parts)!, { project: p, plate: plates[i], index: i })
  // The active plate as the Device page and Send to Printer upload it.
  const plateJob: PlateJob | undefined =
    result?.gcode && output !== '3mf'
      ? {
          name: (fileName + '.gcode').replace(/[/\\:*?"<>|]/g, '-'),
          size: result.gcode.length,
          profile: s.printer,
          bed: s.bed,
          file: async () => new Blob([await plateGcode(plate)], { type: 'text/plain' }),
        }
      : undefined
  // Layer actions belong to the active plate and apply at export, so editing them keeps the slice.
  const editActions = (list: LayerAction[]) =>
    change({ actions: list.length ? sortActions(list) : undefined })
  const addAction = (kind: ActionKind) => {
    if (!result) return
    const list = p.actions ?? []
    if (list.length >= maxActions) return setToast(`A plate can hold up to ${maxActions} layer actions.`)
    const current = filamentColors(list, result.layers, p.color)[layer - 1] ?? p.color
    editActions([...list, newAction(kind, layer - 1, result.layers, s, current)])
    setSheet(true)
  }
  const setMachine = (machine?: MachineSettings) => {
    const settings = { ...s, machine }
    if (!machine) delete settings.machine
    setSlices((list) => list.map((x) => (x.settings === s ? { ...x, settings } : x)))
    change({ settings }, undefined, true)
  }
  // A calibration job goes on a new plate, or on the only plate while it is empty.
  const addCalibration = (part: Part, actions: LayerAction[]) => {
    try {
      const empty = plates.length === 1 && !p.parts.length
      const next = empty ? { ...p, parts: [part] } : addPlate(p, [part])
      change({ ...layout(next), actions: sortActions(actions) }, part.id)
      setTool('select')
      close()
      home()
      setDevicePage(undefined)
      const at = activeIndex(next)
      setToast(`${part.name} is on ${plateName(platesOf(next)[at], at)}. Slice it to see the steps.`)
    } catch (e) {
      fail(e)
    }
  }
  const save = async (ext: string) => {
    close()
    // The desktop app saves the project to its own file, like any document.
    if (ext === 'zplane' && desktop) return doc.save(false)
    try {
      const blob =
        ext === 'zplane'
          ? saveProject(pack(p))
          : ext === 'gcode'
            ? new Blob([await plateGcode(plate)], { type: 'text/plain' })
            : ext === '3mf'
              ? export3MF(triangles(p.parts))
              : exportSTL(triangles(p.parts))
      void saveFile(blob, (ext === 'zplane' ? p.name : fileName) + '.' + ext)
    } catch (e) {
      fail(e)
    }
  }
  function pickTool(t: Tool) {
    if (!part) return
    setSelected(part.id)
    setTool(t)
    setPopup('')
    setSheet(false)
  }
  function action(name: string) {
    if (!part || show) return
    pickTool(name === 'Measure' ? 'measure' : 'select')
    if (name !== 'Measure') modal(name)
  }
  function applyParts(replacements: Part[], removed: string[] = []) {
    if (!part || !replacements.length) return
    const parts = p.parts.flatMap((q) =>
      q.id === part.id ? replacements : removed.includes(q.id) ? [] : [q],
    )
    if (countParts(p) - p.parts.length + parts.length > maxParts) {
      close()
      setToast('This edit would exceed the 1,024 object project limit.')
      return
    }
    change({ parts }, replacements[0].id)
    setTool('select')
    close()
  }
  const actionItems = actions.map(([label, icon, shortcut]) => (
    <MenuItem key={label} label={label} icon={icon} shortcut={shortcut} onClick={() => action(label)} />
  ))
  function duplicate() {
    if (!part) return
    if (countParts(p) >= maxParts) {
      setToast('This project already holds 1,024 objects.')
      return
    }
    const copy = { ...part, id: partId(), name: part.name.replace(/ copy( \d+)?$/, '') + ' copy' }
    const { project, moved, to } = fill(p, [...p.parts, copy])
    change(layout(project), copy.id)
    setTool('select')
    if (project.parts.some((a) => outside(a, s.bed)))
      setToast('Copies need more space. Scale the objects to fit.')
    else if (moved) setToast(spill(moved, to, project))
  }
  function remove(id = part?.id) {
    if (!id) return
    const parts = p.parts.filter((a) => a.id !== id)
    change({ parts }, parts.find((a) => !a.hidden)?.id)
    setTool('select')
  }
  const auto = () => {
    const { project, moved, to } = fill(p, p.parts)
    change(layout(project))
    setTool('select')
    if (project.parts.some((a) => !a.hidden && outside(a, s.bed)))
      setToast('The objects need more space. Try scaling them down.')
    else if (moved) setToast(spill(moved, to, project))
  }
  // Switching plates is navigation, not an edit: it stays out of undo history.
  const go = (i: number) => {
    if (i === plate || !plates[i] || working) return
    const next = switchPlate(p, i)
    const ready = preview && !external ? sliced(next.parts) : undefined
    lastProject.current = next
    setProject(next)
    setSelected(next.parts.find((q) => !q.hidden)?.id)
    setTool('select')
    setPopup('')
    setPlaying(false)
    setSolo(false)
    setPreview(!!ready)
    setLayer(ready?.layers.length ?? 1)
  }
  function plateAction(name: string) {
    try {
      if (name === 'Add Plate') change(layout(addPlate(p)))
      else if (name === 'Duplicate Plate') change(layout(duplicatePlate(p, plate)))
      else if (name === 'Delete Plate') change(layout(removePlate(p, plate)))
      else if (name === 'Move Up' || name === 'Move Down')
        change(layout(reorderPlate(p, plate, plate + (name === 'Move Up' ? -1 : 1))))
      else return modal(name)
      setSelected(lastProject.current.parts.find((q) => !q.hidden)?.id)
      setTool('select')
    } catch (e) {
      setPopup('')
      fail(e)
    }
  }
  const prepare = () => {
    if (external) {
      setExternal(undefined)
      setLayer(result?.layers.length ?? 1)
      setSolo(false)
      setPaths(pathDefaults)
    }
    setPreview(false)
    setPlaying(false)
    setPopup('')
    setSheet(false)
  }
  const run = async () => {
    if (external) return
    if (!part || working || gpuError || !loaded) return
    if (violation) {
      setSelected(violation.id)
      setTool('scale')
      setSheet(false)
      setToast('Fit the highlighted object to the bed before slicing.')
      return
    }
    close()
    setToast('')
    setTool('select')
    setSheet(false)
    if (result) {
      // The layer may come from a taller plate viewed before.
      setLayer((n) => Math.min(n, result.layers.length))
      setPreview(true)
      return
    }
    if (needsOrca) return modal('OrcaSlicer')
    const abort = new AbortController()
    job.current = abort
    setWorking('Slicing plate')
    setProgress(0)
    try {
      const r = await slice(triangles(p.parts, s.bed), s, setProgress, abort.signal)
      if (abort.signal.aborted) return
      setSlices((list) => [...list, { parts: p.parts, settings: s, result: r }])
      setLayer(r.layers.length)
      setPreview(true)
      setSolo(false)
      setPaths(pathDefaults)
    } catch (e) {
      if (!abort.signal.aborted) fail(e)
    } finally {
      if (job.current === abort) {
        job.current = null
        setWorking('')
      }
    }
  }
  // One plate after another, so a phone never holds two kernels in memory.
  const sliceAll = async () => {
    if (working || gpuError || !loaded) return
    const todo = plates
      .map((q, i) => ({ ...q, i, state: plateState(q.parts, s.bed) }))
      .filter((q) => q.state !== 'empty' && !sliced(q.parts))
    const blocked = todo.find((q) => q.state === 'outside')
    if (blocked) {
      close()
      go(blocked.i)
      setToast(`Fit the objects on ${plateName(blocked, blocked.i)} to the bed before slicing.`)
      return
    }
    if (needsOrca && todo.length) return modal('OrcaSlicer')
    const abort = new AbortController()
    job.current = abort
    // The progress card sits under a modal dialog, so step out of it while slicing.
    close()
    try {
      for (const [n, q] of todo.entries()) {
        setWorking(`Slicing ${plateName(q, q.i)} · ${n + 1} of ${todo.length}`)
        setProgress(0)
        const r = await slice(triangles(q.parts, s.bed), s, setProgress, abort.signal)
        if (abort.signal.aborted) return
        setSlices((list) => [...list, { parts: q.parts, settings: s, result: r }])
      }
      modal('All Plates')
    } catch (e) {
      if (!abort.signal.aborted) fail(e)
    } finally {
      if (job.current === abort) {
        job.current = null
        setWorking('')
      }
    }
  }
  const exportAll = async () => {
    if (working) return
    setWorking('Packing files')
    try {
      const files: Record<string, Uint8Array> = {}
      const encoder = new TextEncoder()
      for (const [i, q] of plates.entries()) {
        let name = `${p.name} - ${plateName(q, i)}`.replace(/[/\\:*?"<>|]/g, '-')
        if (Object.keys(files).some((f) => f.startsWith(name + '.'))) name += ` (${i + 1})`
        const r = sliced(q.parts)
        if (output === '3mf') {
          if (plateState(q.parts, s.bed) !== 'empty')
            files[name + '.3mf'] = new Uint8Array(await export3MF(triangles(q.parts)).arrayBuffer())
        } else if (r?.gcode) files[name + '.gcode'] = encoder.encode(await plateGcode(i))
      }
      // 3MF is compressed already. G-code shrinks to about a third.
      const data = await new Promise<Uint8Array>((resolve, reject) =>
        zip(files, { level: output === '3mf' ? 0 : 6 }, (error, out) =>
          error ? reject(error) : resolve(out),
        ),
      )
      void saveFile(
        new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
        p.name + ' plates.zip',
      )
      close()
    } catch (e) {
      fail(e)
    } finally {
      setWorking('')
    }
  }
  const compare = () => {
    if (!part || violation) {
      setToast('Place a model inside the build volume first.')
      return
    }
    modal('Compare Presets')
  }
  const primary = () => (external ? prepare() : show ? modal(exportAction) : run())
  // The workspace is made once, so it reaches the current plate handlers through this.
  const plateEvents = useRef({ go, transfer: (_q: Part, _to: number) => {} })
  plateEvents.current = {
    go,
    transfer: (q, to) => {
      if (working) return
      const next = transferPart(lastProject.current, q, to)
      change(layout(next), q.id)
      setTool('select')
      setToast(`Moved to ${plateName(platesOf(next)[to], to)}.`)
    },
  }
  useEffect(() => {
    if (!host.current || !cube.current || !axes.current) return
    let workspace: Workspace
    try {
      workspace = new Workspace(host.current, cube.current, axes.current, {
        select: (id) => {
          if (id) setSelected(id)
          else setTool('select')
        },
        moved: (q) => {
          patchPart(q.id, q)
          setTool((t) => (t === 'face' ? 'select' : t))
        },
        zoom: setZoom,
        measured: setPoints,
        plate: (i, id) => {
          plateEvents.current.go(i)
          if (id) setSelected(id)
        },
        transfer: (q, to) => plateEvents.current.transfer(q, to),
        inspect: (id, x, y) => {
          setSelected(id)
          setCoords([Math.min(x, innerWidth - 210), Math.max(4, Math.min(y, innerHeight - 423))])
          setPopup('context')
        },
      })
    } catch (e) {
      console.error(e)
      setGpuError(true)
      return
    }
    view.current = workspace
    return () => workspace.dispose()
  }, [])
  useEffect(
    () =>
      view.current?.update({
        project: p,
        theme: appearance.theme,
        selected,
        tool,
        grid,
        overhangs,
        preview: show || undefined,
        importedBounds: external?.bounds,
        layer,
        paths,
        solo,
        color: tint,
        moves,
      }),
    [p, selected, tool, grid, overhangs, show, layer, paths, solo, appearance.theme, tint, moves],
  )
  useEffect(() => {
    restore()
      .then((data) => {
        if (!data || lastProject.current !== p) return
        const saved = unpack(data)
        setProject(saved)
        lastProject.current = saved
        doc.restored(saved, data.document)
        setSelected(saved.parts.find((a) => !a.hidden)?.id)
      })
      .catch(() => setSaved('Recovery unavailable'))
      .finally(() => setLoaded(true))
  }, [])
  useEffect(() => {
    if (!loaded) return
    setSaved('Saving…')
    let pending = true
    const saveNow = () => {
      if (!pending) return
      pending = false
      autosave({ ...pack(p), document: doc.stored })
        .then(() => {
          if (lastProject.current === p) setSaved('Saved Locally')
        })
        .catch(() => setSaved(desktop ? 'Save failed · save project' : 'Save failed · download project'))
    }
    const timer = setTimeout(saveNow, 350)
    const onHide = () => {
      if (document.hidden) saveNow()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [loaded, p, doc.stored?.path, doc.stored?.edited])
  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(''), noticeFile?.text === toast ? 8000 : 4700)
    return () => clearTimeout(id)
  }, [toast])
  useEffect(() => {
    if (!playing || !show) return
    if (layer >= show.layers.length) {
      setPlaying(false)
      return
    }
    const id = setTimeout(() => setLayer((n) => n + 1), 50)
    return () => clearTimeout(id)
  }, [playing, layer, show])
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest('[data-menu]')) setPopup('')
    }
    const onKey = (e: KeyboardEvent) => {
      // The layer slider keeps its own arrow keys, but A still adds an action from it.
      const field = (e.target as Element).matches('input,textarea,select')
      if (
        (field && !((e.target as Element).matches('[type=range]') && e.key.toLowerCase() === 'a')) ||
        dialog ||
        document.querySelector('dialog[open]')
      )
        return
      const k = e.key.toLowerCase()
      // Workspace shortcuts would act on a plate the Device page hides. Saving and
      // stopping a slice started from the page still work.
      if (devicePage) {
        if (k === 'escape' && working) job.current?.abort()
        else if ((e.metaKey || e.ctrlKey) && k === 's' && !working) {
          e.preventDefault()
          saveKey(e)
        }
        return
      }
      if (k === 'escape') {
        if (working) job.current?.abort()
        else if (popup) setPopup('')
        else if (sheet) setSheet(false)
        else if (show) prepare()
        else pickTool('select')
        return
      }
      if (working) return
      if (e.metaKey || e.ctrlKey) {
        if (k === 's') saveKey(e)
        else if (k === 'o') openFile()
        else if (k === 'z') history(e.shiftKey)
        else if (k === 'y') history(true)
        else if (k === 'd' && !show) duplicate()
        else if (k === 'enter') primary()
        else return
        e.preventDefault()
        return
      }
      if (k === 'l' && !e.altKey && !e.repeat) return modal('Project Library')
      if (k === 't' && !e.altKey && !e.repeat) return menu('themes')
      if (k === '?') modal('Workspace Guide')
      if ((k === '[' || k === ']') && !external) go(plate + (k === '[' ? -1 : 1))
      if (k === 'f') home()
      if (k === '.') view.current?.focus()
      if (k === '+' || k === '=') view.current?.zoom(1.2)
      if (k === '-') view.current?.zoom(1 / 1.2)
      if (show) {
        if (k === 'arrowup' || k === 'arrowdown') {
          e.preventDefault()
          setLayer((n) => Math.max(1, Math.min(show.layers.length, n + (k === 'arrowup' ? 1 : -1))))
        }
        if (k === 'a' && !external && !e.altKey && !e.repeat) menu('layer-actions')
        if (k === 'arrowleft' || k === 'arrowright') {
          e.preventDefault()
          insights.step(k === 'arrowright' ? 1 : -1)
        }
        return
      }
      if (k === 'delete' || k === 'backspace') {
        e.preventDefault()
        remove()
      }
      const operation = actions.find(([, , shortcut]) => shortcut.toLowerCase() === k)
      if (operation && !e.altKey && !e.repeat) return action(operation[0])
      if (k === 'a') auto()
      const active = tools.find((t) => t[3].toLowerCase() === k)
      if (active) pickTool(active[0])
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', onKey)
    }
  })
  // In the desktop app Shift turns Save into Save As.
  const saveKey = (e: KeyboardEvent) => (desktop && e.shiftKey ? doc.save(true) : save('zplane'))
  useNotices(({ text, path }) => {
    setToast(text)
    setNoticeFile(path ? { text, path } : undefined)
  })
  useWindowFrame(navbar)
  useOpenedFiles({ listen: loaded, busy: !!working, open: (files) => void load(files) })
  useNativeMenu(
    {
      ready: loaded && !gpuError,
      busy: !!working,
      modal: !!dialog,
      device: !!devicePage,
      part: !!part,
      preview: !!show,
      external: !!external,
      undo: past.length > 0,
      redo: future.length > 0,
      plates: plates.length,
      plate,
      grid,
      overhangs,
      tool,
      exportLabel: exportAction,
    },
    {
      newProject,
      open: openNative,
      save: (as) => (as ? doc.save(true) : save('zplane')),
      exportFile: (ext) => save(ext),
      modal,
      action,
      tool: pickTool,
      plateAction,
      camera: (v) => view.current?.view(v),
      go,
      history,
      duplicate,
      remove: () => remove(),
      arrange: auto,
      prepare: () => {
        setDevicePage(undefined)
        prepare()
      },
      preview: () => {
        setDevicePage(undefined)
        run()
      },
      device: () => openDevice(),
      slice: () => {
        setDevicePage(undefined)
        run()
      },
      sliceAll,
      frame: () => view.current?.focus(),
      home,
      grid: () => setGrid(!grid),
      overhangs: () => setOverhangs(!overhangs),
      themes: () => setPopup('themes'),
    },
    loaded,
  )
  const togglePlay = () => {
    if (show && layer === show.layers.length) setLayer(1)
    setPlaying(!playing)
  }
  return (
    <div
      className="app"
      onDragOver={(e) => {
        e.preventDefault()
        if (!working && !dialog && !document.querySelector('dialog[open]')) setDrag(true)
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        if (!dialog && !document.querySelector('dialog[open]')) load(e.dataTransfer.files)
      }}
    >
      <input
        hidden
        multiple
        type="file"
        ref={file}
        accept=".stl,.obj,.3mf,.zplane,.gcode,.gco,.g"
        onChange={(e) => load(e.target.files)}
      />
      <header className="navbar" ref={navbar}>
        <div className="brand">
          <span>zplane</span>
        </div>
        <i className="divider" />
        <div className="relative project" data-menu>
          <button
            className="title"
            aria-label="Project Menu"
            aria-expanded={popup === 'project'}
            onClick={() => menu('project')}
          >
            <span>{p.name}</span>
            <ChevronDown />
          </button>
          {popup === 'project' && (
            <div className="floating menu pop">
              <MenuItem icon={FilePlus2} label="New Project" onClick={newProject} />
              <MenuItem icon={FolderOpen} label="Open File…" shortcut={key + 'O'} onClick={openFile} />
              <MenuItem icon={FileCode2} label="Open G-Code…" onClick={openFile} />
              <MenuItem
                icon={Archive}
                label="Project Library"
                shortcut="L"
                onClick={() => modal('Project Library')}
              />
              <MenuItem icon={Shapes} label="Sample Library" onClick={() => modal('Sample Library')} />
              <MenuItem icon={FlaskConical} label="Calibration" onClick={() => modal('Calibration')} />
              <hr />
              <MenuItem icon={Pencil} label="Rename Project" onClick={() => modal('Rename Project')} />
              <MenuItem
                icon={Save}
                label="Save Project"
                shortcut={key + 'S'}
                onClick={() => save('zplane')}
              />
              <hr />
              <MenuItem
                icon={Download}
                label="Export Plate as STL"
                disabled={!part}
                onClick={() => save('stl')}
              />
              <MenuItem
                icon={Download}
                label="Export Plate as 3MF"
                disabled={!part}
                onClick={() => save('3mf')}
              />
              {plates.length > 1 && (
                <MenuItem icon={Layers3} label="All Plates" onClick={() => modal('All Plates')} />
              )}
            </div>
          )}
        </div>
        <nav>
          <button
            aria-pressed={!show && !devicePage}
            onClick={() => {
              setDevicePage(undefined)
              prepare()
            }}
          >
            <Box />
            Prepare
          </button>
          <button
            aria-pressed={!!show && !devicePage}
            disabled={(!part && !external) || gpuError}
            onClick={() => {
              setDevicePage(undefined)
              run()
            }}
          >
            <Layers />
            Preview
          </button>
          <button aria-pressed={!!devicePage} onClick={() => openDevice()}>
            <Router />
            Device
          </button>
        </nav>
        <div className="actions">
          <IconButton
            icon={Undo2}
            label="Undo"
            shortcut={key + 'Z'}
            disabled={!past.length}
            onClick={() => history(false)}
          />
          <IconButton
            icon={Redo2}
            label="Redo"
            shortcut={key + '⇧Z'}
            disabled={!future.length}
            onClick={() => history(true)}
          />
          <i className="divider" />
          <button className="secondary import" onClick={openFile} aria-label="Import Model">
            <Upload />
            <span>Import</span>
          </button>
          <ThemePicker {...appearance} open={popup === 'themes'} toggle={() => menu('themes')} />
          <IconButton
            label="Workspace Guide"
            shortcut="?"
            icon={CircleHelp}
            onClick={() => modal('Workspace Guide')}
          />
        </div>
      </header>
      <main>
        <div className="stage">
          <div ref={host} className={'viewport ' + tool} aria-label="3D build plate" />
          {external ? (
            <button className="floating imported-file" onClick={prepare} aria-label="Close G-Code Viewer">
              <FileCode2 />
              <span>{external.filename}</span>
              <X />
            </button>
          ) : (
            <div className="object-anchor" data-menu>
              <button
                className="floating object-toggle"
                aria-expanded={popup === 'objects'}
                onClick={() => menu('objects')}
              >
                <Layers3 />
                Objects <span>{p.parts.length}</span>
                <ChevronDown />
              </button>
              {popup === 'objects' && (
                <section className="floating menu object-list pop">
                  {p.parts.map((q) => (
                    <div key={q.id} className={'object-row ' + (q.id === part?.id ? 'chosen' : '')}>
                      <button
                        onClick={() => {
                          if (q.hidden) patchPart(q.id, { hidden: false })
                          setSelected(q.id)
                          setPopup('')
                        }}
                      >
                        <Box />
                        {q.name}
                      </button>
                      <IconButton
                        label={q.hidden ? 'Show Model' : 'Hide Model'}
                        icon={q.hidden ? EyeOff : Eye}
                        onClick={() => patchPart(q.id, { hidden: !q.hidden })}
                      />
                      <IconButton label="Remove Model" icon={Trash2} onClick={() => remove(q.id)} />
                    </div>
                  ))}
                  {p.parts.length > 0 && <hr />}
                  <MenuItem label="Import Model" icon={Plus} onClick={openFile} />
                  <MenuItem label="Sample Library" icon={Shapes} onClick={() => modal('Sample Library')} />
                  <MenuItem label="Add Shape" icon={Box} onClick={() => modal('Add Shape')} />
                  <MenuItem label="Add 3D Text" icon={Type} onClick={() => modal('Add 3D Text')} />
                </section>
              )}
            </div>
          )}
          {!show && (
            <div className="model-tools" data-menu>
              <button
                className="floating tool-trigger"
                aria-label="Model Tools"
                disabled={!part}
                aria-expanded={popup === 'actions'}
                onClick={() => menu('actions')}
              >
                <Blocks />
                <span>Tools</span>
                <ChevronDown />
              </button>
              {popup === 'actions' && <div className="floating menu pop action-menu">{actionItems}</div>}
            </div>
          )}
          {!external && !gpuError && (
            <PlateBar
              project={p}
              sliced={sliced}
              menu={popup === 'plates'}
              toggle={() => menu('plates')}
              go={go}
              act={plateAction}
            />
          )}
          <canvas
            className="cube"
            width={300}
            height={300}
            ref={cube}
            title="Click a face to align the camera"
          />
          <canvas className="axes" width={240} height={240} ref={axes} />
          {!show && (
            <div className="tool-anchor">
              <div className="floating toolbar">
                {tools.map(([t, label, Icon, k]) => (
                  <IconButton
                    key={t}
                    label={label}
                    icon={Icon}
                    active={t === tool || (t === 'rotate' && tool === 'face')}
                    side="right"
                    disabled={!part}
                    shortcut={k}
                    onClick={() => pickTool(t === tool ? 'select' : t)}
                  />
                ))}
                <hr />
                <IconButton
                  label="Auto Arrange"
                  icon={LayoutGrid}
                  shortcut="A"
                  disabled={!part}
                  side="right"
                  onClick={auto}
                />
                <IconButton
                  label="Duplicate"
                  icon={Copy}
                  shortcut={key + 'D'}
                  disabled={!part}
                  side="right"
                  onClick={duplicate}
                />
                <hr />
                <IconButton
                  label="Delete"
                  icon={Trash2}
                  shortcut="⌫"
                  disabled={!part}
                  side="right"
                  onClick={() => remove()}
                />
              </div>
              {tool !== 'select' && tool !== 'measure' && part && (
                <Transform
                  layFlat={() => pickTool('face')}
                  part={part}
                  tool={tool}
                  bed={s.bed}
                  change={(patch) => patchPart(part.id, patch)}
                  close={() => pickTool('select')}
                />
              )}
            </div>
          )}
          {tool === 'measure' && !show && part && (
            <Measure
              points={points}
              close={() => pickTool('select')}
              reset={() => view.current?.resetMeasure()}
              snap={(enabled) => {
                if (view.current) view.current.snapVertices = enabled
              }}
            />
          )}
          {popup === 'context' && (
            <div data-menu className="floating menu context pop" style={{ left: coords[0], top: coords[1] }}>
              {tools.slice(1).map(([t, label, Icon, k]) => (
                <MenuItem key={t} label={label} icon={Icon} shortcut={k} onClick={() => pickTool(t)} />
              ))}
              <hr />
              {actionItems}
              <hr />
              <MenuItem icon={Copy} label="Duplicate" shortcut={key + 'D'} onClick={duplicate} />
              <MenuItem danger icon={Trash2} label="Delete" onClick={() => remove()} />
            </div>
          )}
          {gpuError && (
            <div className="empty floating">
              <TriangleAlert />
              <h2>3D view unavailable</h2>
              <p>Enable WebGL 2 and hardware acceleration, then reload to view the plate.</p>
              <button className="secondary" onClick={() => location.reload()}>
                Reload
              </button>
            </div>
          )}
          {!part && !gpuError && !external && (
            <div className="empty floating">
              <PackageOpen />
              <h2>{p.parts.length ? 'All objects hidden' : 'Add a model'}</h2>
              <p>
                {p.parts.length
                  ? 'Show an object to continue editing.'
                  : 'Drop an STL, OBJ or 3MF onto the plate.'}
              </p>
              <button
                className="primary"
                onClick={() =>
                  p.parts.length
                    ? change({ parts: p.parts.map((q) => ({ ...q, hidden: false })) })
                    : openFile()
                }
              >
                {p.parts.length ? 'Show All' : 'Choose a File'}
              </button>
              <button onClick={() => modal('Sample Library')}>Browse Samples</button>
              {!p.parts.length && <button onClick={() => modal('Add Shape')}>Add Shape</button>}
            </div>
          )}
          {show && (
            <div className="floating preview-dock">
              {show.layers[0]?.seconds !== undefined && (
                <LayerChart
                  result={show}
                  layer={layer}
                  setLayer={(n) => {
                    setPlaying(false)
                    setLayer(n)
                  }}
                  minimum={external ? undefined : (s.expert?.minLayerTime ?? expertDefaults(s).minLayerTime)}
                />
              )}
              <MoveScrubber insights={insights} result={show} layer={layer} />
            </div>
          )}
          {show && (
            <div className="floating layer-control">
              <IconButton
                label={playing ? 'Pause' : 'Play Layers'}
                icon={playing ? Pause : Play}
                side="top"
                onClick={togglePlay}
              />
              <strong>
                {band && (
                  <i
                    className="layer-swatch"
                    style={{ background: band[layer - 1] }}
                    title={'Filament at this layer: ' + band[layer - 1]}
                  />
                )}
                Layer {layer} <small>/ {show.layers.length}</small>
              </strong>
              <LayerTrack
                count={show.layers.length}
                marks={
                  external
                    ? (external.actions ?? []).map((a) => ({ index: a.layer - 1, label: a.label }))
                    : actionMarks(p.actions, show.layers)
                }
                band={band}
                jump={(n) => {
                  setPlaying(false)
                  setLayer(n)
                }}
              >
                <input
                  type="range"
                  aria-label="Layer"
                  min={1}
                  max={show.layers.length}
                  value={layer}
                  onChange={(e) => {
                    setPlaying(false)
                    setLayer(+e.target.value)
                  }}
                />
              </LayerTrack>
              <small>{show.layers[layer - 1]?.z} mm</small>
              <IconButton
                label="Isolate Layer"
                icon={ScanLine}
                side="top"
                active={solo}
                onClick={() => setSolo(!solo)}
              />
              {!external && (
                <AddLayerAction
                  open={popup === 'layer-actions'}
                  toggle={() => menu('layer-actions')}
                  blocked={actionsBlocked(s)}
                  add={addAction}
                />
              )}
            </div>
          )}
          <div className="view-tools" data-menu>
            <div className="floating zoom">
              <IconButton
                label="Zoom Out"
                icon={Minus}
                side="top"
                onClick={() => view.current?.zoom(1 / 1.2)}
              />
              <button className="percent" title="Reset Zoom" onClick={() => view.current?.zoom(0)}>
                {zoom}%
              </button>
              <IconButton label="Zoom In" icon={Plus} side="top" onClick={() => view.current?.zoom(1.2)} />
              <i className="divider" />
              <IconButton label="Reset View" icon={Maximize} shortcut="F" side="top" onClick={home} />
            </div>
            <div className="relative">
              <IconButton
                className="floating view-btn"
                label="View Options"
                icon={Settings2}
                side="top"
                active={popup === 'view' || overhangs}
                onClick={() => menu('view')}
              />
              {popup === 'view' && (
                <div className="floating menu pop view-menu">
                  <MenuItem
                    icon={Focus}
                    disabled={!part && !external}
                    label="Frame Object"
                    shortcut="."
                    onClick={() => {
                      view.current?.focus()
                      setPopup('')
                    }}
                  />
                  <MenuItem icon={Grid2X2} label="Bed Grid" checked={grid} onClick={() => setGrid(!grid)} />
                  {!show && (
                    <MenuItem
                      icon={Triangle}
                      label="Overhangs Over 45°"
                      checked={overhangs}
                      onClick={() => setOverhangs(!overhangs)}
                    />
                  )}
                  <hr />
                  {views.map((v, i) => (
                    <MenuItem
                      key={v}
                      label={v[0].toUpperCase() + v.slice(1) + ' View'}
                      icon={i ? Box : House}
                      onClick={() => {
                        view.current?.view(v)
                        setPopup('')
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
          {issue && !show && (
            <button
              className="warning floating"
              onClick={() => {
                if (violation) {
                  setSelected(violation.id)
                  setTool('scale')
                } else auto()
              }}
            >
              <TriangleAlert />
              {issue} · {violation ? 'Scale' : 'Arrange'}
            </button>
          )}
        </div>
        <footer className="status">
          {external ? (
            <>
              <FileCode2 />
              <strong>{external.filename}</strong>
              <i className="divider" />
              <span>Read-only · {external.layers.length} layers</span>
            </>
          ) : (
            part && (
              <>
                <Box />
                <strong>{part.name}</strong>
                <i className="divider" />
                <Dimensions size={size} copied={() => setToast('Dimensions Copied')} />
              </>
            )
          )}
          <div>
            <span className={'dot ' + (saved === 'Saved Locally' ? '' : 'Waiting')} />
            {saved}
          </div>
        </footer>
        <aside className={sheet ? 'expanded' : ''}>
          <button className="sheet-toggle" onClick={() => setSheet(!sheet)}>
            {show ? (
              <>
                <ClockIcon />
                {external
                  ? external.layers.length + ' Layers · Read Only'
                  : durationText(show.seconds) + ' · ' + fmt(show.grams) + ' g'}
              </>
            ) : (
              <>
                <Settings2 />
                {s.material} · {s.layerHeight} mm · {s.infill}%
              </>
            )}
            {sheet ? <ChevronDown /> : <ChevronUp />}
          </button>
          <div className="scroll" key={show ? 'preview' : 'prepare'}>
            {external ? (
              <GcodePanel view={external} paths={paths} setPaths={setPaths} layer={layer} open={openFile} />
            ) : show ? (
              <PreviewInfo
                p={p}
                result={show}
                paths={paths}
                setPaths={setPaths}
                compare={compare}
                plate={plates.length > 1 ? `${plateTitle} · ${plate + 1} of ${plates.length}` : undefined}
              />
            ) : (
              <Inspector project={p} change={change} compare={compare} />
            )}
            {show && !external && (
              <LayerActionList
                actions={p.actions}
                layers={result?.layers}
                layer={layer}
                settings={s}
                color={p.color}
                change={editActions}
                jump={(n) => {
                  setPlaying(false)
                  setLayer(n)
                }}
                setMachine={setMachine}
                applyAdvance={(value) => {
                  change({ settings: { ...s, expert: { ...s.expert, pressureAdvance: Math.min(2, value) } } })
                  setToast(`Pressure advance is now ${Math.min(2, value)}. Slice again to use it.`)
                }}
              />
            )}
            {show && (
              <PreviewInsights
                insights={insights}
                result={show}
                paths={paths}
                setPaths={setPaths}
                imported={!!external}
                thumbnails={
                  external || !show.gcode ? undefined : thumbnailSetting({ project: p }, result?.thumbnails)
                }
                setThumbnails={(thumbnails) => change({ thumbnails })}
                gramsPerMm={show.grams > 0 && show.meters > 0 ? show.grams / (show.meters * 1000) : 0}
              />
            )}
          </div>
          <div className="slice-action">
            {needsOrca && !show && !external && (
              <button className="orca-needed" onClick={() => modal('OrcaSlicer')}>
                <TriangleAlert />
                {orca.status?.state === 'unusable' ? 'OrcaSlicer Cannot Be Used' : 'OrcaSlicer Not Found'}
                <span>Set Up</span>
              </button>
            )}
            <button
              className="primary slice"
              disabled={(!part && !external) || !!working || gpuError || !loaded}
              onClick={primary}
            >
              {external ? <X /> : show ? <Download /> : <Layers />}
              {external ? 'Close Viewer' : show ? exportAction : 'Slice Plate'}
              <kbd>{key}↵</kbd>
            </button>
          </div>
        </aside>
        {sheet && <button className="scrim" aria-label="Hide Settings" onClick={() => setSheet(false)} />}
        {devicePage && (
          <DevicePage
            focus={devicePage}
            job={plateJob}
            profile={s.printer}
            output={output}
            slice={
              part && !external && !gpuError && loaded
                ? () => {
                    setDevicePage(undefined)
                    run()
                  }
                : undefined
            }
            notify={setToast}
          />
        )}
      </main>
      {dialog === 'OrcaSlicer' && (
        <Suspense>
          <OrcaSetup close={close} />
        </Suspense>
      )}
      {dialog === 'Third-Party Notices' && (
        <Suspense>
          <Notices close={close} />
        </Suspense>
      )}
      {dialog === 'Calibration' && (
        <Calibration
          project={p}
          close={close}
          create={addCalibration}
          apply={(settings, message) => {
            change({ settings })
            close()
            setToast(message + ' Slice again to use it.')
          }}
        />
      )}
      {dialog === 'Project Library' && (
        <Library
          project={p}
          open={replace}
          close={close}
          download={saveFile}
          capture={() => view.current?.thumbnail() ?? ''}
        />
      )}
      {part && dialog === 'Print Check' && (
        <PrintCheck
          project={p}
          part={part}
          apply={(q) => applyParts([q])}
          close={close}
          orient={() => modal('Auto Orient')}
        />
      )}
      {part && dialog === 'Auto Orient' && (
        <AutoOrient project={p} part={part} apply={(q) => applyParts([q])} close={close} />
      )}
      {dialog === 'All Plates' && (
        <PlateList
          project={p}
          sliced={sliced}
          open={(i) => {
            close()
            go(i)
          }}
          sliceAll={sliceAll}
          exportAll={exportAll}
          close={close}
        />
      )}
      {part && dialog === 'Make Copies' && (
        <Copies
          project={p}
          part={part}
          close={close}
          apply={(next, added, moved, to) => {
            change(layout(next), added[0]?.id)
            setTool('select')
            close()
            setToast(
              moved
                ? spill(moved, to, next)
                : added.length === 1
                  ? 'One copy added.'
                  : added.length + ' copies added.',
            )
          }}
        />
      )}
      {part && dialog === 'Move to Plate' && (
        <MoveToPlate
          project={p}
          part={part}
          close={close}
          move={(to) => {
            try {
              const next = movePart(p, part.id, to)
              change(layout(next), next.parts.find((q) => !q.hidden)?.id)
              setTool('select')
              close()
              setToast(`Moved to ${plateName(platesOf(next)[to], to)}.`)
            } catch (e) {
              close()
              fail(e)
            }
          }}
        />
      )}
      {dialog === 'Rename Plate' && (
        <Dialog title={dialog} close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              change(layout(renamePlate(p, plate, String(new FormData(e.currentTarget).get('title')))))
              close()
            }}
          >
            <input
              aria-label="Plate name"
              name="title"
              defaultValue={plates[plate].name ?? ''}
              placeholder={'Plate ' + (plate + 1)}
              autoFocus
              onFocus={(e) => e.target.select()}
              maxLength={60}
            />
            <button className="primary">Rename</button>
          </form>
        </Dialog>
      )}
      {part && dialog === 'Cut' && <Cut project={p} part={part} apply={applyParts} close={close} />}
      {part && dialog === 'Split to Objects' && (
        <Split project={p} part={part} apply={applyParts} close={close} />
      )}
      {part && dialog === 'Mesh Repair' && (
        <Repair project={p} part={part} apply={applyParts} close={close} />
      )}
      <ModelingDialogs name={dialog} project={p} part={part} add={add} apply={applyParts} close={close} />
      {dialog === 'Sample Library' && (
        <Dialog title={dialog} close={close} wide>
          <div className="samples">
            {samples.map((m) => (
              <button key={m.id} onClick={() => sample(m)}>
                <img src={'/samples/' + m.id + '.png'} alt="" />
                <strong>{m.name}</strong>
              </button>
            ))}
          </div>
          <p>
            Open a sample as a new project with your current printer and filament. Undo to return to this one.
          </p>
        </Dialog>
      )}
      {dialog === 'Rename Project' && (
        <Dialog title={dialog} close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const name = String(new FormData(e.currentTarget).get('title')).trim()
              if (name) {
                change({ name })
                close()
              }
            }}
          >
            <input
              aria-label="Project name"
              name="title"
              defaultValue={p.name}
              autoFocus
              onFocus={(e) => e.target.select()}
              required
              maxLength={80}
            />
            <button className="primary">Rename</button>
          </form>
        </Dialog>
      )}
      {dialog === 'Workspace Guide' && (
        <Dialog title={dialog} close={close}>
          <p>
            Drop an STL, OBJ or 3MF file onto the plate. Open a plain-text G-code file to inspect its layers
            without changing your project. The first import replaces the starter vase. Open the project menu
            to save your work or try a sample.
          </p>
          {(
            [
              [Mouse, 'Orbit', 'Drag'],
              [Move, 'Pan', 'Shift + drag'],
              [ZoomIn, 'Zoom', 'Scroll or pinch'],
              [Box, 'Align View', 'Click a cube face'],
              [Focus, 'Frame Object', 'Double-click or .'],
              [House, 'Reset View', 'F'],
              [Palette, 'Themes', 'T'],
              [Archive, 'Project Library', 'L'],
              [Layers3, 'Previous or Next Plate', '[ · ]'],
              [ScanSearch, 'Print Check', 'P'],
              [Orbit, 'Auto Orient', 'O'],
              [Ruler, 'Measure', 'D'],
              [Scissors, 'Cut', 'C'],
              [Rotate3D, 'Move, rotate, scale', 'M · R · S'],
              [LayoutGrid, 'Auto Arrange', 'A'],
              [MapPinPlus, 'Add Layer Action in Preview', 'A'],
              [Keyboard, 'Slice or Export', key + 'Enter'],
            ] as const
          ).map(([Icon, label, hint]) => (
            <Row key={label} icon={Icon} label={label}>
              <kbd>{hint}</kbd>
            </Row>
          ))}
          <p>
            {desktop
              ? 'Files and slices stay on this computer. The last project reopens when you start Zplane. Save a .zplane file to keep a copy.'
              : 'Files and slices stay on this device. The last project is saved in this browser. Save a .zplane file for a portable backup.'}
          </p>
          {import.meta.env.PROD &&
            (desktop ? (
              // The app has no browser tab to show the notices in, so they open in a dialog.
              <p>
                Slices with the OrcaSlicer on this computer ·{' '}
                <a
                  href="/notices.txt"
                  onClick={(e) => {
                    e.preventDefault()
                    modal('Third-Party Notices')
                  }}
                >
                  Third-party notices
                </a>
              </p>
            ) : (
              <p>
                Uses{' '}
                <a href="https://github.com/kimgh06/Three_Slicer" target="_blank" rel="noreferrer">
                  three-slicer
                </a>{' '}
                ·{' '}
                <a href="/notices.txt" target="_blank" rel="noreferrer">
                  Third-party notices
                </a>
              </p>
            ))}
          <button className="secondary full" onClick={() => modal('Sample Library')}>
            <Shapes />
            Sample Library
          </button>
        </Dialog>
      )}
      {dialog === 'Compare Presets' && (
        <Compare
          project={p}
          close={close}
          choose={(settings) => {
            change({ settings })
            close()
            setToast('Preset applied')
          }}
        />
      )}
      {dialog === 'Export 3MF' && show && (
        <Dialog title={dialog} close={close}>
          <Row label="Printer">
            <strong>{s.printer}</strong>
          </Row>
          <Row label="Build volume">
            <strong>{s.bed.join(' × ')} mm</strong>
          </Row>
          <p>
            Open the 3MF in Bambu Studio, select your {s.printer} with a {s.nozzle} mm nozzle and slice it
            there before printing.
          </p>
          <p>
            The file contains visible model geometry only. Print settings, supports and toolpaths stay in
            Zplane.
          </p>
          <button className="primary" onClick={() => save('3mf')}>
            <Download /> {desktop ? 'Save 3MF…' : 'Download 3MF'}
          </button>
        </Dialog>
      )}
      {dialog === 'Export G-Code' && show && show.gcode && (
        <Dialog title={dialog} close={close}>
          <Row label="Printer">
            <strong>{s.printer}</strong>
          </Row>
          <Row label="Build volume">
            <strong>{s.bed.join(' × ')} mm</strong>
          </Row>
          <Row label="Nozzle">
            <strong>
              {s.nozzle} mm · {s.nozzleTemp} °C
            </strong>
          </Row>
          <Row label="Bed">
            <strong>{s.bedTemp} °C</strong>
          </Row>
          {collision && (
            <p className="caution">
              Object bounds overlap. Intersecting models may merge. Check the layer preview before printing.
            </p>
          )}
          <MachineExportNote settings={s} />
          {!usesCustomGcode(s) && (
            <p>
              {output === 'klipper'
                ? 'This file uses Klipper with relative extrusion. Confirm that your K1 has the stock START_PRINT and END_PRINT macros, and check temperatures and machine limits before printing.'
                : 'Check the preview, temperatures and machine limits before printing. This file uses generic Marlin start and end commands with homing and relative extrusion. It has no custom leveling routine.'}
            </p>
          )}
          <button className="primary" onClick={() => save('gcode')}>
            <Download />
            Download G-Code · {fmt(show.gcode.length / 1e6)} MB
          </button>
          {plateJob && (
            <SendToPrinter
              job={plateJob}
              profile={s.printer}
              notify={setToast}
              open={(focus) => {
                close()
                openDevice(focus)
              }}
            />
          )}
        </Dialog>
      )}
      {working && (
        <div className="blocking">
          <div className="floating progress">
            <LoaderCircle />
            <h3>{working}…</h3>
            {working !== 'Importing' && working !== 'Packing files' && (
              <>
                {working !== 'Reading toolpaths' && (
                  <>
                    <strong>{Math.round(progress * 100)}%</strong>
                    <div className="bar">
                      <i style={{ width: progress * 100 + '%' }} />
                    </div>
                  </>
                )}
                <button className="secondary" onClick={() => job.current?.abort()}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {drag && (
        <div className="drop">
          <Upload />
          <h2>Drop to open</h2>STL, OBJ, 3MF, G-code or Zplane project
        </div>
      )}
      {toast && (
        <Toast
          text={toast}
          reveal={noticeFile?.text === toast ? noticeFile.path : undefined}
          close={() => setToast('')}
        />
      )}
    </div>
  )
}
export default App

function Dimensions({ size, copied }: { size: number[]; copied: () => void }) {
  const mm = size.map((n) => fmt(n)).join(' × ') + ' mm'
  const inches = size.map((n) => (n / 25.4).toFixed(2)).join(' × ') + ' in'
  const cm = size.map((n) => fmt(n / 10, 2)).join(' × ') + ' cm'
  return (
    <button
      className="dims"
      aria-label={`${mm}, ${inches}, ${cm}. Click to copy.`}
      onClick={() => navigator.clipboard?.writeText(mm).then(copied, () => {})}
    >
      {mm}
      <span className="tip top" role="tooltip">
        <span>{inches}</span>
        <span>{cm}</span>
        <kbd>Click to Copy</kbd>
      </span>
    </button>
  )
}
