import { app } from 'electron'
import { dispatch, pageListening } from './commands.ts'

export const website = 'https://zplane.nodebench.com'
export const repository = 'https://github.com/tushgaurav/zplane'

let waiting: NodeJS.Timeout | undefined

/** Shows the About panel with the versions of Zplane and of the OrcaSlicer it slices with.
 * Only the page knows the latter, so it is asked first; a page that does not answer in time
 * leaves that line out. */
export function about() {
  if (waiting) return
  if (!pageListening()) return show()
  waiting = setTimeout(() => show(), 1500)
  dispatch('about')
}

/** The page's answer to the 'about' command. */
export function aboutAnswered(info: unknown) {
  if (!waiting) return
  const orca = info && typeof info === 'object' ? (info as { orca?: unknown }).orca : undefined
  show(typeof orca === 'string' ? orca.slice(0, 200) : undefined)
}

function show(orca?: string) {
  clearTimeout(waiting)
  waiting = undefined
  const version = app.getVersion()
  const electron = `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`
  app.setAboutPanelOptions({
    applicationName: 'Zplane',
    applicationVersion: version,
    // macOS shows this in parentheses after the version, unless the two are the same.
    version,
    credits: [orca, electron].filter(Boolean).join('\n'),
    website,
  })
  app.showAboutPanel()
}
