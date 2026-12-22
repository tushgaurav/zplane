import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, ChevronRight, Library, Search, UserRound } from 'lucide-react'
import type { OrcaChoices, OrcaPreset } from '@zplane/bridge'
import { Select } from './controls'
import { desktop } from './desktop'
import { baseRequest } from './engine/orca/names'
import type { OrcaImport, OrcaSource } from './engine/orcaProcess'
import { orcaLibrary, type OrcaLibrary } from './engine/orcaLibrary'
import type { Settings } from './engine'

export { mapOrcaProcess, readOrcaFile } from './engine/orcaProcess'
export { orcaLibrary } from './engine/orcaLibrary'

export function OrcaReport({
  report: r,
  sources,
  index,
  pick,
  installed = false,
}: {
  report: OrcaImport
  sources: OrcaSource[]
  index: number
  pick: (i: number) => void
  /** The preset comes from the OrcaSlicer the desktop app slices with, which then applies the
   * settings Zplane has no equivalent for. */
  installed?: boolean
}) {
  const inherited = r.inherited.reduce((n, g) => n + g.keys.length, 0)
  const approximated = r.changed.filter((c) => c.note)
  return (
    <div className="orca-report">
      {sources.length > 1 && (
        <div className="row">
          <span>Preset in file</span>
          <Select
            label="Preset in file"
            value={sources[index].name}
            options={sources.map((s) => s.name)}
            onChange={(v) => pick(sources.findIndex((s) => s.name === v))}
          />
        </div>
      )}
      <p className="orca-source">
        {r.nozzle} mm nozzle
        {r.parent && (
          <>
            {' · '}inherits <strong>{r.parent}</strong>
          </>
        )}
      </p>
      {r.missingParent && (
        <p className="caution" role="status">
          This preset inherits “{r.missingParent}”, which is not in the bundled library. Settings it would
          supply keep your current values, so check them before printing.
        </p>
      )}
      <details open>
        <summary>
          Changes <span className="expert-count">{r.changed.length}</span>
        </summary>
        {r.changed.length ? (
          <ul className="orca-changes">
            {r.changed.map((c) => (
              <li key={c.key + c.label} className={c.note ? 'approximate' : ''}>
                <span>
                  {c.label}
                  <small>
                    {c.key}
                    {c.implied && ' · OrcaSlicer default'}
                  </small>
                </span>
                <span className="orca-values">
                  {c.from}
                  <ArrowRight aria-label="to" />
                  <strong>{c.to}</strong>
                </span>
                {c.note && <small className="orca-note">{c.note}</small>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="orca-empty">This preset matches your current settings.</p>
        )}
      </details>
      {r.clamped.length > 0 && (
        <details open>
          <summary>
            Limited to Zplane’s range <span className="expert-count">{r.clamped.length}</span>
          </summary>
          <ul className="orca-changes">
            {r.clamped.map((c) => (
              <li key={c.key}>
                <span>
                  {c.label}
                  <small>{c.key}</small>
                </span>
                <span className="orca-values">
                  {c.value}
                  <ArrowRight aria-label="to" />
                  <strong>{c.to}</strong>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {r.unreadable.length > 0 && (
        <details open>
          <summary>
            Unreadable values <span className="expert-count">{r.unreadable.length}</span>
          </summary>
          <p className="orca-empty">
            These values are not valid for OrcaSlicer’s own options, so they were left unchanged:{' '}
            <code>{r.unreadable.join(', ')}</code>
          </p>
        </details>
      )}
      {(r.ignored.length > 0 || inherited > 0) && (
        <details open={r.ignored.length > 0}>
          <summary>
            {installed ? 'Kept as OrcaSlicer has them' : 'Not available in Zplane'}{' '}
            <span className="expert-count">
              {r.ignored.reduce((n, g) => n + g.keys.length, 0) + inherited}
            </span>
          </summary>
          <p className="orca-empty">
            {installed
              ? 'Zplane has no setting for these. OrcaSlicer slices with the preset’s own values for them.'
              : 'These settings have no Zplane equivalent and are ignored. The kernel’s defaults apply instead.'}
          </p>
          {r.ignored.map((g) => (
            <p key={g.group} className="orca-group">
              <strong>{g.group}</strong>
              <code>{g.keys.join(', ')}</code>
            </p>
          ))}
          {inherited > 0 && (
            <details className="orca-inherited">
              <summary>
                {inherited} from {r.parent ? 'the parent preset' : 'the preset'}
              </summary>
              {r.inherited.map((g) => (
                <p key={g.group} className="orca-group">
                  <strong>{g.group}</strong>
                  <code>{g.keys.join(', ')}</code>
                </p>
              ))}
            </details>
          )}
        </details>
      )}
      {r.unchanged.length > 0 && (
        <details>
          <summary>
            Already matching <span className="expert-count">{r.unchanged.length}</span>
          </summary>
          <p className="orca-group">
            <code>{r.unchanged.map((c) => `${c.label} ${c.to}`).join(' · ')}</code>
          </p>
        </details>
      )}
      {approximated.length > 0 && (
        <p className="orca-empty">
          {approximated.length === 1 ? 'One setting is' : approximated.length + ' settings are'} approximated.
          Compare a test print before relying on this preset.
        </p>
      )}
    </div>
  )
}

/** The process presets of the OrcaSlicer installed on this computer that go with the project's printer,
 * the user's own first. Only the desktop app has them. */
export function InstalledPresets({
  settings: s,
  choose,
}: {
  settings: Settings
  choose: (preset: OrcaPreset) => void
}) {
  const [choices, setChoices] = useState<OrcaChoices>()
  const [error, setError] = useState('')
  const [opening, setOpening] = useState('')
  const machine = useMemo(() => baseRequest(s).machine, [s.printer, s.nozzle, s.machine])
  useEffect(() => {
    let current = true
    setChoices(undefined)
    desktop?.orca.choices(machine).then(
      (found) => current && setChoices(found),
      () => current && setError('The presets of the installed OrcaSlicer could not be read.'),
    )
    return () => {
      current = false
    }
  }, [machine])
  if (!desktop) return null
  async function open(name: string, layerHeight: number) {
    setOpening(name)
    setError('')
    try {
      const base = await desktop!.orca.resolveBase({ machine, layerHeight, process: name, filament: [] })
      if (base.process?.name !== name) throw new Error(base.problem ?? 'This preset could not be read.')
      choose(base.process)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This preset could not be read.')
    } finally {
      setOpening('')
    }
  }
  return (
    <div className="orca-installed">
      <h3>OrcaSlicer on This Computer</h3>
      {error ? (
        <p className="process-error" role="alert">
          {error}
        </p>
      ) : !choices ? (
        <p className="orca-empty">Reading the presets of the installed OrcaSlicer…</p>
      ) : choices.problem ? (
        <p className="orca-empty">{choices.problem}</p>
      ) : !choices.machine ? (
        <p className="orca-empty">The installed OrcaSlicer has no profile for this printer.</p>
      ) : !choices.process.length ? (
        <p className="orca-empty">The installed OrcaSlicer has no process presets for this printer.</p>
      ) : (
        <div className="process-list orca-list" role="list" aria-label="Installed OrcaSlicer process presets">
          {choices.process.map((p) => (
            <button
              key={p.source + p.name}
              role="listitem"
              disabled={!!opening}
              aria-busy={opening === p.name}
              onClick={() => void open(p.name, p.layerHeight)}
            >
              {p.source === 'user' ? <UserRound /> : <Library />}
              <span>
                <strong title={p.name}>{p.name}</strong>
                <small>
                  {p.source === 'user' ? 'Your preset' : choices.machine?.name} · {p.layerHeight} mm layers
                </small>
              </span>
              <ChevronRight />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const shown = 60

export function OrcaBrowser({ settings: s, choose }: { settings: Settings; choose: (name: string) => void }) {
  const [library, setLibrary] = useState<OrcaLibrary>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'printer' | 'all'>('printer')
  useEffect(() => {
    orcaLibrary().then(setLibrary, () =>
      setError('The process library could not be loaded. Connect to the internet once and try again.'),
    )
  }, [])
  const profiles = useMemo(() => library?.profilesFor(s.printer, s.nozzle), [library, s.printer, s.nozzle])
  const matches = useMemo(() => {
    if (!library) return []
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const mine = scope === 'printer' && profiles?.size ? profiles : undefined
    return library.presets.filter(
      (p) =>
        // Abstract parents only exist to be inherited from.
        !/^fdm_process|_common$/i.test(p.name) &&
        p.nozzles.includes(s.nozzle) &&
        (!mine || p.printers.some((name) => mine.has(name))) &&
        words.every((w) => (p.name + ' ' + p.printers.join(' ')).toLowerCase().includes(w)),
    )
  }, [library, query, scope, profiles, s.nozzle])
  if (error)
    return (
      <p className="process-error" role="alert">
        {error}
      </p>
    )
  if (!library) return <p className="orca-empty">Loading the OrcaSlicer process library…</p>
  return (
    <div className="orca-browser">
      <label className="expert-search">
        <Search />
        <input
          type="search"
          autoFocus
          aria-label="Search process presets"
          placeholder="Search by name, printer or vendor"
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
      <div className="row">
        <span>Show</span>
        <Select
          label="Show presets for"
          value={scope === 'printer' && profiles?.size ? 'This printer' : `All ${s.nozzle} mm presets`}
          options={[...(profiles?.size ? ['This printer'] : []), `All ${s.nozzle} mm presets`]}
          onChange={(v) => setScope(v === 'This printer' ? 'printer' : 'all')}
        />
      </div>
      {!profiles?.size && (
        <p className="orca-empty">
          The library has no profile for this printer, so presets for every {s.nozzle} mm nozzle are shown.
        </p>
      )}
      <div className="process-list orca-list" role="list" aria-label="OrcaSlicer process presets">
        {matches.slice(0, shown).map((p) => (
          <button key={p.name} role="listitem" onClick={() => choose(p.name)}>
            <Library />
            <span>
              <strong title={p.name}>{p.name}</strong>
              <small title={p.printers.join(', ')}>
                {p.printers[0]}
                {p.printers.length > 1 && ` and ${p.printers.length - 1} more`}
              </small>
            </span>
            <ChevronRight />
          </button>
        ))}
      </div>
      <p className="orca-empty">
        {!matches.length
          ? `No presets match “${query.trim()}”${scope === 'printer' && profiles?.size ? ' for this printer. Show all presets to search every printer' : ''}.`
          : matches.length > shown
            ? `Showing ${shown} of ${matches.length}. Refine the search to see more.`
            : `${matches.length} preset${matches.length === 1 ? '' : 's'}.`}{' '}
        Presets come from OrcaSlicer’s vendor profiles.
      </p>
    </div>
  )
}
