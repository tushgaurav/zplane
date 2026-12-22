import { desktop } from '../desktop'
import { deviceKinds } from './index'
import { chromium, plainSocketAllowed, securePage } from './net'
import { urlHost } from './store'
import type { ConnectReason, Device } from './types'

export type Help = { title: string; steps: string[] }

const readme = 'https://github.com/tushgaurav/zplane#run-locally'
const mac = () =>
  desktop
    ? desktop.app.platform === 'darwin'
    : typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
const macStep =
  'On a Mac, also turn on your browser under System Settings → Privacy & Security → Local Network.'
const sameNetwork = 'Check that the printer is on and connected to the same network as this computer.'
const vpn = 'Turn off any VPN that sends local traffic elsewhere.'
const localhostStep = `Or run Zplane on this computer at http://localhost, where every browser can reach the printer. See ${readme}.`

// Every word of connection advice lives here so it can be rewritten in one place.
// Zplane is served over HTTPS while printers answer on plain http:// and ws://, so
// the browser is often what stands between the page and the printer. As of Chrome
// 147, Chromium browsers allow it after a "local network" permission prompt, for IP
// addresses and .local names. Firefox and Safari block it from HTTPS pages.
//
// The desktop app connects from its main process, where none of that applies, and it can
// tell a refused port from an unknown name or a missing route. Its advice is about the
// printer and the network, and on a Mac about the system's Local Network permission.
export function helpFor(reason: ConnectReason | undefined, device: Device): Help {
  const port = device.port ?? deviceKinds[device.kind].port
  const address = `${urlHost(device.host)}:${port}`
  const origin = globalThis.location?.origin ?? 'https://zplane.nodebench.com'
  const klipper = device.kind === 'moonraker'
  // In the desktop app no browser stands in the way, whatever engine draws the page.
  const browser = !desktop
  const chrome = browser ? chromium() : 0
  const secure = securePage()
  const macApp = !browser && mac()
  const portStep = klipper
    ? 'Moonraker listens on port 7125. On a rooted K1, Fluidd and Mainsail on ports 4408 and 4409 forward to it too.'
    : 'The K1 shows its IP address on the touchscreen in its network settings.'
  switch (reason) {
    case 'mixed-content': {
      const steps: string[] = []
      if (!chrome)
        steps.push(
          'Firefox and Safari don’t let an HTTPS page connect to devices on your network. Open Zplane in Chrome or Edge 147 or newer, which ask for permission instead.',
        )
      else if (chrome < 147)
        steps.push(
          `Update your browser. Version ${chrome} can’t open this connection, version 147 and newer can.`,
        )
      if (chrome && !plainSocketAllowed(device.host))
        steps.push(
          'Enter the printer’s IP address, such as 192.168.1.40, under Edit Printer. Chrome only allows these connections to IP addresses and .local names.',
        )
      if (!steps.length) steps.push('Allow local network access if the browser asks, then select Try Again.')
      steps.push(localhostStep)
      return { title: 'This browser blocks the connection', steps }
    }
    case 'blocked':
      return {
        title: 'Local network access is off for this site',
        steps: [
          'Select the icon left of the address bar, open Site settings and set Local network access to Allow.',
          'Reload Zplane, then select Try Again.',
          ...(mac() ? [macStep] : []),
        ],
      }
    case 'cors':
      return klipper
        ? {
            title: 'Moonraker doesn’t allow this site yet',
            steps: [
              'Open moonraker.conf from the Configuration page in Fluidd or Mainsail. On a rooted K1 it is /usr/data/printer_data/config/moonraker.conf.',
              `Under [authorization], add ${origin} as a new line in cors_domains.`,
              'Restart Moonraker, then select Try Again. Reinstalling Moonraker with the K1 Helper Script replaces this file, so add the line again afterwards.',
            ],
          }
        : {
            title: 'The printer refused this site',
            steps: [
              'The printer answered but didn’t accept requests from this page.',
              'If it is rooted and runs Moonraker, add it as a Klipper (Moonraker) printer instead.',
            ],
          }
    case 'unreachable':
      return {
        title: `Nothing answered at ${address}`,
        steps: [
          sameNetwork,
          portStep,
          ...(secure && chrome
            ? ['If the browser asked to access devices on your local network, choose Allow.']
            : []),
          ...(mac() && chrome ? [macStep] : []),
          vpn,
        ],
      }
    case 'timeout':
      return {
        title: 'The printer took too long to answer',
        steps: [
          ...(secure && chrome
            ? ['If the browser is asking to access devices on your local network, answer it.']
            : []),
          `Check that the printer is on and that ${address} is its address.`,
          ...(macApp
            ? ['If your Mac asked whether Zplane may find devices on your local network, choose Allow.']
            : []),
          'A weak Wi-Fi signal can slow the printer down. Try again in a moment.',
        ],
      }
    case 'no-route':
      return {
        title: `Can’t reach ${urlHost(device.host)}`,
        steps: macApp
          ? [
              'Allow Zplane to reach devices on your network: open System Settings → Privacy & Security → Local Network, turn on Zplane, then try again.',
              sameNetwork,
              vpn,
            ]
          : [
              sameNetwork,
              `Check that ${urlHost(device.host)} is the printer’s address.` +
                (klipper ? '' : ' The K1 shows it on the touchscreen in its network settings.'),
              vpn,
            ],
      }
    case 'not-found':
      return {
        title: `Couldn’t find ${device.host}`,
        steps: [
          'Check the spelling of the printer’s address.',
          klipper
            ? 'Enter the printer’s IP address instead, such as 192.168.1.40, under Edit Printer.'
            : 'Enter the IP address shown on the K1’s touchscreen instead, under Edit Printer.',
          'Names ending in .local only work when the printer and this computer are on the same network.',
        ],
      }
    case 'port-closed':
      return {
        title: 'The printer refused the connection',
        steps: klipper
          ? [
              'Check that Moonraker is running. Restarting the printer starts it again.',
              portStep,
              'A K1 on stock Creality firmware has no Moonraker. Add it as a Creality K1 Series printer instead.',
            ]
          : [
              'The printer may still be starting. Wait a minute, then try again.',
              'Leave the port out of the address unless you changed it on the printer.',
              'If the printer is rooted and runs Moonraker, add it as a Klipper (Moonraker) printer instead.',
            ],
      }
    case 'protocol':
      return {
        title: 'The printer answered in an unexpected way',
        steps: [
          'Check the printer type. Creality K1 Series is for stock firmware, Klipper (Moonraker) for a rooted K1 or another Klipper printer.',
          'Leave the port out of the address unless you changed it on the printer.',
        ],
      }
    case 'refused':
      return {
        title: 'The printer refused the request',
        steps: klipper
          ? [
              'Moonraker may require an API key. Copy it from the settings in Fluidd or Mainsail and add it under Edit Printer.',
              'Or add your network to trusted_clients in moonraker.conf.',
            ]
          : ['Check the printer’s screen for a message, then try again.'],
      }
    case 'busy':
      return {
        title: 'The printer is busy',
        steps: ['Wait for the current job or operation to finish, then try again.'],
      }
    default:
      return {
        title: `Couldn’t reach ${device.name}`,
        steps: [sameNetwork, `Check that ${address} is the right address.`],
      }
  }
}
