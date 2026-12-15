import { useState } from 'react'
import { Check, ChevronDown, Play, RefreshCw, Router, Upload } from 'lucide-react'
import { helpFor } from './connect/help'
import { useDeviceClient, useSavedDevices } from './connect/useDevices'
import {
  DeviceArt,
  SendError,
  StateDot,
  TransferStatus,
  online,
  ready,
  stateText,
  useTransfer,
  type DeviceFocus,
  type PlateJob,
} from './DevicePage'

/** Uploads the active plate from the Export G-Code dialog. The link closes with the dialog. */
export function SendToPrinter({
  job,
  profile,
  open,
  notify,
}: {
  job: PlateJob
  /** The project's printer profile, used to pick the matching printer first. */
  profile?: string
  /** Leaves the dialog for the Device page. */
  open: (focus: DeviceFocus) => void
  notify: (message: string) => void
}) {
  const { devices, error: storeError } = useSavedDevices()
  const [chosen, setChosen] = useState<string>()
  // The toast sits under this modal dialog, so an upload is also confirmed here.
  const [done, setDone] = useState<{ device: string; text: string }>()
  const device =
    devices.find((d) => d.id === chosen) ??
    devices.find((d) => d.profile && d.profile === profile) ??
    devices[0]
  const { client, status, retry } = useDeviceClient(device)
  const { transfer, failure, send, cancel } = useTransfer()
  if (!device)
    return (
      <div className="send-printer">
        {storeError ? (
          <p className="device-error">{storeError}</p>
        ) : (
          <button className="secondary full" onClick={() => open({ add: true })}>
            <Router />
            Add Network Printer
          </button>
        )}
      </div>
    )
  const go = async (print: boolean) => {
    if (!client) return
    setDone(undefined)
    if (!(await send(client, job, print))) return
    const text = print ? `Printing on ${device.name}.` : `Uploaded to ${device.name}.`
    notify(text)
    if (print) open({ id: device.id })
    else setDone({ device: device.id, text })
  }
  const mismatch = device.profile && job.profile && device.profile !== job.profile
  return (
    <div className="send-printer">
      <h4>Send to Printer</h4>
      <div className="send-target">
        <DeviceArt device={device} />
        <span>
          {devices.length > 1 ? (
            <span className="select">
              <span>{device.name}</span>
              <ChevronDown />
              <select
                aria-label="Network printer"
                value={device.id}
                disabled={!!transfer}
                onChange={(e) => setChosen(e.target.value)}
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </span>
          ) : (
            <strong>{device.name}</strong>
          )}
          <small>
            <StateDot status={status} />
            <span>
              {stateText(status)} · {device.host}
            </span>
          </small>
        </span>
      </div>
      {mismatch && (
        <p className="caution">
          This plate was sliced for {job.profile}, not {device.profile}.
        </p>
      )}
      {status?.state === 'offline' ? (
        <>
          <p className="caution">{helpFor(status.reason, device).title}.</p>
          <div className="device-buttons">
            <button className="secondary" onClick={retry}>
              <RefreshCw />
              Try Again
            </button>
            <button className="secondary" onClick={() => open({ id: device.id })}>
              Show Help
            </button>
          </div>
        </>
      ) : transfer ? (
        <TransferStatus transfer={transfer} name={device.name} cancel={cancel} />
      ) : (
        <div className="device-buttons">
          <button className="secondary" disabled={!client || !online(status)} onClick={() => go(false)}>
            <Upload />
            Upload
          </button>
          <button className="secondary" disabled={!client || !ready(status)} onClick={() => go(true)}>
            <Play />
            Upload and Print
          </button>
        </div>
      )}
      {done?.device === device.id && !transfer && (
        <p className="device-ok" role="status">
          <Check />
          {done.text}
        </p>
      )}
      {failure?.device === device.id && <SendError error={failure.error} device={device} />}
    </div>
  )
}
