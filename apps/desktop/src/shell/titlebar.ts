// Where macOS draws the close, minimize and zoom buttons over the page's top bar.
//
// AppKit's window buttons are 14 points wide and 16 high, 6 apart, with the circle centered in
// each. Electron puts the top of the buttons `y` points below the top of the window. Positions
// are in window points, while the page lays out in CSS pixels, which differ by the zoom factor.

const button = { width: 14, height: 16, gap: 6 }
/** Distance from the window's left edge to the close button. */
export const buttonsLeft = 18
/** Space between the zoom button and the page's first item. */
const breathing = 20
/** The top bar's height before the page reports it, as styles.css sets it for a full-size window. */
export const defaultBarHeight = 66

/** Buttons centered on a bar `height` CSS pixels tall. */
export function buttonPosition(height: number, zoom: number) {
  const bar = (Number.isFinite(height) && height > 0 ? height : defaultBarHeight) * zoomOf(zoom)
  return { x: buttonsLeft, y: Math.max(0, Math.round(bar / 2 - button.height / 2)) }
}

/** CSS pixels the page leaves free at the left of its top bar for the buttons. */
export function buttonsInset(zoom: number) {
  const width = buttonsLeft + 3 * button.width + 2 * button.gap + breathing
  return Math.round((width / zoomOf(zoom)) * 100) / 100
}

const zoomOf = (zoom: number) => (Number.isFinite(zoom) && zoom > 0 ? zoom : 1)
