import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Search, Upload } from 'lucide-react'
import { Row, Select } from './controls'
import type { Conversion, LibraryModel } from './engine/vendorPrinters'

type Catalog = typeof import('./engine/vendorPrinters')
export const orcaFileLimit = 262144
const shown = 60

// The catalog is loaded on first use and stays cached by the service worker.
let catalog: Promise<Catalog> | undefined
export const loadCatalog = () => (catalog ??= import('./engine/vendorPrinters'))

const mm = (n: number) => n.toLocaleString('en-US') + ' mm'
const join = (sizes: number[]) => sizes.join(', ') + ' mm'

/** Where the converted printer came from and what Zplane changed, for the library and Printer views. */
export function ConversionNotes({ conversion: c }: { conversion: Conversion }) {
  const flavor = c.entry.machine.definition?.flavor === 'klipper' ? 'Klipper' : 'Marlin'
  const fallback = (kind: 'start' | 'end') => {
    const { imported, reason = '' } = c[kind]
    if (imported) return
    const why = reason.startsWith('it ') ? ` because ${reason}.` : `. ${reason}`
    const macro = flavor === 'Klipper' && kind === 'start' ? ', which calls the START_PRINT macro' : ''
    return (
      <p className="caution" key={kind}>
        The vendor {kind} sequence was not imported{why} Zplane&apos;s default {flavor} {kind} G-code is used
        instead{macro}. Check it before printing.
      </p>
    )
  }
  return (
    <>
      {fallback('start')}
      {fallback('end')}
      {c.notes.length > 0 && (
        <ul className="library-notes">
          {c.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </>
  )
}

export function PrinterLibrary({ cancel, choose }: { cancel: () => void; choose: (c: Conversion) => void }) {
  const [api, setApi] = useState<Catalog>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<LibraryModel>()
  const [nozzle, setNozzle] = useState(0.4)
  const [imported, setImported] = useState<Conversion>()
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    loadCatalog().then(
      (m) => live && setApi(m),
      () => live && setError('The printer library could not be loaded. Connect once to download it.'),
    )
    return () => {
      live = false
    }
  }, [])

  const all = useMemo(() => api?.libraryModels() ?? [], [api])
  const matches = useMemo(() => (api ? api.searchModels(query, all) : []), [api, query, all])
  const supported = matches.filter((m) => !m.excluded),
    unsupported = matches.filter((m) => m.excluded)
  let conversion: Conversion | undefined = imported,
    problem = ''
  if (!imported && picked && api) {
    try {
      conversion = api.convertModel(picked, nozzle)
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e)
    }
  }

  async function importFile(input: File) {
    setError('')
    try {
      if (input.size > orcaFileLimit) throw new Error('Choose an OrcaSlicer preset under 256 KB.')
      const raw = JSON.parse(await input.text())
      const m = await loadCatalog()
      setImported(m.importOrcaPrinter(raw))
      setPicked(undefined)
    } catch (e) {
      setError(
        e instanceof SyntaxError
          ? 'This file contains invalid JSON.'
          : e instanceof Error
            ? e.message
            : String(e),
      )
    }
  }

  const d = conversion?.entry.machine.definition
  const total = all.filter((m) => !m.excluded).length
  return (
    <div className="printer-library">
      <h3>Printer Library</h3>
      <p className="printer-note">
        {api
          ? `${total} single-extruder printers from OrcaSlicer's profile library. Zplane has not tested them on real printers.`
          : error || 'Loading printer profiles…'}
      </p>
      <label className="library-search">
        <Search />
        <input
          type="search"
          aria-label="Search Printers"
          placeholder="Vendor, model or nozzle"
          value={query}
          disabled={!api}
          onChange={(e) => setQuery(e.target.value.slice(0, 80))}
        />
      </label>
      {api && (
        <div className="library-results" role="list" aria-label="Printer Profiles">
          {supported.slice(0, shown).map((m, i) => (
            <div role="listitem" key={m.id}>
              {(i === 0 || supported[i - 1].vendor !== m.vendor) && <h4>{m.vendor}</h4>}
              <button
                aria-pressed={m === picked && !imported}
                onClick={() => {
                  setPicked(m)
                  setImported(undefined)
                  setNozzle(m.variants.some((v) => v.nozzle === 0.4) ? 0.4 : m.variants[0].nozzle)
                }}
              >
                <span>
                  <strong>{m.name}</strong>
                  <small>
                    {m.bed && m.bed.join(' × ') + ' mm · '}
                    {join(m.variants.map((v) => v.nozzle))}
                  </small>
                </span>
                {m === picked && !imported && <Check className="printer-check" />}
              </button>
            </div>
          ))}
          {supported.length > shown && (
            <p className="printer-empty">
              {supported.length - shown} more. Add a vendor or model name to narrow the list.
            </p>
          )}
          {!supported.length && <p className="printer-empty">No supported printer matches “{query}”.</p>}
          {unsupported.length > 0 && (
            <details className="library-unsupported">
              <summary>
                {unsupported.length} {unsupported.length === 1 ? 'match' : 'matches'} Zplane cannot drive
              </summary>
              <ul>
                {unsupported.slice(0, shown).map((m) => (
                  <li key={m.id}>
                    <strong>{m.name}</strong> {m.excluded}.
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {conversion && d && (
        <section className="library-detail" aria-label="Selected Printer">
          <h4>{conversion.entry.name}</h4>
          {picked && !imported && picked.variants.length > 1 && (
            <Row label="Nozzle profile">
              <Select
                label="Nozzle Profile"
                options={picked.variants.map((v) => v.nozzle + ' mm')}
                value={nozzle + ' mm'}
                onChange={(v) => setNozzle(parseFloat(v))}
              />
            </Row>
          )}
          <Row label="Build volume">
            <strong>{conversion.entry.bed!.join(' × ')} mm</strong>
          </Row>
          <Row label="Nozzle sizes">
            <strong>{join(d.nozzles)}</strong>
          </Row>
          <Row label="G-code flavor">
            <strong>{d.flavor === 'klipper' ? 'Klipper' : 'Marlin'}</strong>
          </Row>
          <Row label="Retraction">
            <strong>
              {mm(d.retraction)}
              {d.retractSpeed !== undefined && ` at ${d.retractSpeed} mm/s`}
            </strong>
          </Row>
          {d.motion?.accelPrint !== undefined && (
            <Row label="Print acceleration">
              <strong>{d.motion.accelPrint.toLocaleString('en-US')} mm/s²</strong>
            </Row>
          )}
          <Row label="Start and end G-code">
            <strong>
              {conversion.start.imported && conversion.end.imported
                ? 'From the profile'
                : conversion.start.imported || conversion.end.imported
                  ? 'Partly from the profile'
                  : 'Zplane default'}
            </strong>
          </Row>
          <ConversionNotes conversion={conversion} />
          <p className="printer-note">
            {imported ? 'Read from your OrcaSlicer preset.' : `From OrcaSlicer's ${picked?.vendor} profile.`}{' '}
            Not validated on hardware. Check the build volume, start G-code and limits before printing.
          </p>
        </section>
      )}
      {(problem || error) && api && (
        <p className="process-error" role="alert">
          {problem || error}
        </p>
      )}
      <input
        hidden
        type="file"
        ref={file}
        accept=".json,application/json"
        aria-label="OrcaSlicer Printer File"
        onChange={(e) => {
          const input = e.target.files?.[0]
          e.target.value = ''
          if (input) void importFile(input)
        }}
      />
      <div className="process-footer expert-footer library-footer">
        <button className="secondary" onClick={cancel}>
          Cancel
        </button>
        <button className="secondary" onClick={() => file.current?.click()}>
          <Upload />
          Import OrcaSlicer Printer
        </button>
        <button className="primary" disabled={!conversion} onClick={() => conversion && choose(conversion)}>
          Use This Printer
        </button>
      </div>
    </div>
  )
}
