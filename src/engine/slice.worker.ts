import { runSlice } from './kernel'
import type { Job, Reply } from './types'

const send = (message: Reply, transfer: Transferable[] = []) => self.postMessage(message, { transfer })

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const result = await runSlice(
      data.triangles,
      data.settings,
      (progress) => send({ progress }),
      data.estimatesOnly,
    )
    send(
      { result },
      result.layers.flatMap((layer) => [layer.segments.buffer, layer.widths.buffer] as ArrayBuffer[]),
    )
  } catch (cause) {
    const error =
      cause instanceof Error && !(cause instanceof WebAssembly.RuntimeError)
        ? cause.message
        : 'This model could not be sliced. Check the mesh or try a coarser layer height.'
    send({ error })
  }
}
