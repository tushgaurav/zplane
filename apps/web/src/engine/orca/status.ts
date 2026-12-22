// What the page knows about the installed OrcaSlicer, for the setup screen and for errors a toast cannot fix.
import { useEffect, useSyncExternalStore } from 'react'
import type { Failure, OrcaApi, OrcaFailureCode, OrcaStatus } from '@zplane/bridge'

/** A slice OrcaSlicer could not do. `code` tells the cases apart, see `OrcaFailureCode`. */
export class OrcaError extends Error {
  readonly code: OrcaFailureCode
  /** What OrcaSlicer printed, for a details view. */
  readonly detail?: string
  constructor(code: OrcaFailureCode, message: string, detail?: string) {
    super(message)
    this.name = 'OrcaError'
    this.code = code
    this.detail = detail
  }
}

/** True when slicing failed because OrcaSlicer is not installed or cannot be started: show the setup
 * screen rather than a message. */
export const isOrcaMissing = (error: unknown) => error instanceof OrcaError && error.code === 'missing'

const ending = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : text.trim() + '.')

/** The desktop app's failure as an error a user can act on. A canceled job rejects like a canceled
 * website slice. */
export function orcaError({ code, message, detail }: Failure<OrcaFailureCode>): Error {
  switch (code) {
    case 'canceled':
      return new DOMException('Slice canceled', 'AbortError')
    case 'missing':
      return new OrcaError(code, 'Slicing needs OrcaSlicer. Install it, or show Zplane where it is.', detail)
    case 'settings':
      return new OrcaError(code, `OrcaSlicer cannot use these settings. ${ending(message)}`, detail)
    case 'placement':
      // The app says which part and why, such as a skirt that runs off the bed.
      return new OrcaError(
        code,
        message.trim() ? ending(message) : 'Move or scale the model to fit the build volume.',
        detail,
      )
    case 'empty':
      return new OrcaError(code, 'No printable layers found. Check the mesh and layer height.', detail)
    default:
      return new OrcaError(
        'failed',
        `OrcaSlicer could not slice this plate. ${message ? ending(message) : 'Try again, or check the model.'}`,
        detail,
      )
  }
}

// ---- Status store ----

let status: OrcaStatus | undefined
let pending: Promise<OrcaStatus> | undefined
const listeners = new Set<() => void>()
const changes = new Set<(status: OrcaStatus) => void>()

function set(next: OrcaStatus) {
  const moved = JSON.stringify(next) !== JSON.stringify(status)
  status = next
  if (!moved) return
  for (const listener of listeners) listener()
  for (const change of changes) change(next)
}

/** Called when the installation changes, for example to forget presets read from the old one. */
export function onOrcaChange(listener: (status: OrcaStatus) => void) {
  changes.add(listener)
  return () => void changes.delete(listener)
}

/** Looks for OrcaSlicer again. */
export function checkOrca(orca: OrcaApi) {
  pending ??= orca
    .status()
    .then((next) => (set(next), next))
    .finally(() => (pending = undefined))
  return pending
}

/** Lets the user pick the OrcaSlicer app. */
export async function chooseOrca(orca: OrcaApi) {
  const next = await orca.choose()
  set(next)
  return next
}

/** A slice found OrcaSlicer missing. */
export function reportMissing() {
  set({ state: 'missing' })
}

/**
 * OrcaSlicer's status for a setup screen, checked once when first used. `status` is undefined while the
 * first check runs and always on the website, where `orca` is undefined.
 */
export function useOrca(orca: OrcaApi | undefined) {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => status,
  )
  useEffect(() => {
    if (orca && !status) void checkOrca(orca).catch(() => {})
  }, [orca])
  return {
    status: current,
    ready: current?.state === 'ready',
    check: () => (orca ? checkOrca(orca) : undefined),
    choose: () => (orca ? chooseOrca(orca) : undefined),
  }
}
