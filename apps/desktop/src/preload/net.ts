import type { NetApi } from '@zplane/bridge'

// Placeholder until printer connections move to the main process.
export const netApi: NetApi = {
  fetch: () => Promise.reject(Object.assign(new Error('Printer connections are not available yet.'), { name: 'blocked' })),
  socket(_url, listener) {
    queueMicrotask(() => listener({ type: 'error', message: 'Printer connections are not available yet.' }))
    return { send() {}, close() {} }
  },
}
