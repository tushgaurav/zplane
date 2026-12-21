import { useState } from 'react'
import { FileCode2 } from 'lucide-react'
import { sameMachine } from './engine/machine'
import { loadPrinters, type SavedPrinter } from './engine/printerLibrary'
import type { Settings } from './engine/types'
import { here } from './place'

export const usesCustomGcode = (s: Settings) => s.machine?.start !== undefined || s.machine?.end !== undefined

function savedCopy(name?: string): SavedPrinter | undefined | null {
  try {
    return loadPrinters(localStorage).printers.find((p) => p.name === name)
  } catch {
    return null
  }
}

/** Says where custom start and end G-code came from before it is downloaded. */
export function MachineExportNote({ settings: s }: { settings: Settings }) {
  const [saved] = useState(() => savedCopy(s.printer))
  const [open, setOpen] = useState(false)
  const custom = usesCustomGcode(s)
  const gcode = (m?: Settings['machine']) => ({ start: m?.start, end: m?.end })
  const fromBrowser = saved && sameMachine(gcode(saved.machine), gcode(s.machine))
  if (!custom)
    return saved && usesCustomGcode({ ...s, machine: saved.machine }) ? (
      <p className="caution">
        This project uses the default start and end G-code, not the G-code saved for this printer {here}.
        Choose it in Printer to use it.
      </p>
    ) : null
  const parts = [s.machine?.start !== undefined && 'start', s.machine?.end !== undefined && 'end'].filter(
    Boolean,
  )
  return (
    <div className="gcode-source">
      <p>
        This file uses custom {parts.join(' and ')} G-code{' '}
        {fromBrowser
          ? `from the printer saved ${here}`
          : `from this project’s printer, which is not saved ${here}`}
        .{s.machine?.start !== undefined && ' Zplane adds G90, M83 and G92 E0 after the start block.'} Check
        homing, heating and any purge line before printing.
      </p>
      {!fromBrowser && <p className="caution">If you did not write this G-code, read it before printing.</p>}
      <button className="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        <FileCode2 />
        {open ? 'Hide Custom G-Code' : 'View Custom G-Code'}
      </button>
      {open && (
        <div className="gcode-view">
          {s.machine?.start !== undefined && (
            <>
              <h4>Start G-code</h4>
              <pre tabIndex={0}>{s.machine.start || '(empty)'}</pre>
            </>
          )}
          {s.machine?.end !== undefined && (
            <>
              <h4>End G-code</h4>
              <pre tabIndex={0}>{s.machine.end || '(empty)'}</pre>
            </>
          )}
        </div>
      )}
    </div>
  )
}
