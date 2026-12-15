import assert from 'node:assert/strict'
import test from 'node:test'
import { deviceStorageKey, loadDevices, parseAddress, parseDevices, storeDevices, urlHost } from './store'

const memory = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  }
}

test('printer addresses accept bare hosts, ports and pasted URLs', () => {
  assert.deepEqual(parseAddress('192.168.1.40'), { host: '192.168.1.40' })
  assert.deepEqual(parseAddress(' 192.168.1.40:7125 '), { host: '192.168.1.40', port: 7125 })
  assert.deepEqual(parseAddress('http://k1.local:4408/#/'), { host: 'k1.local', port: 4408 })
  assert.deepEqual(parseAddress('ws://10.0.0.5:9999'), { host: '10.0.0.5', port: 9999 })
  assert.deepEqual(parseAddress('[fe80::1]:80'), { host: 'fe80::1' })
  assert.equal(urlHost('fe80::1'), '[fe80::1]')
  assert.equal(urlHost('k1.local'), 'k1.local')
  for (const bad of ['', '   ', 'ftp://1.2.3.4', 'http://user:pw@1.2.3.4', 'a b c', 'http://'])
    assert.equal(parseAddress(bad), undefined, bad)
})

test('saved network printers drop damaged entries and keep known fields', () => {
  const devices = parseDevices([
    { id: 'a', name: 'K1', kind: 'creality', host: '192.168.1.40', added: 5, port: 9999, extra: 1 },
    { id: 'a', name: 'Duplicate', kind: 'creality', host: '192.168.1.41', added: 6 },
    { id: 'b', name: 'Voron', kind: 'moonraker', host: 'voron.local', apiKey: 'abc', port: 70000 },
    { id: 'e', name: 'IPv6', kind: 'moonraker', host: 'fd00::5', added: 2 },
    { id: 'c', name: 'Bad', kind: 'telnet', host: '192.168.1.42' },
    { id: 'd', name: 'Bad host', kind: 'moonraker', host: 'http://x' },
    { id: 'f', name: 'OctoPi', kind: 'octoprint', host: 'octopi.local', port: 5000, apiKey: 'K3Y' },
    null,
  ])
  assert.deepEqual(devices, [
    { id: 'a', name: 'K1', kind: 'creality', host: '192.168.1.40', added: 5, port: 9999 },
    { id: 'b', name: 'Voron', kind: 'moonraker', host: 'voron.local', added: 0, apiKey: 'abc' },
    { id: 'e', name: 'IPv6', kind: 'moonraker', host: 'fd00::5', added: 2 },
    { id: 'f', name: 'OctoPi', kind: 'octoprint', host: 'octopi.local', added: 0, port: 5000, apiKey: 'K3Y' },
  ])
  assert.deepEqual(parseDevices({}), [])
})

test('the network printer list refuses to overwrite a change from another tab', () => {
  const store = memory()
  const first = loadDevices(store)
  assert.deepEqual(first, { raw: null, devices: [] })
  const device = { id: 'a', name: 'K1', kind: 'creality' as const, host: '192.168.1.40', added: 1 }
  const raw = storeDevices(store, [device], first.raw)
  assert.deepEqual(loadDevices(store).devices, [device])
  store.setItem(deviceStorageKey, '[]')
  assert.throws(() => storeDevices(store, [], raw), /another tab/)
  store.setItem(deviceStorageKey, '{not json')
  assert.deepEqual(loadDevices(store).devices, [])
})
