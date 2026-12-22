import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  Bookmark,
  BookmarkPlus,
  ChevronRight,
  Download,
  FileInput,
  Library,
  Pencil,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react'
import { Dialog, IconButton, Num, Select, Switch } from './controls'
import { saveFile } from './native/files'
import {
  applyProcess,
  fileLimit,
  makePreset,
  matchesProcess,
  parseLibrary,
  parsePreset,
  presetName,
  storageKey,
  type ProcessPreset,
} from './engine/processPresets'
import {
  expertDefaults,
  expertLimits,
  expertNames,
  seams,
  wallGenerators,
  wallOrders,
  type ExpertSettings,
} from './engine/processSettings'
import type { Settings } from './engine'
import { unsupported } from './engine/engines'
import type { OrcaPreset } from '@zplane/bridge'
import { desktop } from './desktop'
import type { OrcaImport, OrcaSource } from './engine/orcaProcess'
import type { OrcaLibrary } from './engine/orcaLibrary'
import './process.css'
import { fromHere, storageHelp } from './place'

type Props = { settings: Settings; update: (s: Settings) => void }

// OrcaSlicer import and its process library load on first use, keeping them out of the first page load.
const orcaModule = () => import('./OrcaImport')
const OrcaBrowser = lazy(() => orcaModule().then((m) => ({ default: m.OrcaBrowser })))
const OrcaReport = lazy(() => orcaModule().then((m) => ({ default: m.OrcaReport })))
const InstalledPresets = lazy(() => orcaModule().then((m) => ({ default: m.InstalledPresets })))

export function ProcessTools({ settings, update }: Props) {
  const [open, setOpen] = useState<'presets' | 'expert'>()
  const close = () => setOpen(undefined)
  const apply = (s: Settings) => {
    update(s)
    close()
  }
  const changed = Object.keys(settings.expert ?? {}).length
  return (
    <>
      <div className="process-actions">
        <button onClick={() => setOpen('presets')}>
          <Bookmark />
          Saved Presets
        </button>
        <button className={changed ? 'edited' : ''} onClick={() => setOpen('expert')}>
          <SlidersHorizontal />
          Expert Settings
        </button>
      </div>
      {open === 'presets' && (
        <Dialog title="Saved Presets" close={close}>
          <PresetLibrary settings={settings} update={apply} />
        </Dialog>
      )}
      {open === 'expert' && (
        <Dialog title="Expert Settings" close={close}>
          <ExpertDialog settings={settings} update={apply} />
        </Dialog>
      )}
    </>
  )
}

type Key = keyof ExpertSettings
type Field = Key | 'spiral' | 'skirt'
const sections: [string, Field[]][] = [
  [
    'Quality',
    [
      'firstLayerHeight',
      'lineWidth',
      'firstLineWidth',
      'seam',
      'scarfSeam',
      'scarfLength',
      'ironingSpacing',
      'ironingFlow',
      'ironingSpeed',
    ],
  ],
  [
    'Walls',
    [
      'spiral',
      'wallGenerator',
      'wallOrder',
      'outerLineWidth',
      'innerLineWidth',
      'thinWalls',
      'oneWallFirstLayer',
    ],
  ],
  ['Infill', ['infillAngle', 'infillOverlap', 'topLineWidth', 'sparseLineWidth', 'solidLineWidth']],
  [
    'Speed',
    [
      'outerWallSpeed',
      'innerWallSpeed',
      'sparseSpeed',
      'solidSpeed',
      'supportSpeed',
      'firstSpeed',
      'firstInfillSpeed',
      'bridgeSpeed',
      'gapFillSpeed',
    ],
  ],
  ['Travel', ['retractSpeed', 'zHop', 'minTravel', 'avoidCrossing', 'reduceInfillRetraction', 'orderInfill']],
  [
    'Supports',
    [
      'buildPlateOnly',
      'supportTopGap',
      'interfaceLayers',
      'interfaceSpacing',
      'supportXY',
      'supportSpacing',
      'treeDensity',
      'supportLineWidth',
    ],
  ],
  ['Adhesion', ['skirt', 'skirtLoops', 'skirtDistance', 'skirtHeight', 'brimGap', 'raftLayers']],
  ['Cooling', ['fanOffLayers', 'fullFanLayer', 'minLayerTime']],
  ['Extrusion', ['flowRatio', 'bridgeFlow', 'pressureAdvance']],
]
const names: Partial<Record<Field, string>> = { spiral: 'Spiral vase', skirt: 'Skirt', ...expertNames }
const options: Partial<Record<Key, readonly string[]>> = {
  seam: seams,
  wallOrder: wallOrders,
  wallGenerator: wallGenerators,
}
const integers: Partial<Record<Key, true>> = {
  skirtLoops: true,
  skirtHeight: true,
  interfaceLayers: true,
  raftLayers: true,
  fanOffLayers: true,
  fullFanLayer: true,
}
const notes: Partial<Record<Field, string>> = {
  spiral:
    'A solid floor, then one outer wall that rises continuously. No infill, top layers, supports or raft.',
  pressureAdvance: '0 keeps the printer’s own value.',
  minTravel: 'Shorter travel moves skip the retraction.',
  reduceInfillRetraction: 'Travel between infill lines skips the retraction unless it crosses a wall.',
  orderInfill: 'Prints the lines of each infill area in the nearest order, in both directions.',
  interfaceSpacing: '0 prints a solid interface.',
}

