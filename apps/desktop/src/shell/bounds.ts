export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface SavedWindow {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

/** Height of the strip at the top of the window that has to stay on a display, so the window
 * can still be grabbed and moved. */
const grip = 40

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

function overlap(a: Rect, b: Rect) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))

/** Where to open the window, from where it was last time and the displays there are now.
 * `areas` are the displays' work areas, the primary one first. A window whose top edge is no
 * longer on any display opens centered on the primary one. A window larger than its display,
 * as when it was last on a bigger monitor, shrinks to fit. */
export function restoreBounds(
  saved: SavedWindow | undefined,
  areas: readonly Rect[],
  min: { width: number; height: number },
): Partial<Rect> {
  if (!saved || !finite(saved.width) || !finite(saved.height) || !areas.length) return {}
  const fit = (area: Rect) => ({
    width: Math.round(clamp(saved.width, min.width, Math.max(min.width, area.width))),
    height: Math.round(clamp(saved.height, min.height, Math.max(min.height, area.height))),
  })
  const { x, y } = saved
  if (finite(x) && finite(y)) {
    const top = { x: x + 80, y, width: Math.max(1, saved.width - 160), height: grip }
    const visible = areas.filter((area) => overlap(top, area) > 0)
    if (visible.length) {
      const window = { x, y, width: saved.width, height: saved.height }
      const area = visible.reduce((best, area) =>
        overlap(window, area) > overlap(window, best) ? area : best,
      )
      const size = fit(area)
      return {
        x: Math.round(clamp(x, area.x, area.x + area.width - size.width)),
        y: Math.round(clamp(y, area.y, area.y + area.height - size.height)),
        ...size,
      }
    }
  }
  return fit(areas[0])
}
