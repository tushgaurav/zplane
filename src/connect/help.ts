import { deviceKinds } from './index'
import { chromium, plainSocketAllowed, securePage } from './net'
import { urlHost } from './store'
import type { ConnectReason, Device } from './types'

export type Help = { title: string; steps: string[] }

const readme = 'https://github.com/tushgaurav/zplane#run-locally'
const mac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
const macStep =
  'On a Mac, also turn on your browser under System Settings → Privacy & Security → Local Network.'
const localhostStep = `Or run Zplane on this computer at http://localhost, where every browser can reach the printer. See ${readme}.`

// Every word of connection advice lives here so it can be rewritten in one place.
// Zplane is served over HTTPS while printers answer on plain http:// and ws://, so
// the browser is often what stands between the page and the printer. As of Chrome
// 147, Chromium browsers allow it after a "local network" permission prompt, for IP
// addresses and .local names. Firefox and Safari block it from HTTPS pages.
export function helpFor(reason: ConnectReason | undefined, device: Device): Help {
  const port = device.port ?? deviceKinds[device.kind].port
  const address = `${urlHost(device.host)}:${port}`
  const origin = globalThis.location?.origin ?? 'https://zplane.nodebench.com'
  const klipper = device.kind === 'moonraker'
  const octoprint = device.kind === 'octoprint'
  const chrome = chromium()
  const secure = securePage()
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
      if (octoprint)
        return {
          title: 'OctoPrint doesn’t allow this site yet',
          steps: [
            'In OctoPrint, open Settings → API and turn on Allow Cross Origin Resource Sharing (CORS).',
            'Select Save, restart OctoPrint from its System menu, then select Try Again.',
          ],
        }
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
          'Check that the printer is on and connected to the same network as this computer.',
          klipper
            ? 'Moonraker listens on port 7125. On a rooted K1, Fluidd and Mainsail on ports 4408 and 4409 forward to it too.'
            : octoprint
              ? 'OctoPi answers on port 80. OctoPrint installed by hand listens on port 5000, so add :5000 to the address.'
              : 'The K1 shows its IP address on the touchscreen in its network settings.',
          ...(secure && chrome
            ? ['If the browser asked to access devices on your local network, choose Allow.']
            : []),
          ...(mac() && chrome ? [macStep] : []),
          'Turn off any VPN that sends local traffic elsewhere.',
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
          'A weak Wi-Fi signal can slow the printer down. Try again in a moment.',
        ],
      }
    case 'protocol':
      return {
        title: 'The printer answered in an unexpected way',
        steps: [
          'Check the printer type. Creality K1 Series is for stock firmware, Klipper (Moonraker) for a rooted K1 or another Klipper printer, OctoPrint for a printer run by OctoPrint or OctoPi.',
          octoprint
            ? 'Leave the port out for OctoPi. OctoPrint installed by hand usually needs :5000.'
            : 'Leave the port out of the address unless you changed it on the printer.',
        ],
      }
    case 'refused':
      if (octoprint)
        return {
          title: 'OctoPrint refused the API key',
          steps: [
            'Open Edit Printer, select Request Key and approve Zplane in OctoPrint.',
            'Or generate a key in OctoPrint under Settings → Application Keys and paste it under Edit Printer.',
          ],
        }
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
        steps: [
          'Check that the printer is on and connected to the same network as this computer.',
          `Check that ${address} is the right address.`,
        ],
      }
  }
}