function ExpertDialog({ settings: s, update }: Props) {
  const limits = expertLimits(s.nozzle)
  const [draft, setDraft] = useState<Partial<ExpertSettings>>(s.expert ?? {})
  const [toggles, setToggles] = useState({ skirt: !!s.skirt, spiral: !!s.spiral })
  const [query, setQuery] = useState('')
  const defaults = expertDefaults({ ...s, expert: draft })
  const current = { ...defaults, ...draft }
  const label = (key: Field) => names[key] ?? limits[key as keyof typeof limits].label
  // Switches outside the overrides are plain settings, so only overrides count as edited.
  const edited = (key: Field) => Object.hasOwn(draft, key)
  const vase = toggles.spiral
  const noRetraction = s.retraction === 0 && 'Increase retraction in Advanced to use this.'
  // Settings that would not change the print in the current state say why instead of doing nothing.
  function reason(key: Field): string | false {
    const ignored = unsupported(key)
    if (ignored) return ignored
    if (
      vase &&
      [
        'scarfSeam',
        'scarfLength',
        'ironingSpacing',
        'ironingFlow',
        'ironingSpeed',
        'innerLineWidth',
        'wallOrder',
        'oneWallFirstLayer',
        'innerWallSpeed',
        'sparseSpeed',
        'supportSpeed',
        'buildPlateOnly',
        'supportTopGap',
        'interfaceLayers',
        'interfaceSpacing',
        'supportXY',
        'supportSpacing',
        'treeDensity',
        'supportLineWidth',
        'topLineWidth',
        'sparseLineWidth',
        'bridgeFlow',
        'raftLayers',
        'orderInfill',
      ].includes(key)
    )
      return 'Not used in spiral vase mode.'
    if (
      [
        'supportSpeed',
        'buildPlateOnly',
        'supportTopGap',
        'interfaceLayers',
        'interfaceSpacing',
        'supportXY',
        'supportLineWidth',
      ].includes(key) ||
      key === 'supportSpacing' ||
      key === 'treeDensity'
    ) {
      if (!s.supports) return 'Turn on supports to use this.'
      if (key === 'supportSpacing' && (s.supportStyle ?? 'grid') !== 'grid') return 'Grid supports only.'
      if (key === 'treeDensity' && s.supportStyle !== 'tree') return 'Tree supports only.'
      if (key === 'interfaceSpacing' && !current.interfaceLayers)
        return 'Add top interface layers to use this.'
    }
    if (key.startsWith('ironing') && !s.ironing) return 'Turn on ironing in Advanced to use this.'
    if (key === 'scarfLength' && !current.scarfSeam) return 'Turn on scarf seam to use this.'
    if (key === 'thinWalls' && current.wallGenerator === 'Arachne')
      return 'Arachne handles thin walls itself.'
    if (key.startsWith('skirt') && key !== 'skirt' && !toggles.skirt) return 'Turn on the skirt to use this.'
    if (key === 'brimGap' && !s.brim) return 'Turn on brim to use this.'
    if (['retractSpeed', 'zHop', 'minTravel', 'reduceInfillRetraction'].includes(key)) return noRetraction
    return false
  }
  function set<K extends Key>(key: K, value: ExpertSettings[K]) {
    setDraft((previous) => {
      const next = { ...previous }
      if (value === defaults[key]) delete next[key]
      else next[key] = value
      return next
    })
  }
  function reset(key: Key) {
    setDraft((previous) => {
      const next = { ...previous }
      delete next[key]
      return next
    })
  }
  function control(key: Field) {
    const name = label(key)
    if (key === 'skirt' || key === 'spiral')
      return (
        <Switch label={name} value={toggles[key]} onChange={(v) => setToggles((t) => ({ ...t, [key]: v }))} />
      )
    const value = current[key]
    if (typeof value === 'boolean')
      return <Switch label={name} value={value} onChange={(v) => set(key, v as never)} />
    if (typeof value === 'string')
      return (
        <Select
          label={name}
          value={value}
          options={[...options[key]!]}
          onChange={(v) => set(key, v as never)}
        />
      )
    const range = limits[key as keyof typeof limits]
    return (
      <Num
        {...range}
        label={name}
        buttons={!!integers[key]}
        value={value}
        onChange={(v) => set(key, v as never)}
      />
    )
  }
  const search = query.trim().toLowerCase()
  const visible = sections
    .map(
      ([title, fields]) =>
        [title, fields.filter((key) => label(key).toLowerCase().includes(search))] as const,
    )
    .filter(([, fields]) => fields.length)
  const changes = Object.keys(draft).length
  const pristine = !Object.keys(draft).length && toggles.skirt === !!s.skirt && toggles.spiral === !!s.spiral
  return (
    <div className="expert-dialog">
      <div className="expert-tools">
        <div className="spread">
          <strong>
            {s.nozzle} mm nozzle
            {changes > 0 && (
              <span className="expert-count">{changes === 1 ? '1 change' : changes + ' changes'}</span>
            )}
          </strong>
          <button
            className="reset-process"
            disabled={pristine}
            onClick={() => {
              setDraft({})
              setToggles({ skirt: !!s.skirt, spiral: !!s.spiral })
            }}
          >
            <RotateCcw />
            Reset Overrides
          </button>
        </div>
        <label className="expert-search">
          <Search />
          <input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                e.preventDefault()
                setQuery('')
              }
            }}
          />
        </label>
      </div>
      {visible.map(([title, fields]) => {
        const count = fields.filter(edited).length
        return (
          <section key={title} aria-label={title}>
            <h4>
              {title}
              {count > 0 && <span className="expert-count">{count}</span>}
            </h4>
            {fields.map((key) => {
              const why = reason(key)
              const name = label(key)
              const note = why || notes[key]
              return (
                <div
                  key={key}
                  className={'row expert-row' + (edited(key) ? ' edited' : '') + (why ? ' inactive' : '')}
                  data-field={name}
                >
                  <span>
                    {name}
                    {note && <small>{note}</small>}
                  </span>
                  <fieldset disabled={!!why}>{control(key)}</fieldset>
                  <IconButton
                    icon={RotateCcw}
                    side="left"
                    label={'Reset ' + name.replace(/\b[a-z]/g, (letter) => letter.toUpperCase())}
                    className={'reset-field' + (edited(key) ? '' : ' unchanged')}
                    disabled={!edited(key)}
                    onClick={() => reset(key as Key)}
                  />
                </div>
              )
            })}
          </section>
        )
      })}
      {!visible.length && <p className="expert-empty">No settings match “{query.trim()}”.</p>}
      <div className="expert-footer">
        <button
          className="primary"
          onClick={() =>
            update({
              ...s,
              expert: Object.keys(draft).length ? draft : undefined,
              skirt: toggles.skirt,
              spiral: toggles.spiral || undefined,
            })
          }
        >
          Apply Settings
        </button>
      </div>
    </div>
  )
}

