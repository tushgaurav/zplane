import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Monitor, Palette, X } from 'lucide-react'
import { Switch } from './controls'
import { desktop } from './desktop'

const themes = { studio: 'Studio', graphite: 'Graphite', blueprint: 'Blueprint', sage: 'Sage' }
export type Theme = keyof typeof themes
type Preference = Theme | 'system'
const key = 'zplane.theme'

function loadPreference(): Preference {
  try {
    const saved = localStorage.getItem(key)
    if (saved && (saved === 'system' || Object.hasOwn(themes, saved))) return saved as Preference
  } catch {
    // The picker also works in sessions without persistent storage.
  }
  return 'studio'
}

export function useTheme() {
  const [preference, choose] = useState(loadPreference)
  const [media] = useState(() => matchMedia('(prefers-color-scheme: dark)'))
  const [dark, setDark] = useState(media.matches)
  const theme = preference === 'system' ? (dark ? 'graphite' : 'studio') : preference

  useEffect(() => {
    const sync = () => setDark(media.matches)
    media.addEventListener('change', sync)
    sync()
    return () => media.removeEventListener('change', sync)
  }, [media])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme
    const style = getComputedStyle(root)
    const color = style.getPropertyValue('--surface').trim()
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
    // The desktop window fills with this color while it resizes, and its menus and dialogs
    // follow the theme's light or dark scheme.
    desktop?.app.setTheme({
      scheme: preference === 'system' ? 'system' : style.colorScheme === 'dark' ? 'dark' : 'light',
      background: color,
    })
  }, [theme, preference])
  useEffect(() => {
    try {
      localStorage.setItem(key, preference)
    } catch {
      // Keep the in-memory preference.
    }
  }, [preference])
  return { theme, preference, choose }
}

function PlateArt({ theme }: { theme: Theme }) {
  return (
    <svg className="theme-art" data-theme={theme} viewBox="0 0 130 72" aria-hidden="true">
      <path fill="var(--bed-side)" d="M5 43 65 18 125 43v3L65 71 5 46Z" />
      <g transform="matrix(1 .42 -1 .42 65 43)" stroke="var(--bed-major)" strokeWidth=".65">
        <rect x="-30" y="-30" width="60" height="60" fill="var(--bed)" />
        {[-24, -18, -12, -6, 0, 6, 12, 18, 24].map((n) => (
          <path key={n} stroke={n ? 'var(--bed-grid)' : undefined} d={`M${n} -30v60M-30 ${n}h60`} />
        ))}
      </g>
      <path fill="#0002" d="M65 34 91 45 65 57 39 45Z" />
      <g className="theme-layers">
        {[18, 9, 0].map((y) => (
          <g key={y} transform={`translate(0 ${y})`}>
            <path fill="var(--action)" d="m42 19 23-10 23 10v5L65 34 42 24Z" />
            <path fill="#0004" d="M65 29 88 19v5L65 34Z" />
            <path fill="#fff3" d="m42 19 23-10 23 10-23 10Z" />
          </g>
        ))}
      </g>
    </svg>
  )
}

export function ThemePicker({
  theme,
  preference,
  choose,
  open,
  toggle,
}: ReturnType<typeof useTheme> & { open: boolean; toggle: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open)
      panel.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true })
  }, [open])
  const close = () => {
    toggle()
    trigger.current?.focus()
  }
  return (
    <div
      className="relative theme-control"
      data-menu
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.stopPropagation()
          close()
        }
      }}
    >
      <button
        ref={trigger}
        className={'icon-btn' + (open ? ' active' : '')}
        aria-label="Themes"
        aria-expanded={open}
        aria-keyshortcuts="T"
        onClick={toggle}
      >
        <Palette />
        {!open && (
          <span className="tip bottom" role="tooltip">
            Themes <kbd>T</kbd>
          </span>
        )}
      </button>
      {open && (
        <div ref={panel} className="floating menu pop theme-menu" role="group" aria-label="Workspace Theme">
          <header>
            <h3>Themes</h3>
            <button className="icon-btn" aria-label="Close Themes" onClick={close}>
              <X />
            </button>
          </header>
          <div className="theme-grid">
            {(Object.keys(themes) as Theme[]).map((id) => (
              <button key={id} className="theme-card" aria-pressed={theme === id} onClick={() => choose(id)}>
                <PlateArt theme={id} />
                <span>
                  {themes[id]}
                  {theme === id && <Check />}
                </span>
              </button>
            ))}
          </div>
          <div className="theme-system">
            <Monitor />
            <div>
              Follow System<small>Studio for light, Graphite for dark</small>
            </div>
            <Switch
              label="Follow System"
              value={preference === 'system'}
              onChange={(on) => choose(on ? 'system' : theme)}
            />
          </div>
        </div>
      )}
    </div>
  )
}
