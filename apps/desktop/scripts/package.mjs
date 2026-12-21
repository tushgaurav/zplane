// Runs Electron Builder with electron-builder.yml and decides how the macOS app is signed.
// `npm run pack` and `npm run dist` build the page and the main process first, then call this.
//
//   node scripts/package.mjs --dir        an app folder for this computer, in release/
//   node scripts/package.mjs              installers for this operating system
//   node scripts/package.mjs --win --x64  any other Electron Builder arguments pass through
//
// With a Developer ID certificate (CSC_LINK, CSC_NAME or one in the keychain) Electron Builder
// signs the app with the hardened runtime and, given Apple credentials, notarizes it. Without
// one the app is signed ad hoc: an unsigned app does not start at all on Apple silicon, while
// an ad hoc signed one starts on the Mac that built it, and elsewhere after the user allows it
// in System Settings > Privacy & Security.
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)

// A workflow passes a secret that is not set as an empty string. Electron Builder would take
// an empty certificate as a broken one rather than as none.
for (const name of [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
]) {
  if (process.env[name] === '') delete process.env[name]
}

const buildsMac =
  args.includes('--mac') || (process.platform === 'darwin' && !args.some((a) => /^--(win|linux)$/.test(a)))

function hasDeveloperId() {
  if (process.env.CSC_LINK || process.env.CSC_NAME) return true
  if (process.platform !== 'darwin' || process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return false
  try {
    const identities = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8',
    })
    return identities.includes('Developer ID Application')
  } catch {
    return false
  }
}

const config = []
if (buildsMac && !hasDeveloperId()) {
  console.log('No Developer ID certificate found: the macOS app is signed ad hoc and not notarized.')
  // The hardened runtime only matters for notarization, and with an ad hoc signature it stops
  // the app from loading its own Electron framework, which has no team to match.
  config.push('-c.mac.identity=-', '-c.mac.hardenedRuntime=false', '-c.mac.notarize=false')
}

// A quick app folder is for this computer only, so it is built for this processor alone.
if (args.includes('--dir') && !args.some((a) => /^--(x64|arm64|ia32|armv7l|universal)$/.test(a))) {
  args.push('--' + process.arch)
}
if (!args.some((a) => a.startsWith('--publish') || a === '-p')) args.push('--publish', 'never')

const cli = createRequire(import.meta.url).resolve('electron-builder/cli.js')
const result = spawnSync(process.execPath, [cli, '--config', 'electron-builder.yml', ...config, ...args], {
  cwd: root,
  stdio: 'inherit',
})
process.exit(result.status ?? 1)
