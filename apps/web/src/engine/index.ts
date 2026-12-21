import type { Job, Reply, Settings, SliceResult } from './types'

export type { Layer, Settings, SliceResult } from './types'

/** Run each job in its own worker. Termination cancels even a synchronous WASM call
 * and releases the kernel's peak memory. No SharedArrayBuffer or special headers required. */
export function slice(
  triangles: Float32Array,
  settings: Settings,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
  estimatesOnly = false,
): Promise<SliceResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const worker = new Worker(new URL('./slice.worker.ts', import.meta.url), { type: 'module' })
    const stop = () => {
      worker.terminate()
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      stop()
      reject(signal?.reason ?? new DOMException('Slice canceled', 'AbortError'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = (event) => {
      stop()
      reject(new Error(event.message || 'Unable to start the slicer. Reload Zplane and try again.'))
    }
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('progress' in data) {
        onProgress?.(data.progress)
        return
      }
      stop()
      if ('error' in data) reject(new Error(data.error))
      else resolve(data.result)
    }
    // Structured clone keeps the original mesh available for further edits.
    try {
      worker.postMessage({ triangles, settings, estimatesOnly } satisfies Job)
    } catch (error) {
      stop()
      reject(error)
    }
  })
}
