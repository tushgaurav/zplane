import { parseGcode, readGcodeStream, type ReaderOptions } from './gcode'
import { layerBuffers } from '../engine/insights'

// A file the user opened, or a URL to stream from, as the desktop app's slicer hands back its G-code.
type Request =
  { file: File; bed: ReaderOptions['bed'] } | { url: string; bytes: number; options: ReaderOptions }

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    let result
    if ('file' in data) result = parseGcode(await data.file.text(), data.file.name, data.bed)
    else {
      const response = await fetch(data.url)
      if (!response.ok || !response.body) throw new Error('The sliced G-code could not be read.')
      // About a hundred progress messages, whatever the size.
      let next = 0
      result = await readGcodeStream(response.body, data.options, (bytes) => {
        if (bytes < next) return
        next = bytes + data.bytes / 100
        self.postMessage({ progress: Math.min(1, bytes / data.bytes) })
      })
    }
    self.postMessage({ result }, { transfer: result.layers.flatMap(layerBuffers) })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not read G-code.' })
  }
}
