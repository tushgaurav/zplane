import init from 'manifold-3d'
import wasm from 'manifold-3d/manifold.wasm?url'
import { repairMesh, splitShells, type EditRequest, type EditResponse } from './edit'
import { cutSolid } from './editSolid'

async function edit(request: EditRequest) {
  if (request.kind === 'repair') return repairMesh(request.points, request.fill, request.scale)
  if (request.kind === 'split') return splitShells(request.points, request.limit)
  const api = await init({ locateFile: () => wasm })
  api.setup()
  return cutSolid(api, request.points, request.height)
}

self.onmessage = async ({ data }: MessageEvent<EditRequest>) => {
  try {
    const result = await edit(data)
    self.postMessage(result, { transfer: result.meshes.map((m) => m.buffer) })
  } catch (error) {
    const response: EditResponse = {
      error: error instanceof Error ? error.message : 'Could not edit this mesh.',
    }
    self.postMessage(response)
  }
}
