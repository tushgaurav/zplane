// The OrcaSlicer on this computer, for tests that use it. They skip when there is none.
import { homedir } from 'node:os'
import { Locator, type Install, type Platform } from '../locate.ts'

const platform: Platform =
  process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux'

/** The installed OrcaSlicer, or undefined. ZPLANE_TEST_ORCA picks a copy; "none" pretends there is none. */
export async function installedOrca(): Promise<Install | undefined> {
  const chosen = process.env.ZPLANE_TEST_ORCA
  if (chosen === 'none') return undefined
  const locator = new Locator({ platform, home: homedir(), env: process.env, chosen: () => chosen })
  return locator.install()
}

export const orca = await installedOrca()
/** Why a test that needs OrcaSlicer is skipped, or false when it runs. */
export const needsOrca = orca ? false : 'OrcaSlicer is not installed'
export const needsProfiles = orca?.profiles ? false : 'the installed OrcaSlicer’s presets cannot be read'
