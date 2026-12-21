import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Coins,
  Download,
  Fan,
  FileInput,
  Library,
  Pencil,
  Save,
  Search,
  Globe,
  Thermometer,
  Trash2,
  Zap,
  Upload,
} from 'lucide-react'
import { Num, Row, Select, Spool, Switch } from './controls'
import { expertDefaults } from './engine/processSettings'
import { printerOf } from './printers'
import { colors, materials, type Project } from './project'
import {
  costLimits,
  costOf,
  estimatedWatts,
  filamentPrice,
  regionOf,
  regions,
  rememberRegion,
  type CostSettings,
  type Region,
} from './pricing'
import {
  builtInFilament,
  filamentLimits,
  flexible,
  materialType,
  type FilamentNumber,
} from './engine/materials'
import {
  filamentFileLimit,
  fitPrinter,
  fromOrca,
  fromProject,
  loadFilaments,
  parseSavedFilament,
  readOrcaFilament,
  sameFilament,
  storeFilaments,
  type SavedFilament,
} from './engine/filamentLibrary'
import { loadCatalog, searchCatalog, type Catalog, type CatalogEntry } from './engine/filamentCatalog'
import type { FilamentSettings } from './engine/types'
import './filament.css'

const generic = (name: string, maxBed: number, region: Region): SavedFilament => {
  const m = materials.find((x) => x.name === name)!
  return {
    format: 'zplane.filament',
    version: 1,
    material: m.name,
    nozzleTemp: m.nozzleTemp,
    bedTemp: Math.min(m.bedTemp, maxBed),
    fan: m.fan,
    price: filamentPrice(region, m.name),
    filament: builtInFilament(m.name),
  }
}
const isGeneric = (d: SavedFilament) =>
  materials.some((m) => m.name === d.material) &&
  JSON.stringify(d.filament) === JSON.stringify(builtInFilament(d.material))

