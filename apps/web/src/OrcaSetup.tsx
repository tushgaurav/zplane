// The desktop app slices with the OrcaSlicer installed on this computer. This says whether Zplane found it,
// and lets the user look again after installing it or point Zplane at it.
import { useState } from 'react'
import { Dialog } from './controls'
import { desktop } from './desktop'
import { useOrca } from './engine/orca/status'
import './orcaSetup.css'

/** Shown from the app menu, and when a slice fails because OrcaSlicer is missing (`isOrcaMissing`). */
export function OrcaSetup({ close }: { close: () => void }) {
  const orca = useOrca(desktop?.orca)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<unknown> | undefined) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch {
      setError('Zplane could not look for OrcaSlicer. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const status = orca.status
  return (
    <Dialog title="OrcaSlicer" close={close}>
      <div className="orca-setup" aria-busy={busy || !status}>
        {!status ? (
          <p>Looking for OrcaSlicer…</p>
        ) : status.state === 'ready' ? (
          <>
            <p>Zplane slices with OrcaSlicer {status.version}, using its printer and filament profiles.</p>
            <p className="orca-path">{status.path}</p>
          </>
        ) : status.state === 'unusable' ? (
          <>
            <p>{status.problem}</p>
            <p className="orca-path">{status.path}</p>
            <p>Choose another copy of OrcaSlicer, or install it again.</p>
          </>
        ) : (
          <>
            <p>
              The desktop app slices with OrcaSlicer, a free slicer. Zplane did not find it on this computer.
            </p>
            <p>
              Download it from github.com/SoftFever/OrcaSlicer, install it, then check again. If it is
              somewhere else, show Zplane where it is.
            </p>
          </>
        )}
        {error && (
          <p className="orca-error" role="alert">
            {error}
          </p>
        )}
        <div className="orca-footer">
          {orca.ready ? (
            <>
              <button className="secondary" disabled={busy} onClick={() => run(orca.choose)}>
                Choose Another
              </button>
              <button className="primary" onClick={close}>
                Done
              </button>
            </>
          ) : (
            <>
              <button className="secondary" disabled={busy || !status} onClick={() => run(orca.check)}>
                Check Again
              </button>
              <button className="primary" disabled={busy || !status} onClick={() => run(orca.choose)}>
                Choose OrcaSlicer
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
