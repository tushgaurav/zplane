import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Box,
  Check,
  CircleStop,
  Clock3,
  Ellipsis,
  Eraser,
  ExternalLink,
  FileCode2,
  Heater,
  KeyRound,
  Layers,
  LoaderCircle,
  Pause,
  Pencil,
  Play,
  Plus,
  Printer,
  RefreshCw,
  Router,
  ShieldAlert,
  Thermometer,
  Trash2,
  TriangleAlert,
  Upload,
  WifiOff,
  type LucideIcon,
} from 'lucide-react'
import { Dialog, IconButton, MenuItem, Select } from './controls'
import {
  ConnectError,
  deviceKinds,
  type ConnectReason,
  type Device,
  type DeviceClient,
  type DeviceKind,
  type DeviceState,
  type DeviceStatus,
  type RemoteFile,
} from './connect'
import { crealityBed } from './connect/creality'
import { helpFor } from './connect/help'
import { requestOctoPrintKey } from './connect/octoprint'
import { maxDevices, parseAddress, urlHost } from './connect/store'
import { testConnection, useDeviceClients, useSavedDevices, type Link } from './connect/useDevices'
import { printerFor, printers } from './printers'
import { PrinterArt } from './PrinterArt'
import { duration, fmt, partId } from './project'
import './device.css'

/** The active plate's G-code, ready to send. */
export type PlateJob = {
  /** File name on the printer, with the .gcode extension. */
  name: string
  /** Bytes before thumbnails are added. */
  size: number
  /** Zplane printer profile the plate was sliced with. */
  profile?: string
  /** Build volume the plate was sliced for, in mm. */
  bed?: readonly number[]
  /** Builds the final file with layer actions and thumbnails. */
  file: () => Promise<Blob>
}
/** Reasons to look twice before sending a plate to this printer. */
export function sendWarnings(device: Device, status: DeviceStatus | undefined, job: PlateJob) {
  const warnings: string[] = []
  if (device.profile && job.profile && device.profile !== job.profile)
    warnings.push(`This plate was sliced for ${job.profile}, not ${device.profile}.`)
  // A K1 says which model it is, so a plate sliced for a bigger machine can be caught.
  const model = status?.model ?? device.model
  const bed = device.kind === 'creality' ? crealityBed(model) : undefined
  if (bed && job.bed && job.bed.some((n, i) => n > bed[i] + 0.5))
    warnings.push(
      `This plate was sliced for a ${job.bed.slice(0, 2).join(' × ')} mm bed, larger than the ${model}’s ${bed[0]} × ${bed[1]} mm.`,
    )
  return warnings
}

/** What the Device page shows when it opens. */
export type DeviceFocus = { id?: string; add?: boolean }

const labels: Record<DeviceState, string> = {
  connecting: 'Connecting…',
  idle: 'Idle',
  printing: 'Printing',
  paused: 'Paused',
  finished: 'Finished',
  cancelled: 'Cancelled',
  error: 'Error',
  busy: 'Busy',
  offline: 'Offline',
}
const kinds = Object.keys(deviceKinds) as DeviceKind[]
/** States in which a printer accepts a new print. */
export const ready = (s?: DeviceStatus) =>
  s?.state === 'idle' ||
  s?.state === 'finished' ||
  s?.state === 'cancelled' ||
  (s?.state === 'error' && !!s.failed)
/** The printer answered and can take an upload. */
export const online = (s?: DeviceStatus) => !!s && s.state !== 'connecting' && s.state !== 'offline'
const active = (s?: DeviceStatus) => s?.state === 'printing' || s?.state === 'paused'
const percent = (n = 0) => Math.round(Math.min(1, Math.max(0, n)) * 100)
export function stateText(s?: DeviceStatus) {
  const state = s?.state ?? 'connecting'
  return (
    (s?.failed && state === 'error' ? 'Failed' : labels[state]) +
    (active(s) && s?.progress !== undefined ? ' ' + percent(s.progress) + '%' : '')
  )
}
export const address = (d: Pick<Device, 'host' | 'port'>) => urlHost(d.host) + (d.port ? ':' + d.port : '')
export const bytes = (n: number) =>
  n >= 1e6 ? fmt(n / 1e6) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B'
const errorText = (e: unknown) =>
  e instanceof Error && e.message ? e.message : 'The printer did not respond.'
// Reasons the user can act on get the full explanation rather than the bare error.
const explained = (e: unknown): e is ConnectError =>
  e instanceof ConnectError && e.reason !== 'protocol' && e.reason !== 'busy'

export function StateDot({ status }: { status?: DeviceStatus }) {
  return <i className={'state-dot is-' + (status?.state ?? 'connecting')} aria-hidden />
}

