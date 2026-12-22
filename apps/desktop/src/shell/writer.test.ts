import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileErrorMessage } from './fileErrors.ts'
import { writeWhole } from './writer.ts'

const folder = await mkdtemp(join(tmpdir(), 'zplane-writer-'))
after(() => rm(folder, { recursive: true, force: true }))

test('a file is replaced whole, keeping its permissions and leaving nothing behind', async () => {
  const path = join(folder, 'Part.zplane')
  await writeFile(path, 'old')
  await chmod(path, 0o640)
  await writeWhole(path, new TextEncoder().encode('new').buffer)
  assert.equal(await readFile(path, 'utf8'), 'new')
  assert.equal((await stat(path)).mode & 0o777, 0o640)
  assert.deepEqual(await readdir(folder), ['Part.zplane'])
})

test('a link is written through, so the link stays a link', async () => {
  const real = join(folder, 'real.stl')
  const link = join(folder, 'link.stl')
  await writeFile(real, 'a')
  await symlink(real, link)
  await writeWhole(link, 'b')
  assert.equal(await readFile(real, 'utf8'), 'b')
  assert.equal((await stat(link)).isFile(), true)
})

test('a failed write keeps the previous version and explains itself', async () => {
  const locked = join(folder, 'locked')
  await mkdir(locked)
  const path = join(locked, 'Plate.stl')
  await writeFile(path, 'before')
  await chmod(locked, 0o500)
  try {
    const error = await writeWhole(path, 'after').then(
      () => undefined,
      (e: unknown) => e,
    )
    assert.ok(error)
    assert.equal(await readFile(path, 'utf8'), 'before')
    assert.match(fileErrorMessage(error, 'save', 'Plate.stl'), /permission to save Plate\.stl/)
  } finally {
    await chmod(locked, 0o700)
  }
  assert.deepEqual(await readdir(locked), ['Plate.stl'])
  const missing = await writeWhole(join(folder, 'gone', 'x.stl'), 'x').catch((e: unknown) => e)
  assert.match(fileErrorMessage(missing, 'save', 'x.stl'), /folder for x\.stl no longer exists/)
  assert.equal(fileErrorMessage(new Error('?'), 'open', 'y.stl'), 'y.stl could not be opened.')
})
