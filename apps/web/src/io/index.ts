import { BufferAttribute, BufferGeometry } from 'three'
import { MAX_MODEL_SIZE } from './mesh'

export { exportSTL } from './mesh'
export { export3MF } from './export3MF'
export {
  autosave,
  restore,
  loadProject,
  saveProject,
  type ProjectData,
  type SavedDocument,
  type Autosaved,
} from './project'

export async function importModel(file: File): Promise<BufferGeometry> {
  const extension = file.name.split('.').pop()?.toLowerCase()
  if (!extension || !['obj', 'stl', '3mf'].includes(extension)) {
    throw new Error('Choose an STL, OBJ or 3MF file.')
  }
  if (file.size > MAX_MODEL_SIZE) throw new Error('Use a model file smaller than 128 MB.')
  if (!file.size) throw new Error('This file is empty.')
  if (typeof Worker === 'undefined') {
    const { parse } = await import('./parse')
    return parse(await file.arrayBuffer(), extension)
  }
  const worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' })
  try {
    return await new Promise<BufferGeometry>((resolve, reject) => {
      worker.onerror = () =>
        reject(new Error('Could not start the model importer. Reload the app and try again.'))
      worker.onmessage = ({ data }) => {
        if (data.error) {
          reject(new Error(data.error))
          return
        }
        const mesh = new BufferGeometry()
        mesh.setAttribute('position', new BufferAttribute(data.points, 3))
        mesh.setAttribute('normal', new BufferAttribute(data.normals, 3))
        mesh.computeBoundingBox()
        resolve(mesh)
      }
      worker.postMessage({ file, extension })
    })
  } finally {
    worker.terminate()
  }
}
