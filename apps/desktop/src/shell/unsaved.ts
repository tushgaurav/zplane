import { dialog, type BrowserWindow } from 'electron'
import type { SaveAnswer } from '@zplane/bridge'
import { inDialog } from './commands.ts'

const answers: SaveAnswer[] = ['save', 'discard', 'cancel']

/** Asks what to do with a project's unsaved changes before another project takes its place.
 * Closing the window never asks: the working project is stored and comes back as it was. */
export async function askToSave(parent: BrowserWindow | undefined, name: unknown): Promise<SaveAnswer> {
  const project = typeof name === 'string' && name.trim() ? `“${name.trim().slice(0, 120)}”` : 'this project'
  const settings: Electron.MessageBoxOptions = {
    type: 'warning',
    message: `Do you want to save the changes to ${project}?`,
    detail: 'Another project is about to take its place. Its file does not have your latest changes.',
    // In this order macOS gives Return to Save, Escape to Cancel and ⌘D to Don't Save.
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  }
  const { response } = await inDialog(() =>
    parent ? dialog.showMessageBox(parent, settings) : dialog.showMessageBox(settings),
  )
  return answers[response] ?? 'cancel'
}
