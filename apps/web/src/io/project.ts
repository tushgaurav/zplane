import { checkMesh } from './mesh'

export type ProjectData = {
  state: unknown
  geometries: Record<string, Float32Array>
}

/** The file the working project was opened from or saved to, in the desktop app. */
export type SavedDocument = { path: string; edited: boolean }

/** The working project as the app stores it between sessions. */
export type Autosaved = ProjectData & { document?: SavedDocument }

// A .zplane file is a versioned header, UTF-8 JSON, then tightly packed
// little-endian Float32 XYZ arrays. Preserve float bits across round trips.
const signature = 'ZPLANE01'
const headerSize = 16
const maxProjectBytes = 256 * 1024 * 1024
const maxMetadataBytes = 4 * 1024 * 1024
const badFile = 'This Zplane project is incomplete or damaged.'

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let n = i
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})

function checksum(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

export function saveProject(data: ProjectData): Blob {
  const buffers: Uint8Array<ArrayBuffer>[] = []
  const meshes = Object.entries(data.geometries).map(([id, points]) => {
    checkMesh(points)
    const bytes = new Uint8Array(points.buffer as ArrayBuffer, points.byteOffset, points.byteLength)
    buffers.push(bytes)
    return { id, count: points.length, checksum: checksum(bytes) }
  })
  const encoder = new TextEncoder()
  const manifest = encoder.encode(JSON.stringify({ state: data.state, meshes }))
  const length = headerSize + manifest.length + buffers.reduce((n, b) => n + b.length, 0)
  if (manifest.length > maxMetadataBytes || length > maxProjectBytes)
    throw new Error('This project exceeds the 256 MB file limit.')
  const header = new Uint8Array(headerSize)
  header.set(encoder.encode(signature))
  const view = new DataView(header.buffer)
  view.setUint32(8, manifest.length, true)
  view.setUint32(12, checksum(manifest), true)
  return new Blob([header, manifest, ...buffers], { type: 'application/x-zplane' })
}

export async function loadProject(file: Blob): Promise<ProjectData> {
  if (file.size < headerSize || file.size > maxProjectBytes)
    throw new Error('Invalid project size. The file limit is 256 MB.')
  const decoder = new TextDecoder()
  const header = await file.slice(0, headerSize).arrayBuffer()
  if (decoder.decode(header.slice(0, 8)) !== signature)
    throw new Error('Unsupported project version. Choose a .zplane file.')
  const view = new DataView(header)
  const size = view.getUint32(8, true)
  if (size > maxMetadataBytes || size + headerSize > file.size) throw new Error(badFile)
  let offset = headerSize + size
  const manifest = new Uint8Array(await file.slice(headerSize, offset).arrayBuffer())
  if (checksum(manifest) !== view.getUint32(12, true)) throw new Error(badFile)
  let data
  try {
    data = JSON.parse(decoder.decode(manifest))
  } catch {
    throw new Error(badFile)
  }
  if (!data || !Array.isArray(data.meshes) || !Object.hasOwn(data, 'state')) throw new Error(badFile)
  const geometries: Record<string, Float32Array> = Object.create(null)
  for (const item of data.meshes) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      Object.hasOwn(geometries, item.id) ||
      !Number.isSafeInteger(item.count) ||
      item.count < 9 ||
      item.count % 9
    )
      throw new Error(badFile)
    const end = offset + item.count * 4
    if (end > file.size) throw new Error(badFile)
    const buffer = await file.slice(offset, end).arrayBuffer()
    if (checksum(new Uint8Array(buffer)) !== item.checksum) throw new Error(badFile)
    const points = new Float32Array(buffer)
    checkMesh(points)
    geometries[item.id] = points
    offset = end
  }
  if (offset !== file.size) throw new Error(badFile)
  return { state: data.state, geometries }
}

// IndexedDB structured cloning supports Float32Array. No geometry encoding,
// stringification or compression on the interactive autosave path.
let opening: Promise<IDBDatabase> | undefined
export function database() {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('zplane', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('projects')
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          opening = undefined
        }
        db.onclose = () => {
          opening = undefined
        }
        resolve(db)
      }
      request.onerror = () => reject(request.error)
    }).catch((error) => {
      opening = undefined
      throw error
    })
  }
  return opening
}

export async function autosave(data: Autosaved): Promise<void> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('projects', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Could not autosave this project.'))
    tx.objectStore('projects').put(data, 'current')
  })
}

export async function restore(): Promise<Autosaved | null> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('projects', 'readonly')
    const request = tx.objectStore('projects').get('current')
    tx.oncomplete = () => resolve(request.result ?? null)
    tx.onabort = () => reject(tx.error ?? new Error('Could not restore this project.'))
  })
}