function download(entry: SavedFilament) {
  const blob = new Blob([JSON.stringify(entry, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = entry.filament.name.replace(/[\\/:*?"<>|]/g, '-') + '.zplane-filament.json'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

const message = (e: unknown) =>
  e instanceof SyntaxError
    ? 'This file contains invalid JSON.'
    : e instanceof DOMException
      ? 'Unable to save filaments. Check browser storage access.'
      : String(e instanceof Error ? e.message : e)

type Mode = 'browse' | { name: string; previous?: string } | { remove: string }

export function FilamentDialog({ p, done }: { p: Project; done: (p: Partial<Project>) => void }) {
  const s = p.settings
  const profile = printerOf(s)!
  const [draft, setDraft] = useState(() => fromProject(s, costOf(p).price, p.color))
  const [cost, setCost] = useState<CostSettings>(() => {
    const c = costOf(p)
    return { region: c.region.name, electricity: c.electricity, watts: p.cost?.watts }
  })
  const region = regionOf(cost.region)
  // OrcaSlicer presets price in US dollars. Elsewhere a preset takes the region's price for its type.
  const local = (entry: SavedFilament) =>
    region.currency === 'USD' ? entry : { ...entry, price: filamentPrice(region, entry.material) }
  const [library, setLibrary] = useState<SavedFilament[]>([])
  const raw = useRef<string | null>(null)
  const [mode, setMode] = useState<Mode>()
  const [notes, setNotes] = useState<string[]>([])
  const [error, setError] = useState('')
  const [type, setType] = useState(draft.material)
  const zplaneFile = useRef<HTMLInputElement>(null),
    orcaFile = useRef<HTMLInputElement>(null)

  useEffect(() => {
    try {
      const loaded = loadFilaments(localStorage)
      raw.current = loaded.raw
      setLibrary(loaded.filaments)
    } catch {
      setError('Saved filaments are unavailable. Check browser storage access.')
    }
  }, [])

  const f = draft.filament
  const color = draft.color ?? p.color
  const typeError = (() => {
    try {
      materialType(type)
      return ''
    } catch (e) {
      return message(e)
    }
  })()
  const saved = library.find((x) => x.filament.name.toLowerCase() === f.name.toLowerCase())
  const savedMatch = saved && sameFilament(saved, draft) ? saved : undefined

  // Every new filament is checked against the printer, as the temperature fields are.
  function pick(entry: SavedFilament, extra: string[] = []) {
    const fitted = fitPrinter(entry, profile.maxNozzle, profile.maxBed)
    setDraft({ ...fitted.entry, color: entry.color ?? color })
    setType(fitted.entry.material)
    setNotes([...extra, ...fitted.notes])
    setError('')
    setMode(undefined)
  }
  const edit = (next: Partial<SavedFilament>) => setDraft({ ...draft, ...next })
  const editFilament = (next: Partial<FilamentSettings>) => edit({ filament: { ...f, ...next } })

  function write(next: SavedFilament[]) {
    try {
      raw.current = storeFilaments(localStorage, next, raw.current)
      setLibrary(next)
      setError('')
      return true
    } catch (e) {
      setError(message(e))
      return false
    }
  }

  function saveAs(name: string, previous?: string) {
    try {
      const entry = parseSavedFilament({
        ...draft,
        material: type,
        color,
        filament: { ...f, name },
      })
      const clash = library.find((x) => x.filament.name.toLowerCase() === entry.filament.name.toLowerCase())
      if (clash && clash.filament.name !== previous && clash.filament.name !== f.name)
        throw new Error('A filament with that name is already saved. Choose another name.')
      const rest = library.filter((x) => x.filament.name !== previous && x !== clash)
      if (!write([entry, ...rest])) return
      // Renaming another saved filament leaves the draft alone.
      if (previous === undefined || previous === f.name) setDraft(entry)
      setMode(undefined)
    } catch (e) {
      setError(message(e))
    }
  }

  async function importZplane(input: File) {
    try {
      if (input.size > filamentFileLimit) throw new Error('Choose a filament JSON file under 64 KB.')
      const entry = parseSavedFilament(JSON.parse(await input.text()))
      if (library.some((x) => x.filament.name.toLowerCase() === entry.filament.name.toLowerCase()))
        throw new Error(`${entry.filament.name} is already saved in this browser. Delete it first to import.`)
      if (write([entry, ...library])) pick(entry)
    } catch (e) {
      setError(message(e))
    }
  }

  async function importOrca(input: File) {
    try {
      if (input.size > 1048576) throw new Error('Choose an OrcaSlicer filament file under 1 MB.')
      const json = JSON.parse(await input.text())
      // The parent preset comes from the bundled library. Without it the file's own values still apply.
      const catalog = await loadCatalog().catch(() => undefined)
      const { entry, notes } = readOrcaFilament(json, (name) => catalog?.settingsFor(name) ?? null)
      pick(local(entry), [
        `Imported ${entry.filament.name} from OrcaSlicer. Save it to keep it in this browser.`,
        ...(catalog
          ? []
          : ['The filament library is unavailable offline, so inherited values use defaults.']),
        ...notes,
      ])
    } catch (e) {
      setError(message(e))
    }
  }

  if (mode === 'browse')
    return (
      <FilamentBrowser
        back={() => setMode(undefined)}
        choose={(entry, settings) => {
          try {
            const mapped = fromOrca(settings, entry.name, entry.vendor === 'Other' ? undefined : entry.vendor)
            pick(local(mapped.entry), mapped.notes)
          } catch (e) {
            setMode(undefined)
            setError(message(e))
          }
        }}
      />
    )

  const nums = (keys: FilamentNumber[]) =>
    keys.map((key) => {
      const { label, min, max, unit, step, decimals } = filamentLimits[key]
      return (
        <Row key={key} label={label}>
          <Num
            {...{ label, min, max, unit, step, decimals }}
            value={f[key] ?? 0}
            onChange={(n) => editFilament({ [key]: n })}
          />
        </Row>
      )
    })
  const cooling: FilamentNumber[] = ['fanOffLayers', 'fullFanLayer', 'minLayerTime']
  const retraction: FilamentNumber[] = ['retraction', 'retractSpeed', 'zHop', 'minTravel']
  const group = (keys: FilamentNumber[], label: string) => {
    const on = keys.some((k) => f[k] !== undefined)
    return (
      <>
        <Row label={label}>
          <Switch
            label={label}
            value={on}
            onChange={(v) => {
              const defaults = { ...expertDefaults(s), retraction: profile.retraction }
              const next: Partial<FilamentSettings> = {}
              for (const k of keys) next[k] = v ? (defaults[k as keyof typeof defaults] as number) : undefined
              editFilament(next)
            }}
          />
        </Row>
        {on && nums(keys)}
      </>
    )
  }

  return (
    <div className="filament-dialog">
      <div className="material-choices">
        {materials.map((m) => (
          <button
            key={m.name}
            aria-pressed={isGeneric(draft) && m.name === draft.material}
            onClick={() => pick({ ...generic(m.name, profile.maxBed, region), color })}
          >
            {m.name}
          </button>
        ))}
      </div>
      <section className="printer-group my-filaments" aria-label="My filaments">
        <div className="printer-manufacturer my-printers">
          <h4>My filaments</h4>
          <button className="secondary" onClick={() => setMode('browse')}>
            <Library />
            Browse Library
          </button>
          <button className="secondary" onClick={() => zplaneFile.current?.click()}>
            <Upload />
            Import JSON
          </button>
        </div>
        {library.length ? (
          <div className="process-list filament-list">
            {library.map((x) => (
              <button key={x.filament.name} aria-pressed={x === savedMatch} onClick={() => pick(x)}>
                <Spool color={x.color ?? color} />
                <span>
                  <strong>{x.filament.name}</strong>
                  <small>
                    {x.material} · {x.nozzleTemp} °C · {x.filament.diameter} mm
                  </small>
                </span>
                {x === savedMatch && <Check className="printer-check" />}
              </button>
            ))}
          </div>
        ) : (
          <p className="printer-empty">
            Save filaments you use here, or pick one from the OrcaSlicer library. They stay in this browser
            and travel inside project files.
          </p>
        )}
        <button className="link orca-import" onClick={() => orcaFile.current?.click()}>
          <FileInput />
          Import OrcaSlicer Filament
        </button>
        <input
          hidden
          type="file"
          ref={zplaneFile}
          accept=".json,application/json"
          aria-label="Import Filament"
          onChange={(e) => {
            const input = e.target.files?.[0]
            e.target.value = ''
            if (input) void importZplane(input)
          }}
        />
        <input
          hidden
          type="file"
          ref={orcaFile}
          accept=".json,application/json"
          aria-label="Import OrcaSlicer Filament File"
          onChange={(e) => {
            const input = e.target.files?.[0]
            e.target.value = ''
            if (input) void importOrca(input)
          }}
        />
      </section>
      {mode && 'remove' in mode ? (
        <div className="printer-confirm">
          <p>
            Delete <strong>{mode.remove}</strong> from this browser? Projects that use it keep their own copy.
          </p>
          <div className="process-footer">
            <button className="secondary" onClick={() => setMode(undefined)}>
              Cancel
            </button>
            <button
              className="primary destructive"
              onClick={() =>
                write(library.filter((x) => x.filament.name !== mode.remove)) && setMode(undefined)
              }
            >
              Delete Filament
            </button>
          </div>
        </div>
      ) : mode ? (
        <form
          className="filament-name"
          onSubmit={(e) => {
            e.preventDefault()
            saveAs(mode.name.trim(), mode.previous)
          }}
        >
          <label>
            Filament name
            <input
              autoFocus
              aria-label="Filament name"
              maxLength={80}
              value={mode.name}
              onChange={(e) => setMode({ ...mode, name: e.target.value })}
            />
          </label>
          {error && (
            <p className="process-error" role="alert">
              {error}
            </p>
          )}
          <div className="process-footer">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMode(undefined)
                setError('')
              }}
            >
              Cancel
            </button>
            <button className="primary" disabled={!mode.name.trim()}>
              {mode.previous ? 'Rename Filament' : 'Save Filament'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="filament-current">
            <Spool color={color} />
            <span>
              <strong>{f.name}</strong>
              <small>
                {savedMatch ? 'Saved in this browser' : isGeneric(draft) ? 'Built in' : 'Not saved'}
                {f.vendor && ' · ' + f.vendor}
              </small>
            </span>
          </div>
          <div className="process-bar manage-process">
            <button
              disabled={!!savedMatch || !!typeError}
              onClick={() => setMode({ name: isGeneric(draft) ? 'My ' + draft.material : f.name })}
            >
              <Save />
              {saved && !savedMatch ? 'Update' : 'Save'}
            </button>
            <button
              disabled={!saved}
              onClick={() => saved && setMode({ name: saved.filament.name, previous: saved.filament.name })}
            >
              <Pencil />
              Rename
            </button>
            <button disabled={!!typeError} onClick={() => download({ ...draft, material: type, color })}>
              <Download />
              Export JSON
            </button>
            <button disabled={!saved} onClick={() => saved && setMode({ remove: saved.filament.name })}>
              <Trash2 />
              Delete
            </button>
          </div>
        </>
      )}
      {notes.length > 0 && (
        <ul className="caution filament-notes">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
      {error && !(mode && 'name' in mode) && (
        <p className="process-error" role="alert">
          {error}
        </p>
      )}
      <h4>Filament color</h4>
      <div className="palette">
        {colors.map((c) => (
          <button
            key={c}
            aria-label={'Choose ' + c}
            className="swatch"
            style={{ background: c }}
            aria-pressed={c === color}
            onClick={() => edit({ color: c })}
          >
            {c === color && <Check />}
          </button>
        ))}
        <label className="custom-color">
          <input
            aria-label="Custom color"
            type="color"
            value={color}
            onChange={(e) => edit({ color: e.target.value })}
          />
        </label>
      </div>
      <Row label="Nozzle temperature" icon={Thermometer}>
        <Num
          label="Nozzle temperature"
          value={draft.nozzleTemp}
          min={150}
          max={profile.maxNozzle}
          unit="°C"
          onChange={(nozzleTemp) => edit({ nozzleTemp })}
        />
      </Row>
      <Row label="Bed temperature" icon={Thermometer}>
        <Num
          label="Bed temperature"
          value={draft.bedTemp}
          max={profile.maxBed}
          unit="°C"
          onChange={(bedTemp) => edit({ bedTemp })}
        />
      </Row>
      <Row label="First layer nozzle" icon={Thermometer}>
        <Num
          label="First layer nozzle"
          value={draft.firstNozzleTemp ?? draft.nozzleTemp}
          min={150}
          max={profile.maxNozzle}
          unit="°C"
          onChange={(t) => edit({ firstNozzleTemp: t === draft.nozzleTemp ? undefined : t })}
        />
      </Row>
      <Row label="First layer bed" icon={Thermometer}>
        <Num
          label="First layer bed"
          value={draft.firstBedTemp ?? draft.bedTemp}
          max={profile.maxBed}
          unit="°C"
          onChange={(t) => edit({ firstBedTemp: t === draft.bedTemp ? undefined : t })}
        />
      </Row>
      <Row label="Fan speed" icon={Fan}>
        <Num label="Fan speed" value={draft.fan} max={100} unit="%" onChange={(fan) => edit({ fan })} />
      </Row>
      <h4>Material</h4>
      <Row label="Material type">
        <input
          className="filament-type"
          aria-label="Material type"
          aria-invalid={!!typeError}
          maxLength={24}
          value={type}
          onChange={(e) => setType(e.target.value)}
        />
      </Row>
      {typeError && (
        <p className="process-error" role="alert">
          {typeError}
        </p>
      )}
      {nums(['diameter', 'density', 'maxFlow', 'flowRatio'])}
      <Row label="Pressure advance">
        <Switch
          label="Pressure advance"
          value={f.pressureAdvance !== undefined}
          onChange={(v) => editFilament({ pressureAdvance: v ? 0.02 : undefined })}
        />
      </Row>
      {f.pressureAdvance !== undefined && nums(['pressureAdvance'])}
      <h4>Cost</h4>
      <Row label="Region" icon={Globe}>
        <Select
          label="Region"
          value={region.name}
          options={regions.map((r) => r.name)}
          onChange={(name) => {
            const next = regionOf(name)
            setCost({ ...cost, region: next.name, electricity: next.electricity })
            edit({ price: filamentPrice(next, type) })
          }}
        />
      </Row>
      <Row label="Cost per kilogram" icon={Coins}>
        <Num
          label="Cost per kilogram"
          value={draft.price}
          unit={region.currency}
          decimals={2}
          step={draft.price >= 100 ? 50 : 0.5}
          max={10000}
          onChange={(price) => edit({ price })}
        />
      </Row>
      <Row label="Electricity per kWh" icon={Zap}>
        <Num
          label="Electricity per kWh"
          value={cost.electricity}
          unit={region.currency}
          decimals={2}
          step={cost.electricity >= 1 ? 0.5 : 0.01}
          max={costLimits.electricity.max}
          onChange={(electricity) => setCost({ ...cost, electricity })}
        />
      </Row>
      <Row label="Printer power" icon={Zap}>
        <Num
          label="Printer power"
          value={cost.watts ?? estimatedWatts({ ...s, bedTemp: draft.bedTemp })}
          unit="W"
          step={5}
          min={costLimits.watts.min}
          max={costLimits.watts.max}
          onChange={(watts) =>
            setCost({
              ...cost,
              watts: watts === estimatedWatts({ ...s, bedTemp: draft.bedTemp }) ? undefined : watts,
            })
          }
        />
      </Row>
      <p className="filament-rule">
        Printer power is the average draw over a print, heating included. Zplane estimates it from the bed
        size and temperature until you change it. A plug-in power meter gives the real figure.
      </p>
      <h4>Overrides</h4>
      {group(cooling, 'Cooling override')}
      {group(retraction, 'Retraction override')}
      <p className="filament-rule">
        Flow ratio multiplies the expert flow ratio. Pressure advance, cooling, retraction speed, Z-hop and
        minimum travel replace the process defaults, but an expert setting you changed still wins. Retraction
        length replaces the printer default. Check your printer and filament limits. Zplane accepts up to{' '}
        {profile.maxNozzle} °C at the nozzle and {profile.maxBed} °C on the bed.
      </p>
      <button
        className="primary"
        disabled={!!typeError}
        onClick={() => {
          const material = materialType(type)
          const embedded = isGeneric({ ...draft, material })
            ? undefined
            : (JSON.parse(JSON.stringify(f)) as FilamentSettings)
          // A filament retraction length shows up as the Retraction field's automatic value.
          const retraction =
            embedded?.retraction !== undefined || s.filament?.retraction !== undefined
              ? undefined
              : s.retraction
          rememberRegion(cost.region)
          done({
            color,
            price: draft.price,
            cost,
            settings: {
              ...s,
              material,
              nozzleTemp: Math.min(draft.nozzleTemp, profile.maxNozzle),
              bedTemp: Math.min(draft.bedTemp, profile.maxBed),
              firstNozzleTemp: draft.firstNozzleTemp && Math.min(draft.firstNozzleTemp, profile.maxNozzle),
              firstBedTemp:
                draft.firstBedTemp === undefined ? undefined : Math.min(draft.firstBedTemp, profile.maxBed),
              fan: draft.fan,
              speed: flexible(material) ? 25 : flexible(s.material) ? 50 : s.speed,
              retraction,
              filament: embedded,
            },
          })
        }}
      >
        Apply Filament
      </button>
    </div>
  )
}

const shown = 80

function FilamentBrowser({
  back,
  choose,
}: {
  back: () => void
  choose: (entry: CatalogEntry, settings: NonNullable<ReturnType<Catalog['settingsFor']>>) => void
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [vendor, setVendor] = useState('All vendors')
  const [type, setType] = useState('All types')
  useEffect(() => {
    let live = true
    loadCatalog().then(
      (c) => live && setCatalog(c),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [])
  const results = useMemo(
    () =>
      catalog
        ? searchCatalog(
            catalog.entries,
            query,
            vendor === 'All vendors' ? '' : vendor,
            type === 'All types' ? '' : type,
          )
        : [],
    [catalog, query, vendor, type],
  )
  return (
    <div className="filament-browser">
      <button className="link back-link" onClick={back}>
        <ArrowLeft />
        Back to Filament
      </button>
      <label className="expert-search">
        <Search />
        <input
          autoFocus
          type="search"
          aria-label="Search filaments"
          placeholder="Search by name, vendor or type"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {catalog && (
        <div className="filament-filters">
          <Select
            label="Vendor"
            value={vendor}
            options={['All vendors', ...catalog.vendors]}
            onChange={setVendor}
          />
          <Select label="Type" value={type} options={['All types', ...catalog.types]} onChange={setType} />
        </div>
      )}
      {failed ? (
        <p className="process-error" role="alert">
          The filament library could not load. Connect to the internet once to download it. After that it also
          works offline.
        </p>
      ) : !catalog ? (
        <p className="expert-empty">Loading the OrcaSlicer filament library…</p>
      ) : (
        <>
          <p className="filament-count">
            {results.length > shown
              ? `Showing ${shown} of ${results.length.toLocaleString()} materials. Refine the search to see more.`
              : `${results.length.toLocaleString()} ${results.length === 1 ? 'material' : 'materials'}`}
          </p>
          <div className="process-list filament-results">
            {results.slice(0, shown).map((e) => (
              <button
                key={e.preset}
                onClick={() => {
                  const settings = catalog.settingsFor(e.preset)
                  if (settings) choose(e, settings)
                }}
              >
                <span>
                  <strong>{e.name}</strong>
                  <small>
                    {[e.type || 'Unknown type', e.vendor, e.variants > 1 && `${e.variants} printer variants`]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
              </button>
            ))}
          </div>
          <p className="filament-rule">
            OrcaSlicer filament presets, folded across printers and nozzles. Choosing one fills the filament
            settings for you to check, edit and save.
          </p>
        </>
      )}
    </div>
  )
}
