// The desktop app's slice entry point, loaded on first use so the website never downloads it.
import { desktop } from '../../desktop'
import { streamGcode } from '../../io/readGcode'
import type { Settings, SliceResult } from '../types'
import { fetchEnvironment, sliceWithOrca } from './slice'

export function sliceInDesktop(
  points: Float32Array,
  settings: Settings,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
  estimatesOnly = false,
): Promise<SliceResult> {
  const env = fetchEnvironment(desktop!.orca, streamGcode)
  return sliceWithOrca(points, settings, env, onProgress, signal, estimatesOnly)
}
