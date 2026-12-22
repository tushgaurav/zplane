import { useEffect, useRef } from 'react'

/** A message for the toast. `path` is a file the message is about, for Show in Finder. */
export type Notice = { text: string; path?: string }

const listeners = new Set<(notice: Notice) => void>()

/** Shows a toast from code that has no access to the app's own, such as a settings dialog
 * saving a preset. */
export function notify(notice: Notice) {
  for (const listener of listeners) listener(notice)
}

export function useNotices(listener: (notice: Notice) => void) {
  const latest = useRef(listener)
  latest.current = listener
  useEffect(() => {
    const forward = (notice: Notice) => latest.current(notice)
    listeners.add(forward)
    return () => {
      listeners.delete(forward)
    }
  }, [])
}
