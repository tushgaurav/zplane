import { parse } from './parse'

self.onmessage = ({ data }: MessageEvent<{ file: File; extension: string }>) => {
  data.file
    .arrayBuffer()
    .then((buffer) => {
      const mesh = parse(buffer, data.extension)
      const points = mesh.getAttribute('position').array
      const normals = mesh.getAttribute('normal').array
      self.postMessage({ points, normals }, { transfer: [points.buffer, normals.buffer] })
    })
    .catch((error) =>
      self.postMessage({ error: error instanceof Error ? error.message : 'Could not read file.' }),
    )
}