export function DeviceArt({ device }: { device: Device }) {
  const frame = printerFor(device.profile)?.frame
  return frame && frame !== 'custom' ? (
    <PrinterArt frame={frame} />
  ) : (
    <span className="device-glyph">
      <Printer />
    </span>
  )
}

const helpIcons: Partial<Record<ConnectReason, LucideIcon>> = {
  'mixed-content': ShieldAlert,
  blocked: ShieldAlert,
  cors: ShieldAlert,
  refused: ShieldAlert,
  busy: Clock3,
  protocol: TriangleAlert,
}

/** Why a printer can't be reached and what to try, from `helpFor`. */
export function ConnectionHelp({
  device,
  reason,
  message,
  retry,
  compact,
}: {
  device: Device
  reason?: ConnectReason
  message?: string
  retry?: () => void
  compact?: boolean
}) {
  const help = helpFor(reason, device)
  const Icon = (reason && helpIcons[reason]) || WifiOff
  return (
    <div className={'connection-help' + (compact ? ' compact' : '')} role="alert">
      <div className="connection-title">
        <Icon />
        <h3>{help.title}</h3>
      </div>
      {message && <p className="connection-message">{message}</p>}
      <ol>
        {help.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {retry && (
        <button className="secondary" onClick={retry}>
          <RefreshCw />
          Try Again
        </button>
      )}
    </div>
  )
}

type Transfer = {
  device: string
  print: boolean
  phase: 'preparing' | 'uploading' | 'starting'
  progress?: number
}

/** One upload at a time, canceled when the caller unmounts so no request outlives its page. */
export function useTransfer() {
  const [transfer, setTransfer] = useState<Transfer>()
  const [failure, setFailure] = useState<{ device: string; error: unknown }>()
  const current = useRef<AbortController>(undefined)
  useEffect(() => () => current.current?.abort(), [])
  const cancel = useCallback(() => {
    current.current?.abort()
    current.current = undefined
    setTransfer(undefined)
  }, [])
  /** Uploads the plate and optionally starts it. Resolves true once the printer has the file. */
  const send = useCallback(async (client: DeviceClient, job: PlateJob, print: boolean) => {
    if (current.current) return false
    const abort = new AbortController()
    current.current = abort
    const device = client.device.id
    const update = (patch: Partial<Transfer>) => {
      if (current.current === abort) setTransfer((t) => t && { ...t, ...patch })
    }
    setTransfer({ device, print, phase: 'preparing' })
    setFailure(undefined)
    try {
      const file = await job.file()
      abort.signal.throwIfAborted()
      update({ phase: 'uploading' })
      const stored = await client.upload(file, job.name, {
        signal: abort.signal,
        onProgress: (progress) => update({ progress }),
      })
      // A driver may finish an upload it could not stop. Never start a print the user canceled.
      abort.signal.throwIfAborted()
      if (print) {
        update({ phase: 'starting', progress: undefined })
        await client.print(stored)
      }
      return true
    } catch (error) {
      if (!abort.signal.aborted) setFailure({ device, error })
      return false
    } finally {
      if (current.current === abort) {
        current.current = undefined
        setTransfer(undefined)
      }
    }
  }, [])
  return { transfer, failure, send, cancel }
}

export function TransferStatus({
  transfer,
  name,
  cancel,
}: {
  transfer: Transfer
  name: string
  cancel: () => void
}) {
  const known = transfer.phase === 'uploading' && transfer.progress !== undefined
  return (
    <div className="device-transfer" role="status">
      <div className="transfer-line">
        <LoaderCircle className="spin" />
        <span>
          {transfer.phase === 'preparing'
            ? 'Preparing file…'
            : transfer.phase === 'starting'
              ? 'Starting print…'
              : `Uploading to ${name}…`}
        </span>
        {known && <strong>{percent(transfer.progress)}%</strong>}
      </div>
      {known && (
        <div className="bar">
          <i style={{ width: percent(transfer.progress) + '%' }} />
        </div>
      )}
      {transfer.phase !== 'starting' && (
        <button className="secondary" onClick={cancel}>
          Cancel Upload
        </button>
      )}
    </div>
  )
}

export function SendError({ error, device }: { error: unknown; device: Device }) {
  return explained(error) ? (
    <ConnectionHelp compact device={device} reason={error.reason} message={error.message} />
  ) : (
    <p className="device-error" role="alert">
      {errorText(error)}
    </p>
  )
}

function Confirm({
  title,
  action,
  keep = 'Cancel',
  run,
  close,
  children,
}: {
  title: string
  action: string
  keep?: string
  run: () => void
  close: () => void
  children: ReactNode
}) {
  return (
    <Dialog title={title} close={close}>
      <p className="device-confirm">{children}</p>
      <div className="device-dialog-actions">
        <button className="secondary" onClick={close}>
          {keep}
        </button>
        <button className="primary destructive" onClick={run}>
          {action}
        </button>
      </div>
    </Dialog>
  )
}

export function DevicePage({
  focus,
  job,
  profile,
  output,
  slice,
  notify,
}: {
  focus: DeviceFocus
  /** The active plate's G-code, absent until the plate is sliced. */
  job?: PlateJob
  /** The project's printer profile. */
  profile?: string
  output?: 'marlin' | 'klipper' | '3mf'
  /** Leaves the page and slices the plate. Absent when the plate can't be sliced. */
  slice?: () => void
  notify: (message: string) => void
}) {
  const { devices, error: storeError, save } = useSavedDevices()
  const { links, retry } = useDeviceClients(devices)
  const [selected, setSelected] = useState(focus.id)
  const [editing, setEditing] = useState<Device | 'new' | undefined>(focus.add ? 'new' : undefined)
  const [removing, setRemoving] = useState<Device>()
  const [problem, setProblem] = useState('')
  const transfers = useTransfer()
  useEffect(() => {
    if (focus.id) setSelected(focus.id)
    if (focus.add) setEditing('new')
  }, [focus])
  const device = devices.find((d) => d.id === selected) ?? devices[0]
  const full = devices.length >= maxDevices
  const write = (list: Device[]) => {
    save(list)
    setProblem('')
  }
  const dialogs = (
    <>
      {editing && (
        <DeviceDialog
          device={editing === 'new' ? undefined : editing}
          devices={devices}
          profile={profile}
          close={() => setEditing(undefined)}
          save={(next) => {
            write(editing === 'new' ? [...devices, next] : devices.map((d) => (d.id === next.id ? next : d)))
            setSelected(next.id)
            setEditing(undefined)
          }}
        />
      )}
      {removing && (
        <Confirm
          title="Remove Printer"
          action="Remove Printer"
          close={() => setRemoving(undefined)}
          run={() => {
            try {
              write(devices.filter((d) => d.id !== removing.id))
            } catch (e) {
              setProblem(errorText(e))
            }
            setRemoving(undefined)
          }}
        >
          Remove <strong>{removing.name}</strong> from this browser? Files on the printer stay where they are.
        </Confirm>
      )}
    </>
  )
  if (!devices.length)
    return (
      <section className="device-page" aria-label="Device">
        <div className="device-body is-empty">
          <div className="device-empty">
            <Router />
            <h2>Connect a Printer</h2>
            <p>Send sliced plates to a printer on your network and watch the print.</p>
            <button className="primary" onClick={() => setEditing('new')} disabled={!!storeError}>
              <Plus />
              Add Printer
            </button>
            <small>Works with Creality K1 printers, Klipper printers running Moonraker and OctoPrint.</small>
            {storeError && (
              <p className="device-error" role="alert">
                {storeError}
              </p>
            )}
          </div>
        </div>
        {dialogs}
      </section>
    )
  return (
    <section className="device-page" aria-label="Device">
      <div className="device-body">
        <div className="device-rail">
          <div className="device-rail-head">
            <h3>Network Printers</h3>
            <small>{devices.length}</small>
          </div>
          <div className="device-list">
            {devices.map((d) => {
              const status = links[d.id]?.status
              return (
                <button
                  key={d.id}
                  className="device-item"
                  aria-current={d.id === device.id ? 'page' : undefined}
                  onClick={() => setSelected(d.id)}
                >
                  <DeviceArt device={d} />
                  <span>
                    <strong>{d.name}</strong>
                    <small>
                      <StateDot status={status} />
                      <span>
                        {stateText(status)} · {d.host}
                      </span>
                    </small>
                  </span>
                </button>
              )
            })}
          </div>
          <button
            className="secondary device-add"
            disabled={full}
            title={full ? `Up to ${maxDevices} printers` : undefined}
            onClick={() => setEditing('new')}
          >
            <Plus />
            Add Printer
          </button>
          {problem && (
            <p className="device-error" role="alert">
              {problem}
            </p>
          )}
        </div>
        <div className="device-main">
          <Dashboard
            key={device.id}
            device={device}
            link={links[device.id]}
            retry={() => retry(device.id)}
            job={job}
            profile={profile}
            output={output}
            slice={slice}
            transfers={transfers}
            notify={notify}
            edit={() => setEditing(device)}
            remove={() => setRemoving(device)}
          />
        </div>
      </div>
      {dialogs}
    </section>
  )
}

function OptionsMenu({ device, edit, remove }: { device: Device; edit: () => void; remove: () => void }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (!anchor.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  const pick = (action: () => void) => () => {
    setOpen(false)
    action()
  }
  return (
    <div className="relative" ref={anchor}>
      <IconButton
        label="Printer Options"
        icon={Ellipsis}
        side="left"
        active={open}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <div className="floating menu pop device-menu">
          <MenuItem icon={Pencil} label="Edit Printer" onClick={pick(edit)} />
          <a
            className="menuitem"
            href={'http://' + urlHost(device.host)}
            target="_blank"
            rel="noreferrer"
            onClick={() => setOpen(false)}
          >
            <ExternalLink />
            Open Web Interface
          </a>
          <hr />
          <MenuItem icon={Trash2} label="Remove Printer" danger onClick={pick(remove)} />
        </div>
      )}
    </div>
  )
}

