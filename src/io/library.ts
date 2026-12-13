import { database, type ProjectData } from './project'

export type Entry = {
  id: string
  name: string
  image: string
  date: number
  printer: string
  count: number
}

async function access<T>(write: boolean, task: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('projects', write ? 'readwrite' : 'readonly')
    tx.onabort = () => reject(tx.error ?? Error('Project library unavailable.'))
    try {
      const request = task(tx.objectStore('projects'))
      tx.oncomplete = () => resolve(request.result)
    } catch (error) {
      tx.abort()
      reject(error)
    }
  })
}

// Separate keys let the picker list previews without cloning every mesh.
// Both keys are written in the same transaction, independent of crash recovery.
export async function listEntries(): Promise<Entry[]> {
  const entries: Entry[] = await access(false, (store) => store.getAll(IDBKeyRange.bound('info:', 'info;')))
  return entries.sort((a, b) => b.date - a.date)
}
export function putEntry(entry: Entry, project: ProjectData) {
  return access(true, (store) => {
    store.put(entry, 'info:' + entry.id)
    return store.put(project, 'snapshot:' + entry.id)
  })
}
export async function readEntry(id: string): Promise<ProjectData> {
  const data = await access(false, (store) => store.get('snapshot:' + id))
  if (!data) throw new Error('This project is no longer in the library.')
  return data
}
export function deleteEntry(id: string) {
  return access(true, (store) => {
    store.delete('info:' + id)
    return store.delete('snapshot:' + id)
  })
}
