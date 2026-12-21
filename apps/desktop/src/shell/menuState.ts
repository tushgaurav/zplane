import { commands, type Command, type MenuState } from '@zplane/bridge'

const known = new Set<string>(commands)
const isCommand = (value: unknown): value is Command => typeof value === 'string' && known.has(value)

/** Before the page reports, and while no page is open, only these work. Each opens the window
 * first if there is none, then reaches the page once it has loaded. */
export const startCommands: Command[] = ['new-project', 'open', 'import', 'open-gcode', 'about']

export const emptyMenuState: MenuState = { enabled: startCommands, checked: [] }

/** The page's menu state with anything unexpected dropped, so a page bug cannot break the menu. */
export function readMenuState(value: unknown): MenuState {
  if (!value || typeof value !== 'object') return emptyMenuState
  const { enabled, checked, labels } = value as Record<string, unknown>
  const list = (items: unknown) => (Array.isArray(items) ? [...new Set(items.filter(isCommand))] : [])
  const state: MenuState = { enabled: list(enabled), checked: list(checked) }
  if (labels && typeof labels === 'object') {
    const clean = Object.entries(labels).filter(
      (entry): entry is [Command, string] =>
        isCommand(entry[0]) && typeof entry[1] === 'string' && entry[1].length > 0 && entry[1].length <= 60,
    )
    if (clean.length) state.labels = Object.fromEntries(clean)
  }
  return state
}

/** True when two states would draw different labels, which means rebuilding the menu. Enabled
 * and checked items are updated in place instead. */
export function labelsDiffer(a: MenuState, b: MenuState) {
  const left = a.labels ?? {}
  const right = b.labels ?? {}
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]) as Set<Command>
  return [...keys].some((key) => left[key] !== right[key])
}
