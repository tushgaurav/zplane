import type { Settings } from '../engine'
import type { GcodeView } from './gcode'
export async function readGcode(file: File, bed: Settings['bed'], signal: AbortSignal) {
  if (file.size > 64 * 1024 * 1024) throw Error('Open a plain-text G-code file up to 64 MB.')
  const worker = new Worker(new URL('./gcode.worker.ts', import.meta.url), { type: 'module' })
  try {
    return await new Promise<GcodeView>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data.result))
      worker.onerror = () => reject(new Error('Unable to preview this G-code file.'))
      worker.postMessage({ file, bed })
    })
  } finally {
    worker.terminate()
  }
}
