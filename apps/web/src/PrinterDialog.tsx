import { useEffect, useRef, useState } from 'react'
import { Check, Download, FileCode2, Library, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { printerFor, printerOf, printers, type Printer } from './printers'
import { PrinterArt, BrandLogo } from './PrinterArt'
import { Num, Row, Select } from './controls'
import { MachineEditor, downloadPrinter, type Draft } from './MachineEditor'
import { ConversionNotes, PrinterLibrary, loadCatalog, orcaFileLimit } from './PrinterLibrary'
import type { Conversion } from './engine/vendorPrinters'
import { cleanMachine, sameMachine } from './engine/machine'
import { nozzleBound } from './engine/processSettings'
import {
  loadPrinters,
  parseSavedPrinter,
  printerFileLimit,
  storePrinters,
  type SavedPrinter,
} from './engine/printerLibrary'
import type { MachineSettings, Settings } from './engine/types'
import type { XYZ } from './project'
import './machine.css'
import { fromHere, here, saveHere, storageHelp } from './place'
import { desktop } from './desktop'
import { resolveBase } from './engine/orca/base'
import { baseRequest } from './engine/orca/names'

/** In the desktop app, the OrcaSlicer printer profile a slice with these settings builds on:
 * its name, '' when OrcaSlicer has none for this printer, undefined until that is known. */
function useOrcaProfile(s: Settings, wanted: boolean) {
  const [profile, setProfile] = useState<string>()
  const request = JSON.stringify(baseRequest(s).machine)
  useEffect(() => {
    setProfile(undefined)
    if (!desktop || !wanted) return
    let gone = false
    resolveBase(desktop.orca, s).then(
      (base) => gone || setProfile(base.machine?.name ?? ''),
      () => gone || setProfile(''),
    )
    return () => {
      gone = true
    }
    // The request says everything about `s` that decides the profile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, wanted])
  return profile
}

type Choice = {
  key: string
  printer: Printer
  machine?: MachineSettings
  source: 'built-in' | 'saved' | 'project' | 'library'
}

const userChoice = (p: SavedPrinter, source: Choice['source'], key = 'saved:' + p.name): Choice => ({
  key,
  printer: printerOf({ printer: p.name, machine: p.machine, bed: p.bed })!,
  machine: p.machine,
  source,
})

export function PrinterDialog({
  settings: s,
  done,
}: {
  settings: Settings
  done: (s: Partial<Settings>) => void
}) {
  const [library, setLibrary] = useState<SavedPrinter[]>([])
  const raw = useRef<string | null>(null)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<{ edit: Draft } | { remove: string } | { library: true }>()
  // A printer chosen from the OrcaSlicer library or file, not yet applied or saved.
  const [pending, setPending] = useState<Conversion>()
  // Machine settings picked for a built-in printer during this dialog, by name.
  const [picked, setPicked] = useState<Record<string, MachineSettings | undefined>>({
    [s.printer ?? '']: s.machine,
  })
  const current = printerOf(s)!
  const [key, setKey] = useState(current.user ? 'project' : current.name)
  const [diameter, setNozzle] = useState(s.nozzle),
    [customBed, setCustomBed] = useState(s.bed)
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    try {
      const loaded = loadPrinters(localStorage)
      raw.current = loaded.raw
      setLibrary(loaded.printers)
    } catch {
      setError(`Saved printers are unavailable. ${storageHelp}`)
    }
    // Read once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const saved = (name?: string) => library.find((p) => p.name === name)
  const savedCurrent = saved(s.printer)
  // A user printer from the open project that this browser has not saved in the same form.
  const projectEntry: Choice | undefined =
    current.user &&
    !(savedCurrent?.bed?.every((n, i) => n === s.bed[i]) && sameMachine(savedCurrent.machine, s.machine))
      ? userChoice(
          { format: 'zplane.printer', version: 1, name: s.printer!, bed: s.bed, machine: s.machine! },
          'project',
          'project',
        )
      : undefined
  const choices: Choice[] = [
    ...printers.map((printer) => ({
      key: printer.name,
      printer,
      machine: printer.name in picked ? picked[printer.name] : saved(printer.name)?.machine,
      source: 'built-in' as const,
    })),
    ...(projectEntry ? [projectEntry] : []),
    ...(pending ? [userChoice(pending.entry, 'library', 'pending')] : []),
    ...library.filter((p) => p.bed).map((p) => userChoice(p, 'saved')),
  ]
  const choice =
    choices.find((c) => c.key === key) ??
    choices.find((c) => c.key === (current.user ? 'saved:' + s.printer : current.name)) ??
    choices[0]
  const selected = choice.printer
  const nozzle = selected.nozzles.includes(diameter)
    ? diameter
    : selected.nozzles.includes(0.4)
      ? 0.4
      : selected.nozzles[0]
  const bed = selected.brand || selected.user ? selected.bed : customBed
  const expert = { ...s.expert }
  if (nozzle !== s.nozzle) for (const key of nozzleBound) delete expert[key]
  const clamped = s.nozzleTemp > selected.maxNozzle || s.bedTemp > selected.maxBed
  const custom = choice.machine?.start !== undefined || choice.machine?.end !== undefined
  const profile = useOrcaProfile(
    { ...s, printer: selected.name, nozzle, bed, machine: cleanMachine(choice.machine) },
    selected.output !== '3mf',
  )
  const browserCopy = saved(selected.name)
  const differs =
    choice.source === 'built-in' && browserCopy && !sameMachine(browserCopy.machine, choice.machine)

  function write(next: SavedPrinter[], focus?: string) {
    try {
      raw.current = storePrinters(localStorage, next, raw.current)
      setLibrary(next)
      if (pending && next.some((p) => p.name === pending.entry.name)) setPending(undefined)
      setMode(undefined)
      setError('')
      if (focus) setKey(focus)
      return true
    } catch (e) {
      setError(
        e instanceof DOMException
          ? `Unable to save printers. ${storageHelp}`
          : String(e instanceof Error ? e.message : e),
      )
      return false
    }
  }

  function save(entry: SavedPrinter | undefined, previous?: string, replace = false) {
    const name = entry?.name ?? previous!
    if (entry && name !== previous && saved(name) && !replace) {
      setError('A printer with that name is already saved. Choose another name.')
      return
    }
    const next = library.filter((p) => p.name !== previous && p.name !== name)
    if (entry) next.unshift(entry)
    if (printerFor(name)) {
      if (!write(next)) return
      setPicked({ ...picked, [name]: entry?.machine })
      setKey(name)
    } else write(next, 'saved:' + name)
  }

  async function importFile(input: File) {
    setError('')
    try {
      if (input.size > orcaFileLimit) throw new Error('Choose a printer JSON file under 256 KB.')
      const json = JSON.parse(await input.text())
      // OrcaSlicer presets carry no Zplane format marker.
      if (json && typeof json === 'object' && !Array.isArray(json) && !('format' in json)) {
        setPending((await loadCatalog()).importOrcaPrinter(json))
        setKey('pending')
        return
      }
      if (input.size > printerFileLimit) throw new Error('Choose a printer JSON file under 64 KB.')
      const entry = parseSavedPrinter(json)
      if (saved(entry.name))
        throw new Error(`${entry.name} already has saved settings ${here}. Delete them first to import.`)
      if (write([entry, ...library])) {
        if (entry.bed) setKey('saved:' + entry.name)
        else {
          setPicked({ ...picked, [entry.name]: entry.machine })
          setKey(entry.name)
        }
      }
    } catch (e) {
      setError(
        e instanceof SyntaxError
          ? 'This file contains invalid JSON.'
          : String(e instanceof Error ? e.message : e),
      )
    }
  }

  if (mode && 'library' in mode)
    return (
      <PrinterLibrary
        cancel={() => setMode(undefined)}
        choose={(c) => {
          setPending(c)
          setKey('pending')
          setMode(undefined)
          setError('')
        }}
      />
    )

  if (mode && 'edit' in mode)
    return (
      <MachineEditor
        draft={mode.edit}
        error={error}
        cancel={() => {
          setMode(undefined)
          setError('')
        }}
        save={(entry, previous) => save(entry, previous, mode.edit.project && entry?.name === s.printer)}
      />
    )

  const draftFor = (c: Choice): Draft => ({
    project: c.source === 'project' || c.source === 'library' || undefined,
    previous: c.source === 'saved' ? c.printer.name : undefined,
    name: c.printer.user ? c.printer.name : '',
    builtIn: c.source === 'built-in' ? c.printer : undefined,
    bed: [...(c.printer.brand || c.printer.user ? c.printer.bed : customBed)] as XYZ,
    flavor: c.printer.output === 'klipper' ? 'klipper' : 'marlin',
    nozzles: [...c.printer.nozzles],
    retraction: c.printer.retraction,
    maxNozzle: c.printer.maxNozzle,
    maxBed: c.printer.maxBed,
    retractSpeed: c.machine?.definition?.retractSpeed,
    zHop: c.machine?.definition?.zHop,
    motion: c.machine?.definition?.motion,
    start: c.machine?.start,
    end: c.machine?.end,
    pause: c.machine?.pause,
    filament: c.machine?.filament,
  })

  return (
    <>
      {(['Creality', 'Bambu Lab', undefined] as const).map((brand) => (
        <section key={brand ?? 'custom'} className="printer-group" aria-label={brand ?? 'Custom'}>
          {brand && (
            <div className="printer-manufacturer">
              <BrandLogo brand={brand} />
            </div>
          )}
          <div className="choice-list">
            {choices
              .filter((c) => c.source === 'built-in' && c.printer.brand === brand)
              .map((c) => (
                <PrinterChoice key={c.key} choice={c} active={c === choice} pick={() => setKey(c.key)} />
              ))}
          </div>
        </section>
      ))}
      <section className="printer-group" aria-label="My printers">
        <div className="printer-manufacturer my-printers">
          <h4>My printers</h4>
          <button
            className="secondary"
            onClick={() =>
              setMode({
                edit: {
                  ...draftFor(choice),
                  previous: undefined,
                  project: undefined,
                  builtIn: undefined,
                  name: '',
                },
              })
            }
          >
            <Plus />
            Add Printer
          </button>
          <button className="secondary" onClick={() => file.current?.click()}>
            <Upload />
            Import JSON
          </button>
          <button className="secondary" onClick={() => setMode({ library: true })}>
            <Library />
            Browse Printer Library
          </button>
          <input
            hidden
            type="file"
            ref={file}
            accept=".json,application/json"
            aria-label="Import Printer"
            onChange={(e) => {
              const input = e.target.files?.[0]
              e.target.value = ''
              if (input) void importFile(input)
            }}
          />
        </div>
        {choices.some((c) => c.printer.user) ? (
          <div className="choice-list">
            {choices
              .filter((c) => c.printer.user)
              .map((c) => (
                <PrinterChoice key={c.key} choice={c} active={c === choice} pick={() => setKey(c.key)} />
              ))}
          </div>
        ) : (
          <p className="printer-empty">
            Add a printer with its own build volume, nozzles and start G-code. It is saved {here} and inside
            project files.
          </p>
        )}
      </section>
      {!selected.brand &&
        !selected.user &&
        bed.map((n, i) => (
          <Row key={i} label={['Width (X)', 'Depth (Y)', 'Height (Z)'][i]}>
            <Num
              label={'Bed ' + 'XYZ'[i]}
              unit="mm"
              value={n}
              min={10}
              max={2000}
              onChange={(n) => {
                const a = [...bed] as XYZ
                a[i] = n
                setCustomBed(a)
              }}
            />
          </Row>
        ))}
      <Row label="Nozzle diameter">
        <Select
          label="Nozzle diameter"
          options={selected.nozzles.map((x) => x + ' mm')}
          value={nozzle + ' mm'}
          onChange={(v) => setNozzle(parseFloat(v))}
        />
      </Row>
      {selected.output !== '3mf' && (
        <Row label="Start and end G-code">
          <strong>{custom ? 'Custom' : profile ? 'From OrcaSlicer' : 'Default'}</strong>
        </Row>
      )}
      {selected.user && (
        <div className="process-bar manage-process printer-manage">
          <button onClick={() => setMode({ edit: draftFor(choice) })}>
            <Pencil />
            Edit Printer
          </button>
          <button
            onClick={() =>
              downloadPrinter({
                format: 'zplane.printer',
                version: 1,
                name: selected.name,
                bed: selected.bed,
                machine: cleanMachine(choice.machine)!,
              })
            }
          >
            <Download />
            Export JSON
          </button>
          {choice.source === 'saved' && (
            <button onClick={() => setMode({ remove: selected.name })}>
              <Trash2 />
              Delete
            </button>
          )}
        </div>
      )}
      {!selected.user && selected.output !== '3mf' && (
        <div className="process-bar manage-process printer-manage">
          <button onClick={() => setMode({ edit: draftFor(choice) })}>
            <FileCode2 />
            Edit G-Code
          </button>
          <button
            disabled={!custom}
            onClick={() =>
              downloadPrinter({
                format: 'zplane.printer',
                version: 1,
                name: selected.name,
                machine: cleanMachine(choice.machine)!,
              })
            }
          >
            <Download />
            Export JSON
          </button>
        </div>
      )}
      {differs && (
        <p className="caution">
          {custom ? 'This project uses different G-code from' : 'This project uses the default G-code, not'}{' '}
          the G-code saved for this printer {here}.{' '}
          <button
            className="link"
            onClick={() => setPicked({ ...picked, [selected.name]: browserCopy.machine })}
          >
            Use Saved G-Code
          </button>
        </p>
      )}
      {choice.source === 'library' && pending && (
        <div className="library-pending">
          <p className="caution">
            From OrcaSlicer&apos;s printer library and not validated on hardware. Applying it stores it in
            this project.{' '}
            <button
              className="link"
              onClick={() =>
                save({ ...pending.entry, machine: cleanMachine(pending.entry.machine)! }, undefined, true)
              }
            >
              {saved(selected.name) ? 'Replace Saved Printer' : saveHere}
            </button>
          </p>
          <ConversionNotes conversion={pending} />
        </div>
      )}
      {choice.source === 'project' && (
        <p className="caution">
          This printer is stored in the project and is not saved {here}.{' '}
          <button
            className="link"
            onClick={() =>
              save(
                {
                  format: 'zplane.printer',
                  version: 1,
                  name: selected.name,
                  bed: selected.bed,
                  machine: cleanMachine(choice.machine)!,
                },
                undefined,
                true,
              )
            }
          >
            {saved(selected.name) ? 'Replace Saved Printer' : saveHere}
          </button>
        </p>
      )}
      {mode && 'remove' in mode ? (
        <div className="printer-confirm">
          <p>
            Delete <strong>{mode.remove}</strong> {fromHere}? Projects that use it keep their own copy.
          </p>
          <div className="process-footer">
            <button className="secondary" onClick={() => setMode(undefined)}>
              Cancel
            </button>
            <button
              className="primary destructive"
              onClick={() =>
                write(
                  library.filter((p) => p.name !== mode.remove),
                  current.user ? 'project' : current.name,
                )
              }
            >
              Delete Printer
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="printer-note">
            {selected.output === '3mf'
              ? 'Preview layers here. Export the model as 3MF and slice it in Bambu Studio to print. Print settings stay in Zplane.'
              : desktop
                ? profile === undefined
                  ? 'Looking for this printer in OrcaSlicer…'
                  : profile
                    ? `Slices with OrcaSlicer’s “${profile}” profile${custom ? ' and the start and end G-code set here' : ', its start and end G-code included'}. Check the start sequence and machine limits before printing.`
                    : `OrcaSlicer has no profile for this printer, so ${custom ? 'the start and end G-code set here is' : `Zplane’s own ${selected.output === 'klipper' ? 'Klipper' : 'Marlin'} start and end G-code is`} used. Check the start sequence and machine limits before printing.`
                : selected.user
                  ? `${selected.output === 'klipper' ? 'Klipper' : 'Marlin'} G-code for a single extruder with 1.75 mm filament. Check your start G-code and machine limits before printing.`
                  : selected.output === 'klipper'
                    ? 'For a stock K1 with Klipper. Check that your printer supports the START_PRINT and END_PRINT macros.'
                    : 'Generic Marlin G-code for a single extruder with 1.75 mm filament. Check your machine limits and start sequence before printing.'}
          </p>
          {clamped && (
            <p className="caution">
              This profile will lower the nozzle or bed temperature. Check your filament settings before
              slicing.
            </p>
          )}
          {error && (
            <p className="process-error" role="alert">
              {error}
            </p>
          )}
          <button
            className="primary"
            onClick={() => {
              // Retraction speed and Z-hop of a library printer become expert overrides, like retraction.
              if (selected.name !== s.printer) {
                const next = choice.machine?.definition,
                  previous = s.machine?.definition
                for (const k of ['retractSpeed', 'zHop'] as const) {
                  if (next?.[k] !== undefined) expert[k] = next[k]
                  else if (previous?.[k] !== undefined && expert[k] === previous[k]) delete expert[k]
                }
              }
              done({
                printer: selected.name,
                machine: cleanMachine(choice.machine),
                expert: Object.keys(expert).length ? expert : undefined,
                nozzle,
                bed,
                layerHeight: nozzle === s.nozzle ? s.layerHeight : +(nozzle * 0.5).toFixed(2),
                nozzleTemp: Math.min(s.nozzleTemp, selected.maxNozzle),
                bedTemp: Math.min(s.bedTemp, selected.maxBed),
                firstNozzleTemp: s.firstNozzleTemp && Math.min(s.firstNozzleTemp, selected.maxNozzle),
                firstBedTemp:
                  s.firstBedTemp === undefined ? undefined : Math.min(s.firstBedTemp, selected.maxBed),
                retraction:
                  selected.name === s.printer || (!selected.brand && !selected.user)
                    ? s.retraction
                    : selected.retraction,
              })
            }}
          >
            Apply Printer
          </button>
        </>
      )}
    </>
  )
}

function PrinterChoice({
  choice: { printer: pr, source },
  active,
  pick,
}: {
  choice: Choice
  active: boolean
  pick: () => void
}) {
  const detail = pr.brand || pr.user ? pr.bed.join(' × ') + ' mm' : 'Set your own build volume'
  return (
    <button
      aria-label={
        source === 'project'
          ? pr.name + ' (From Project)'
          : source === 'library'
            ? pr.name + ' (From Library)'
            : pr.name
      }
      aria-description={detail}
      aria-pressed={active}
      onClick={pick}
    >
      <PrinterArt frame={pr.frame} />
      <span>
        <strong>{pr.brand ? pr.name.slice(pr.brand.length + 1) : pr.name}</strong>
        <small>
          {source === 'project'
            ? 'From project · ' + detail
            : source === 'library'
              ? 'From library · ' + detail
              : detail}
        </small>
      </span>
      {active && <Check className="printer-check" />}
    </button>
  )
}