function Dashboard({
  device,
  link,
  retry,
  job,
  profile,
  output,
  slice,
  transfers,
  notify,
  edit,
  remove,
}: {
  device: Device
  link?: Link
  retry: () => void
  job?: PlateJob
  profile?: string
  output?: 'marlin' | 'klipper' | '3mf'
  slice?: () => void
  transfers: ReturnType<typeof useTransfer>
  notify: (message: string) => void
  edit: () => void
  remove: () => void
}) {
  const status = link?.status
  const client = link?.client
  const [uploaded, setUploaded] = useState(0)
  const model = status?.model ?? device.model
  const firmware = status?.firmware
  // Creality reports a bare version number, Moonraker a name such as "Klipper v0.12.0".
  const details = [
    model,
    address(device),
    firmware && (/^\d/.test(firmware) ? 'Firmware ' + firmware : firmware),
  ]
  return (
    <div className="device-dashboard">
      <header className="device-head">
        <DeviceArt device={device} />
        <div className="device-title">
          <h2>{device.name}</h2>
          <small>{details.filter(Boolean).join(' · ')}</small>
        </div>
        <span className={'device-badge is-' + (status?.state ?? 'connecting')}>
          <StateDot status={status} />
          {stateText(status)}
        </span>
        <OptionsMenu device={device} edit={edit} remove={remove} />
      </header>
      {status?.message && status.state !== 'offline' && (
        <p className={'device-message' + (status.state === 'error' ? ' device-error' : '')}>
          {status.message}
        </p>
      )}
      {!status || status.state === 'connecting' ? (
        <Waiting device={device} retry={retry} />
      ) : status.state === 'offline' ? (
        <section className="device-card">
          {/* An upload already under way keeps its progress and Cancel while the link is down. */}
          {transfers.transfer?.device === device.id && (
            <TransferStatus transfer={transfers.transfer} name={device.name} cancel={transfers.cancel} />
          )}
          <ConnectionHelp device={device} reason={status.reason} message={status.message} retry={retry} />
        </section>
      ) : (
        <div className="device-grid">
          <JobCard device={device} client={client} status={status} />
          <Temperatures status={status} />
          <SendCard
            device={device}
            client={client}
            status={status}
            job={job}
            profile={profile}
            output={output}
            slice={slice}
            transfers={transfers}
            sent={(print) => {
              setUploaded((n) => n + 1)
              notify(print ? `Printing on ${device.name}.` : `Uploaded to ${device.name}.`)
            }}
          />
          <FilesCard device={device} client={client} status={status} refresh={uploaded} notify={notify} />
        </div>
      )}
    </div>
  )
}

