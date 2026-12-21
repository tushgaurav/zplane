import { useEffect, useRef, type RefObject } from 'react'
import { desktop } from '../desktop'
import { toFiles } from './files'
import { notify } from './notices'

/** Fits the top bar to the window frame. On a Mac the bar is the title bar: the window buttons
 * are centered on it at whatever height the layout gives it, and the bar leaves room for them
 * except in full screen, where macOS hides them. */
export function useWindowFrame(bar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = bar.current
    if (!desktop || !element) return
    const app = desktop.app
    const root = document.documentElement
    const stop = app.onWindowState(({ fullScreen, buttonsInset }) => {
      root.toggleAttribute('data-fullscreen', fullScreen)
      root.style.setProperty('--window-buttons', buttonsInset + 'px')
    })
    let height = 0
    const observer = new ResizeObserver(() => {
      const next = element.getBoundingClientRect().height
      if (next === height) return
      height = next
      app.setTitleBar({ height })
    })
    observer.observe(element)
    return () => {
      stop()
      observer.disconnect()
    }
  }, [bar])
}

/** Files opened with Zplane from outside the window: Finder, the Dock, the command line or
 * Open Recent. They wait while the page is busy, then open the way a drop would. */
export function useOpenedFiles(options: { listen: boolean; busy: boolean; open: (files: File[]) => void }) {
  const waiting = useRef<File[][]>([])
  const latest = useRef(options)
  latest.current = options

  useEffect(() => {
    if (!desktop || !options.listen) return
    return desktop.files.onOpen((opened, problems) => {
      if (problems.length) notify({ text: problems.join(' ') })
      if (!opened.length) return
      const files = toFiles(opened)
      if (latest.current.busy) waiting.current.push(files)
      else latest.current.open(files)
    })
  }, [options.listen])

  useEffect(() => {
    if (options.busy || !waiting.current.length) return
    options.open(waiting.current.shift()!)
  })
}
