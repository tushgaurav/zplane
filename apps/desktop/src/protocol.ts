import { net, protocol } from 'electron'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { webRoot } from './paths.ts'

/** The page is served from `zplane://app/`, and files made at run time from `zplane://data/`. */
export const scheme = 'zplane'

/** Has to run before the app is ready. `standard` gives the page a real origin, so local
 * storage, IndexedDB and module workers behave as they do on the website. */
export function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true,
      },
    },
  ])
}

type Route = (request: Request, path: string) => Response | Promise<Response>
const routes = new Map<string, Route>()

/** Serves `zplane://data/<name>/<path>` from `handler`, which gets `<path>` decoded.
 * Used for files too large to pass through a message, such as sliced G-code. */
export function route(name: string, handler: Route) {
  routes.set(name, handler)
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.stl': 'model/stl',
  '.3mf': 'model/3mf',
  '.gcode': 'text/plain; charset=utf-8',
}

/** The page may run its own files and nothing else. Its one inline script, which sets the
 * theme before first paint, is allowed by hash so no other inline script can run. */
function contentPolicy(html: string) {
  const hashes = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    ([, body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`,
  )
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${scheme}: data: blob:`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': types['.txt'] } })

/** Starts answering requests for the scheme. Call once the app is ready. */
export function serveApp() {
  let index: { html: string; policy: string } | undefined
  const page = () => {
    if (!index) {
      const html = readFileSync(join(webRoot, 'index.html'), 'utf8')
      index = { html, policy: contentPolicy(html) }
    }
    return new Response(index.html, {
      headers: {
        'content-type': types['.html'],
        'content-security-policy': index.policy,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      },
    })
  }
  protocol.handle(scheme, async (request) => {
    const url = new URL(request.url)
    let path: string
    try {
      path = decodeURIComponent(url.pathname)
    } catch {
      return notFound()
    }
    if (url.host === 'data') {
      const [, name, ...rest] = path.split('/')
      const handler = routes.get(name)
      if (!handler) return notFound()
      const response = await handler(request, rest.join('/'))
      // The dev server is another origin than this scheme, so say these may be read from it.
      response.headers.set('access-control-allow-origin', '*')
      return response
    }
    if (url.host !== 'app' || request.method !== 'GET') return notFound()
    if (path === '/' || path === '/index.html') return page()
    // Stay inside the web folder whatever the path says.
    const file = normalize(join(webRoot, path))
    if (!file.startsWith(webRoot + sep)) return notFound()
    const type = types[extname(file).toLowerCase()]
    if (!type) return notFound()
    try {
      const response = await net.fetch(pathToFileURL(file).toString())
      if (!response.ok) return notFound()
      return new Response(response.body, {
        headers: {
          'content-type': type,
          'x-content-type-options': 'nosniff',
          // Vite names everything under assets/ by its content, so those never change.
          'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        },
      })
    } catch {
      return notFound()
    }
  })
}