// A connection to a powered-off printer can hang until the browser gives up, so
// explain the likely causes while it keeps trying.
function Waiting({ device, retry }: { device: Device; retry: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 10000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <section className="device-card">
      <div className="device-waiting">
        <LoaderCircle className="spin" />
        <span>Connecting to {address(device)}…</span>
      </div>
      {slow && <ConnectionHelp compact device={device} reason="timeout" retry={retry} />}
    </section>
  )
}

function JobCard({
  device,
  client,
  status,
}: {
  device: Device
  client?: DeviceClient
  status: DeviceStatus
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const state = status.state
  const shown = active(status) || (!!status.file && state !== 'idle' && state !== 'busy')
  const run = async (task?: () => Promise<void>) => {
    if (!task) return
    setBusy(true)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const progress = state === 'finished' ? 1 : status.progress
  // A fault blocks the next print until the printer clears it.
  const clear = state === 'error' && !status.failed && client?.clearError && (
    <button className="secondary" disabled={busy} onClick={() => run(() => client.clearError!())}>
      <Eraser />
      Clear Error
    </button>
  )
  return (
    <section className="device-card device-job">
      <h3>Print Job</h3>
      {shown ? (
        <>
          <div className="job-file">
            <FileCode2 />
            <strong title={status.file}>{status.file ?? 'Current print'}</strong>
          </div>
          <div className={'bar job-bar is-' + state}>
            <i style={{ width: percent(progress) + '%' }} />
          </div>
          <div className="job-stats">
            <div>
              <small>Progress</small>
              <strong>{progress !== undefined ? percent(progress) + '%' : '—'}</strong>
            </div>
            <div>
              <small>Elapsed</small>
              <strong>{status.elapsed !== undefined ? duration(status.elapsed) : '—'}</strong>
            </div>
            <div>
              <small>Remaining</small>
              <strong>
                {status.remaining !== undefined && active(status) ? duration(status.remaining) : '—'}
              </strong>
            </div>
            {status.layer !== undefined && (
              <div>
                <small>Layer</small>
                <strong>
                  {status.layer}
                  {status.layers ? ' / ' + status.layers : ''}
                </strong>
              </div>
            )}
          </div>
          <div className="device-buttons">
            {state === 'paused' ? (
              <button
                className="secondary"
                disabled={busy || !client}
                onClick={() => run(client && (() => client.resume()))}
              >
                <Play />
                Resume
              </button>
            ) : (
              <button
                className="secondary"
                disabled={busy || !client || state !== 'printing'}
                onClick={() => run(client && (() => client.pause()))}
              >
                <Pause />
                Pause
              </button>
            )}
            <button
              className="secondary danger"
              disabled={busy || !client || !active(status)}
              onClick={() => setConfirm(true)}
            >
              <CircleStop />
              Cancel Print
            </button>
            {clear}
          </div>
        </>
      ) : (
        <>
          <p className="device-quiet">
            {state === 'busy'
              ? 'The printer is busy.'
              : state === 'error'
                ? 'The printer reported an error.'
                : 'No print running.'}
          </p>
          {clear && <div className="device-buttons">{clear}</div>}
        </>
      )}
      {error && (
        <p className="device-error" role="alert">
          {error}
        </p>
      )}
      {confirm && (
        <Confirm
          title="Cancel Print"
          action="Cancel Print"
          keep="Keep Printing"
          close={() => setConfirm(false)}
          run={() => {
            setConfirm(false)
            void run(client && (() => client.cancel()))
          }}
        >
          Stop printing {status.file ? <strong>{status.file}</strong> : 'the current file'} on {device.name}?
          A canceled print can’t be resumed.
        </Confirm>
      )}
    </section>
  )
}

const heaters: ['nozzle' | 'bed' | 'chamber', string, LucideIcon][] = [
  ['nozzle', 'Nozzle', Thermometer],
  ['bed', 'Bed', Heater],
  ['chamber', 'Chamber', Box],
]

function Temperatures({ status }: { status: DeviceStatus }) {
  const list = heaters.filter(([key]) => status[key])
  if (!list.length) return null
  return (
    <section className="device-card">
      <h3>Temperatures</h3>
      <div className="device-temps">
        {list.map(([key, label, Icon]) => {
          const t = status[key]!
          return (
            <div key={key}>
              <Icon />
              <small>{label}</small>
              <strong>{Math.round(t.actual)} °C</strong>
              <small>
                {t.target > 0
                  ? 'Target ' + Math.round(t.target) + ' °C'
                  : key === 'chamber'
                    ? 'Sensor'
                    : 'Off'}
              </small>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function SendCard({
  device,
  client,
  status,
  job,
  profile,
  output,
  slice,
  transfers: { transfer, failure, send, cancel },
  sent,
}: {
  device: Device
  client?: DeviceClient
  status: DeviceStatus
  job?: PlateJob
  profile?: string
  output?: 'marlin' | 'klipper' | '3mf'
  slice?: () => void
  transfers: ReturnType<typeof useTransfer>
  sent: (print: boolean) => void
}) {
  const go = async (print: boolean) => {
    if (client && job && (await send(client, job, print))) sent(print)
  }
  const mine = transfer?.device === device.id
  return (
    <section className="device-card device-send">
      <h3>Send Current Plate</h3>
      {output === '3mf' ? (
        <p className="device-quiet">
          {profile} plates export as 3MF. Choose a G-code printer profile in Prepare to send plates here.
        </p>
      ) : !job ? (
        <>
          <p className="device-quiet">Slice the current plate to send it to {device.name}.</p>
          <button className="secondary" disabled={!slice} onClick={slice}>
            <Layers />
            Slice Plate
          </button>
        </>
      ) : (
        <>
          <div className="send-file">
            <FileCode2 />
            <span>
              <strong title={job.name}>{job.name}</strong>
              <small>{bytes(job.size)}</small>
            </span>
          </div>
          {sendWarnings(device, status, job).map((w) => (
            <p key={w} className="caution">
              {w}
            </p>
          ))}
          {mine ? (
            <TransferStatus transfer={transfer} name={device.name} cancel={cancel} />
          ) : (
            <div className="device-buttons">
              <button className="secondary" disabled={!client || !!transfer} onClick={() => go(false)}>
                <Upload />
                Upload
              </button>
              <button
                className="primary"
                disabled={!client || !!transfer || !ready(status)}
                onClick={() => go(true)}
              >
                <Play />
                Upload and Print
              </button>
            </div>
          )}
          {!mine && active(status) && (
            <small className="device-hint">
              Upload now and print it from the list below once this job ends.
            </small>
          )}
          {failure?.device === device.id && <SendError error={failure.error} device={device} />}
        </>
      )}
    </section>
  )
}

function FilesCard({
  device,
  client,
  status,
  refresh,
  notify,
}: {
  device: Device
  client?: DeviceClient
  status: DeviceStatus
  refresh: number
  notify: (message: string) => void
}) {
  const [files, setFiles] = useState<RemoteFile[]>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [printing, setPrinting] = useState('')
  const [all, setAll] = useState(false)
  const request = useRef(0)
  const live = online(status)
  const load = useCallback(async () => {
    if (!client) return
    const n = ++request.current
    setLoading(true)
    setError('')
    try {
      const list = await client.files()
      if (n === request.current) setFiles(list)
    } catch (e) {
      if (n === request.current) setError(errorText(e))
    } finally {
      if (n === request.current) setLoading(false)
    }
  }, [client])
  useEffect(() => {
    if (live) void load()
  }, [live, load, refresh])
  const print = async (name: string) => {
    if (!client) return
    setPrinting(name)
    setError('')
    try {
      await client.print(name)
      notify(`Printing on ${device.name}.`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setPrinting('')
    }
  }
  const limit = 20
  const shown = all ? files : files?.slice(0, limit)
  return (
    <section className="device-card device-files">
      <div className="device-card-head">
        <h3>Files on Printer</h3>
        <IconButton
          label="Refresh Files"
          icon={RefreshCw}
          side="left"
          disabled={loading || !client}
          onClick={() => void load()}
        />
      </div>
      {loading && !files ? (
        <p className="device-quiet working">
          <LoaderCircle />
          Loading files…
        </p>
      ) : files && !files.length ? (
        <p className="device-quiet">No G-code files on the printer.</p>
      ) : (
        <ul className="file-list">
          {shown?.map((f, i) => (
            // Printers with several storage folders can list the same name twice.
            <li key={i + ':' + f.name}>
              <FileCode2 />
              <span>
                <strong title={f.name}>{f.name}</strong>
                <small>
                  {[
                    f.size !== undefined && bytes(f.size),
                    f.modified &&
                      new Date(f.modified).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              {ready(status) && (
                <button className="secondary" disabled={!!printing} onClick={() => print(f.name)}>
                  {printing === f.name ? <LoaderCircle className="spin" /> : <Play />}
                  Print
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {files && files.length > limit && !all && (
        <button className="device-more" onClick={() => setAll(true)}>
          Show All {files.length} Files
        </button>
      )}
      {error && (
        <p className="device-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

// Built-in G-code printers, plus the project's own printer when it is a custom one.
function profileOptions(current?: string) {
  const names = printers.filter((p) => p.output !== '3mf').map((p) => p.name)
  if (current && !names.includes(current) && printerFor(current)?.output !== '3mf') names.push(current)
  return [...names, 'None']
}

/** Add Printer and Edit Printer. `save` throws when the list changed in another tab. */
export function DeviceDialog({
  device,
  devices,
  profile: projectProfile,
  save,
  close,
}: {
  device?: Device
  devices: Device[]
  profile?: string
  save: (device: Device) => void
  close: () => void
}) {
  const [kind, setKind] = useState<DeviceKind>(device?.kind ?? 'creality')
  const [text, setText] = useState(device ? address(device) : '')
  const [name, setName] = useState(device?.name ?? '')
  const [named, setNamed] = useState(!!device)
  const [apiKey, setApiKey] = useState(device?.apiKey ?? '')
  const [model, setModel] = useState(device?.model)
  // What the printer called itself in the last test. Moonraker gives a host name but no model.
  const [reported, setReported] = useState<string>()
  // Bambu profiles export 3MF, which no network printer here can take.
  const usable = projectProfile && printerFor(projectProfile)?.output !== '3mf' ? projectProfile : 'None'
  const defaultProfile = (k: DeviceKind) => deviceKinds[k].profile ?? usable
  const [profile, setProfile] = useState(device ? (device.profile ?? 'None') : defaultProfile(kind))
  const [profileTouched, setProfileTouched] = useState(!!device)
  const [checked, setChecked] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<DeviceStatus>()
  const [error, setError] = useState('')
  // OctoPrint's Application Keys flow behind Request Key. `approval` is OctoPrint's approval page.
  const [keyRequest, setKeyRequest] = useState<{ waiting: boolean; approval?: string }>()
  const [keyError, setKeyError] = useState<unknown>()
  const [keyReceived, setKeyReceived] = useState(false)
  const test = useRef<AbortController>(undefined)
  const keyAbort = useRef<AbortController>(undefined)
  useEffect(
    () => () => {
      test.current?.abort()
      // Closing the dialog stops asking OctoPrint for a decision.
      keyAbort.current?.abort()
    },
    [],
  )
  const parsed = parseAddress(text)
  const missingKey = kind === 'octoprint' && !apiKey.trim()
  const autoName = reported ?? model ?? deviceKinds[kind].label
  const shownName = named ? name : autoName
  const port = (d: Pick<Device, 'kind' | 'port'>) => d.port ?? deviceKinds[d.kind].port
  const duplicate =
    parsed &&
    devices.find(
      (d) =>
        d.id !== device?.id &&
        d.kind === kind &&
        d.host === parsed.host &&
        port(d) === port({ kind, port: parsed.port }),
    )
  const full = !device && devices.length >= maxDevices
  const stopKeyRequest = () => {
    keyAbort.current?.abort()
    keyAbort.current = undefined
    setKeyRequest(undefined)
  }
  // Any change to how the printer is reached makes the last test meaningless.
  const reset = () => {
    test.current?.abort()
    setTesting(false)
    setResult(undefined)
    setError('')
    stopKeyRequest()
    setKeyError(undefined)
    setKeyReceived(false)
  }
  const draft = (key = apiKey): Device | undefined => {
    if (!parsed) return undefined
    const next: Device = {
      id: device?.id ?? partId(),
      name: (shownName.trim() || autoName).slice(0, 80),
      kind,
      host: parsed.host,
      added: device?.added ?? Date.now(),
    }
    if (parsed.port) next.port = parsed.port
    if (kind !== 'creality' && key.trim()) next.apiKey = key.trim()
    if (model) next.model = model
    if (profile !== 'None') next.profile = profile
    return next
  }
  const runTest = async (key?: string) => {
    setChecked(true)
    const target = draft(key)
    if (!target || (kind === 'octoprint' && !target.apiKey)) return
    test.current?.abort()
    const abort = new AbortController()
    test.current = abort
    setTesting(true)
    setResult(undefined)
    const status = await testConnection(target, abort.signal)
    if (abort.signal.aborted) return
    setTesting(false)
    setResult(status)
    if (status.state === 'offline') return
    if (status.model) setModel(status.model)
    setReported(status.model ?? status.hostname)
  }
  const requestKey = async () => {
    if (!parsed) return setChecked(true)
    reset()
    const abort = new AbortController()
    keyAbort.current = abort
    setKeyRequest({ waiting: false })
    try {
      const key = await requestOctoPrintKey(parsed, {
        signal: abort.signal,
        waiting: (approval) => keyAbort.current === abort && setKeyRequest({ waiting: true, approval }),
      })
      if (keyAbort.current !== abort) return
      setApiKey(key)
      setKeyReceived(true)
      void runTest(key)
    } catch (e) {
      if (keyAbort.current === abort && !abort.signal.aborted) setKeyError(e)
    } finally {
      if (keyAbort.current === abort) {
        keyAbort.current = undefined
        setKeyRequest(undefined)
      }
    }
  }
  const options = profileOptions(projectProfile)
  if (!options.includes(profile)) options.unshift(profile)
  return (
    <Dialog title={device ? 'Edit Printer' : 'Add Printer'} close={close}>
      <form
        className="device-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          setChecked(true)
          const next = draft()
          if (!next || duplicate || full || missingKey) return
          try {
            save(next)
          } catch (err) {
            setError(errorText(err))
          }
        }}
      >
        <span className="device-label">Printer type</span>
        <div className="device-kinds" role="radiogroup" aria-label="Printer type">
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => {
                if (k === kind) return
                setKind(k)
                setModel(undefined)
                setReported(undefined)
                if (!profileTouched) setProfile(defaultProfile(k))
                reset()
              }}
            >
              <span>
                <strong>{deviceKinds[k].label}</strong>
                <small>{deviceKinds[k].description}</small>
              </span>
              {kind === k && <Check className="printer-check" />}
            </button>
          ))}
        </div>
        <label>
          Printer address
          <input
            value={text}
            placeholder="192.168.1.40"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={300}
            aria-invalid={checked && !parsed}
            autoFocus={!device}
            onChange={(e) => {
              setText(e.target.value)
              reset()
            }}
          />
        </label>
        {checked && !parsed ? (
          <small className="device-error">Enter an IP address or host name, such as 192.168.1.40.</small>
        ) : duplicate ? (
          <small className="device-error">{duplicate.name} already uses this address.</small>
        ) : (
          <small>
            {kind === 'creality'
              ? 'The IP address shown on the printer’s touchscreen in its network settings.'
              : kind === 'octoprint'
                ? 'OctoPrint’s address, such as octopi.local or 192.168.1.40. Add :5000 if OctoPrint was installed by hand.'
                : `The IP address of the printer. Port ${deviceKinds[kind].port} is used unless you add another.`}
          </small>
        )}
        <label>
          Name
          <input
            value={shownName}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value)
              setNamed(true)
            }}
          />
        </label>
        {kind !== 'creality' && (
          <div className="device-key">
            <label>
              <span>API key {kind === 'moonraker' && <small>Optional</small>}</span>
              <input
                value={apiKey}
                autoComplete="off"
                spellCheck={false}
                maxLength={128}
                aria-invalid={checked && missingKey && !keyRequest}
                onChange={(e) => {
                  setApiKey(e.target.value)
                  reset()
                }}
              />
            </label>
            {kind === 'octoprint' &&
              (keyRequest ? (
                <button type="button" className="secondary" onClick={stopKeyRequest}>
                  Cancel Request
                </button>
              ) : (
                <button type="button" className="secondary" disabled={testing} onClick={requestKey}>
                  <KeyRound />
                  Request Key
                </button>
              ))}
          </div>
        )}
        {kind === 'octoprint' &&
          (keyRequest ? (
            <small className="device-key-status working" role="status">
              <LoaderCircle />
              {keyRequest.waiting ? 'Approve Zplane in OctoPrint…' : 'Asking OctoPrint for a key…'}
              {keyRequest.approval && (
                <a href={keyRequest.approval} target="_blank" rel="noreferrer">
                  Open OctoPrint
                  <ExternalLink />
                </a>
              )}
            </small>
          ) : keyError instanceof ConnectError && parsed ? (
            <ConnectionHelp
              compact
              device={{ id: '', name: shownName, kind, host: parsed.host, port: parsed.port, added: 0 }}
              reason={keyError.reason}
              message={keyError.message}
            />
          ) : keyError ? (
            <small className="device-error" role="alert">
              {errorText(keyError)}
            </small>
          ) : checked && missingKey ? (
            <small className="device-error">Enter an API key or select Request Key.</small>
          ) : keyReceived ? (
            <small>OctoPrint approved Zplane and sent this key.</small>
          ) : (
            <small>
              Select Request Key and approve Zplane in OctoPrint, or generate a key in OctoPrint under
              Settings → Application Keys.
            </small>
          ))}
        <span className="device-label">Printer profile</span>
        <Select
          label="Printer profile"
          value={profile}
          options={options}
          onChange={(value) => {
            setProfile(value)
            setProfileTouched(true)
          }}
        />
        <small>Zplane warns when a plate was sliced for a different printer.</small>
        {testing ? (
          <p className="device-quiet working" role="status">
            <LoaderCircle />
            Connecting to {parsed ? address(parsed) : text}…
          </p>
        ) : result && result.state !== 'offline' ? (
          <>
            <p className="device-ok" role="status">
              <Check />
              {['Connected', result.model ?? result.hostname, stateText(result)].filter(Boolean).join(' · ')}
            </p>
            {result.state === 'error' && result.message && <small>{result.message}</small>}
          </>
        ) : result && parsed ? (
          <ConnectionHelp
            compact
            device={draft() ?? { id: '', name: shownName, kind, host: parsed.host, added: 0 }}
            reason={result.reason}
            message={result.message}
          />
        ) : null}
        {full && (
          <p className="device-error">Remove a printer to add another. Zplane keeps up to {maxDevices}.</p>
        )}
        {error && (
          <p className="device-error" role="alert">
            {error}
          </p>
        )}
        <div className="device-dialog-actions">
          <button type="button" className="secondary" disabled={testing} onClick={() => runTest()}>
            {testing ? <LoaderCircle className="spin" /> : <RefreshCw />}
            Test Connection
          </button>
          <button className="primary" disabled={full || !!duplicate}>
            {device ? 'Save Printer' : 'Add Printer'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
