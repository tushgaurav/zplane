// The build prepends CACHE, urls and lazy. Cache only this version's public assets.
// `lazy` files are cached on first use instead of at install.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(urls)))
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      const old = keys.filter((k) => k.startsWith('zplane-v1-') && k !== CACHE)
      // Hashed names only repeat for identical content, so a lazy file cached by an older version carries over.
      const cache = await caches.open(CACHE)
      for (const key of old) {
        const previous = await caches.open(key)
        for (const path of lazy) {
          const response = await previous.match(path)
          if (response && !(await cache.match(path))) await cache.put(path, response)
        }
      }
      await Promise.all(old.map((k) => caches.delete(k)))
      await self.clients.claim()
    })(),
  )
})
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return
  const path = url.pathname === '/' ? '/index.html' : url.pathname
  if (lazy.includes(path))
    return event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(path)
        if (hit) return hit
        const response = await fetch(event.request)
        if (response.ok) await cache.put(path, response.clone())
        return response
      }),
    )
  if (!urls.includes(path)) return
  event.respondWith(
    caches.open(CACHE).then(async (cache) => (await cache.match(path)) ?? fetch(event.request)),
  )
})
