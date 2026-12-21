import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { typeOf } from './fileTypes.ts'

/** Files named on a command line. `skip` leaves out the program itself. Switches are left out,
 * and so is anything Zplane does not open: Chromium, the OS and, when Electron runs a checkout,
 * the app folder add arguments of their own. Linux launchers may pass file:// addresses. */
export function filesFromArgs(argv: readonly string[], cwd: string, skip: number): string[] {
  const files = argv.slice(skip).flatMap((arg) => {
    if (!arg || arg.startsWith('-')) return []
    let path = arg
    if (/^file:\/\//i.test(arg)) {
      try {
        path = fileURLToPath(arg)
      } catch {
        return []
      }
    }
    if (!typeOf(path)) return []
    return [isAbsolute(path) ? resolve(path) : resolve(cwd, path)]
  })
  return [...new Set(files)]
}
