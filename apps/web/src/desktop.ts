import type { DesktopApi } from '@zplane/bridge'

/** The native side of the desktop app. Undefined on the website, where the same code
 * runs in a browser: check it before using anything a browser cannot do. */
export const desktop: DesktopApi | undefined = (globalThis as { zplane?: DesktopApi }).zplane
