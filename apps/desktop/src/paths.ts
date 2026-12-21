import { app } from 'electron'
import { join } from 'node:path'

/** Set by `npm run desktop` to the address of the Vite dev server. Unset in a built app. */
export const devUrl = app.isPackaged ? undefined : process.env.ZPLANE_DEV_URL || undefined

/** Scheme and host of an address. `URL.origin` is "null" for any scheme the URL standard
 * does not know, which includes the app's own, so compare with this instead. */
export function originOf(url: string | undefined | null) {
  try {
    const { protocol, host } = new URL(url ?? '')
    return `${protocol}//${host}`
  } catch {
    return undefined
  }
}

/** The page's origin: the dev server while developing, the app's own scheme otherwise. */
export const appOrigin = originOf(devUrl) ?? 'zplane://app'

/** True for addresses on the page's own origin. */
export const ownPage = (url: string | undefined | null) => originOf(url) === appOrigin

/** The built web app. Packaged builds carry it in Resources/web, a checkout uses apps/web/dist. */
export const webRoot = app.isPackaged
  ? join(process.resourcesPath, 'web')
  : join(__dirname, '..', '..', 'web', 'dist')
