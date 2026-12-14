import init from 'manifold-3d'
import wasm from 'manifold-3d/manifold.wasm?url'
import font from './fonts/helvetiker-bold.typeface.json?url'
import { repairMesh, splitShells, type EditRequest, type EditResponse } from './edit'
import { booleanSolids, cutSolid, simplifySolid, textSolid } from './editSolid'
import type { Typeface } from './text'

let typeface: Promise<Typeface> | undefined

async function edit(request: EditRequest) {
  if (request.kind === 'repair') return repairMesh(request.points, request.fill, request.scale)
  if (request.kind === 'split') return splitShells(request.points, request.limit)
  const api = await init({ locateFile: () => wasm })
  api.setup()
  if (request.kind === 'boolean')
    return booleanSolids(api, request.points, request.tool, request.op, request.names)
  if (request.kind === 'simplify') return simplifySolid(api, request.points, request.target)
  if (request.kind === 'text') {
    typeface ??= fetch(font).then((r) => {
      if (!r.ok) throw new Error('Could not load the font. Reload the page and try again.')
      return r.json()
    })
    return textSolid(api, await typeface, request.text, request.size, request.depth)
  }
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