function download(preset: ProcessPreset) {
  const blob = new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' })
  void saveFile(blob, preset.name + '.zplane-preset.json')
}

function PresetLibrary({ settings: s, update }: Props) {
  const [library, setLibrary] = useState<ProcessPreset[]>([])
  const [active, setActive] = useState('')
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'new' | 'rename' | 'delete' | 'replace' | 'import' | 'orca' | 'browse'>()
  const [name, setName] = useState('')
  const [incoming, setIncoming] = useState<ProcessPreset>()
  const [orca, setOrca] = useState<{
    sources: OrcaSource[]
    index: number
    report: OrcaImport
    parents?: OrcaLibrary
    /** The name of the preset in the installed OrcaSlicer, when it came from there. */
    installed?: string
  }>()
  const file = useRef<HTMLInputElement>(null)
  const orcaFile = useRef<HTMLInputElement>(null)
  const loaded = useRef<string | null>(null)
  const selected = library.find((p) => p.name === active)
  const compatible = selected?.nozzle === s.nozzle
  const current = selected && matchesProcess(s, selected)
  const reset = () => {
    setMode(undefined)
    setName('')
    setError('')
    setIncoming(undefined)
    setOrca(undefined)
  }
  const failed = (e: unknown) =>
    setError(
      e instanceof SyntaxError
        ? 'This file contains invalid JSON.'
        : String(e instanceof Error ? e.message : e),
    )
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey)
      const presets = parseLibrary(JSON.parse(raw ?? '[]'))
      loaded.current = raw
      setLibrary(presets)
      const match =
        presets.find((p) => matchesProcess(s, p)) ?? presets.find((p) => p.nozzle === s.nozzle) ?? presets[0]
      if (match) setActive(match.name)
      else setMode('new')
    } catch {
      setError(`Saved presets are unavailable. ${storageHelp}`)
    }
  }, [s])

  async function importFile(input: File) {
    reset()
    try {
      if (input.size > fileLimit) throw new Error('Choose a preset JSON file under 16 KB.')
      const preset = parsePreset(JSON.parse(await input.text()))
      setIncoming(preset)
      setName(preset.name)
      setMode('import')
    } catch (e) {
      failed(e)
    }
  }

  // OrcaSlicer presets are reviewed before they are saved, and saved before they can be applied.
  async function review(sources: OrcaSource[], index: number, parents?: OrcaLibrary, installed?: string) {
    const map = (await orcaModule()).mapOrcaProcess
    const report = map(sources[index], s, parents, sources)
    setOrca({ sources, index, report, parents, installed })
    // A preset of the installed OrcaSlicer stays the base of the slice, so the settings Zplane has no
    // equivalent for are sliced as that preset has them.
    setIncoming(
      installed
        ? { ...report.preset, settings: { ...report.preset.settings, orcaProcess: installed } }
        : report.preset,
    )
    setName(report.name)
    setError('')
    setMode('orca')
  }

  async function importOrca(input: File) {
    reset()
    try {
      const { readOrcaFile, orcaLibrary } = await orcaModule()
      const sources = readOrcaFile(
        input.name,
        new Uint8Array(await input.slice(0, 4 * 1024 * 1024 + 1).arrayBuffer()),
      )
      // Without the library a parent stays unresolved, and the review says so.
      const parents = sources.some((p) => p.inherits) ? await orcaLibrary().catch(() => undefined) : undefined
      await review(sources, 0, parents)
    } catch (e) {
      failed(e)
    }
  }

  async function chooseOrca(preset: string) {
    try {
      const parents = await (await orcaModule()).orcaLibrary()
      const values = parents.settingsFor(preset)
      if (!values) throw new Error('This preset is not in the library.')
      await review([{ name: preset, values, nozzles: parents.nozzlesFor(preset) }], 0, parents)
    } catch (e) {
      failed(e)
    }
  }

  async function chooseInstalled(preset: OrcaPreset) {
    try {
      const values = new Map<string, unknown>(Object.entries(preset.config))
      await review([{ name: preset.name, values, nozzles: [s.nozzle] }], 0, undefined, preset.name)
    } catch (e) {
      failed(e)
    }
  }

  function confirm() {
    try {
      const next = [...library]
      let focus = active
      if (mode === 'new' || mode === 'import' || mode === 'orca') {
        const item = incoming ? { ...incoming, name: presetName(name) } : makePreset(name, s)
        next.unshift(item)
        focus = item.name
      } else if (selected) {
        const i = next.indexOf(selected)
        if (mode === 'delete') {
          next.splice(i, 1)
          focus = next[0]?.name ?? ''
        } else if (mode === 'rename') {
          focus = presetName(name)
          next[i] = { ...selected, name: focus }
        } else if (mode === 'replace') {
          next[i] = makePreset(selected.name, s)
        }
      }
      const checked = parseLibrary(next)
      if (localStorage.getItem(storageKey) !== loaded.current)
        throw new Error('Preset storage changed. Reopen Saved Presets before editing.')
      const json = JSON.stringify(checked)
      localStorage.setItem(storageKey, json)
      loaded.current = json
      setLibrary(checked)
      setActive(focus)
      reset()
      if (!checked.length) setMode('new')
    } catch (e) {
      setError(
        e instanceof DOMException
          ? `Unable to save presets. ${storageHelp}`
          : e instanceof Error
            ? e.message
            : 'Could not save preset.',
      )
    }
  }

  const summary =
    mode === 'orca' || mode === 'browse'
      ? undefined
      : (incoming?.settings ?? (mode === 'new' || mode === 'replace' ? s : selected?.settings))
  return (
    <div className="process-library">
      <div className="process-bar">
        <button
          className="secondary"
          onClick={() => {
            reset()
            setMode('new')
          }}
        >
          <BookmarkPlus />
          Save Current
        </button>
        <button className="secondary" onClick={() => file.current?.click()}>
          <Upload />
          Import JSON
        </button>
        <input
          hidden
          type="file"
          ref={file}
          accept=".json,application/json"
          aria-label="Import Process Preset"
          onChange={(e) => {
            const input = e.target.files?.[0]
            e.target.value = ''
            if (input) void importFile(input)
          }}
        />
      </div>
      <div className="process-bar orca-bar">
        <button
          className="secondary"
          onClick={() => {
            reset()
            orcaFile.current?.click()
          }}
        >
          <FileInput />
          Import OrcaSlicer Process
        </button>
        <button
          className="secondary"
          aria-pressed={mode === 'browse'}
          onClick={() => {
            reset()
            setMode('browse')
          }}
        >
          <Library />
          Browse Process Library
        </button>
        <input
          hidden
          type="file"
          ref={orcaFile}
          accept=".json,.zip,.orca_printer,application/json,application/zip"
          aria-label="Import OrcaSlicer Process"
          onChange={(e) => {
            const input = e.target.files?.[0]
            e.target.value = ''
            if (input) void importOrca(input)
          }}
        />
      </div>
      {mode === 'browse' && (
        <Suspense fallback={<p className="orca-empty">Loading the OrcaSlicer process library…</p>}>
          {desktop && <InstalledPresets settings={s} choose={(p) => void chooseInstalled(p)} />}
          {desktop && <h3 className="orca-heading">Process Library</h3>}
          <OrcaBrowser settings={s} choose={(p) => void chooseOrca(p)} />
        </Suspense>
      )}
      {!mode && library.length > 0 && (
        <>
          <div className="process-list">
            {library.map((item) => (
              <button
                key={item.name}
                aria-pressed={item === selected}
                onClick={() => {
                  reset()
                  setActive(item.name)
                }}
              >
                <Bookmark />
                <span>
                  <strong title={item.name}>{item.name}</strong>
                  <small>
                    {item.nozzle} mm nozzle · {item.settings.layerHeight} mm layers
                  </small>
                </span>
                <ChevronRight />
              </button>
            ))}
          </div>
          {selected && (
            <div className="process-bar manage-process">
              <button
                onClick={() => {
                  reset()
                  setMode('rename')
                  setName(selected.name)
                }}
              >
                <Pencil />
                Rename
              </button>
              <button onClick={() => download(selected)}>
                <Download />
                Export JSON
              </button>
              <button
                onClick={() => {
                  reset()
                  setMode('delete')
                }}
              >
                <Trash2 />
                Delete
              </button>
            </div>
          )}
        </>
      )}
      {mode && mode !== 'browse' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            confirm()
          }}
        >
          {mode === 'delete' || mode === 'replace' ? (
            <p>
              {mode === 'delete' ? 'Delete' : 'Replace'} <strong>{selected?.name}</strong>
              {mode === 'replace' ? ' with your current print settings?' : ` ${fromHere}?`}
            </p>
          ) : (
            <label>
              Preset name
              <input
                autoFocus
                required
                maxLength={56}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setError('')
                }}
                placeholder="e.g. Fine detail"
              />
            </label>
          )}
        </form>
      )}
      {mode === 'orca' && orca && (
        <Suspense>
          <OrcaReport
            report={orca.report}
            sources={orca.sources}
            index={orca.index}
            pick={(i) => void review(orca.sources, i, orca.parents, orca.installed).catch(failed)}
            installed={!!orca.installed}
          />
        </Suspense>
      )}
      {summary && mode !== 'delete' && (
        <div className="process-snapshot">
          <strong>{incoming?.nozzle ?? (mode === 'new' ? s.nozzle : selected?.nozzle)} mm nozzle</strong>
          <span>
            {summary.layerHeight} mm layers · {summary.walls} walls · {summary.infill}% {summary.pattern}
          </span>
          <span>
            {summary.speed} mm/s · Supports {summary.supports ? 'on' : 'off'} · Brim{' '}
            {summary.brim ? 'on' : 'off'}
          </span>
          <span>
            Fan {summary.fan === undefined ? 'auto' : summary.fan + '%'} · Retraction{' '}
            {summary.retraction === undefined ? 'auto' : summary.retraction + ' mm'}
          </span>
        </div>
      )}
      {mode !== 'delete' && mode !== 'browse' && (
        <p>
          Your printer, filament and temperatures stay unchanged. Check speeds and retraction when switching
          machines.
        </p>
      )}
      {error && (
        <p className="process-error" role="alert">
          {error}
        </p>
      )}
      {mode ? (
        <div className="process-footer">
          {(library.length > 0 || mode === 'orca' || mode === 'browse') && (
            <button
              className="secondary"
              onClick={() => {
                reset()
                if (!library.length) setMode('new')
              }}
            >
              {mode === 'browse' ? 'Close Library' : 'Cancel'}
            </button>
          )}
          {mode !== 'browse' && (
            <button
              className={'primary' + (mode === 'delete' ? ' destructive' : '')}
              disabled={mode !== 'delete' && mode !== 'replace' && !name.trim()}
              onClick={confirm}
            >
              {
                {
                  new: 'Save Preset',
                  rename: 'Save Name',
                  delete: 'Delete Preset',
                  replace: 'Replace Preset',
                  import: 'Import Preset',
                  orca: 'Import Preset',
                }[mode]
              }
            </button>
          )}
        </div>
      ) : (
        selected && (
          <>
            {!compatible && (
              <p className="caution">Choose a {selected.nozzle} mm nozzle to apply this preset.</p>
            )}
            <div className="process-footer">
              {compatible && !current && (
                <button
                  className="secondary"
                  onClick={() => {
                    reset()
                    setMode('replace')
                  }}
                >
                  Update Preset
                </button>
              )}
              <button
                className="primary"
                disabled={!compatible || current}
                onClick={() => update(applyProcess(s, selected))}
              >
                {current ? 'Already Applied' : 'Apply Preset'}
              </button>
            </div>
          </>
        )
      )}
    </div>
  )
}
