// Where the things a user saves in Zplane are kept, in words that are true for each app: the
// website keeps them in the browser's storage, the desktop app in its own data on the computer.
import { desktop } from './desktop'

/** "…is saved in this browser". */
export const here = desktop ? 'on this computer' : 'in this browser'
/** "Delete … from this browser?" */
export const fromHere = desktop ? 'from this computer' : 'from this browser'
/** "Saved … to this browser." */
export const toHere = desktop ? 'on this computer' : 'to this browser'
/** The button that keeps a printer for other projects. */
export const saveHere = desktop ? 'Save on This Computer' : 'Save to This Browser'
/** What to try when saving fails. */
export const storageHelp = desktop ? 'Check that the disk is not full.' : 'Check browser storage access.'
