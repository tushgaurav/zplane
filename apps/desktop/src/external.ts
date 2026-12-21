import { shell } from 'electron'

/** Opens a link in the user's browser or mail app. Other schemes could start any program
 * registered on the computer, so they are refused. */
export async function openExternal(url: string) {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return
  }
  if (['http:', 'https:', 'mailto:'].includes(target.protocol)) await shell.openExternal(target.toString())
}
