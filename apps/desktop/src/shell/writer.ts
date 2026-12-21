import { randomBytes } from 'node:crypto'
import { chmod, open, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** Writes a whole file so that it is never left half written: the data goes to a hidden file
 * beside it, which then replaces the original in one step. A crash or a full disk leaves the
 * previous version in place. The original's permissions are kept, and a link is written
 * through to the file it points at. */
export async function writeWhole(path: string, data: ArrayBuffer | string) {
  const target = await realpath(path).catch(() => path)
  const mode = await stat(target).then(
    (info) => info.mode & 0o7777,
    () => undefined,
  )
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(4).toString('hex')}.tmp`)
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
  try {
    const file = await open(temp, 'wx')
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    if (mode !== undefined) await chmod(temp, mode)
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}
