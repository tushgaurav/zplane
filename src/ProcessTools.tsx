import { useEffect, useRef, useState } from 'react'
import {
  Bookmark,
  BookmarkPlus,
  ChevronRight,
  Download,
  Pencil,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react'
import { Dialog, Num, Row, Select, Switch } from './controls'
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
  seams,
  wallOrders,
  type ExpertSettings,
} from './engine/processSettings'
import type { Settings } from './engine'
import './process.css'

type Props = { settings: Settings; update: (s: Settings) => void }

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

function ExpertDialog({ settings: s, update }: Props) {
  const defaults = expertDefaults(s)
  const limits = expertLimits(s.nozzle)
  const [draft, setDraft] = useState<Partial<ExpertSettings>>(s.expert ?? {})
  const [skirt, setSkirt] = useState(!!s.skirt)
  const current = { ...defaults, ...draft }
  function set<K extends keyof ExpertSettings>(key: K, value: ExpertSettings[K]) {
    setDraft((previous) => {
      const next = { ...previous }
      if (value === defaults[key]) delete next[key]
      else next[key] = value
      return next
    })
  }
  function numeric(key: keyof typeof limits) {
    const options = limits[key]
    return (
      <Row label={options.label}>
        <Num {...options} buttons={key === 'skirtLoops'} value={current[key]} onChange={(v) => set(key, v)} />
      </Row>
    )
  }
  return (
    <div className="expert-dialog">
      <div className="spread">
        <strong>{s.nozzle} mm nozzle</strong>
        <button
          className="reset-process"
          disabled={!Object.keys(draft).length && skirt === !!s.skirt}
          onClick={() => {
            setDraft({})
            setSkirt(!!s.skirt)
          }}
        >
          <RotateCcw />
          Reset Overrides
        </button>
      </div>
      <h4>Walls & infill</h4>
      {numeric('lineWidth')}
      <Row label="Seam position">
        <Select
          label="Seam position"
          value={current.seam}
          options={[...seams]}
          onChange={(v) => set('seam', v as ExpertSettings['seam'])}
        />
      </Row>
      <Row label="Wall order">
        <Select
          label="Wall order"
          value={current.wallOrder}
          options={[...wallOrders]}
          onChange={(v) => set('wallOrder', v as ExpertSettings['wallOrder'])}
        />
      </Row>
      {numeric('infillAngle')}
      <h4>Speed & travel</h4>
      {numeric('firstSpeed')}
      {numeric('bridgeSpeed')}
      {s.retraction === 0 ? (
        <p>Increase retraction in Advanced to tune Z-hop and retraction speed.</p>
      ) : (
        <>
          {numeric('retractSpeed')}
          {numeric('zHop')}
        </>
      )}
      <h4>Bed adhesion</h4>
      <Row label="Skirt">
        <Switch label="Skirt" value={skirt} onChange={setSkirt} />
      </Row>
      {skirt && (
        <>
          {numeric('skirtLoops')}
          {numeric('skirtDistance')}
        </>
      )}
      <div className="expert-footer">
        <button
          className="primary"
          onClick={() => update({ ...s, expert: Object.keys(draft).length ? draft : undefined, skirt })}
        >
          Apply Settings
        </button>
      </div>
    </div>
  )
}

function download(preset: ProcessPreset) {
  const blob = new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = preset.name.replace(/[\\/:*?"<>|]/g, '-') + '.zplane-preset.json'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function PresetLibrary({ settings: s, update }: Props) {
  const [library, setLibrary] = useState<ProcessPreset[]>([])
  const [active, setActive] = useState('')
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'new' | 'rename' | 'delete' | 'replace' | 'import'>()
  const [name, setName] = useState('')
  const [incoming, setIncoming] = useState<ProcessPreset>()
  const file = useRef<HTMLInputElement>(null)
  const loaded = useRef<string | null>(null)
  const selected = library.find((p) => p.name === active)
  const compatible = selected?.nozzle === s.nozzle
  const current = selected && matchesProcess(s, selected)
  const reset = () => {
    setMode(undefined)
    setName('')
    setError('')
    setIncoming(undefined)
  }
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
      setError('Saved presets are unavailable. Check browser storage access.')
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
      setError(
        e instanceof SyntaxError
          ? 'This file contains invalid JSON.'
          : String(e instanceof Error ? e.message : e),
      )
    }
  }

  function confirm() {
    try {
      const next = [...library]
      let focus = active
      if (mode === 'new' || mode === 'import') {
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
          ? 'Unable to save presets. Check browser storage access.'
          : e instanceof Error
            ? e.message
            : 'Could not save preset.',
      )
    }
  }

  const summary = incoming?.settings ?? (mode === 'new' || mode === 'replace' ? s : selected?.settings)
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
      {mode && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            confirm()
          }}
        >
          {mode === 'delete' || mode === 'replace' ? (
            <p>
              {mode === 'delete' ? 'Delete' : 'Replace'} <strong>{selected?.name}</strong>
              {mode === 'replace' ? ' with your current print settings?' : ' from this browser?'}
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
      {mode !== 'delete' && (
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
          {library.length > 0 && (
            <button className="secondary" onClick={reset}>
              Cancel
            </button>
          )}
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
              }[mode]
            }
          </button>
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
