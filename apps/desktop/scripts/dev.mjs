// `npm run desktop`: the web app from Vite's dev server inside the Electron window.
// Page edits hot-reload. A change to the main process or preload restarts Electron.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { watch } from './build.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const electron = createRequire(import.meta.url)('electron')

const server = await createServer({
  root: join(root, '..', 'web'),
  server: { host: '127.0.0.1', port: 5183, strictPort: false },
})
await server.listen()
const address = server.httpServer.address()
const url = `http://127.0.0.1:${address.port}`
console.log('Zplane page at ' + url)

let child
let restarting = false
function start() {
  child = spawn(electron, ['.'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ZPLANE_DEV_URL: url },
  })
  child.on('exit', () => {
    if (restarting) {
      restarting = false
      start()
    } else {
      void stop()
    }
  })
}
const builder = await watch(() => {
  if (!child) return start()
  restarting = true
  child.kill()
})
async function stop() {
  await builder.dispose()
  await server.close()
  process.exit(0)
}
process.on('SIGINT', () => (child ? child.kill() : void stop()))
process.on('SIGTERM', () => (child ? child.kill() : void stop()))
