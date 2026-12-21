import type { WebContents } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { filesChannels, type OpenedFile } from '@zplane/bridge'
import { dialogOpen } from './commands.ts'
import { forgetFile, noteFile } from './documents.ts'
import { fileErrorMessage } from './fileErrors.ts'
import { sizeProblem } from './fileTypes.ts'
import { PageQueue } from './pageQueue.ts'

const queue = new PageQueue<[OpenedFile[], string[]]>(filesChannels.opened)

export const filesReady = (contents: WebContents) => queue.ready(contents)

let batch: string[] = []
let timer: NodeJS.Timeout | undefined

/** Opens files chosen outside the window: in Finder or Explorer, on the command line or in Open
 * Recent. Finder reports several files opened together one by one, so files that arrive within
 * a moment of each other go to the page as one batch, the way a multiple selection would. */
export function openPaths(paths: readonly string[]) {
  batch.push(...paths)
  wait(100)
}

function wait(ms: number) {
  clearTimeout(timer)
  timer = setTimeout(() => void flush(), ms)
}

async function flush() {
  // A dialog is asking about the project in the window, such as where to save it. Opening
  // another project underneath would give the answer to the wrong one, so the files wait.
  if (dialogOpen()) return wait(250)
  const paths = [...new Set(batch)]
  batch = []
  const { files, problems } = await readFiles(paths)
  for (const file of files) noteFile(file.path)
  if (files.length || problems.length) queue.push(files, problems)
}

/** Reads whole files for the page. Files it would refuse anyway, such as one larger than its
 * limit, are refused here before they are read. */
export async function readFiles(paths: readonly string[]) {
  const files: OpenedFile[] = []
  const problems: string[] = []
  for (const path of paths) {
    const name = basename(path)
    try {
      const info = await stat(path)
      if (!info.isFile()) {
        problems.push(`${name} is a folder, not a file.`)
        continue
      }
      const problem = sizeProblem(name, info.size)
      if (problem) {
        problems.push(problem)
        continue
      }
      const bytes = await readFile(path)
      const data =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes.buffer as ArrayBuffer)
          : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
      files.push({ name, path, data })
    } catch (error) {
      problems.push(fileErrorMessage(error, 'open', name))
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') forgetFile(path)
    }
  }
  return { files, problems }
}
