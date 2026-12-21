import init from 'manifold-3d'
import wasm from 'manifold-3d/manifold.wasm?url'
import font from './fonts/helvetiker-bold.typeface.json?url'
import {
  advanceTower,
  temperatureTower,
  type CalibrationRequest,
  type CalibrationResponse,
} from './calibration'
import type { Typeface } from './text'

let typeface: Promise<Typeface> | undefined

self.onmessage = async ({ data }: MessageEvent<CalibrationRequest>) => {
  try {
    const api = await init({ locateFile: () => wasm })
    api.setup()
    typeface ??= fetch(font).then((r) => {
      if (!r.ok) throw new Error('Could not load the font. Reload the page and try again.')
      return r.json()
    })
    const face = await typeface
    const points =
      data.kind === 'temperature' ? temperatureTower(api, face, data) : advanceTower(api, face, data)
    self.postMessage({ points } satisfies CalibrationResponse, { transfer: [points.buffer] })
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : 'Could not build this calibration model.',
    } satisfies CalibrationResponse)
  }
}
