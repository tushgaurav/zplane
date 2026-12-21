import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { Num, Row, Select } from './controls'
import {
  cleanMachine,
  defaultGcode,
  definitionLimits,
  gcodeText,
  motionLimits,
  nameLimit,
  nozzleChoices,
  placeholders,
  renderGcode,
  startWarnings,
} from './engine/machine'
import { parseSavedPrinter, type SavedPrinter } from './engine/printerLibrary'
import type { MachineDefinition } from './engine/types'
import type { Printer } from './printers'
import type { XYZ } from './project'

export type Draft = MachineDefinition & {
  /** Name of the saved entry this edit replaces. */
  previous?: string
  /** Editing the printer embedded in the open project, which may replace a saved one of the same name. */
  project?: boolean
  /** Set when only the G-code of a built-in printer is edited. */
  builtIn?: Printer
  name: string
  bed: XYZ
  start?: string
  end?: string
  /** Layer action commands, kept as they are. */
  pause?: string
  filament?: string
}

export function downloadPrinter(entry: SavedPrinter) {
  const blob = new Blob([JSON.stringify(entry, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = entry.name.replace(/[\\/:*?"<>|]/g, '-') + '.zplane-printer.json'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function problems(text: string, label: string) {
  try {
    gcodeText(text, label)
  } catch (e) {
    return [(e as Error).message]
  }
  return renderGcode(text).errors.map((e) => `${label} ${e.replace(/^Line/, 'line')}.`)
}

export function MachineEditor({
  draft,
  error,
  cancel,
  save,
}: {
  draft: Draft
  error: string
  cancel: () => void
  save: (entry: SavedPrinter | undefined, previous?: string) => void
}) {
  const [d, setDraft] = useState(draft)
  const [problem, setProblem] = useState('')
  const set = (patch: Partial<Draft>) => {
    setDraft({ ...d, ...patch })
    setProblem('')
  }
  const defaults = defaultGcode[d.flavor]
  const start = d.start ?? defaults.start,
    end = d.end ?? defaults.end
  const issues = { start: problems(start, 'Start G-code'), end: problems(end, 'End G-code') }
  const warnings = startWarnings(start)
  const { builtIn } = d

  function submit() {
    try {
      const machine = cleanMachine({
        definition: builtIn
          ? undefined
          : {
              flavor: d.flavor,
              nozzles: [...d.nozzles].sort((a, b) => a - b),
              retraction: d.retraction,
              maxNozzle: d.maxNozzle,
              maxBed: d.maxBed,
              ...(d.retractSpeed !== undefined && { retractSpeed: d.retractSpeed }),
              ...(d.zHop !== undefined && { zHop: d.zHop }),
              ...(d.motion && Object.keys(d.motion).length > 0 && { motion: d.motion }),
            },
        start: d.start,
        end: d.end,
        pause: d.pause,
        filament: d.filament,
      })
      if (builtIn) {
        save(
          machine && parseSavedPrinter({ format: 'zplane.printer', version: 1, name: builtIn.name, machine }),
          builtIn.name,
        )
      } else {
        const entry = parseSavedPrinter({
          format: 'zplane.printer',
          version: 1,
          name: d.name,
          bed: d.bed,
          machine,
        })
        save(entry, d.previous)
      }
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Could not save this printer.')
    }
  }

  const block = (key: 'start' | 'end', label: string, text: string) => (
    <div className="gcode-block">
      <div className="spread">
        <label htmlFor={'gcode-' + key}>{label}</label>
        <button
          className="reset-process"
          disabled={d[key] === undefined}
          onClick={() => set({ [key]: undefined })}
        >
          <RotateCcw />
          Reset to Default
        </button>
      </div>
      <textarea
        id={'gcode-' + key}
        aria-label={label}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={key === 'start' ? 11 : 7}
        value={text}
        onChange={(e) => {
          const value = e.target.value.replace(/\r\n?/g, '\n')
          set({ [key]: value === defaults[key] ? undefined : value })
        }}
      />
      {issues[key].length > 0 && (
        <ul className="gcode-issues" role="alert">
          {issues[key].slice(0, 5).map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
          {issues[key].length > 5 && <li>{issues[key].length - 5} more problems</li>}
        </ul>
      )}
      {key === 'start' &&
        warnings.map((w) => (
          <p key={w} className="caution">
            {w}
          </p>
        ))}
    </div>
  )

  return (
    <div className="machine-editor">
      <h3>{builtIn ? builtIn.name : d.previous || d.project ? 'Edit Printer' : 'Add Printer'}</h3>
      {!builtIn && (
        <>
          <label className="machine-name">
            Printer name
            <input
              required
              maxLength={nameLimit}
              value={d.name}
              placeholder="e.g. Workshop Ender"
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          {d.bed.map((n, i) => (
            <Row key={i} label={['Width (X)', 'Depth (Y)', 'Height (Z)'][i]}>
              <Num
                label={'Printer bed ' + 'XYZ'[i]}
                unit="mm"
                value={n}
                min={10}
                max={2000}
                onChange={(n) => set({ bed: d.bed.map((v, k) => (k === i ? n : v)) as XYZ })}
              />
            </Row>
          ))}
          <Row label="G-code flavor">
            <Select
              label="G-code flavor"
              value={d.flavor === 'klipper' ? 'Klipper' : 'Marlin'}
              options={['Marlin', 'Klipper']}
              onChange={(v) => set({ flavor: v === 'Klipper' ? 'klipper' : 'marlin' })}
            />
          </Row>
          <div className="nozzle-sizes" role="group" aria-label="Nozzle sizes">
            <span>Nozzle sizes</span>
            <div>
              {[...new Set([...nozzleChoices, ...d.nozzles])]
                .sort((a, b) => a - b)
                .map((n) => {
                  const on = d.nozzles.includes(n)
                  return (
                    <button
                      key={n}
                      aria-pressed={on}
                      disabled={on && d.nozzles.length === 1}
                      onClick={() =>
                        set({ nozzles: on ? d.nozzles.filter((x) => x !== n) : [...d.nozzles, n] })
                      }
                    >
                      {n} mm
                    </button>
                  )
                })}
            </div>
          </div>
          <Row label="Default retraction">
            <Num
              label="Default retraction"
              unit="mm"
              step={0.1}
              decimals={1}
              min={definitionLimits.retraction.min}
              max={definitionLimits.retraction.max}
              value={d.retraction}
              onChange={(retraction) => set({ retraction })}
            />
          </Row>
          <Row label="Maximum nozzle temperature">
            <Num
              label="Maximum nozzle temperature"
              unit="°C"
              min={definitionLimits.maxNozzle.min}
              max={definitionLimits.maxNozzle.max}
              value={d.maxNozzle}
              onChange={(maxNozzle) => set({ maxNozzle })}
            />
          </Row>
          <Row label="Maximum bed temperature">
            <Num
              label="Maximum bed temperature"
              unit="°C"
              min={definitionLimits.maxBed.min}
              max={definitionLimits.maxBed.max}
              value={d.maxBed}
              onChange={(maxBed) => set({ maxBed })}
            />
          </Row>
          {(
            [
              ['accelPrint', 1500, 'mm/s²'],
              ['accelTravel', 1500, 'mm/s²'],
              ['speedXY', 500, 'mm/s'],
              ['speedZ', 5, 'mm/s'],
            ] as const
          ).map(([key, fallback, unit]) => (
            <Row key={key} label={motionLimits[key].label}>
              <Num
                label={motionLimits[key].label}
                unit={unit}
                min={motionLimits[key].min}
                max={motionLimits[key].max}
                step={key === 'speedZ' ? 0.5 : key === 'speedXY' ? 10 : 100}
                decimals={key === 'speedZ' ? 1 : 0}
                value={d.motion?.[key] ?? fallback}
                onChange={(n) => set({ motion: { ...d.motion, [key]: n } })}
              />
            </Row>
          ))}
        </>
      )}
      {block('start', 'Start G-code', start)}
      {block('end', 'End G-code', end)}
      <p>
        Zplane writes G90, M83 and G92 E0 after custom start G-code, so the print always uses absolute
        positions and relative extrusion. G-code is only written to the exported file. Nothing is run in the
        browser.
      </p>
      <details className="placeholders">
        <summary>Placeholder Reference</summary>
        <p>
          Write <code>{'{name}'}</code> or <code>[name]</code>. OrcaSlicer and PrusaSlicer spellings work too,
          with an optional <code>[0]</code> index. Conditions and arithmetic are not supported.
        </p>
        <dl>
          {placeholders.map((p) => (
            <div key={p.name}>
              <dt>
                <code>{`{${p.name}}`}</code>
              </dt>
              <dd>
                {p.help}
                {p.aliases.length > 0 && <small>Also {p.aliases.join(', ')}</small>}
              </dd>
            </div>
          ))}
        </dl>
      </details>
      {d.project && (
        <p className="caution">
          Saving stores this printer in this browser and replaces any saved printer with the same name.
        </p>
      )}
      {(problem || error) && (
        <p className="process-error" role="alert">
          {problem || error}
        </p>
      )}
      <div className="process-footer expert-footer">
        <button className="secondary" onClick={cancel}>
          Cancel
        </button>
        <button
          className="primary"
          onClick={submit}
          disabled={issues.start.length + issues.end.length > 0 || (!builtIn && !d.name.trim())}
        >
          {builtIn ? 'Save G-Code' : 'Save Printer'}
        </button>
      </div>
    </div>
  )
}
