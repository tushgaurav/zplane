import { parseGcode } from './gcode'
import { layerBuffers } from '../engine/insights'
self.onmessage = async ({ data: { file, bed } }) => {
  try {
    const result = parseGcode(await file.text(), file.name, bed)
    self.postMessage({ result }, { transfer: result.layers.flatMap(layerBuffers) })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not read G-code.' })
  }
}
